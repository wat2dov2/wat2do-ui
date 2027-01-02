"""A sitting: one school account's whole Instagram turn, done by a Claude session.

From the control box's start time a school account with anything to do gets one sitting a
day, schools with a carousel to post first, the biggest wat2do audience first (Tony
2026-11-29: TMU, UTSC and UTSG before the rest), and the sitting posts it in the Instagram
app (Tony, 2027-01-01: "I prefer we use the emulator"). Only a draft with at least
``minimum_event_slides`` events still far enough away is posted, and never while a curation
run still writes (``_ready_drafts``). A posted carousel still waiting for its song brings
its school's sitting forward, soonest posted first, after the drafts still to post. With
``post_through_api`` on, the morning post (``wat2do-instagram publish-all``, Tony
2026-12-04: "post all drafts at 9:35") puts every ready draft up through Instagram's API at
once instead, the sittings start after it, and the posted carousels come first. A school
with no draft to post and nothing to finish gets no sitting (``_has_work``):
through 12-23 about 35 sittings a day switched the emulator to an account and started
Claude only to read that there was nothing to do. Claude Code
takes the emulator on that account and does everything in one go
(``instagram_sessions/sitting_prompt.md`` in the local prompts folder): it posts the day's
carousel if it is still a draft, likes and reposts it, sets its song, place and club tags, comments a GIF, shares
each event's original post to the story, posts a thank-you story when the account just
reached a follower or like milestone, then sends the claim-link follow-ups that are
due. Direct messages are otherwise not part of it: the notification agent
(``notification.py``) answers each as it arrives.

Claude drives the emulator itself (Tony, 2026-12-02: every emulator agent "raw,
unrestricted"): raw ``adb`` (the ``adb`` next to ``ig``, always on the emulator the worker
holds for the whole sitting) for taps, swipes and paced typing, and ``ig shot`` screenshots
it reads. The ``ig`` command (``moves.py``) keeps only what the emulator cannot do: today's
plan from the database (``ig status``), the draft's slides drawn and put in the gallery
(``ig prepare``, ``hand_post.py``), its caption typed through a unicode keyboard
(``ig caption``: emoji and accents), the Featured sticker put into the gallery
(``ig sticker``), and the records the rest of Wat2Do reads (``ig record``: the post, the
song, the GIF search, the story shares). The older do-it-all moves (``ig finish``,
``ig stories``, and ``ig post`` through Instagram's API while ``post_through_api`` is on)
stay as a fallback. It runs on the
second Claude login so a sitting never spends the login ingestion runs on. Each ``ig``
move logs its own start and end. A sitting that ends without recording a song for its
posted carousel still counts a try (``_count_unrecorded_song``), so a carousel is never
retried forever.

While several posted carousels wait for their songs (the API's morning post, or a person,
puts many up within minutes), each of their sittings is only a first pass (Tony, 2026-12-07, of
the post to song and story delay: "compress all those failed moves way down and the
delay"): the edit (place, club tags, song), leaving the story shares, the like, the GIF and
the repost for the school's later sitting of the day (``first_pass_due``). A first pass
that shared the story too took 10 to 28 minutes, so on 2026-12-25 the eighth carousel waited
145 minutes for its song. The later sittings come after every waiting carousel's first
pass, in the order of those passes, before the schools with nothing left to finish, and
``ig status`` gives them the story (``story_due``) and the other three steps
(``engage_due``) for the carousel the first pass left.

An account resting after an Instagram challenge or action limit (``notification.pause``,
which ``ig shot`` and ``ig back`` set the moment one shows) gets no sitting until the rest
is over. Its carousel's song keeps one try for then (``music.keep_for_after_rest``), while
the carousel is younger than ``music_max_age_hours``; the limit itself is no try.
"""

from __future__ import annotations

