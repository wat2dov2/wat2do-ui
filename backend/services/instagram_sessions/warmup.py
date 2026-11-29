"""The notification warm-up experiment: do school accounts Instagram stopped pushing
get post and digest pushes again once they look used?

Instagram pushes only a few of the bells it could (about 616 pushes a week for about
20.5k bells), and some accounts get none for days (wat2do.berkeley nothing for nine
days to 2026-11-28) though every phone-side cause was ruled out. One guess is that it
ranks push delivery by how much an account is used, and these accounts sit in the
background behind eight or nine others on their Android user. So once a day, at a random
time from ``start_hour`` to ``end_hour`` (``controlbox/notification_warmup.json``), each
test school's account is used for about two minutes on the emulator, holding its lock:
its activity tab, the home feed scrolled at a person's pace, one or two of its followed
clubs' newest posts (each club's profile first), and sometimes one unseen story. It
never likes, follows, comments or sends anything, and never taps a post. The control
schools get nothing; ``compare`` sets both groups' post and digest pushes a day against
their baseline, for the maintenance agent's report.

An account whose account-guard breaker is open, or whose notification handling rests
after a challenge, is left alone. A challenge or "Try again later" stops the run, rests
the account (``notification.pause``) and opens its breaker (``logins.hold_for_person``).
Each account's outcome is one line in ``~/.local/state/wat2do/notification-warmup/<date>.jsonl``.
"""

from __future__ import annotations

import json
import logging
import os
import random
import re
import subprocess
import time
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from core.controlbox import controlbox
from core.database import get_sb
from core.launch_agents import atomic_write
from core.tables import INGESTION_ITEMS
from services import school_service
from services.instagram_accounts import android_user, school_account_username
from services.instagram_emulator import logins
from services.instagram_emulator.device import (
    AccountChallenged,
    EmulatorDevice,
    EmulatorError,
    Node,
    exclusive,
)
from services.instagram_sessions import notification

log = logging.getLogger(__name__)
CONTROL = controlbox.notification_warmup
TORONTO = ZoneInfo("America/Toronto")
STATE_DIR = Path.home() / ".local/state/wat2do/notification-warmup"
_STATE = STATE_DIR / "state.json"
NOTIFICATION_LOG = Path.home() / ".local/state/wat2do/notification-log"
PUSHES = ("post", "subscription_daily_digest")

# The home feed's tab, the feed's own action bar, and its activity button (the heart at
# the top right, labelled only by its view ID).
_HOME_TAB = re.compile(r"^Home$")
_ON_HOME = re.compile(r"^main_feed_action_bar$")
_ACTIVITY = re.compile(r"^notification$")
# A followed account's unseen story in the home feed's tray; never our own.
# The tray lists our own account's story first ("wat2do.brocku's story, 0 of 27, Unseen.").
_UNSEEN_STORY = re.compile(r"^(?!wat2do\.)[\w.]+'s story, \d+ of \d+, Unseen\.?$")
_POST_URL = re.compile(r"^https://www\.instagram\.com/p/[A-Za-z0-9_-]+/$")
_HANDLE = re.compile(r"^[A-Za-z0-9._]{1,30}$")
_HOME_ATTEMPTS = 3


class Challenged(RuntimeError):
    """Instagram showed a challenge, an action limit or its login screen."""


@dataclass(frozen=True)
class Post:
    url: str
    owner: str


def run(
    *, schools: Iterable[str] = (), now: datetime | None = None, rng: random.Random | None = None
) -> list[dict[str, Any]]:
    """Warm the test accounts whose time today has come (or only ``schools``, now);
    returns each account's line."""
    moment = now or datetime.now(timezone.utc)
    local = moment.astimezone(TORONTO)
    only = list(schools)
    if not only and not active(local.date()):
        return []
    chance = rng or random.SystemRandom()
    state = _load_state()
    day = state.setdefault(local.date().isoformat(), {})
    if not only:
        if not day.get("planned"):
            day["planned"] = plan(local.date(), CONTROL.test_schools, chance)
        due = due_schools(day, moment)
    else:
        due = only
    _save_state(state, local.date())
    lines: list[dict[str, Any]] = []
    for school in due:
        line = warm(school, chance)
        lines.append(line)
        day.setdefault("done", {})[school] = line["outcome"]
        _save_state(state, local.date())
        _keep(line, moment)
        if line["outcome"] == "challenge":
            break
    return lines


