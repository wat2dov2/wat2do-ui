"""What the watchdog reads: the production database (read-only), the Mac's job logs and
state files, launchd, adb, GitHub and both Claude logins.

Each reader returns plain numbers for `judges.py`. None of them changes anything, and
none returns a secret, a message's text or a sender: the emulator's login file is
parsed in memory for usernames only.
"""

from __future__ import annotations

import html
import json
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
from collections import defaultdict
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from time import monotonic
from typing import Any
from urllib.parse import unquote, urlparse
from zoneinfo import ZoneInfo

import httpx

from core.config import settings
from core.constants.claude import CLAUDE_LOGINS
from core.controlbox import MaintenanceControl, PostSweepNightControl, controlbox
from core.launch_agents import CLAUDE_CODE_PATH, INSTAGRAM_BROWSER_BINARY
from services import notification_recording
from services.claude_code import (
    claude_environment,
    logged_out,
    on_login,
    printed_result,
    record_run,
    remove_run_folder,
)
from services.instagram_accounts import school_account_username
from services.instagram_emulator.device import adb_path
from services.instagram_sessions import hand_post, notification, sitting
from services.maintenance import coverage, night_sweep

TORONTO = ZoneInfo("America/Toronto")
STATE = Path.home() / ".local/state/wat2do"
BROWSER_STATE = STATE / "instagram-browser"
NOTIFICATION_LOG = STATE / "notification-log"
NIGHT_SWEEP_LOG = STATE / "ingestion/night-sweep.jsonl"
_ANSI = re.compile(r"\x1b\[[0-9;]*m")
# A Following read Instagram refused, as the Lightpanda lane logs it (the messages in
# rust/src/instagram_notifications/browser_following.rs).
_FOLLOWING_REFUSAL = re.compile(
    r"Lightpanda job \S+ failed for (\S+): (?:Instagram Following read failed with HTTP 429"
    r"|Instagram refused a Following read|Instagram Following response was not valid JSON"
    r"|Instagram asked for a login on a Following read)"
)
_LIMIT = re.compile(r"usage limit|weekly limit|hit your .{0,20}limit", re.IGNORECASE)
# A post's shortcode in its permalink, as a Postgres regular expression.
_SHORTCODE = "/(?:p|reel|tv)/([^/?#]+)"


class Context:
    """One watchdog pass: its clock, its settings and the log offsets it carries over."""

    def __init__(self, control: MaintenanceControl, state: dict[str, Any], now: datetime) -> None:
        self.control = control
        self.state = state
        self.now = now
        self.local = now.astimezone(TORONTO)
        self._recorded: notification_recording.Recorded | None = None
        self._log_texts: dict[Path, tuple[str, float]] = {}

    def recorded(self) -> notification_recording.Recorded:
        """The notification recorder's recent lines, read once per pass."""
        if self._recorded is None:
            self._recorded = notification_recording.read_recorded(NOTIFICATION_LOG)
        return self._recorded

    def run(
        self, command: list[str], *, timeout: float | None = None, env: dict[str, str] | None = None
    ) -> str:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout or self.control.command_timeout_seconds,
            env=env,
        )
        if result.returncode:
            raise RuntimeError(f"{Path(command[0]).name} exited {result.returncode}")
        return result.stdout

    def new_log_text(self, path: Path) -> tuple[str, float]:
        """What `path` gained since the last pass, and how many hours that covers, read
        once per pass however many checks ask. The first pass only marks where the file
        ends."""
        if path not in self._log_texts:
            self._log_texts[path] = self._read_new_log_text(path)
        return self._log_texts[path]

    def _read_new_log_text(self, path: Path) -> tuple[str, float]:
        offsets = self.state.setdefault("offsets", {})
        key = str(path)
        size = path.stat().st_size if path.exists() else 0
        previous = offsets.get(key)
        offsets[key] = {"offset": size, "at": self.now.isoformat()}
        if not previous:
            return "", 0.0
        start = previous["offset"] if previous["offset"] <= size else 0
        hours = (self.now - datetime.fromisoformat(previous["at"])).total_seconds() / 3600
        with path.open("rb") as handle:
            handle.seek(start)
            return _ANSI.sub("", handle.read(size - start).decode("utf-8", "replace")), hours