import fcntl
import json
import logging
import os
import shutil
import subprocess
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from core.constants import (
    INSTAGRAM_BATCH_PUBLISHED,
    INSTAGRAM_MUSIC_FAILED,
    INSTAGRAM_MUSIC_PENDING,
)
from core.controlbox import controlbox
from core.database import get_sb
from core.pagination import apply_stable_order, fetch_all_pages
from core.prompts import render_prompt
from core.tables import (
    EVENT_DATES,
    INSTAGRAM_ACCOUNT_SNAPSHOTS,
    INSTAGRAM_PUBLISH_BATCHES,
    INSTAGRAM_PUBLISH_ITEMS,
    INSTAGRAM_PUBLISHING_ACCOUNTS,
)
from services import school_service
from services.claude_code import ClaudeCodeError, ClaudeLimited, claude_environment, run_agent
from services.instagram_accounts import school_account_username
from services.instagram_emulator.device import EmulatorDevice, adb_path
from services.instagram_publishing import music
from services.instagram_publishing.stories import STORY_PENDING
from services.instagram_sessions import hand_post

log = logging.getLogger(__name__)

CONTROL = controlbox.instagram_sessions
EMULATOR = controlbox.instagram_emulator
PUBLISHING = controlbox.instagram_publishing
TORONTO = ZoneInfo("America/Toronto")
HERE = Path(__file__).parent
STATE_PATH = Path.home() / ".local/state/wat2do/instagram-sittings/sat.json"
WORKDIR_PREFIX = "wat2do-sitting-"
# What ``wat2do-instagram curate`` holds while it writes and audits the day's drafts.
CAROUSEL_LOCK = "wat2do-instagram-carousels.lock"
REPORT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "posted": {"type": "boolean"},
        "finished": {"type": "boolean"},
        "stories": {"type": "string"},
        "claims_sent": {"type": "integer"},
        "problems": {"type": "string"},
    },
    "required": ["posted", "finished", "stories", "claims_sent", "problems"],
    "additionalProperties": False,
}


def due(now: datetime | None = None) -> list[str]:
    """Schools whose sitting is due, most urgent first: from the start time each school not
    yet sat today whose draft its sitting posts, the school whose wat2do account has the
    most followers first; a posted carousel that still waits for its like and song, soonest
    posted first, whatever the time; then each other school not yet sat today that has
    something to do, by followers again. While drafts go up through the API instead, the
    posted carousels come before the drafts that did not. A school with nothing to do is
    not marked as sat, so a draft that becomes ready later in the day still gets its
    sitting."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    if not EMULATOR.action_start_hour <= moment.hour < EMULATOR.action_end_hour:
        return []
    if _paused_until() > moment:
        # Claude's usage limit turned the last sitting away; every sitting waits it out.
        return []
    return left_to_do(moment)


def left_to_do(now: datetime) -> list[str]:
    """The schools ``due`` lists, whatever the hour and even while Claude's limit pauses
    the sittings: the watchdog asks this, so work the pause holds up still shows."""
    moment = now.astimezone(TORONTO)
    schools = [
        school for school in waiting_carousels(moment) if school in EMULATOR.android_user_by_school
    ]
    if _started(moment):
        sat = set(_sat_on(moment.date()))
        ready = _to_post(moment)
        followers = _followers(moment.date())
        left = _left_for_later(moment.date())
        tries = dict(_state().get(moment.date().isoformat(), {}).get("tries", {}))
        work = ready | _stories_due(moment)
        morning = sorted(
            (
                school
                for school in EMULATOR.android_user_by_school
                # What a first pass left is still due after the day's sitting too: a
                # carousel can go up after it (2026-12-17: 12 carousels published from
                # noon on got their song and story, but never their like, GIF and repost).
                if school in left or (school not in sat and _has_work(school, work))
            ),
            key=lambda school: (
                school not in ready,
                # A school whose post already failed once goes behind those not tried yet.
                tries.get(school, 0),
                # The first passes ran soonest posted first; so do the stories they left.
                list(left).index(school) if school in left else len(left),
                -followers.get(school, 0),
                school,
            ),
        )
        # Posted in the app one sitting at a time, every draft goes up before a carousel
        # already posted is tried again for its song.
        to_post = [] if PUBLISHING.post_through_api else [s for s in morning if s in ready]
        schools = list(dict.fromkeys([*to_post, *schools, *morning]))
    return [school for school in schools if not _resting(school, moment)]


def _started(moment: datetime) -> bool:
    """Whether the day's sittings have begun: at the start time, and while drafts go up
    through the API not before the morning post."""
    start = (CONTROL.start_hour, CONTROL.start_minute)
    if PUBLISHING.post_through_api:
        start = max(start, (PUBLISHING.publish_hour, PUBLISHING.publish_minute))
    return (moment.hour, moment.minute) >= start


def first_pass_due(school: str, now: datetime | None = None) -> bool:
    """Whether the school's sitting is only a first pass (the edit): its carousel waits for
    its song while another school's carousel waits too, so every waiting carousel gets its
    song before any sitting shares to the story, likes, comments a GIF or reposts (Tony,
    2026-12-07). The same for a draft its sitting posts in the app: while another school
    still has a draft to post or a song to set, the sitting only posts (place, tags and song
    are set in the composer), so the last school's post does not wait for the stories of
    all the others. The last school gets its whole sitting at once."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    waiting = [
        waiting_school
        for waiting_school in waiting_carousels(moment)
        if waiting_school in EMULATOR.android_user_by_school
        and not _resting(waiting_school, moment)
    ]
    sat = set(_sat_on(moment.date()))
    to_post = {
        ready
        for ready in ([] if PUBLISHING.post_through_api else _to_post(moment))
        if ready in EMULATOR.android_user_by_school
        and ready not in sat
        and not _resting(ready, moment)
    }
    first = {*waiting, *to_post}
    return school in first and len(first) > 1


