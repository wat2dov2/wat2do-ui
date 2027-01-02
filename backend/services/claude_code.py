"""Run Claude Code headless as a scoped local agent and read its structured answer.

Every agent the Mac runs goes through ``run_agent``: a prompt on stdin, only the
named tools, no MCP servers or saved session, and a JSON schema the answer must
match. The agent's folder under ``~/.claude/projects`` is removed after each run.

Every run appends one line of numbers (job, model, login, cost, tokens, turns, duration,
outcome; never the prompt or answer) to ``~/.local/state/wat2do/claude-runs/<local
date>.jsonl`` through ``record_run``, the log the Rust runs (``rust/src/claude.rs``)
share and ``maintain_wat2do.py claude-usage`` adds up.

A run its login turns away for the usage limit (or because it is logged out) runs once
more on the other login in ``CLAUDE_LOGINS``, and ``CLAUDE_LOGINS_FILE`` remembers the
turned-away login until its reset, so later runs go straight to the healthy one. The
Rust runs read and write the same file.
"""

from __future__ import annotations

import functools
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta, timezone
from datetime import time as day_time
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from core.constants.claude import (
    CLAUDE_LOGGED_OUT_ANSWERS,
    CLAUDE_LOGIN_HOLD_SECONDS,
    CLAUDE_LOGINS,
    CLAUDE_LOGINS_FILE,
    CLAUDE_RUNS_DIRECTORY,
    CLAUDE_RUNS_KEEP_DAYS,
)

log = logging.getLogger(__name__)

RUNS_DIR = Path.home() / CLAUDE_RUNS_DIRECTORY
LOGINS_FILE = Path.home() / CLAUDE_LOGINS_FILE


class ClaudeCodeError(RuntimeError):
    """Claude Code did not run, or finished without a structured answer.

    ``detail`` holds what Claude Code itself said (its last words and the end of its
    stderr). It is kept out of the message, since it may quote what the agent read;
    a caller keeps it only where such words may be stored.
    """

    def __init__(self, message: str, detail: str = "") -> None:
        super().__init__(message)
        self.detail = detail


class ClaudeLimited(ClaudeCodeError):
    """Claude turned the run away (HTTP 429) because the account's usage limit is reached.

    Every run fails this way until the limit resets, whatever it was given, so callers
    keep the work for a later try instead of reading the failure as an answer.
    ``resets_at`` is when the limit lifts, if Claude Code said.
    """

    def __init__(self, message: str, detail: str = "", resets_at: datetime | None = None) -> None:
        super().__init__(message, detail)
        self.resets_at = resets_at


class ClaudeLoggedOut(ClaudeCodeError):
    """The login has no credentials, or they expired (``CLAUDE_LOGGED_OUT_ANSWERS``); a
    person must /login."""


def run_agent(
    prompt: str,
    *,
    job: str,
    workdir: str,
    model: str,
    tools: Sequence[str],
    allowed_tools: Sequence[str],
    schema: dict[str, Any],
    timeout: float,
    env: dict[str, str] | None = None,
    max_turns: int | None = None,
    max_budget_usd: float | None = None,
    system_prompt: str | None = None,
    effort: str | None = None,
) -> dict[str, Any]:
    """Run one agent in ``workdir`` and return its answer, which matches ``schema``.

    ``job`` names the agent in the run log, such as "follow-scorer". ``tools`` are the
    only tools Claude Code loads and ``allowed_tools`` the permission rules it may use
    them under. ``system_prompt`` replaces Claude Code's own system prompt, for a run
    that needs none of its tools; kept the same from run to run, it is read from the
    cache instead of paid in full each time. ``effort`` is Claude Code's ``--effort`` (low to
    max); None leaves the model's default. ``env`` defaults to ``claude_environment()``, so an agent sees no
    application secret unless its caller passes one deliberately. Its
    ``CLAUDE_CONFIG_DIR`` is the preferred login; a limited or logged-out login hands
    the run to the other one (``login_order``).
    """
    executable = shutil.which("claude")
    if executable is None:
        raise ClaudeCodeError("Claude Code is not installed")
    environment = claude_environment() if env is None else env
    run_on = functools.partial(
        _run_once,
        prompt,
        executable=executable,
        job=job,
        workdir=workdir,
        model=model,
        tools=tools,
        allowed_tools=allowed_tools,
        schema=schema,
        timeout=timeout,
        max_turns=max_turns,
        max_budget_usd=max_budget_usd,
        system_prompt=system_prompt,
        effort=effort,
    )
    preferred = login_of(environment)
    if preferred is None:
        return run_on(default_login(environment))
    turned_away: list[ClaudeCodeError] = []
    for login in login_order(preferred, read_holds(LOGINS_FILE, _now()), _now()):
        try:
            answer = run_on(on_login(environment, login))
        except (ClaudeLimited, ClaudeLoggedOut) as error:
            hold_login(LOGINS_FILE, login, error, _now())
            turned_away.append(error)
            continue
        release_login(LOGINS_FILE, login)
        return answer
    raise soonest_limit(turned_away)