def active(today: date) -> bool:
    return CONTROL.enabled and CONTROL.start_date <= today <= CONTROL.end_date


def plan(today: date, schools: Iterable[str], rng: random.Random) -> dict[str, str]:
    """A random time for each school from ``start_hour`` up to ``end_hour`` today."""
    start = datetime.combine(today, datetime.min.time(), TORONTO) + timedelta(
        hours=CONTROL.start_hour
    )
    window = (CONTROL.end_hour - CONTROL.start_hour) * 3600
    return {
        school: (start + timedelta(seconds=rng.uniform(0, window))).isoformat()
        for school in schools
    }


def due_schools(day: dict[str, Any], moment: datetime) -> list[str]:
    """Schools whose planned time has passed and that were not warmed yet today, the
    earliest first."""
    done = day.get("done") or {}
    planned = {
        school: datetime.fromisoformat(at)
        for school, at in (day.get("planned") or {}).items()
        if school not in done
    }
    return sorted((s for s, at in planned.items() if at <= moment), key=planned.__getitem__)


def warm(school: str, rng: random.Random) -> dict[str, Any]:
    """One account's warm-up, in one hold of the emulator."""
    account = school_account_username(school)
    started = time.monotonic()
    line: dict[str, Any] = {"school": school}
    if school not in controlbox.instagram_emulator.android_user_by_school:
        return {**line, "outcome": "skipped", "why": "not on the emulator"}
    blocked = logins.login_blocked(account)
    if blocked:
        return {**line, "outcome": "skipped", "why": blocked}
    try:
        posts = newest_posts(school, rng)
    except Exception as exc:  # noqa: BLE001 - the feed and activity still warm it
        log.warning("Could not read the newest posts for %s (%s)", school, type(exc).__name__)
        posts = []
    steps: list[str] = []
    try:
        _session(school, account, posts, steps, rng)
    except Challenged as exc:
        return {
            **line,
            "outcome": "challenge",
            "shown": str(exc)[:120],
            "steps": steps,
            "seconds": round(time.monotonic() - started),
        }
    except (EmulatorError, subprocess.SubprocessError) as exc:
        log.warning("The warm-up of %s failed (%s)", account, exc)
        return {
            **line,
            "outcome": "failed",
            "why": f"{type(exc).__name__}: {str(exc)[:160]}",
            "steps": steps,
            "seconds": round(time.monotonic() - started),
        }
    return {
        **line,
        "outcome": "warmed",
        "steps": steps,
        "seconds": round(time.monotonic() - started),
    }


def _session(
    school: str, account: str, posts: list[Post], steps: list[str], rng: random.Random
) -> None:
    with notification.waiting_for_emulator(), exclusive():
        device = EmulatorDevice(rng=rng)
        device.wake()
        user = android_user(school)
        device.use_android_user(user)
        try:
            device.use_account(user, account)
        except AccountChallenged as exc:
            _stop(school, account, "a checkpoint")
            raise Challenged("a checkpoint") from exc
        steps.append("switched")
        _check(device, school, account)
        _home(device, user)
        steps.append("home")
        if _activity(device, rng):
            steps.append("activity")
            _check(device, school, account)
            _home(device, user)
        seconds = _scroll_feed(device, user, rng)
        steps.append(f"feed {seconds}s")
        _check(device, school, account)
        if rng.random() < CONTROL.story_chance:
            _home(device, user)
            if _story(device, rng):
                steps.append("story")
            _check(device, school, account)
        for post in posts:
            _open_post(device, user, post, rng)
            steps.append("post")
            _check(device, school, account)
        # Leave the app where a person would: on the home feed.
        _home(device, user)


def _check(device: EmulatorDevice, school: str, account: str) -> None:
    """Stop at a challenge, an action limit or the login screen."""
    shown = None
    try:
        shown = device.challenge()
    except EmulatorError:
        # An autoplaying video can keep the screen from going idle; the checkpoint
        # activity is still seen without reading the screen.
        pass
    if shown is None and device.on_challenge(android_user(school)):
        shown = "a checkpoint"
    if shown is not None:
        _stop(school, account, shown)
        raise Challenged(shown)