def run(
    device: EmulatorDevice,
    school: str,
    now: datetime | None = None,
    *,
    first_pass: bool = False,
) -> dict[str, Any] | None:
    """Give the school's turn to Claude. The worker holds the emulator on the school's
    account; the screen reader is let go so the moves can start their own. A first pass
    (``first_pass_due``) leaves the story, like, GIF and repost of the carousel it edited
    for the school's later sitting, which is still due."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    device.release_screen()
    _record_left_over(school, moment)
    waiting_before = _song_waiting(school)
    kept_before = _left_for_later(moment.date()).get(school)
    left = None if first_pass else kept_before
    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    os.chmod(workdir, 0o700)
    try:
        report = run_agent(
            _prompt(school, moment),
            job="sitting",
            workdir=workdir,
            model=CONTROL.model,
            tools=("Bash", "Read"),
            allowed_tools=("Bash(ig:*)", "Bash(adb:*)", "Read(./**)"),
            schema=REPORT_SCHEMA,
            timeout=CONTROL.sitting_timeout_minutes * 60,
            max_turns=CONTROL.sitting_max_turns,
            max_budget_usd=CONTROL.sitting_max_budget_usd,
            env=_environment(school, workdir, first_pass=first_pass, left=left),
        )
    except ClaudeLimited as exc:
        # Nothing was decided; every sitting waits for Claude's limit to reset.
        log.warning("Sitting for %s waits: %s", school, exc)
        _pause(moment + timedelta(minutes=CONTROL.limit_pause_minutes))
        return None
    except ClaudeCodeError as exc:
        log.error("Sitting for %s did not finish: %s", school, exc)
        report = {"problems": f"The sitting did not finish: {exc}"}
        _after(school, report, waiting_before)
        settled = _settle_pass(school, moment, first_pass, waiting_before, kept_before)
        # A sitting that broke off is tried again, at most `sitting_attempts` times a day.
        counts = not first_pass or not settled
        if counts and _tried(school, moment.date()) >= CONTROL.sitting_attempts:
            _give_up(school, moment.date())
        return report
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    if not first_pass:
        _mark_sat(school, moment.date())
    _after(school, report, waiting_before)
    settled = _settle_pass(school, moment, first_pass, waiting_before, kept_before)
    # A first pass that ended without its post leaves the draft ready: without a count the
    # same school would be first in line again at once, forever.
    if first_pass and not settled and _tried(school, moment.date()) >= CONTROL.sitting_attempts:
        _give_up(school, moment.date())
    return report


def _give_up(school: str, day: date) -> None:
    """No more sittings for the school today, so no second pass either: its carousel is not
    up. The watchdog reports the draft as ready but not posted (``readings.carousels``)."""
    _mark_sat(school, day)
    log.error("%s gets no more sittings today after %d tries", school, CONTROL.sitting_attempts)


def keep_for_later(school: str, batch_id: str, now: datetime | None = None) -> None:
    """Note that the carousel which just went up still needs its story, like, GIF and
    repost, the moment it is recorded: a worker that stops before the sitting ends finds
    them still due when it starts again. A whole sitting clears it at its end."""
    day = (now or datetime.now(timezone.utc)).astimezone(TORONTO).date()
    state = _state()
    state.setdefault(day.isoformat(), {}).setdefault("left_for_later", {})[school] = batch_id
    _save(state, day)


def note_gif(batch_id: str) -> None:
    """Remember that the carousel's GIF step is done, so a sitting that takes over from one
    that broke off never comments a second GIF."""
    day = datetime.now(TORONTO).date()
    state = _state()
    gifs = state.setdefault(day.isoformat(), {}).setdefault("gifs", [])
    if batch_id not in gifs:
        gifs.append(batch_id)
        _save(state, day)


def gif_done(batch_id: str) -> bool:
    days = (day for day in _state().values() if isinstance(day, dict))
    return any(batch_id in day.get("gifs", []) for day in days)


def _record_left_over(sitting_school: str, moment: datetime) -> None:
    """Record the other schools' posts that a sitting shared in the app and never recorded:
    the worker stopped, or Instagram's API listed them late. Only the API is asked, so no
    account needs a turn for it; the school itself looks at its profile in its sitting."""
    for school in EMULATOR.android_user_by_school:
        draft = None if school == sitting_school else hand_post.prepared(school)
        if draft is None or not draft.get("share_tapped_at"):
            continue
        try:
            line = hand_post.record(school, tries=1)
        except (hand_post.HandPostError, OSError, ValueError, subprocess.SubprocessError) as exc:
            log.warning("The shared carousel of %s is still not recorded: %s", school, exc)
            continue
        keep_for_later(school, line["batch_id"], moment)
        _log_report(school, {"problems": f"Recorded late: {line.get('permalink')}"})


def _settle_pass(
    school: str,
    moment: datetime,
    first_pass: bool,
    waiting_before: tuple[str, int] | None,
    kept_before: str | None,
) -> bool:
    """After a first pass, keep its carousel (the one it posted, else the one whose song it
    set) for the school's later sitting: its like, GIF and repost, and its place in line for
    the story; after any other sitting they are done (or tried), so never given twice.
    False when a first pass had no carousel to keep, or a whole sitting broke off."""
    day = moment.date()
    state = _state()
    left = state.setdefault(day.isoformat(), {}).setdefault("left_for_later", {})
    if first_pass:
        batch_id = (
            _posted_since(school, moment)
            or (waiting_before[0] if waiting_before else None)
            # A post an earlier sitting shared and only this one recorded (``keep_for_later``).
            or (left.get(school) if left.get(school) != kept_before else None)
        )
        if batch_id is None:
            return False
        left[school] = batch_id
    elif left.pop(school, None) is None:
        return False
    _save(state, day)
    return True


def _posted_since(school: str, moment: datetime) -> str | None:
    """The school's carousel posted since ``moment``, the one this sitting put up."""
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select("id")
        .eq("account_key", school)
        .eq("batch_kind", "events")
        .eq("status", INSTAGRAM_BATCH_PUBLISHED)
        .gte("published_at", (moment - timedelta(minutes=2)).isoformat())
        .order("published_at", desc=True)
        .limit(1)
        .execute()
    ).data or []
    return str(rows[0]["id"]) if rows else None


