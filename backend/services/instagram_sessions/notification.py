"""The notification agent: one Instagram notification, handled by a Claude session.

The Mac's notification recorder dispatches each new direct message, message request,
story mention and comment to the "Handle notification" workflow with only its category,
school account, sender's name and time. The workflow's job on the Mac runs ``handle``:
it takes the emulator (waiting its turn behind the worker), switches the app to the
account and gives the notification to Claude Code with its prompt, read afresh for
each run from the Mac's local prompts folder (``instagram_sessions/notification_prompt.md``,
``core/prompts.py``; prompts never live in the repository).
Claude reads the thread on the emulator itself through the ``ig`` command
(``moves.py``), decides, and acts; nothing it reads ever leaves the Mac. Each run's full
report stays in ``~/.local/state/wat2do/notification-agent/<date>.jsonl``; what the job
prints is only the case and the moves made.

``controlbox/instagram_dms.json`` ``agent_enabled`` is the kill switch, and while
``agent_schools`` names schools only their accounts are handled. A French-language
school's account (``schools.language``) is never handled, even when listed, since it
never sends a DM (Tony, 2026-11-26). A challenge, an action
limit or a login screen pauses one account (``pause``) for ``challenge_pause_hours``.
``dry_run`` runs the same prompt over a recorded thread, with moves that only say what
they would do.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import tempfile
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from core.controlbox import controlbox
from core.launch_agents import atomic_write
from core.prompts import render_prompt
from services import school_service
from services.claude_code import ClaudeCodeError, claude_environment, run_agent
from services.instagram_accounts import android_user, school_account_username, school_for_account
from services.instagram_emulator.device import EmulatorDevice, action_limit, adb_path, exclusive
from services.instagram_emulator.direct import dms_refused
from services.instagram_sessions import sitting

SESSIONS = controlbox.instagram_sessions
DMS = controlbox.instagram_dms
EMULATOR = controlbox.instagram_emulator
TORONTO = ZoneInfo("America/Toronto")
log = logging.getLogger(__name__)
HERE = Path(__file__).parent
STATE_DIR = Path.home() / ".local/state/wat2do/notification-agent"
_PAUSED = STATE_DIR / "paused.json"
# How far a rest goes (``pause``).
ACTION_LIMIT = "action_limit"
CHALLENGE = "challenge"
_WAITING = STATE_DIR / "waiting"
WORKDIR_PREFIX = "wat2do-notification-"
# Set for the moves of a dry run: the recorded thread they read instead of the emulator.
DRY_RUN = "WAT2DO_NOTIFICATION_DRY_RUN"
# Set for the moves of every notification run, which never send a claim message (the
# daily sitting follows up with those).
RUN = "WAT2DO_NOTIFICATION_RUN"
# The category of the pull's one dispatch an account: the agent sweeps the whole inbox.
SWEEP = "inbox_sweep"
# A sweep that could not read all its lists reports "unfinished", so the next sweep's
# cutoff still reaches back to the last one that did (``last_sweep_start``).
CASES = (*"ABCDEFGHIJKL", "post", "mention", "comment", "none", "sweep", "unfinished")
REPORT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "case": {"type": "string", "enum": list(CASES)},
        "actions": {"type": "array", "items": {"type": "string"}},
        "replied": {"type": "string"},
        "problems": {"type": "string"},
    },
    "required": ["case", "actions", "replied", "problems"],
    "additionalProperties": False,
}
_ACCOUNT = re.compile(r"^[a-z0-9._]{1,30}$")
_CATEGORY = re.compile(r"^[a-z0-9_]{2,60}$")
# A sender's name is a stranger's display name: it reaches Claude only quoted, with
# nothing that could close the quote or start a shell expansion.
_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f\"`$\\]")
_SENDER_MAX = 80
_MOVE = re.compile(r"^\s*ig\s+([a-z-]+)")
# How far back the reports are searched for an account's last finished sweep.
_SWEEP_HISTORY = timedelta(days=14)


class NotificationError(ValueError):
    """The dispatch did not carry a notification the agent can handle."""


@dataclass(frozen=True)
class Notification:
    category: str
    account: str
    sender: str
    received_at: str

    @classmethod
    def parse(cls, payload: object) -> Notification:
        if not isinstance(payload, dict):
            raise NotificationError("The dispatch carried no notification")
        category = str(payload.get("category") or "")
        account = str(payload.get("account") or "")
        if not _CATEGORY.match(category) or not _ACCOUNT.match(account):
            raise NotificationError("The notification's category or account is not valid")
        sender = _UNSAFE_NAME.sub("", str(payload.get("sender") or "")).strip()[:_SENDER_MAX]
        return cls(category, account, sender, str(payload.get("received_at") or "")[:40])

    @property
    def school(self) -> str:
        """The school whose account got it (a hidden test school's too), or ""."""
        return school_for_account(self.account) or ""


def handle(notification: Notification, *, now: datetime | None = None) -> dict[str, Any]:
    """Handle one notification on the emulator; what the workflow's log may show.

    Raises when the run could not happen (the emulator, the switch or Claude Code
    failed), so the workflow run fails and is reran later.
    """
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    skipped = _skipped(notification)
    if skipped:
        return {"handled": False, "why": skipped}
    school = notification.school
    with _emulator(notification.category == SWEEP):
        device = EmulatorDevice()
        device.wake()
        user = android_user(school)
        device.use_android_user(user)
        device.use_account(user, school_account_username(school))
        # Each move starts its own screen reader; only one may be connected at a time.
        device.release_screen()
        # The run starts once it holds the emulator, often hours after the dispatch: a
        # sweep's cutoff and the next sweep's both count from here.
        started = moment if now is not None else datetime.now(TORONTO)
        try:
            report = _run(notification, started, {"WAT2DO_EMULATOR_HELD": "1"})
        except ClaudeCodeError as exc:
            # Why it failed stays on the Mac, where its words may be read; the run fails.
            failure = f"{exc}: {exc.detail}" if exc.detail else str(exc)
            _keep(notification, {"case": "error", "problems": failure[:4000]}, moment, started)
            raise
    _keep(notification, report, moment, started)
    return public(report)


def _emulator(sweep: bool) -> ExitStack:
    """Hold the emulator for the run, waiting its turn behind the worker.

    A sweep first leaves it to the sittings while a freshly posted carousel waits for
    one (``sitting.sweeps_wait_for``), and gives it back if one started waiting while
    the sweep waited for the lock, until ``sweep_yield_minutes`` have passed (Tony,
    2026-12-05: on 12-05 the 9:00 sweeps took turns with the sittings, and only 3 of 12
    carousels had their songs an hour after posting). A notification run goes at once.
    """
    deadline = time.monotonic() + SESSIONS.sweep_yield_minutes * 60
    while True:
        while sweep and time.monotonic() < deadline and _carousels_wait():
            time.sleep(SESSIONS.sweep_yield_poll_seconds)
        with ExitStack() as held:
            held.enter_context(waiting_for_emulator())
            held.enter_context(exclusive())
            if not sweep or time.monotonic() >= deadline or not _carousels_wait():
                return held.pop_all()


def _carousels_wait() -> bool:
    """Whether a carousel waits for its sitting; when that cannot be read, the sweep goes."""
    try:
        return bool(sitting.sweeps_wait_for())
    except Exception:
        log.exception("Could not read the carousels that wait for their sitting")
        return False


def dry_run(notification: Notification, recording: dict[str, Any]) -> dict[str, Any]:
    """Run the prompt over a recorded thread (``thread``, ``messages``, ``inbox``): the
    moves only say what they would do, and nothing touches the emulator or the
    database. Returns the full report with the moves made."""
    moment = datetime.now(TORONTO)
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(recording, handle)
    try:
        report = _run(notification, moment, {DRY_RUN: handle.name})
        report["done"] = json.loads(Path(handle.name).read_text()).get("done", [])
    finally:
        os.unlink(handle.name)
    return report


def public(report: dict[str, Any]) -> dict[str, Any]:
    """What may be printed in the public workflow log: the case and the move names,
    never a reply's text, a thread's name or a sender."""
    moves = [match.group(1) for action in report["actions"] if (match := _MOVE.match(action))]
    return {
        "handled": True,
        "case": report["case"],
        "moves": moves,
        "replied": bool(report["replied"]),
        "problems": bool(report["problems"]),
    }


def _skipped(notification: Notification) -> str:
    skipped = school_skipped(notification.school)
    if not skipped and not notification.sender and notification.category != SWEEP:
        return "the notification names no sender"
    return skipped


def school_skipped(school: str) -> str:
    """Why no notification for the school's account is handled now, or "" when they are."""
    if not DMS.agent_enabled:
        return "notification handling is turned off (instagram_dms.json agent_enabled)"
    if not school:
        return "no school's emulator account has this name"
    if DMS.agent_schools and school not in DMS.agent_schools:
        return "this school is not in the rollout yet (instagram_dms.json agent_schools)"
    if dms_refused(school):
        return "no DMs on French schools (schools.language)"
    paused = paused_until(school)
    if paused is not None:
        return f"this account rests until {paused} after an Instagram challenge"
    return ""


def _run(notification: Notification, moment: datetime, extra: dict[str, str]) -> dict[str, Any]:
    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    os.chmod(workdir, 0o700)
    environment = claude_environment()
    environment.update(
        {
            "PATH": f"{HERE}{os.pathsep}{environment.get('PATH', '')}",
            "CLAUDE_CONFIG_DIR": os.path.expanduser(SESSIONS.claude_config_dir),
            "WAT2DO_SITTING_SCHOOL": notification.school,
            "WAT2DO_SITTING_DIR": workdir,
            # A move outlasting Claude Code's two-minute default went to the background.
            "BASH_DEFAULT_TIMEOUT_MS": str(SESSIONS.move_timeout_minutes * 60_000),
            RUN: "1",
            # The `adb` next to `ig`: the agent looks, scrolls, taps and types on the
            # emulator itself (Tony, 2026-12-01).
            "WAT2DO_ADB": adb_path(),
            "WAT2DO_ADB_SERIAL": controlbox.instagram_emulator.serial,
            **extra,
        }
    )
    sweeping = notification.category == SWEEP
    try:
        return run_agent(
            prompt(notification, moment),
            job="notification-sweep" if sweeping else "notification-agent",
            workdir=workdir,
            model=SESSIONS.sweep_model if sweeping else SESSIONS.model,
            max_turns=SESSIONS.sweep_max_turns if sweeping else None,
            max_budget_usd=SESSIONS.sweep_max_budget_usd if sweeping else None,
            tools=("Bash", "Read"),
            allowed_tools=("Bash(ig:*)", "Bash(adb:*)", "Read(./**)"),
            schema=REPORT_SCHEMA,
            timeout=(
                SESSIONS.sweep_timeout_minutes
                if sweeping
                else SESSIONS.notification_timeout_minutes
            )
            * 60,
            env=environment,
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def prompt(notification: Notification, moment: datetime) -> str:
    record = school_service.get_school(notification.school)
    cutoff = sweep_cutoff(notification, moment)
    values = {
        "account": notification.account,
        "school_name": record.name if record else notification.school,
        "school_url": f"https://{notification.school}.wat2do.io",
        "today": moment.strftime("%A, %B %-d, %Y"),
        "category": notification.category,
        "sender": notification.sender,
        "received_at": notification.received_at,
        "now": _clock(moment),
        "cutoff": _clock(cutoff),
        "cutoff_hours": f"{(moment - cutoff).total_seconds() / 3600:.1f}".removesuffix(".0"),
        "contact_email": DMS.contact_email,
        "reply_max_characters": str(DMS.reply_max_characters),
    }
    return render_prompt("instagram_sessions/notification_prompt.md", values)


def sweep_cutoff(notification: Notification, moment: datetime) -> datetime:
    """The absolute time a sweep reads back to (Tony, 2026-12-03: "check like absolutely
    24 hours not relative so nothing gets missed"): the start of the account's last
    finished sweep less ``sweep_overlap_minutes``, so the sweeps meet however late each
    one ran behind the sittings, but never later than ``sweep_lookback_hours`` before
    ``moment`` and never earlier than ``sweep_max_lookback_hours`` (also when the last
    one is older than that); with no finished sweep in ``_SWEEP_HISTORY``, as for a new
    account, ``sweep_lookback_hours`` before ``moment``. A dispatch carrying
    hours as its sender (the pull's one-shot backlog) reads back that far instead."""
    pull = controlbox.notification_pull
    if notification.category == SWEEP and notification.sender.isdigit():
        return moment - timedelta(hours=min(int(notification.sender), 720))
    latest = moment - timedelta(hours=pull.sweep_lookback_hours)
    earliest = moment - timedelta(hours=pull.sweep_max_lookback_hours)
    last = last_sweep_start(notification.school, moment - _SWEEP_HISTORY, moment)
    if last is None:
        return latest
    return max(earliest, min(latest, last - timedelta(minutes=pull.sweep_overlap_minutes)))


def last_sweep_start(school: str, since: datetime, before: datetime) -> datetime | None:
    """When the school's newest finished sweep (report case ``sweep``) that started in
    [``since``, ``before``) started, from the agent's reports. A report kept before runs
    noted their start (2026-12-03) gives its dispatch time, which came before its start,
    so the window only grows."""
    newest: datetime | None = None
    day = since.astimezone(TORONTO).date()
    while day <= before.astimezone(TORONTO).date():
        try:
            lines = (STATE_DIR / f"{day.isoformat()}.jsonl").read_text().splitlines()
        except OSError:
            lines = []
        day += timedelta(days=1)
        for line in lines:
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if (
                not isinstance(entry, dict)
                or entry.get("school") != school
                or entry.get("category") != SWEEP
                or not isinstance(entry.get("report"), dict)
                or entry["report"].get("case") != "sweep"
            ):
                continue
            start = _moment(entry.get("started")) or _moment(entry.get("received_at"))
            if start is not None and since <= start < before and (newest is None or start > newest):
                newest = start
    return newest


def _moment(value: object) -> datetime | None:
    try:
        moment = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def _clock(moment: datetime) -> str:
    """A time as the prompt shows it, such as "Wed Dec 2, 10:30 AM ET"."""
    return moment.astimezone(TORONTO).strftime("%a %b %-d, %-I:%M %p ET")


def _keep(
    notification: Notification, report: dict[str, Any], moment: datetime, started: datetime
) -> None:
    """The full report, reply text included, stays on the Mac only."""
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = STATE_DIR / f"{moment.date().isoformat()}.jsonl"
    entry = {
        "school": notification.school,
        "category": notification.category,
        "sender": notification.sender,
        "received_at": notification.received_at,
        "report": report,
        "started": started.isoformat(),
        "ended": datetime.now(timezone.utc).isoformat(),
    }
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(descriptor, "a") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def pause(school: str, shown: str, *, kind: str | None = None, now: datetime | None = None) -> None:
    """Rest the account after Instagram showed ``shown``: no emulator work touches it.

    Its ``kind`` (from what was shown unless given) says how far the rest goes: an
    ``action_limit`` ("Try Again Later") rests only the app, so the morning's API post
    (Rust ``morning::AccountRests``) still goes up; a ``challenge`` (a checkpoint, a login
    screen) rests every channel."""
    until = (now or datetime.now(timezone.utc)) + timedelta(hours=DMS.challenge_pause_hours)
    paused = _paused()
    paused[school] = {
        "until": until.isoformat(),
        "shown": shown[:120],
        "kind": kind or (ACTION_LIMIT if action_limit(shown) else CHALLENGE),
    }
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    atomic_write(_PAUSED, json.dumps(paused, sort_keys=True).encode())


def paused_until(school: str, *, now: datetime | None = None) -> str | None:
    """When the account's rest ends, or None when it is not resting."""
    entry = _paused().get(school)
    if not isinstance(entry, dict):
        return None
    try:
        until = datetime.fromisoformat(str(entry.get("until")))
    except ValueError:
        return None
    return until.isoformat() if until > (now or datetime.now(timezone.utc)) else None


def resting(*, now: datetime | None = None) -> dict[str, dict[str, str]]:
    """Every account resting now: when its rest ends and what Instagram showed."""
    return {
        school: {"until": until, "shown": str(_paused()[school].get("shown", ""))}
        for school in sorted(_paused())
        if (until := paused_until(school, now=now)) is not None
    }


def _paused() -> dict[str, Any]:
    try:
        paused = json.loads(_PAUSED.read_text())
    except (OSError, ValueError):
        return {}
    return paused if isinstance(paused, dict) else {}


@contextmanager
def waiting_for_emulator() -> Iterator[None]:
    """Say a run (or the notification pull) waits for the emulator, so the worker stops
    its follows between profiles for it (``waiting``)."""
    _WAITING.mkdir(parents=True, exist_ok=True, mode=0o700)
    marker = _WAITING / str(os.getpid())
    marker.touch()
    try:
        yield
    finally:
        marker.unlink(missing_ok=True)


def waiting() -> bool:
    """Whether a notification run waits for the emulator (or has it)."""
    for marker in _WAITING.glob("*") if _WAITING.exists() else ():
        try:
            os.kill(int(marker.name), 0)
        except (ValueError, ProcessLookupError):
            marker.unlink(missing_ok=True)
            continue
        except PermissionError:
            pass
        return True
    return False