def _stop(school: str, account: str, shown: str) -> None:
    notification.pause(school, shown)
    logins.hold_for_person(account, f"Instagram challenge during the notification warm-up: {shown}")


def _home(device: EmulatorDevice, user: int) -> None:
    """Back to the home feed: its tab when the tab bar shows, else Back, which leaves
    a post, a profile or a story for it."""
    for _ in range(_HOME_ATTEMPTS):
        try:
            nodes = device.screen()
        except EmulatorError:
            nodes = []
        if device.find(_ON_HOME, nodes) is not None:
            return
        home = device.find(_HOME_TAB, nodes)
        if home is not None:
            device.tap(home)
            device.pause()
            return
        device.back()
    # The app's own start lands on the home feed.
    device.open_instagram(user)
    device.pause()


def _activity(device: EmulatorDevice, rng: random.Random) -> bool:
    """Open the activity tab from the home feed and read it for a few seconds."""
    try:
        device.tap_when(_ACTIVITY)
    except EmulatorError:
        return False
    time.sleep(rng.uniform(CONTROL.activity_dwell_min_seconds, CONTROL.activity_dwell_max_seconds))
    if rng.random() < 0.5:
        device.scroll_down()
        time.sleep(rng.uniform(1.5, 4))
    device.back()
    return True


def _scroll_feed(device: EmulatorDevice, user: int, rng: random.Random) -> int:
    """Swipe through the home feed for a random while, resting on posts like a reader.
    Only swipes: a tap on the feed could like a post. Returns the seconds spent."""
    target = rng.uniform(CONTROL.feed_min_seconds, CONTROL.feed_max_seconds)
    started = time.monotonic()
    while time.monotonic() - started < target:
        if rng.random() < CONTROL.scroll_up_chance:
            device.scroll_up()
        else:
            device.scroll_down()
        time.sleep(rng.uniform(CONTROL.feed_dwell_min_seconds, CONTROL.feed_dwell_max_seconds))
        if device.on_challenge(user):
            break
    return round(time.monotonic() - started)


def _story(device: EmulatorDevice, rng: random.Random) -> bool:
    """Watch one unseen story from the home feed's tray, then leave it."""
    # Back to the top of the feed, where the tray is.
    for _ in range(3):
        device.scroll_up()
    try:
        nodes = device.screen()
    except EmulatorError:
        return False
    stories = [node for node in nodes if _UNSEEN_STORY.match(node.description)]
    if not stories:
        return False
    story: Node = rng.choice(stories[:4])
    device.tap(story)
    time.sleep(rng.uniform(CONTROL.story_dwell_min_seconds, CONTROL.story_dwell_max_seconds))
    device.back()
    return True


def _open_post(device: EmulatorDevice, user: int, post: Post, rng: random.Random) -> None:
    """The club's profile for a moment, then its post, read for a few seconds."""
    device.open_instagram(user, f"instagram://user?username={post.owner}")
    time.sleep(rng.uniform(CONTROL.profile_dwell_min_seconds, CONTROL.profile_dwell_max_seconds))
    device.open_instagram(user, post.url)
    time.sleep(rng.uniform(CONTROL.post_dwell_min_seconds, CONTROL.post_dwell_max_seconds))
    if rng.random() < 0.5:
        device.scroll_down()
        time.sleep(rng.uniform(1.5, 4))
    device.back()
    device.back()


def newest_posts(school: str, rng: random.Random) -> list[Post]:
    """One or two of the newest posts the school's clubs posted lately, from different
    clubs (``ingestion_items`` holds the posts its pushes and the post sweep found)."""
    count = rng.randint(CONTROL.posts_min, CONTROL.posts_max)
    if not count:
        return []
    school_id = school_service.get_school_id(school)
    if school_id is None:
        return []
    since = datetime.now(timezone.utc) - timedelta(days=CONTROL.post_max_age_days)
    rows = (
        get_sb()
        .table(INGESTION_ITEMS)
        .select("source_url,post")
        .eq("school_id", school_id)
        .eq("source", "instagram")
        .gte("created_at", since.isoformat())
        .order("created_at", desc=True)
        .limit(30)
        .execute()
        .data
        or []
    )
    found: dict[str, Post] = {}
    for row in rows:
        post = row.get("post") if isinstance(row.get("post"), dict) else {}
        owner = str(post.get("ownerUsername") or "")
        url = str(row.get("source_url") or "")
        if _POST_URL.match(url) and _HANDLE.match(owner) and owner not in found:
            found[owner] = Post(url, owner)
    chosen = list(found.values())[:8]
    rng.shuffle(chosen)
    return chosen[:count]