def _after(school: str, report: dict[str, Any], waiting_before: tuple[str, int] | None) -> None:
    """Settle what the sitting left half done, then keep its report: a draft it prepared
    for posting by hand but never recorded (``hand_post.settle``), and a song it never
    recorded."""
    draft = hand_post.prepared(school)
    settled = hand_post.settle(school)
    if draft is not None and settled and settled.startswith("recorded"):
        keep_for_later(school, str(draft["batch_id"]))
    if settled:
        report["problems"] = " ".join(filter(None, [report.get("problems"), f"Code {settled}."]))
    _log_report(school, report)
    _count_unrecorded_song(school, waiting_before)


def _song_waiting(school: str) -> tuple[str, int] | None:
    """The school's newest posted carousel still waiting for its song: its id and tries."""
    try:
        school_id = school_service.get_school_id(school)
        if school_id is None:
            return None
        oldest = datetime.now(timezone.utc) - timedelta(hours=PUBLISHING.music_max_age_hours)
        rows = (
            get_sb()
            .table(INSTAGRAM_PUBLISH_BATCHES)
            .select("id,music_attempts")
            .eq("school_id", school_id)
            .eq("batch_kind", "events")
            .eq("status", INSTAGRAM_BATCH_PUBLISHED)
            .eq("music_status", INSTAGRAM_MUSIC_PENDING)
            .gte("published_at", oldest.isoformat())
            .order("published_at", desc=True)
            .limit(1)
            .execute()
        ).data or []
    except Exception:
        log.warning("Could not read %s's carousel waiting for its song", school, exc_info=True)
        return None
    return (str(rows[0]["id"]), int(rows[0]["music_attempts"] or 0)) if rows else None