def _run_once(
    prompt: str,
    environment: dict[str, str],
    *,
    executable: str,
    job: str,
    workdir: str,
    model: str,
    tools: Sequence[str],
    allowed_tools: Sequence[str],
    schema: dict[str, Any],
    timeout: float,
    max_turns: int | None,
    max_budget_usd: float | None,
    system_prompt: str | None,
    effort: str | None,
) -> dict[str, Any]:
    """One run on the login ``environment`` names, recorded in the run log."""
    started = time.monotonic()
    printed: dict[str, Any] = {}
    try:
        try:
            result = subprocess.run(
                [
                    executable,
                    "-p",
                    "--model",
                    model,
                    *(("--effort", effort) if effort else ()),
                    *(("--system-prompt", system_prompt) if system_prompt is not None else ()),
                    "--tools",
                    ",".join(tools),
                    "--allowedTools",
                    *allowed_tools,
                    "--permission-mode",
                    "dontAsk",
                    # Without what the login's owner keeps for their own sessions: CLAUDE.md, skills, hooks.
                    "--safe-mode",
                    *(() if job in KEPT_JOBS else ("--no-session-persistence",)),
                    "--output-format",
                    "json",
                    "--json-schema",
                    json.dumps(schema),
                    *(("--max-turns", str(max_turns)) if max_turns else ()),
                    *(("--max-budget-usd", str(max_budget_usd)) if max_budget_usd else ()),
                ],
                input=prompt,
                cwd=workdir,
                env=environment,
                capture_output=True,
                text=True,
                timeout=timeout,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ClaudeCodeError(f"failed ({type(exc).__name__})") from None
        finally:
            if job in KEPT_JOBS:
                keep_run(job, workdir, environment)
            remove_run_folder(workdir)
        printed = printed_result(result.stdout)
        answer = _answer(printed, result)
    except ClaudeCodeError as error:
        record_run(
            job,
            model,
            environment,
            printed,
            ok=False,
            limited=isinstance(error, ClaudeLimited),
            started=started,
        )
        raise
    record_run(job, model, environment, printed, ok=True, started=started)
    return answer


def printed_result(stdout: str) -> dict[str, Any]:
    """What Claude Code printed with ``--output-format json``, even for a failed run;
    empty when it printed nothing readable."""
    try:
        printed = json.loads(stdout)
    except ValueError:
        return {}
    return printed if isinstance(printed, dict) else {}


def logged_out(printed: Mapping[str, Any]) -> bool:
    """Whether the login turned the run away until a person signs it in again."""
    answer = str(printed.get("result") or "")
    return bool(printed.get("is_error")) and answer.startswith(CLAUDE_LOGGED_OUT_ANSWERS)


def _answer(printed: dict[str, Any], result: subprocess.CompletedProcess[str]) -> dict[str, Any]:
    if printed.get("api_error_status") == 429:
        message = str(printed.get("result") or "")
        raise ClaudeLimited(
            f"hit Claude's usage limit ({message})", resets_at=reset_time(message, _now())
        )
    if logged_out(printed):
        raise ClaudeLoggedOut("is not logged in")
    detail = f"{printed.get('subtype') or ''} {printed.get('result') or ''} {result.stderr[-1000:]}"
    if result.returncode:
        raise ClaudeCodeError(f"failed (exit {result.returncode})", detail.strip())
    answer = printed.get("structured_output")
    if not isinstance(answer, dict):
        raise ClaudeCodeError("gave no answer", detail.strip())
    return answer


def run_line(
    job: str,
    model: str,
    env: Mapping[str, str],
    printed: Mapping[str, Any],
    *,
    ok: bool,
    limited: bool,
    elapsed_ms: int,
    now: datetime,
) -> dict[str, Any]:
    """The run log's line for one run: only numbers and names, never what the agent read
    or said. Claude Code's own duration when it printed one, otherwise the wall time."""
    usage = printed.get("usage")
    usage = usage if isinstance(usage, dict) else {}
    config_dir = env.get("CLAUDE_CONFIG_DIR")
    home = str(Path.home())
    if config_dir is None:
        config_dir = "default"
    elif config_dir.startswith(home):
        config_dir = "~" + config_dir[len(home) :]
    line: dict[str, Any] = {
        "at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "job": job,
        "model": model,
        "config_dir": config_dir,
        "cost_usd": printed.get("total_cost_usd"),
        "input_tokens": usage.get("input_tokens"),
        "output_tokens": usage.get("output_tokens"),
        "cache_creation_input_tokens": usage.get("cache_creation_input_tokens"),
        "cache_read_input_tokens": usage.get("cache_read_input_tokens"),
        "num_turns": printed.get("num_turns"),
        "duration_ms": printed.get("duration_ms") or elapsed_ms,
        "ok": ok,
    }
    if limited:
        line["limited"] = True
    denied = denied_shapes(printed)
    if denied:
        line["denied"] = denied
    return line


def denied_shapes(printed: Mapping[str, Any]) -> list[str]:
    """The tool calls ``dontAsk`` refused, each as its tool and, for Bash, the command's
    first word ("Bash python3", "Read"): enough to see which shape an agent tripped on,
    never the rest of a command, which can hold the text it was typing."""
    denials = printed.get("permission_denials")
    shapes = []
    for denial in denials if isinstance(denials, list) else ():
        if not isinstance(denial, dict):
            continue
        tool = str(denial.get("tool_name") or "?")
        tool_input = denial.get("tool_input")
        command = tool_input.get("command") if isinstance(tool_input, dict) else None
        words = command.split(maxsplit=1) if isinstance(command, str) else []
        shapes.append(f"{tool} {words[0][:40]}" if words else tool)
    return shapes


def record_run(
    job: str,
    model: str,
    env: Mapping[str, str],
    printed: Mapping[str, Any],
    *,
    ok: bool,
    started: float,
    limited: bool = False,
) -> None:
    """Append one run's line to today's file in ``RUNS_DIR``; never fails the run."""
    try:
        line = run_line(
            job,
            model,
            env,
            printed,
            ok=ok,
            limited=limited,
            elapsed_ms=round((time.monotonic() - started) * 1000),
            now=datetime.now(timezone.utc),
        )
        append_run(RUNS_DIR, date.today(), line)
    except Exception as exc:  # noqa: BLE001 - the log must never break a run
        log.warning("Could not write the Claude run log (%s)", type(exc).__name__)


def append_run(directory: Path, today: date, line: Mapping[str, Any]) -> None:
    """Append ``line`` to ``<directory>/<today>.jsonl``; the first line of a day also
    deletes the day files older than ``CLAUDE_RUNS_KEEP_DAYS``."""
    path = directory / f"{today.isoformat()}.jsonl"
    new_day = not path.exists()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open("a") as file:
        file.write(json.dumps(line) + "\n")
    if new_day:
        oldest = today - timedelta(days=CLAUDE_RUNS_KEEP_DAYS)
        for old in directory.glob("*.jsonl"):
            try:
                day = date.fromisoformat(old.stem)
            except ValueError:
                continue
            if day < oldest:
                old.unlink(missing_ok=True)


def claude_environment() -> dict[str, str]:
    """Only what Claude Code itself needs; no application secrets. An agent started
    inside a Claude sitting keeps the sitting's login (``CLAUDE_CONFIG_DIR``)."""
    inherited = ("PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "CLAUDE_CONFIG_DIR")
    return {name: os.environ[name] for name in inherited if name in os.environ}


# Emulator agents whose whole run is kept on this Mac (Tony, 2026-12-02: "you need full
# visibility into what they see"): the Claude transcript (every command and its output)
# and the run folder (every screenshot), under KEPT_RUNS/<date>/<job>-<time>, for
# KEPT_DAYS days. Local only; transcripts hold DM text, so they never leave the Mac.
KEPT_JOBS = frozenset({"sitting", "notification-sweep", "notification-agent"})
KEPT_RUNS = Path.home() / ".local/state/wat2do/agent-runs"
KEPT_DAYS = 3


def keep_run(job: str, workdir: str, env: Mapping[str, str]) -> None:
    """Copy the run's folder and its Claude transcript to KEPT_RUNS; never raises."""
    try:
        stamp = datetime.now().strftime("%H%M%S")
        day = KEPT_RUNS / datetime.now().date().isoformat()
        target = day / f"{job}-{stamp}-{Path(workdir).name}"
        shutil.copytree(workdir, target, dirs_exist_ok=True)
        config = Path(env.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
        name = re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(workdir))
        for transcript in (config / "projects" / name).glob("*.jsonl"):
            shutil.copy2(transcript, target / f"transcript-{transcript.name}")
        shutil.rmtree(config / "projects" / name, ignore_errors=True)
        cutoff = time.time() - KEPT_DAYS * 86400
        for old in KEPT_RUNS.glob("*"):
            if old.is_dir() and old.stat().st_mtime < cutoff:
                shutil.rmtree(old, ignore_errors=True)
    except OSError:
        log.warning("Could not keep the %s run's transcript", job, exc_info=True)


def default_login(env: dict[str, str]) -> dict[str, str]:
    """The environment with ``CLAUDE_CONFIG_DIR`` dropped when it names ~/.claude.

    Claude Code keeps the default login's credentials under a name only an UNSET config
    dir finds; naming ~/.claude explicitly answers "Not logged in" (2026-12-02). So a
    control box pointing a job at ~/.claude means "the default login"."""
    configured = env.get("CLAUDE_CONFIG_DIR")
    if configured and os.path.realpath(os.path.expanduser(configured)) == os.path.realpath(
        Path.home() / ".claude"
    ):
        return {key: value for key, value in env.items() if key != "CLAUDE_CONFIG_DIR"}
    return env


def claude_projects() -> Path:
    return Path.home() / ".claude/projects"


def remove_run_folder(workdir: str) -> None:
    """Delete the folder Claude Code keeps for a run, named after its working directory."""
    name = re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(workdir))
    shutil.rmtree(claude_projects() / name, ignore_errors=True)


def remove_leftovers(prefix: str) -> None:
    """Delete working and Claude Code folders that interrupted runs never cleaned up."""
    leftovers = [
        *Path(tempfile.gettempdir()).glob(f"{prefix}*"),
        *claude_projects().glob(f"*{re.sub(r'[^A-Za-z0-9]', '-', prefix)}*"),
    ]
    for folder in leftovers:
        shutil.rmtree(folder, ignore_errors=True)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def login_of(env: Mapping[str, str]) -> str | None:
    """Which of ``CLAUDE_LOGINS`` the environment runs on (an unset ``CLAUDE_CONFIG_DIR``
    is the default login, the first); None for any other folder, which never fails over."""
    configured = env.get("CLAUDE_CONFIG_DIR") or CLAUDE_LOGINS[0]
    named = os.path.realpath(os.path.expanduser(configured))
    for login in CLAUDE_LOGINS:
        if named == os.path.realpath(os.path.expanduser(login)):
            return login
    return None


def on_login(env: dict[str, str], login: str) -> dict[str, str]:
    """``env`` running on ``login``: the default login with no ``CLAUDE_CONFIG_DIR``."""
    return default_login({**env, "CLAUDE_CONFIG_DIR": os.path.expanduser(login)})


def login_order(preferred: str, holds: Mapping[str, datetime], now: datetime) -> list[str]:
    """The logins to try in turn: the preferred one, then the other, leaving out any held
    until after ``now``. When every login is held, only the one whose hold ends first,
    so the run fails with the limit that lifts soonest."""
    order = [preferred, *(login for login in CLAUDE_LOGINS if login != preferred)]
    free = [login for login in order if holds.get(login, now) <= now]
    return free or [min(order, key=lambda login: holds[login])]


def soonest_limit(errors: Sequence[ClaudeCodeError]) -> ClaudeCodeError:
    """The error to raise when every login turned the run away: a usage limit over a
    logged-out login, and of the limits the one that lifts first (an unknown reset last)."""
    limits = [error for error in errors if isinstance(error, ClaudeLimited)]
    if not limits:
        return errors[-1]
    far = datetime.max.replace(tzinfo=timezone.utc)
    return min(limits, key=lambda error: error.resets_at or far)


def read_holds(path: Path, now: datetime) -> dict[str, datetime]:
    """Each login held in ``path`` and until when, leaving out holds already over; an
    unreadable file holds nothing."""
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    holds = {}
    for login, hold in saved.items() if isinstance(saved, dict) else ():
        try:
            until = datetime.fromisoformat(str(hold["until"]).replace("Z", "+00:00"))
        except (KeyError, TypeError, ValueError):
            continue
        if until > now:
            holds[login] = until
    return holds


def hold_login(path: Path, login: str, error: ClaudeCodeError, now: datetime) -> None:
    """Pass ``login`` over until its limit resets (``CLAUDE_LOGIN_HOLD_SECONDS`` when
    the reset is unknown or the login is logged out); never fails the run."""
    resets_at = error.resets_at if isinstance(error, ClaudeLimited) else None
    until = resets_at or now + timedelta(seconds=CLAUDE_LOGIN_HOLD_SECONDS)
    why = "limited" if isinstance(error, ClaudeLimited) else "logged out"
    _write_holds(path, login, {"until": until.strftime("%Y-%m-%dT%H:%M:%SZ"), "why": why})


def release_login(path: Path, login: str) -> None:
    """Forget a hold on ``login`` once a run on it succeeded."""
    if path.exists():
        _write_holds(path, login, None)


def _write_holds(path: Path, login: str, hold: dict[str, str] | None) -> None:
    """Set or drop one login's hold, replacing the file in one rename so a reader never
    sees half of it."""
    try:
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            saved = {}
        saved = saved if isinstance(saved, dict) else {}
        if hold is None:
            if login not in saved:
                return
            saved.pop(login)
        else:
            saved[login] = hold
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        temporary.write_text(json.dumps(saved, sort_keys=True) + "\n", encoding="utf-8")
        temporary.replace(path)
    except OSError as exc:
        log.warning("Could not write the Claude logins file (%s)", type(exc).__name__)


# "resets 5:10am (America/Toronto)" when the reset is within a day, otherwise
# "resets Nov 8, 5am (America/Toronto)", with the year when it is another year's.
RESETS = re.compile(
    r"resets (?:(?P<month>[A-Z][a-z]{2}) (?P<day>\d{1,2}), (?:(?P<year>\d{4}), )?)?"
    r"(?P<hour>\d{1,2})(?::(?P<minute>\d{2}))?(?P<half>[ap]m) \((?P<zone>[^)]+)\)"
)
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def reset_time(message: str, now: datetime) -> datetime | None:
    """When the limit in Claude Code's message lifts: the end of the minute it names,
    since the message leaves out seconds (``reset_time`` in ``rust/src/claude.rs``)."""
    found = RESETS.search(message)
    if found is None:
        return None
    try:
        zone = ZoneInfo(found["zone"])
    except (ZoneInfoNotFoundError, ValueError):
        return None
    hour = int(found["hour"])
    if not 1 <= hour <= 12:
        return None
    hour = hour % 12 + (12 if found["half"] == "pm" else 0)
    at = day_time(hour, int(found["minute"] or 0))
    local_now = now.astimezone(zone)
    if found["month"]:
        if found["month"] not in MONTHS:
            return None
        year = int(found["year"]) if found["year"] else local_now.year
        try:
            day = date(year, MONTHS.index(found["month"]) + 1, int(found["day"]))
        except ValueError:
            return None
    else:
        # Today's, or tomorrow's once today's is over an hour gone (one that just
        # passed is today's: the message rounds down to the minute).
        day = local_now.date()
        an_hour_ago = (local_now - timedelta(hours=1)).replace(tzinfo=None)
        if datetime.combine(day, at) < an_hour_ago:
            day += timedelta(days=1)
    reset = datetime.combine(day, at, tzinfo=zone)
    return reset.astimezone(timezone.utc) + timedelta(minutes=1)