# --- the comparison ----------------------------------------------------------------


def compare(now: datetime | None = None, directory: Path = NOTIFICATION_LOG) -> dict[str, Any]:
    """Post and digest pushes a day per account, before the experiment (``baseline_days``
    up to ``start_date``) and during it (``start_date`` to now, at most ``end_date``)."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    start = datetime.combine(CONTROL.start_date, datetime.min.time(), TORONTO)
    baseline_start = start - timedelta(days=CONTROL.baseline_days)
    end = min(
        moment, datetime.combine(CONTROL.end_date + timedelta(days=1), datetime.min.time(), TORONTO)
    )
    during_days = max((end - start).total_seconds() / 86400, 1 / 24)
    schools = [*CONTROL.test_schools, *CONTROL.control_schools]
    accounts = {school_account_username(school): school for school in schools}
    before: Counter[str] = Counter()
    during: Counter[str] = Counter()
    for row in _pushes(directory):
        school = accounts.get(str(row.get("account")))
        if school is None:
            continue
        try:
            at = datetime.fromisoformat(str(row["posted_at"]))
        except (KeyError, ValueError):
            continue
        if baseline_start <= at < start:
            before[school] += 1
        elif start <= at < end:
            during[school] += 1
    per_school = {
        school: {
            "before": round(before[school] / CONTROL.baseline_days, 2),
            "during": round(during[school] / during_days, 2),
        }
        for school in schools
    }

    def group(members: list[str]) -> dict[str, float]:
        if not members:
            return {"before": 0.0, "during": 0.0}
        return {
            key: round(sum(per_school[s][key] for s in members) / len(members), 2)
            for key in ("before", "during")
        }

    return {
        "during_days": round(during_days, 2),
        "test": group(CONTROL.test_schools),
        "control": group(CONTROL.control_schools),
        "schools": per_school,
    }


def comparison_line(result: dict[str, Any]) -> str:
    def part(name: str, members: list[str]) -> str:
        each = ", ".join(
            f"{s} {result['schools'][s]['before']}->{result['schools'][s]['during']}"
            for s in members
        )
        g = result[name]
        return f"{name} {g['before']}->{g['during']} ({each})"

    return (
        f"Warm-up experiment, post+digest pushes/day per account, {CONTROL.baseline_days}-day "
        f"baseline -> {result['during_days']} days since {CONTROL.start_date}: "
        f"{part('test', CONTROL.test_schools)}; {part('control', CONTROL.control_schools)}"
    )


def _pushes(directory: Path) -> Iterable[dict[str, Any]]:
    """Every post and digest line in the recorder's file and its rotations."""
    for path in sorted(directory.glob("notifications.jsonl*"), reverse=True):
        try:
            handle = path.open(encoding="utf-8", errors="replace")
        except OSError:
            continue
        with handle:
            for raw in handle:
                if '"post"' not in raw and "subscription_daily_digest" not in raw:
                    continue
                try:
                    row = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(row, dict) and row.get("category") in PUSHES:
                    yield row


# --- state ---------------------------------------------------------------------------


def _load_state() -> dict[str, Any]:
    try:
        state = json.loads(_STATE.read_text())
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def _save_state(state: dict[str, Any], today: date) -> None:
    """Saved keeping the last week of days."""
    horizon = (today - timedelta(days=7)).isoformat()
    kept = {day: entry for day, entry in state.items() if day >= horizon}
    state.clear()
    state.update(kept)
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    atomic_write(_STATE, json.dumps(state, sort_keys=True).encode())


def _keep(line: dict[str, Any], moment: datetime) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = STATE_DIR / f"{moment.astimezone(TORONTO).date().isoformat()}.jsonl"
    entry = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), **line}
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    with os.fdopen(descriptor, "a") as handle:
        handle.write(json.dumps(entry) + "\n")