def _query(sql: str, context: Context) -> Any:
    """One read-only production query in its own session (AGENTS.md's read-only rules)."""
    url = urlparse(settings.database_url)
    environment = {
        "PATH": CLAUDE_CODE_PATH,
        "HOME": str(Path.home()),
        "PGHOST": url.hostname or "127.0.0.1",
        "PGPORT": str(url.port or 5432),
        "PGUSER": unquote(url.username or ""),
        "PGPASSWORD": unquote(url.password or ""),
        "PGDATABASE": url.path.lstrip("/"),
        "PGOPTIONS": "-c default_transaction_read_only=on -c statement_timeout=10000"
        " -c idle_in_transaction_session_timeout=15000",
    }
    psql = shutil.which("psql", path=CLAUDE_CODE_PATH) or "psql"
    out = context.run(
        [psql, "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql], env=environment
    )
    answer = json.loads(out)
    if answer.pop("read_only") != "on":
        raise RuntimeError("the database session was not read-only")
    return answer


def database(context: Context) -> dict[str, Any]:
    """Instagram items per hour and per school, today's carousels, recent posted carousels
    against the accounts' newest Instagram posts, the approved clubs' follows and the
    Graph tokens.

    The counts leave out posts older than the post sweep's everyday window: a catch-up read
    of older posts queued over 5,000 of them on 2026-12-26, which lifted the usual day so
    far that an ordinary one looked like an outage (2027-01-01: 703 against 1,842).

    The follows count only the schools whose account is on the emulator, the ones the club
    sync queues for. A crawl can file a club under a school that has no account yet, and
    then none of that school's clubs is queued, rightly (2027-01-01: 695 at 4 schools)."""
    control = context.control
    follow_schools = ", ".join(
        f"'{slug}'" for slug in sorted(controlbox.instagram_emulator.android_user_by_school)
    )
    hours = (control.baseline_days + 1) * 24
    fresh_days = controlbox.post_sweep.max_post_days
    sitting_minutes = controlbox.instagram_sessions.sitting_timeout_minutes
    return _query(
        f"""
        with items as (
          select i.created_at, s.slug,
                 coalesce((i.post ->> 'timestamp')::timestamptz
                          > i.created_at - interval '{fresh_days} days', true) fresh
          from ingestion_items i left join schools s on s.id = i.school_id
          where i.source = 'instagram' and i.created_at > now() - interval '{hours} hours'
        ), batches as (
          select b.*, s.slug from instagram_publish_batches b left join schools s on s.id = b.school_id
          where b.local_date = (now() at time zone 'America/Toronto')::date
            and not coalesce(s.hidden, false)  -- the test school's harness drafts are no outage
        )
        select json_build_object(
          'read_only', current_setting('default_transaction_read_only'),
          'hours', (select coalesce(json_object_agg(h, c), '{{}}') from (
             select floor(extract(epoch from now() - created_at) / 3600)::int h, count(*) c
             from items where fresh group by 1) x),
          'last_item_minutes', (select extract(epoch from now() - max(created_at)) / 60 from items),
          'school_days', (select coalesce(json_agg(json_build_array(slug, d, c)), '[]') from (
             select slug, floor(extract(epoch from now() - created_at) / 86400)::int d, count(*) c
             from items where fresh and slug is not null group by 1, 2) x),
          'schools', (select coalesce(json_agg(slug), '[]') from schools where not hidden),
          'batch_statuses', (select coalesce(json_object_agg(status, c), '{{}}') from (
             select status, count(*) c from batches group by 1) x),
          'batch_failures', (select coalesce(json_agg(json_build_object(
             'school', coalesce(slug, account_key), 'error', left(coalesce(error_message, 'no error saved'), 160))), '[]')
             from batches where status = 'failed'),
          'batches_claimed', (select coalesce(json_agg(coalesce(slug, account_key)), '[]')
             from batches where status = 'publishing'
               and updated_at < now() - interval '{sitting_minutes} minutes'),
          'music_failed', (select count(*) from batches where status = 'published' and music_status = 'failed'),
          'story_failed', (select count(*) from batches where status = 'published' and story_status = 'failed'),
          'posted_carousels', (with media as (
               select account_key, max(refreshed_at) refreshed_at, count(*) posts, min(posted_at) oldest
               from instagram_account_media group by account_key
             ), posted as (
               select coalesce(s.slug, b.account_key) school, b.local_date, b.permalink, b.published_at,
                      m.refreshed_at, m.posts, m.oldest,
                      exists (select 1 from instagram_account_media a
                              where a.account_key = b.account_key
                                and (a.media_id = b.meta_media_id
                                     or substring(a.permalink from '{_SHORTCODE}')
                                        = substring(b.permalink from '{_SHORTCODE}'))) listed
               from instagram_publish_batches b join schools s on s.id = b.school_id
               left join media m on m.account_key = b.account_key
               where b.status = 'published' and b.batch_kind = 'events' and not s.hidden
                 and b.published_at > now() - interval '{control.posted_carousel_days} days'
             )
             select json_build_object(
               'listed', (select count(*) from posted where listed),
               'unlisted', (select coalesce(json_agg(json_build_object(
                  'school', school, 'date', local_date, 'permalink', coalesce(permalink, 'no link saved'),
                  'hours', round((extract(epoch from now() - published_at) / 3600)::numeric, 1),
                  'snapshot_hours', round((extract(epoch from now() - refreshed_at) / 3600)::numeric, 1),
                  'after_snapshot', refreshed_at is null or published_at >= refreshed_at,
                  'beyond_list', posts >= {controlbox.instagram_publishing.stats_media_limit}
                                 and published_at < oldest)
                  order by school, local_date), '[]') from posted where not listed)
             )),
          'token_problems', (select coalesce(json_agg(json_build_object('account', account_key, 'problem', problem)), '[]') from (
             select account_key, case
               when requires_reauthorization then 'needs a new token (reauthorization)'
               when refresh_error is not null then 'token refresh failed: ' || left(refresh_error, 100)
               else 'token expires ' || expires_at::date end problem
             from instagram_publishing_accounts
             where enabled and (requires_reauthorization or refresh_error is not null
                                or expires_at < now() + interval '7 days')
             union all
             select distinct account_key, 'token invalid: ' || left(error_message, 100)
             from instagram_publish_batches
             where status = 'failed' and error_message ilike '%access token%'
               and local_date >= (now() at time zone 'America/Toronto')::date - 1) t),
          'follows', (with clubs as (
               select c.id, c.club_name, c.school_id, c.created_at,
                      lower(trim(both '@' from c.ig)) handle,
                      exists (select 1 from club_members m where m.club_id = c.id) claimed
               from clubs c
               where c.status = 'approved' and coalesce(trim(c.ig), '') <> ''
                 and c.school_id in (select id from schools where slug in ({follow_schools}))
             ), joined as (
               select c.*, s.slug, f.status, f.reason, f.updated_at
               from clubs c join schools s on s.id = c.school_id
               left join instagram_follow_candidates f
                 on f.school_id = c.school_id and f.handle = c.handle
             )
             select json_build_object(
               'unsynced', (select coalesce(json_agg(slug || ' @' || handle), '[]') from (
                  select slug, handle from joined where status is null
                    and coalesce(created_at, now() - interval '1 year')
                        < now() - interval '{control.follow_sync_hours} hours'
                  order by slug, handle limit 20) x),
               'unsynced_count', (select count(*) from joined where status is null
                  and coalesce(created_at, now() - interval '1 year')
                      < now() - interval '{control.follow_sync_hours} hours'),
               'gone', (select coalesce(json_agg(slug || ' @' || handle), '[]') from (
                  select slug, handle from joined
                  where status = 'rejected' and reason = 'Profile is gone or hidden'
                  order by updated_at desc nulls last limit 20) x),
               'gone_count', (select count(*) from joined
                  where status = 'rejected' and reason = 'Profile is gone or hidden'),
               'claimed_not_followed', (select coalesce(json_agg(slug || ' @' || handle || ' (' || status || ')'), '[]') from (
                  select slug, handle, status from joined
                  where claimed and status in ('rejected', 'unfollow') order by slug, handle limit 20) x),
               'unfollow_count', (select count(*) from joined where status = 'unfollow'),
               'backlog_count', (select count(*) from instagram_follow_candidates
                  where status = 'approved'
                    and school_id in (select id from schools where slug in ({follow_schools}))
                    and coalesce(decided_at, updated_at) < now() - interval '{control.follow_backlog_days} days'),
               'followed_without_club', (select count(*) from instagram_follow_candidates
                  where status = 'followed' and club_id is null and verdict = 'approve'),
               'logo_less_clubs', (select coalesce(json_agg(json_build_object(
                    'club', slug || ' @' || handle, 'handle', handle, 'created', created)), '[]') from (
                  select s.slug, lower(trim(both '@' from c.ig)) handle,
                         extract(epoch from c.created_at)::float8 created
                  from public.clubs c join schools s on s.id = c.school_id
                  join instagram_post_sweep r on r.handle = lower(trim(both '@' from c.ig))
                  where c.logo_url is null and r.outcome = 'read' and r.newest_post_at is not null
                    and coalesce(c.created_at, now() - interval '1 year') < now() - interval '24 hours'
                  order by c.created_at desc nulls last limit 2000) x)
             )),
          'post_sweep', (with followed as (
               select distinct handle from instagram_swept_accounts
             ), sweep as (
               select f.handle, r.read_at, r.due_at
               from followed f left join instagram_post_sweep r on r.handle = f.handle
             )
             select json_build_object(
               'followed', (select count(*) from sweep),
               'reads_hour', (select count(*) from sweep where read_at > now() - interval '1 hour'),
               'reads_per_minute', (select round(count(*) / 10.0, 1) from sweep
                  where read_at > now() - interval '10 minutes'),
               'reads_day', (select coalesce(sum(reads + no_profile), 0) from instagram_post_sweep_hours
                  where hour > now() - interval '24 hours'),
               'due_now', (select count(*) from sweep where due_at is null or due_at <= now()),
               'overdue', (select count(*) from sweep where due_at is null
                  or due_at < now() - interval '{control.post_sweep_overdue_hours} hours'),
               'never_read', (select count(*) from sweep where read_at is null),
               'coverage', {coverage.sql(2)}
             )),
          'discord', (select json_build_object(
             'servers', count(c.school_id),
             'without_club', coalesce(json_agg(d.name order by d.name) filter (where c.school_id is null), '[]'),
             'minutes', extract(epoch from now() - max(d.read_at) filter (where c.school_id is not null)) / 60)
             from discord_servers d left join clubs c on c.id = d.club_id),
          'account_status', (select coalesce(json_agg(json_build_object(
             'school', slug, 'status', status, 'headline', left(headline, 160),
             'warnings', warnings, 'hours', round((extract(epoch from now() - checked_at) / 3600)::numeric, 1))
             order by slug), '[]') from (
               select distinct on (a.school_id) s.slug, a.status, a.headline, a.checked_at,
                      (select coalesce(json_agg(item ->> 'name'), '[]') from jsonb_array_elements(a.items) item
                       where item ->> 'state' = 'warning') warnings
               from instagram_account_status a join schools s on s.id = a.school_id
               where not s.hidden
               order by a.school_id, a.checked_on desc) x),
          'stale_snapshots', (select coalesce(json_agg(a.account_key order by a.account_key), '[]')
             from instagram_publishing_accounts a
             where a.enabled and coalesce((select max(captured_on) from instagram_account_snapshots s
                   where s.account_key = a.account_key), date '2000-01-01')
                   < current_date - {control.snapshot_max_age_days})
        )
        """,
        context,
    )


def ingestion(rows: dict[str, Any], context: Context) -> dict[str, Any]:
    """Items per hour and per school. A school the agent diagnosed as quiet on its own (an
    exam-season drop while the sweep reads all its handles) is in ``ACCOUNT_WAITS`` as
    "<school> ingestion": its low-volume line turns yellow, so it stays listed without
    starting the agent again every debounce window. A nearly dark school stays red. So does
    a silence, unless "login wall" waits there and Instagram is still refusing reads."""
    control = context.control
    waits = account_waits(context)
    hours = {int(hour): count for hour, count in rows["hours"].items()}

    def total(start: int, length: int) -> int:
        return sum(hours.get(hour, 0) for hour in range(start, start + length))

    days = range(1, control.baseline_days + 1)
    per_school: dict[str, dict[int, int]] = defaultdict(dict)
    for slug, day, count in rows["school_days"]:
        per_school[slug][day] = count
    return {
        "day_now": total(0, 24),
        "day_baseline": [total(24 * day, 24) for day in days],
        "last_item_minutes": rows["last_item_minutes"],
        "no_digest": sorted(_schools_without_digest(rows["schools"], context)),
        "schools": {
            slug: {
                "today": per_school[slug].get(0, 0),
                "baseline": [per_school[slug].get(day, 0) for day in days],
            }
            for slug in rows["schools"]
        },
        "waiting": {
            slug: waits[f"{slug} ingestion"]
            for slug in rows["schools"]
            if f"{slug} ingestion" in waits
        },
        "wall_waiting": waits.get(LOGIN_WALL),
        "refusal_age_hours": _refusal_age_hours(_sweep_state(), context),
        "wall_retry_hours": _wall_retry_hours(),
    }


def _schools_without_digest(schools: list[str], context: Context) -> set[str]:
    since = context.now - timedelta(hours=context.control.school_digest_hours)
    digests = context.recorded().digest_by_account
    return {
        school
        for school in schools
        if digests.get(school_account_username(school), datetime.min.replace(tzinfo=timezone.utc))
        < since
    }


def _sitting_day(context: Context) -> dict[str, Any]:
    """What the sittings kept of today (``sitting.STATE_PATH``): who has sat, and which
    first passes left work for later."""
    path = STATE / "instagram-sittings/sat.json"
    if not path.exists():
        return {}
    day: dict[str, Any] = json.loads(path.read_text(encoding="utf-8")).get(
        context.local.date().isoformat(), {}
    )
    return day


def _ready_drafts(context: Context) -> tuple[list[str], list[str]]:
    """Schools with a draft that could be posted (``sitting.postable_drafts``) and is not:
    first those whose turn has passed, then those still to come. In the app a school's turn
    is its sitting, one school after the other until the emulator's hours end; it has passed
    too when the draft had enough events in time as the sittings started and lost them while
    the schools before it posted. Through the API it is the morning post, which the sittings
    have until the check hour to make up for; a draft saved after it is only a sitting's. An
    account resting after a challenge has no turn (the sittings check lists it)."""
    publishing = controlbox.instagram_publishing
    if not publishing.post_drafts_automatically:
        return [], []
    resting = notification.resting(now=context.now)
    if publishing.post_through_api:
        morning = context.local.replace(
            hour=publishing.publish_hour, minute=publishing.publish_minute, second=0, microsecond=0
        )
        ready = sitting.postable_drafts(morning, drafted_before=morning) - resting.keys()
        passed = ready if context.local.hour >= context.control.carousels_check_hour else set()
    else:
        sessions = controlbox.instagram_sessions
        opening = context.local.replace(
            hour=sessions.start_hour, minute=sessions.start_minute, second=0, microsecond=0
        )
        in_time = sitting.postable_drafts(context.now) - resting.keys()
        ready = in_time | (sitting.postable_drafts(opening) - resting.keys())
        passed = ready if _sittings_over(context) else (ready - in_time) | (ready & _sat(context))
    return sorted(passed), sorted(ready - passed)


def _sittings_over(context: Context) -> bool:
    """Whether no sitting is left today: the emulator's hours have ended."""
    return context.local.hour >= controlbox.instagram_emulator.action_end_hour


def _sat(context: Context) -> set[str]:
    return set(_sitting_day(context).get("sat", []))


NEVER_FOUND = "Share was tapped in the app, but the post was not found; look at its profile"
STUCK = "claimed for posting, never posted, and no sitting will take it up again"


def _left_claimed(claimed: list[str], context: Context) -> list[dict[str, str]]:
    """Carousels a sitting claimed that are neither ready, failed nor posted, and that no
    sitting of today looks at again: shared in the app but not found on Instagram, or
    (``claimed`` longer than a sitting can take) never shared, such as one whose sitting was
    killed before ``ig prepare`` had written down what it claimed."""
    turn_passed = _sat(context)
    over = _sittings_over(context)
    left = []
    for school in dict.fromkeys([*controlbox.instagram_emulator.android_user_by_school, *claimed]):
        draft = hand_post.prepared(school)
        if draft is not None and not over and school not in turn_passed:
            continue  # Its next sitting settles it.
        if draft is not None and draft.get("share_tapped_at"):
            left.append({"school": school, "error": NEVER_FOUND})
        elif school in claimed:
            left.append({"school": school, "error": STUCK})
    return left


def carousels(rows: dict[str, Any], context: Context) -> dict[str, Any]:
    """Today's batches. A failed or unposted carousel the agent diagnosed as Tony's to
    retry is in ``ACCOUNT_WAITS`` as "<school> carousel": it moves to ``waiting`` (yellow),
    so it stays listed without starting the agent again every debounce window."""
    waits = account_waits(context)
    failures: list[dict[str, Any]] = []
    waiting: list[dict[str, Any]] = []
    unposted, to_post = _ready_drafts(context)
    missed = [
        *({"school": school, "error": None} for school in unposted),
        *_left_claimed(rows["batches_claimed"], context),
    ]
    for failure in [*rows["batch_failures"], *missed]:
        reason = waits.get(f"{failure['school']} carousel")
        if reason is None:
            failures.append(failure)
        else:
            waiting.append({**failure, "reason": reason})
    return {
        "hour": context.local.hour,
        "statuses": rows["batch_statuses"],
        "posted_by_hand": not controlbox.instagram_publishing.post_drafts_automatically,
        "to_post": to_post,
        "failures": failures,
        "waiting": waiting,
        "music_failed": rows["music_failed"],
        "story_failed": rows["story_failed"],
    }


def posted_carousels(rows: dict[str, Any], context: Context) -> dict[str, Any]:
    """Carousels posted in the last `posted_carousel_days` and how many of them the
    accounts' newest Instagram posts (the daily stats job's `instagram_account_media`)
    still show, by media ID or permalink shortcode, with every one they do not. One the
    agent found deleted on purpose, or left to Tony, is in ``ACCOUNT_WAITS`` as
    "<school> carousel <date>": it carries the reason (yellow), so it stays listed without
    starting the agent again every debounce window."""
    waits = account_waits(context)
    reading = rows["posted_carousels"]
    return {
        "listed": reading["listed"],
        "unlisted": [
            {**row, "waiting": waits.get(f"{row['school']} carousel {row['date']}")}
            for row in reading["unlisted"]
        ],
    }


def follows(rows: dict[str, Any], context: Context) -> dict[str, Any]:
    """The follow queue's numbers. A claimed club the agent diagnosed as out of its reach
    (the club blocked the school account) is in ``ACCOUNT_WAITS`` as "<school> @<handle>":
    it moves to ``claimed_waiting`` so it stays listed without starting the agent again.

    A logo-less club whose handle the club logo lane read after the club was added
    (`ingestion/club_logos.json`, handle to the epoch of its last read) has no picture on
    Instagram (the default avatar), so it does not count as the lane falling behind.
    ``logos_read_day`` is how many profiles the lane read in the last 24 hours, its pace."""
    reading = dict(rows["follows"])
    try:
        read_at = json.loads((STATE / "ingestion/club_logos.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        read_at = {}
    missing = [
        club["club"]
        for club in reading.pop("logo_less_clubs", None) or []
        if club["handle"] not in read_at or read_at[club["handle"]] < (club["created"] or 0)
    ]
    reading["logos_missing"] = missing[:20]
    reading["logos_missing_count"] = len(missing)
    day_ago = context.now.timestamp() - 24 * 3600
    reading["logos_read_day"] = sum(at > day_ago for at in read_at.values())
    waits = account_waits(context)
    claimed: list[str] = []
    waiting: dict[str, str] = {}
    for entry in reading.get("claimed_not_followed") or []:
        key = entry.rsplit(" (", 1)[0]
        if key in waits:
            waiting[entry] = waits[key]
        else:
            claimed.append(entry)
    reading["claimed_not_followed"] = claimed
    reading["claimed_waiting"] = waiting
    return reading


def _sweep_state() -> dict[str, Any] | None:
    """The processor's step on the ramp and its logged-out refusals (`post_sweep.json`)."""
    try:
        state = json.loads((STATE / "ingestion/post_sweep.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    # Without a step, a processor from before the step ramp wrote it.
    return state if "step" in state else None


def _refusal_age_hours(state: dict[str, Any] | None, context: Context) -> float | None:
    if state is None or not state["refusals"]:
        return None
    return (context.now.timestamp() - max(state["refusals"])) / 3600


def _wall_retry_hours() -> float:
    """The longest the processor waits before it tries a login wall again."""
    return controlbox.ingestion.fetch_block_longest_pause_seconds / 3600


def post_sweep(rows: dict[str, Any], context: Context) -> dict[str, Any]:
    """The sweep's reads, backlog and coverage of notified posts from the database, its
    step on the ramp (`controlbox/post_sweep.json` `steps`) and the logged-out refusals of
    the last day from the processor's `post_sweep.json`, and the digest off switch."""
    reading = dict(rows["post_sweep"])
    state = _sweep_state()
    since = context.now.timestamp() - 24 * 3600
    steps = controlbox.post_sweep.steps
    night = (state or {}).get("night")
    night_control = controlbox.post_sweep.night
    if night and night_control is not None:
        # Inside the night window the lanes walk the night's ramp.
        steps = night_control.steps
        state = {**state, "step": night["step"]}
    step = steps[min(state["step"], len(steps) - 1)] if state else None
    reading["night_open"] = bool(night)
    reading["last_night"] = last_night_summary()
    reading["step"] = state["step"] if state else None
    reading["lanes"] = step.lanes if step else None
    reading["read_delay_seconds"] = step.read_delay_seconds if step else None
    reading["refusals_day"] = (
        sum(1 for at in state["refusals"] if at > since) if state is not None else None
    )
    recent = context.now.timestamp() - context.control.post_sweep_refusals_calm_hours * 3600
    reading["refusals_recent"] = (
        sum(1 for at in state["refusals"] if at > recent) if state is not None else None
    )
    reading["refusal_age_hours"] = _refusal_age_hours(state, context)
    reading["wall_waiting"] = account_waits(context).get(LOGIN_WALL)
    reading["wall_retry_hours"] = _wall_retry_hours()
    reading["digests_off"] = controlbox.instagram_digest.sweep_replaces_digests
    return reading


def last_night_summary() -> str | None:
    """The newest night pass report's line (`maintain_wat2do.py sweep-night-report`)."""
    try:
        lines = NIGHT_SWEEP_LOG.read_text(encoding="utf-8").strip().splitlines()
        return night_sweep.summary(json.loads(lines[-1])) if lines else None
    except (OSError, ValueError, KeyError):
        return None


def night_sweep_answer(
    context: Context, night: PostSweepNightControl, start: datetime, end: datetime
) -> dict[str, Any]:
    """`night_sweep.sql` for one night window, on its own read-only session."""
    return _query(
        "select json_build_object('read_only', current_setting('default_transaction_read_only'),"
        f" 'night', {night_sweep.sql(night, start, end)})",
        context,
    )["night"]


def sweep_coverage(context: Context, days: int) -> list[dict[str, Any]]:
    """`coverage.sql` for the last `days` days, on its own read-only session."""
    answer = _query(
        "select json_build_object('read_only', current_setting('default_transaction_read_only'),"
        f" 'days', {coverage.sql(days)})",
        context,
    )
    return answer["days"]


def account_status(rows: dict[str, Any], _context: Context) -> dict[str, Any]:
    """Each school account's newest Account Status read by its sitting, and the accounts
    the sittings visit (every account on the emulator), so one never read shows too."""
    return {
        "latest": rows["account_status"],
        "accounts": sorted(controlbox.instagram_emulator.android_user_by_school),
    }


def discord(rows: dict[str, Any], _context: Context) -> dict[str, Any]:
    return rows["discord"]


def graph_tokens(rows: dict[str, Any], _context: Context) -> dict[str, Any]:
    return {"token_problems": rows["token_problems"], "stale_snapshots": rows["stale_snapshots"]}


def brave(context: Context) -> dict[str, Any]:
    status = json.loads(
        context.run(
            [str(INSTAGRAM_BROWSER_BINARY), "--state-directory", str(BROWSER_STATE), "status"]
        )
    )
    heartbeat = (status.get("worker") or {}).get("heartbeat")
    since = context.now.timestamp() - context.control.brave_window_hours * 3600
    with sqlite3.connect(
        f"file:{BROWSER_STATE / 'jobs.sqlite3'}?mode=ro", uri=True, timeout=5
    ) as db:
        rows = db.execute(
            "select kind, state, count(*) from jobs where coalesce(finished_at, created_at) > ? group by 1, 2",
            (since,),
        ).fetchall()
    jobs: dict[str, dict[str, int]] = defaultdict(dict)
    for kind, state, count in rows:
        jobs[kind][state] = count
    # The live (Rust) worker logs here; worker.operations.log is the old Python worker's.
    text, log_hours = context.new_log_text(BROWSER_STATE / "worker.stderr.log")
    error_lines = sum(1 for line in text.splitlines() if line.startswith("ERROR"))
    return {
        "status": {
            key: status.get(key) for key in ("paused", "accounts_paused", "accounts_missing")
        },
        "heartbeat_age_seconds": None if heartbeat is None else context.now.timestamp() - heartbeat,
        "jobs": dict(jobs),
        "error_lines": error_lines,
        "log_hours": log_hours,
    }


def following_guard(context: Context) -> dict[str, Any]:
    """Refused Following reads per account in the last hour, and the accounts whose
    breaker is open. The Lightpanda lane names the account of each refusal in the
    worker log; the account guard (`account_guard:<account>` in the queue) counts
    Brave's too. The larger count for each account is kept."""
    text, log_hours = context.new_log_text(BROWSER_STATE / "worker.stderr.log")
    from_log: dict[str, int] = defaultdict(int)
    for match in _FOLLOWING_REFUSAL.finditer(text):
        from_log[match.group(1)] += 1
    per_hour = {
        account: round(count / log_hours) if log_hours > 1 else count
        for account, count in from_log.items()
    }
    now = context.now.timestamp()
    tripped: dict[str, str] = {}
    with sqlite3.connect(
        f"file:{BROWSER_STATE / 'jobs.sqlite3'}?mode=ro", uri=True, timeout=5
    ) as db:
        rows = db.execute(
            "select key, value from settings where key like 'account_guard:%'"
        ).fetchall()
    for key, raw in rows:
        account = key.removeprefix("account_guard:")
        guard = json.loads(raw) or {}
        recent = sum(1 for at in guard.get("refusal_times") or [] if now - at < 3600)
        per_hour[account] = max(per_hour.get(account, 0), recent)
        if guard.get("tripped_at") is not None:
            tripped[account] = guard.get("tripped_reason") or ""
    return {
        "refusals_last_hour": {account: count for account, count in per_hour.items() if count},
        "tripped": tripped,
    }


def launch_agent(label: str, context: Context) -> dict[str, Any]:
    result = subprocess.run(
        ["launchctl", "print", f"gui/{os.getuid()}/{label}"],
        capture_output=True,
        text=True,
        timeout=context.control.command_timeout_seconds,
    )
    if result.returncode:
        return {"loaded": False, "pid": None, "last_exit": None}
    pid = re.search(r"^\s*pid = (\d+)", result.stdout, re.MULTILINE)
    last_exit = re.search(r"^\s*last exit code = (-?\d+)", result.stdout, re.MULTILINE)
    return {
        "loaded": True,
        "pid": int(pid.group(1)) if pid else None,
        "last_exit": int(last_exit.group(1)) if last_exit else None,
    }


def launch_agents(context: Context) -> dict[str, Any]:
    control = context.control
    agents = {
        label: launch_agent(label, context)
        for label in (*control.keep_alive_agents, *control.scheduled_agents)
    }
    retry_log = STATE / "notification-retry/retry.stdout.log"
    blocked = None
    retry_minutes = None
    if retry_log.exists():
        retry_minutes = (context.now.timestamp() - retry_log.stat().st_mtime) / 60
        lines = retry_log.read_text(encoding="utf-8", errors="replace").strip().splitlines()
        try:
            blocked = json.loads(lines[-1]).get("blocked") if lines else None
        except ValueError:
            blocked = None
    return {"agents": agents, "retry_log_minutes": retry_minutes, "retry_blocked": blocked}


def ingestion_processor(context: Context) -> dict[str, Any]:
    text, _hours = context.new_log_text(STATE / "ingestion/process.stderr.log")
    running = launch_agent("io.wat2do.ingestion.process", context)["pid"] is not None
    return {
        "running": running,
        "limit_lines": sum(1 for line in text.splitlines() if _LIMIT.search(line)),
    }


def title_svgs(context: Context) -> dict[str, Any]:
    """The API's title worker's status (`rust/src/ingestion/title_svgs.rs` `STATUS_FILE`):
    the featured events still waiting for a drawing the site can show, by the same
    featured rule the events feed marks them with."""
    try:
        status = json.loads((STATE / "ingestion/title_svgs.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"age_minutes": None, "limited": None, "waiting": []}

    def minutes(stamp: str | None) -> float | None:
        return None if stamp is None else _minutes_ago(stamp, context)

    return {
        "age_minutes": minutes(status.get("checked_at")),
        "limited": status.get("limited"),
        "waiting": [
            {
                "id": event["id"],
                "school": event["school"],
                "title": event["title"],
                "minutes": minutes(event["since"]),
                "problem": event.get("problem"),
            }
            for event in status.get("waiting", [])
        ],
    }


def source_checks(context: Context) -> dict[str, Any]:
    """Where the processor's checks of every listed source stand
    (`rust/src/ingestion/source_checks.rs` `STATUS_FILE`)."""
    path = STATE / "ingestion/source_checks.json"
    try:
        status = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        status = None
    return {
        "enabled": controlbox.source_checks.enabled,
        "age_minutes": None if status is None else _minutes_ago(status["checked_at"], context),
        "status": status,
    }


def site_files(context: Context) -> dict[str, dict[str, Any]]:
    """What the live site answers a visitor for each of the control box's files. A
    connection that fails is tried again; a file that gives no answer has no status."""
    answers: dict[str, dict[str, Any]] = {}
    with httpx.Client(
        transport=httpx.HTTPTransport(retries=2), timeout=context.control.command_timeout_seconds
    ) as client:
        for url in context.control.site_files:
            try:
                response = client.get(url)
            except httpx.TransportError:
                answers[url] = {"status": None, "content_type": None}
                continue
            content_type = response.headers.get("content-type", "").split(";")[0]
            answers[url] = {"status": response.status_code, "content_type": content_type}
    return answers


def awake_minutes(
    start: datetime, end: datetime, quiet_until_hour: int, quiet_from_hour: int = 24
) -> float:
    """Minutes from start to end, leaving out each Toronto night from `quiet_from_hour`
    the evening before (24 is midnight) to `quiet_until_hour`, when hardly any Instagram
    notification arrives."""
    start, end = start.astimezone(timezone.utc), end.astimezone(timezone.utc)
    minutes = (end - start).total_seconds() / 60
    day = start.astimezone(TORONTO).date()
    while day <= end.astimezone(TORONTO).date() + timedelta(days=1):
        night_start = (
            datetime.combine(day, time(0), TORONTO)
            if quiet_from_hour >= 24
            else datetime.combine(day - timedelta(days=1), time(quiet_from_hour), TORONTO)
        ).astimezone(timezone.utc)
        night_end = datetime.combine(day, time(quiet_until_hour), TORONTO).astimezone(timezone.utc)
        overlap = (min(end, night_end) - max(start, night_start)).total_seconds() / 60
        minutes -= max(0.0, overlap)
        day += timedelta(days=1)
    return minutes


def recorder(context: Context) -> dict[str, Any]:
    emulator = controlbox.instagram_emulator
    recorded = context.recorded()
    last = recorded.by_user
    last_digest = max(recorded.digest_by_account.values(), default=None)
    dispatch = json.loads((NOTIFICATION_LOG / "dispatch.json").read_text(encoding="utf-8"))
    any_last = max(last.values(), default=None)
    return {
        "last_any_minutes": None
        if any_last is None
        else (context.now - any_last).total_seconds() / 60,
        "awake_silence_minutes": None
        if any_last is None
        else awake_minutes(
            any_last,
            context.now,
            context.control.recorder_quiet_until_hour,
            context.control.recorder_quiet_from_hour,
        ),
        "user_hours": {
            user: (context.now - at).total_seconds() / 3600 for user, at in last.items()
        },
        "expected_users": sorted(set(emulator.android_user_by_school.values())),
        "digest_hours": None
        if last_digest is None
        else (context.now - last_digest).total_seconds() / 3600,
        "dispatch_waiting": len(dispatch.get("waiting") or []),
        "waiting": {
            key: reason
            for key, reason in account_waits(context).items()
            if key.startswith("android user ")
        },
    }


# Accounts the maintenance agent found silent for a reason only Tony can clear (an
# Instagram challenge), each {"reason", "until"}: until then account_notifications
# lists them as waiting (yellow) instead of starting the agent again and again. A key
# "<school> @<handle>" does the same for a claimed club the follows check lists,
# "<school> carousel" for a failed carousel the carousels check lists, and
# "<school> carousel <date>" for a posted carousel no longer on Instagram, and
# "android user <u>" for an Android user the recorder check finds quiet but clean.
# "login wall" does it for the post sweep and the silence it causes while Instagram shows
# its login page to logged-out reads, which nobody here can lift.
ACCOUNT_WAITS = STATE / "maintenance/account_waits.json"
LOGIN_WALL = "login wall"


def account_waits(context: Context) -> dict[str, str]:
    """The accounts in ``ACCOUNT_WAITS`` whose ``until`` is still ahead, each with its reason."""
    try:
        waits = json.loads(ACCOUNT_WAITS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        waits = {}
    waiting: dict[str, str] = {}
    for account, wait in waits.items() if isinstance(waits, dict) else ():
        try:
            until = datetime.fromisoformat(str(wait["until"]))
        except (KeyError, TypeError, ValueError):
            continue
        if until.tzinfo is not None and until > context.now:
            waiting[account] = str(wait.get("reason") or "waiting on Tony")[:200]
    return waiting


def account_notifications(context: Context) -> dict[str, Any]:
    """How long ago the recorder heard each school account on the emulator, whatever the
    notification (a post, a digest, a like, a message)."""
    emulator = controlbox.instagram_emulator
    excluded = set(context.control.account_silence_excluded)
    last = context.recorded().by_account
    accounts = {
        school_account_username(school): user
        for school, user in emulator.android_user_by_school.items()
    }
    waiting = account_waits(context)
    return {
        "accounts": {
            account: {
                "android_user": user,
                "hours": None
                if account not in last
                else (context.now - last[account]).total_seconds() / 3600,
            }
            for account, user in sorted(accounts.items())
            if account not in excluded
        },
        "waiting": waiting,
    }


def _minutes_ago(stamp: str, context: Context) -> float:
    return (context.now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))).total_seconds() / 60


def workflow(context: Context) -> dict[str, Any]:
    gh = shutil.which("gh", path=CLAUDE_CODE_PATH) or "gh"
    runs = json.loads(
        context.run(
            [
                gh,
                "run",
                "list",
                "--repo",
                controlbox.notification_recording.github_repo,
                "--workflow",
                context.control.workflow_file,
                "-L",
                "300",
                "--json",
                "status,conclusion,createdAt,updatedAt,displayTitle",
            ]
        )
    )
    return {
        "runs": [
            {
                "status": run["status"],
                "conclusion": run["conclusion"],
                "minutes_ago": _minutes_ago(run["createdAt"], context),
                "updated_minutes_ago": _minutes_ago(
                    run.get("updatedAt") or run["createdAt"], context
                ),
                # The notification agent's runs, on the emulator's runner, are named
                # "Handle <category> - <account>"; only the name's start is kept.
                "agent": str(run.get("displayTitle") or "").startswith("Handle "),
            }
            for run in runs
        ],
        "sweeps_yield_for": _sweeps_yield_for(),
    }


def _sweeps_yield_for() -> list[str]:
    """Schools whose fresh carousel the DM sweeps wait for; none when it cannot be read."""
    try:
        return sitting.sweeps_wait_for()
    except Exception:
        return []


def runners(context: Context) -> dict[str, str]:
    gh = shutil.which("gh", path=CLAUDE_CODE_PATH) or "gh"
    listed = json.loads(
        context.run(
            [gh, "api", f"repos/{controlbox.notification_recording.github_repo}/actions/runners"]
        )
    )
    return {runner["name"]: runner["status"] for runner in listed.get("runners", [])}


def notification_agent(context: Context) -> dict[str, int]:
    """Dispatches the notification agent ran in the window, and how many still ended in
    an error on their newest run.

    The retry agent reruns a failed run, so one dispatch can have several reports: an
    error a later rerun of the same dispatch handled (after a Claude usage limit reset,
    say) is not a message nobody answered. A dispatch is its school, category, sender and
    received time; the sender is only compared, never kept.
    """
    since = context.now - timedelta(hours=context.control.workflow_window_hours)
    newest: dict[tuple[str, ...], tuple[datetime, bool]] = {}
    for day in {since.astimezone(TORONTO).date(), context.local.date()}:
        path = STATE / f"notification-agent/{day.isoformat()}.jsonl"
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                row = json.loads(line)
                ended = datetime.fromisoformat(row["ended"])
            except (ValueError, KeyError, TypeError):
                continue
            if ended < since:
                continue
            report = row.get("report")
            failed = isinstance(report, dict) and report.get("case") == "error"
            # A report without its received time stands alone.
            fields = (
                "school",
                "category",
                "sender",
                "received_at" if row.get("received_at") else "ended",
            )
            key = tuple(str(row.get(field, "")) for field in fields)
            if key not in newest or ended >= newest[key][0]:
                newest[key] = (ended, failed)
    errors = sum(failed for _, failed in newest.values())
    return {"reports": len(newest), "errors": errors}


def _logged_in(user: int, adb: str, context: Context) -> set[str]:
    """Usernames in the Instagram app's saved logins on one Android user; the file's
    other keys (one-tap nonces) are never kept or printed."""
    package = controlbox.instagram_emulator.instagram_package
    prefs = f"/data/user/{user}/{package}/shared_prefs/{package}_preferences.xml"
    text = context.run(
        [adb, "-s", controlbox.instagram_emulator.serial, "shell", f"su 0 cat {prefs}"]
    )
    found = re.search(r'<string name="user_access_map">(.*?)</string>', text, re.DOTALL)
    if not found:
        return set()
    return {
        entry.get("user_info", {}).get("username", "")
        for entry in json.loads(html.unescape(found.group(1)))
    }


def emulator(context: Context) -> dict[str, Any]:
    control = controlbox.instagram_emulator
    adb = adb_path()
    try:
        state = context.run([adb, "-s", control.serial, "get-state"], timeout=15).strip()
    except (RuntimeError, subprocess.SubprocessError, OSError) as error:
        state = f"unreachable: {error}"
    missing: list[str] = []
    if state == "device":
        expected: dict[int, list[str]] = defaultdict(list)
        for school, user in control.android_user_by_school.items():
            expected[user].append(school_account_username(school))
        for user, accounts in sorted(expected.items()):
            logged_in = _logged_in(user, adb, context)
            missing += [account for account in accounts if account not in logged_in]
    cpu = None
    for line in context.run(["ps", "-axww", "-o", "%cpu=,command="]).splitlines():
        if "qemu-system" in line and control.avd_name in line:
            cpu = float(line.split()[0])
    restarts = 0
    restarts_log = STATE / "instagram-emulator-restarts.log"
    if restarts_log.exists():
        since = context.now - timedelta(hours=24)
        for line in restarts_log.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                restarts += datetime.fromisoformat(line.split(" ", 1)[0]) >= since
            except ValueError:
                continue
    # A logged-out account waiting on Tony (a checkpoint the agent may not clear) is
    # yellow, so it does not start the agent again every debounce window.
    waits = account_waits(context)
    return {
        "adb_state": state,
        "missing_logins": sorted(account for account in missing if account not in waits),
        "waiting_logins": {
            account: waits[account] for account in sorted(missing) if account in waits
        },
        "qemu_cpu_percent": cpu,
        "restarts_24h": restarts,
    }


def host(context: Context) -> dict[str, float]:
    swap = context.run(["sysctl", "-n", "vm.swapusage"])
    used = re.search(r"used = ([\d.]+)([MG])", swap)
    used_gb = 0.0 if not used else float(used.group(1)) / (1024 if used.group(2) == "M" else 1)
    return {"disk_free_gb": shutil.disk_usage(Path.home()).free / 1024**3, "swap_used_gb": used_gb}


def app_serials(context: Context) -> dict[str, Any]:
    """How far launchservicesd's app serial number has climbed (every process that checks
    in, each osascript run included, takes one), and whether System Events sits stopped,
    as every app opened after the number runs out does."""
    lines = context.run(
        [
            "/usr/bin/log",
            "show",
            "--style",
            "compact",
            "--last",
            "5m",
            "--predicate",
            'process == "launchservicesd" AND eventMessage CONTAINS "CHECKIN:0x0-0x"',
        ]
    )
    serials = [int(low, 16) for low in re.findall(r"CHECKIN:0x0-0x([0-9a-f]+)", lines)]
    processes = context.run(["ps", "-Axo", "stat=,comm="]).splitlines()
    return {
        "used_percent": serials[-1] / 2**32 * 100 if serials else None,
        "system_events_stopped": any(
            line.startswith("T") and line.endswith("/System Events") for line in processes
        ),
    }


def sittings(context: Context) -> dict[str, Any]:
    day = _sitting_day(context)
    # A first pass (the song, `left_for_later`) is a sitting too: with many carousels
    # waiting, the first passes run past the check hour before any school's later sitting
    # marks it `sat` (2026-12-09: 20 carousels, first passes 9:36 to 13:05).
    sat = list(dict.fromkeys([*day.get("sat", []), *day.get("left_for_later", {})]))
    failed = 0
    log = STATE / f"instagram-sittings/{context.local.date().isoformat()}.jsonl"
    if log.exists():
        for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                failed += json.loads(line).get("ok") is False
            except ValueError:
                continue
    return {
        "hour": context.local.hour,
        "sat": sat,
        # Schools with something to do; the others get no sitting (``sitting.due``).
        "due": sitting.left_to_do(context.now),
        "failed_moves": failed,
        "resting": notification.resting(now=context.now),
    }


def _probe(login: str, context: Context) -> str:
    """Ask one Claude login for one word: ok, limited, logged out or failing."""
    executable = shutil.which("claude", path=CLAUDE_CODE_PATH)
    if executable is None:
        return "missing (Claude Code is not installed)"
    environment = claude_environment()
    environment["PATH"] = CLAUDE_CODE_PATH
    environment = on_login(environment, login)
    workdir = tempfile.mkdtemp(prefix="wat2do-maintenance-probe-")
    started = monotonic()
    try:
        result = subprocess.run(
            [
                executable,
                "-p",
                "--model",
                context.control.probe_model,
                "--tools",
                "",
                "--safe-mode",
                "--no-session-persistence",
                "--output-format",
                "json",
            ],
            input="Reply with the single word ok.",
            cwd=workdir,
            env=environment,
            capture_output=True,
            text=True,
            timeout=context.control.probe_timeout_seconds,
        )
    except subprocess.TimeoutExpired:
        record_run(
            "claude-probe", context.control.probe_model, environment, {}, ok=False, started=started
        )
        return "failing (no answer in time)"
    finally:
        remove_run_folder(workdir)
        shutil.rmtree(workdir, ignore_errors=True)
    printed = printed_result(result.stdout)
    answer = _probe_answer(printed, result)
    record_run(
        "claude-probe",
        context.control.probe_model,
        environment,
        printed,
        ok=answer == "ok",
        limited=answer.startswith("limited"),
        started=started,
    )
    return answer


def _probe_answer(printed: dict, result: subprocess.CompletedProcess[str]) -> str:
    words = f"{printed.get('result') or ''} {result.stderr[-300:]}"
    if printed.get("api_error_status") == 429:
        return f"limited ({printed.get('result') or 'usage limit'})"
    if logged_out(printed) or "not logged in" in words.lower() or "/login" in words:
        return "logged out"
    if result.returncode or printed.get("is_error"):
        return f"failing (exit {result.returncode})"
    return "ok"


def claude_logins(context: Context) -> dict[str, str]:
    """Each login agents fail over between, by its folder."""
    return {login: _probe(login, context) for login in CLAUDE_LOGINS}