def _count_unrecorded_song(school: str, before: tuple[str, int] | None) -> None:
    """Count a try for a carousel the sitting left waiting for its song without running
    ``ig record song``, so a sitting that never gets to it does not bring the school
    back every ``music_retry_minutes`` for two days; the last try gives the song up."""
    after = _song_waiting(school)
    if after is None:
        return
    batch_id, attempts = after
    tried_before = before[1] if before is not None and before[0] == batch_id else 0
    if attempts > tried_before:
        return
    if _resting(school, datetime.now(timezone.utc)):
        try:
            music.keep_for_after_rest(batch_id, "the sitting stopped at an Instagram challenge")
        except Exception:
            log.warning("Could not keep %s's song for after its rest", school, exc_info=True)
        return
    tries = attempts + 1
    final = tries >= PUBLISHING.music_attempts
    try:
        music.record(
            batch_id,
            INSTAGRAM_MUSIC_FAILED if final else INSTAGRAM_MUSIC_PENDING,
            tries,
            error="The sitting ended without recording a song",
        )
    except Exception:
        log.warning("Could not count the song try of %s's carousel", school, exc_info=True)


def _environment(
    school: str, workdir: str, *, first_pass: bool, left: str | None
) -> dict[str, str]:
    environment = claude_environment()
    environment.update(
        {
            "PATH": f"{HERE}{os.pathsep}{environment.get('PATH', '')}",
            "CLAUDE_CONFIG_DIR": os.path.expanduser(CONTROL.claude_config_dir),
            "WAT2DO_SITTING_SCHOOL": school,
            "WAT2DO_SITTING_DIR": workdir,
            # A move outlasting Claude Code's two-minute default went to the background.
            "BASH_DEFAULT_TIMEOUT_MS": str(CONTROL.move_timeout_minutes * 60_000),
            # The worker holds the emulator for the whole sitting, so moves never wait on it.
            "WAT2DO_EMULATOR_HELD": "1",
            # The `adb` next to `ig`: the agent looks, taps, swipes and types on the
            # emulator itself (Tony, 2026-12-02).
            "WAT2DO_ADB": adb_path(),
            "WAT2DO_ADB_SERIAL": EMULATOR.serial,
        }
    )
    # What `ig status` plans: a first pass leaves the story, like, GIF and repost for later,
    # and the later sitting gets them for the carousel its first pass left.
    if first_pass:
        environment["WAT2DO_SITTING_FIRST_PASS"] = "1"
    if left is not None:
        environment["WAT2DO_SITTING_LEFT_FOR_LATER"] = left
    return environment


def _prompt(school: str, moment: datetime) -> str:
    record = school_service.get_school(school)
    values = {
        "account": school_account_username(school),
        "school_name": record.name if record else school,
        "school_url": f"https://{school}.wat2do.io",
        "today": moment.strftime("%A, %B %-d, %Y"),
        "minimum_slides": str(PUBLISHING.minimum_event_slides),
    }
    return render_prompt("instagram_sessions/sitting_prompt.md", values)


def waiting_carousels(moment: datetime) -> list[str]:
    """Schools with a posted carousel still waiting for its like and song, oldest first,
    each tried again only `music_retry_minutes` after its last try."""
    return list(dict.fromkeys(school for school, _ in _waiting_carousels(moment)))


def sweeps_wait_for(now: datetime | None = None) -> list[str]:
    """Schools whose carousel a sitting takes before any DM sweep (Tony, 2026-12-05:
    posting delay comes first; the 9:00 sweeps had taken turns with the sittings): those
    ``due`` puts first. A posted one counts for ``sweep_yield_minutes``, so a carousel the
    sittings cannot finish holds the sweeps back no longer than that; a draft its sitting
    posts in the app counts until the school has sat."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    if not EMULATOR.action_start_hour <= moment.hour < EMULATOR.action_end_hour:
        return []
    if _paused_until() > moment:
        return []
    posted_since = moment - timedelta(minutes=CONTROL.sweep_yield_minutes)
    schools = (
        school
        for school, published_at in _waiting_carousels(moment)
        if school in EMULATOR.android_user_by_school
        and published_at >= posted_since
        and not _resting(school, moment)
    )
    to_post: set[str] = set()
    if _started(moment) and not PUBLISHING.post_through_api:
        to_post = _to_post(moment) - set(_sat_on(moment.date()))
    drafts = (
        school
        for school in EMULATOR.android_user_by_school
        if school in to_post and not _resting(school, moment)
    )
    return list(dict.fromkeys([*drafts, *schools]))


def _resting(school: str, moment: datetime) -> bool:
    """Whether the account rests after an Instagram challenge or action limit."""
    # The notification agent imports this module to let sittings go first.
    from services.instagram_sessions import notification

    return notification.paused_until(school, now=moment) is not None


def _waiting_carousels(moment: datetime) -> list[tuple[str, datetime]]:
    oldest = moment - timedelta(hours=PUBLISHING.music_max_age_hours)
    retry_after = moment - timedelta(minutes=PUBLISHING.music_retry_minutes)
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(f"music_attempts,updated_at,published_at,{school_service.SCHOOL_SLUG_EMBED}")
        .eq("status", INSTAGRAM_BATCH_PUBLISHED)
        .eq("music_status", INSTAGRAM_MUSIC_PENDING)
        .gte("published_at", oldest.isoformat())
        .order("published_at")
        .execute()
    ).data or []
    waiting = []
    for row in rows:
        row = school_service.with_school_slug(row)
        if row["music_attempts"] and datetime.fromisoformat(row["updated_at"]) > retry_after:
            continue
        waiting.append((row["school"], datetime.fromisoformat(row["published_at"])))
    return waiting


def _followers(day: date) -> dict[str, int]:
    """Each school account's follower count from its newest stats run of the last week
    (the account key is the school slug); an account without one counts as 0."""
    rows = (
        get_sb()
        .table(INSTAGRAM_ACCOUNT_SNAPSHOTS)
        .select("account_key,followers_count")
        .gte("captured_on", (day - timedelta(days=7)).isoformat())
        .order("captured_on", desc=True)
        .execute()
    ).data or []
    followers: dict[str, int] = {}
    for row in rows:
        followers.setdefault(row["account_key"], int(row["followers_count"] or 0))
    return followers


def _ready_drafts(moment: datetime) -> set[str]:
    """Schools whose draft a sitting would post now: none while drafts wait for a person,
    or while a curation run still writes and audits the day's drafts."""
    if not PUBLISHING.post_drafts_automatically or _curating():
        return set()
    return postable_drafts(moment)


def _to_post(moment: datetime) -> set[str]:
    """Schools with a draft to post, and those whose draft an earlier sitting claimed and
    never recorded (the worker stopped): its post is up or not, which a sitting settles on
    the profile before any second pass begins."""
    if PUBLISHING.post_through_api:
        return _ready_drafts(moment)
    claimed = {
        school
        for school in EMULATOR.android_user_by_school
        if hand_post.prepared(school) is not None
    }
    return _ready_drafts(moment) | claimed


def postable_drafts(at: datetime, drafted_before: datetime | None = None) -> set[str]:
    """Schools whose draft of that day a post made ``at`` puts up, as ``wat2do-instagram``
    decides when it claims one: in review, for an account that can post, with at least
    ``minimum_event_slides`` events that still have a date ``minimum_lead_hours`` away.
    ``drafted_before`` leaves out the drafts curation saved later."""
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(f"account_key,created_at,{INSTAGRAM_PUBLISH_ITEMS}(event_id)")
        .eq("local_date", at.astimezone(TORONTO).date().isoformat())
        .eq("batch_kind", "events")
        .eq("status", "ready_for_review")
        .execute()
    ).data or []
    picks = {
        row["account_key"]: {item["event_id"] for item in row[INSTAGRAM_PUBLISH_ITEMS]}
        for row in rows
        if drafted_before is None or datetime.fromisoformat(row["created_at"]) < drafted_before
    }
    if not picks:
        return set()
    events = sorted({event for picked in picks.values() for event in picked if event})
    earliest = at.astimezone(timezone.utc) + timedelta(hours=PUBLISHING.minimum_lead_hours)
    dates = fetch_all_pages(
        lambda offset, size: (
            apply_stable_order(
                get_sb()
                .table(EVENT_DATES)
                .select("event_id")
                .in_("event_id", events)
                .gte("dtstart_utc", earliest.isoformat()),
                "event_id",
            )
            .range(offset, offset + size - 1)
            .execute()
            .data
            or []
        )
    )
    in_time = {row["event_id"] for row in dates}
    accounts = (
        get_sb()
        .table(INSTAGRAM_PUBLISHING_ACCOUNTS)
        .select("account_key")
        .eq("enabled", True)
        .eq("requires_reauthorization", False)
        .execute()
    ).data or []
    return {
        row["account_key"]
        for row in accounts
        if len(picks.get(row["account_key"], set()) & in_time) >= PUBLISHING.minimum_event_slides
    }


def _curating() -> bool:
    """Whether a curation run holds the carousel lock: its drafts are not all written and
    audited yet, and ``ig prepare`` would wait for it."""
    try:
        with (Path(tempfile.gettempdir()) / CAROUSEL_LOCK).open() as lock:
            fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        # No lock file: nothing has curated since it was last cleared away.
        return False
    return False


def _stories_due(moment: datetime) -> set[str]:
    """Schools with a posted carousel whose events are not on the story yet, young enough
    to share (what ``ig status`` plans as ``story_due``)."""
    oldest = moment - timedelta(hours=PUBLISHING.story_max_age_hours)
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(f"id,{school_service.SCHOOL_SLUG_EMBED}")
        .eq("status", INSTAGRAM_BATCH_PUBLISHED)
        .eq("story_status", STORY_PENDING)
        .gte("published_at", oldest.isoformat())
        .execute()
    ).data or []
    return {school_service.with_school_slug(row)["school"] for row in rows}


def _has_work(school: str, work: set[str]) -> bool:
    """Whether the day's sitting would find anything to do: a draft to post, a story still
    to share, or a draft an earlier sitting claimed and never recorded."""
    return school in work or hand_post.prepared(school) is not None


def _state() -> dict[str, Any]:
    try:
        state = json.loads(STATE_PATH.read_text())
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def _save(state: dict[str, Any], day: date) -> None:
    """Keep only the last week of days, and the pause."""
    keep = {(day - timedelta(days=offset)).isoformat() for offset in range(7)} | {"paused_until"}
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps({key: value for key, value in state.items() if key in keep}))


def _sat_on(day: date) -> list[str]:
    return list(_state().get(day.isoformat(), {}).get("sat", []))


def _mark_sat(school: str, day: date) -> None:
    state = _state()
    sat = state.setdefault(day.isoformat(), {}).setdefault("sat", [])
    if school not in sat:
        sat.append(school)
    _save(state, day)


def _left_for_later(day: date) -> dict[str, str]:
    """Schools whose first pass today left their carousel's (batch id) story, like, GIF and
    repost for their later sitting, in the order of those passes."""
    return dict(_state().get(day.isoformat(), {}).get("left_for_later", {}))


def _tried(school: str, day: date) -> int:
    """Count one more sitting for the school today that broke off; the count so far."""
    state = _state()
    tries = state.setdefault(day.isoformat(), {}).setdefault("tries", {})
    tries[school] = tries.get(school, 0) + 1
    _save(state, day)
    return int(tries[school])


def _pause(until: datetime) -> None:
    state = _state()
    state["paused_until"] = until.isoformat()
    _save(state, until.astimezone(TORONTO).date())


def _paused_until() -> datetime:
    value = _state().get("paused_until")
    try:
        return datetime.fromisoformat(value) if value else datetime.min.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _log_report(school: str, report: dict[str, Any]) -> None:
    path = STATE_PATH.parent / f"{datetime.now(TORONTO).date().isoformat()}.jsonl"
    entry = {"school": school, "sitting": report, "ended": datetime.now(timezone.utc).isoformat()}
    with path.open("a") as handle:
        handle.write(json.dumps(entry) + "\n")
