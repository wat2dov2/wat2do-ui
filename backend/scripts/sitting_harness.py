#!/usr/bin/env python3
"""End-to-end test of the daily sitting on the hidden test school (testu).

The gate before any change to the sitting (its code, its ``ig`` moves or its prompt in
``~/wat2do-data/prompts/instagram_sessions/sitting_prompt.md``) reaches the school
accounts (Tony, 2026-12-02, after the morning's carousels went up without songs).

One command, from ``backend/`` on the Mac:
``.venv/bin/python scripts/sitting_harness.py [--draft-from <school>] [--verify-only]
[--prompts-dir <folder>] [--first-pass] [--positions-slide <url>]``. ``--prompts-dir`` runs the sitting with a candidate copy of the
prompts folder, so a prompt change is tested on testu before the live folder (which every
production sitting reads) has it.

1. Draft: today's carousel of ``--draft-from`` (by default the newest one posted today
   with at least the minimum slides) is copied to testu as a ready draft, its slides
   the ones already drawn for it; a testu draft left from an earlier test today is saved
   to the report folder and replaced. ``--positions-slide`` gives the draft the image of a
   positions slide when the copied carousel posted none, so a full carousel of eleven
   images can be tested on any day. ``test_account`` stands in for the Graph API,
   which the test account has no connection to: its ``ig prepare`` and ``ig record post``
   let the sitting post the draft in the app by hand, as on a real account, and while
   ``post_through_api`` is on its ``ig post`` posts it through the composer from code.
2. Sitting: under the emulator's lock the app is switched to the test account
   (angrygooseinuw, Android user 12) and the real sitting runs, with the real prompt,
   model and ``ig`` moves, exactly as the worker runs it (``sitting.run``).
   With ``--first-pass`` the draft is posted first, as the morning post puts it up, and
   the sitting runs as the worker runs it while other carousels wait: a first pass (the
   edit and the story only), checked on screen to have left the like and the GIF, then
   the school's later sitting for the rest.
3. Checks: the post is opened on the emulator and every step is checked from what the
   screen shows (song and place in the post's header, the like, the repost, the GIF
   comment, the club tags, our story), each with its screenshot and the elements read;
   the database row, the sitting's report, every move's timing and error and the Claude
   run's denied tool calls complete the checklist. The test account's story shares its
   stand-in posts (``hidden_school_accounts`` ``story_posts``), never a real club's.
4. Account Status: still under the lock, the worker's evening read
   (``status_pass.run``) reads and stores the test account's Account Status, which the
   sitting itself no longer reads.
5. Timings: the sitting's minutes (with ``--first-pass``, the first pass's too), and the
   story phase's minutes in all and per story.

The report folder (``~/.local/state/wat2do/agent-tests/sitting-<time>/``) holds
``report.json``, ``report.html``, every screenshot of the check, and a copy of the
sitting's own run folder (its screenshots and Claude transcript). The summary and the
folder are printed; the exit code is 0 only when every check passed.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from curl_cffi import requests  # noqa: E402

from core.controlbox import controlbox  # noqa: E402
from core.database import get_sb  # noqa: E402
from core.prompts import DIR_VARIABLE, prompts_dir  # noqa: E402
from core.tables import (  # noqa: E402
    INSTAGRAM_ACCOUNT_STATUS,
    INSTAGRAM_PUBLISH_BATCHES,
    INSTAGRAM_PUBLISH_ITEMS,
    SCHOOLS,
)
from services.claude_code import KEPT_RUNS  # noqa: E402
from services.instagram_accounts import android_user, school_account_username  # noqa: E402
from services.instagram_emulator.device import (  # noqa: E402
    EmulatorDevice,
    EmulatorError,
    Node,
    exclusive,
)
from services.instagram_publishing import stories  # noqa: E402
from services.instagram_sessions import moves, sitting, status_pass, test_account  # noqa: E402
from services.instagram_sessions.notification import waiting_for_emulator  # noqa: E402

TEST_SCHOOL = "testu"
REPORTS = Path.home() / ".local/state/wat2do/agent-tests"
MOVES_LOG = Path.home() / ".local/state/wat2do/instagram-sittings"
CLAUDE_RUNS = Path.home() / ".local/state/wat2do/claude-runs"
BATCH_COLUMNS = (
    "caption,caption_intro,cover_body,window_start,window_end,sticker_selections,"
    "published_cover_url,published_outro_url,published_positions_url"
)
# How long the app gets to draw a screen the check opened.
SETTLE_SECONDS = 4
# The test account's posts have no link, and its profile can show an older post first for
# half an hour, even pulled down (2026-12-26: a check read the test before's post, whose
# cover was the same), so the check looks at the opened post's age and starts afresh.
_OPEN_ATTEMPTS = 3
_POST_HEADER = re.compile(r"^\S+ posted an? ")
_AGE = re.compile(r"\b(\d+) (second|minute|hour|day)s? ago")
_UNIT_MINUTES = {"second": 1 / 60, "minute": 1, "hour": 60, "day": 24 * 60}
_AGE_SLACK_MINUTES = 3
REPORT_KEYS = {"posted", "finished", "stories", "claims_sent", "problems"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--draft-from", help="the school whose posted carousel to copy")
    parser.add_argument(
        "--draft-date",
        help="copy a carousel posted that day (YYYY-MM-DD; today by default), such as "
        "yesterday's before today's carousels are up",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="only check the newest carousel on the emulator, with no sitting",
    )
    parser.add_argument(
        "--school",
        default=TEST_SCHOOL,
        help="with --verify-only, check this school's carousel instead (read-only)",
    )
    parser.add_argument(
        "--prompts-dir",
        type=Path,
        help="a candidate copy of the prompts folder for this test sitting",
    )
    parser.add_argument(
        "--first-pass",
        action="store_true",
        help="post the draft first, then run a first pass (edit and story) and the later "
        "sitting, as the worker does while several carousels wait",
    )
    parser.add_argument(
        "--positions-slide",
        help="the image (its address) testu's draft posts last, as its positions slide",
    )
    args = parser.parse_args()
    if args.prompts_dir is not None:
        prompt = args.prompts_dir / "instagram_sessions/sitting_prompt.md"
        if not prompt.is_file():
            parser.error(f"{prompt} does not exist")
        os.environ[DIR_VARIABLE] = str(args.prompts_dir.resolve())
    if args.school != TEST_SCHOOL and not args.verify_only:
        parser.error("a sitting runs only on the test school; use --verify-only to check another")
    school = args.school
    folder = REPORTS / f"sitting-{school}-{datetime.now().strftime('%Y-%m-%d-%H%M%S')}"
    folder.mkdir(parents=True)
    started = datetime.now(timezone.utc)
    result: dict[str, Any] = {
        "started": started.isoformat(),
        "folder": str(folder),
        "prompts_dir": str(prompts_dir()),
        "prompt_sha256": hashlib.sha256(
            (prompts_dir() / "instagram_sessions/sitting_prompt.md").read_bytes()
        ).hexdigest(),
    }
    if not args.verify_only:
        result["draft"] = clone_draft(
            args.draft_from, folder, args.draft_date, args.positions_slide
        )
    user = android_user(school)
    with waiting_for_emulator(), exclusive():
        result["lock_held_at"] = datetime.now(timezone.utc).isoformat()
        device = EmulatorDevice()
        device.use_android_user(user)
        device.use_account(user, school_account_username(school))
        if not args.verify_only:
            result["posts_before"] = post_count(device, school, user, folder)
            if args.first_pass:
                result["first_pass"] = first_pass(device, school, user, folder)
                device.use_android_user(user)
                device.use_account(user, school_account_username(school))
            result["report"] = sitting.run(device, school)
            result["sitting_ended_at"] = datetime.now(timezone.utc).isoformat()
            device.use_android_user(user)
        result["screen_checks"] = check_on_screen(
            device, school, user, folder, newest_batch(school)
        )
        if not args.verify_only:
            result["status_read"] = status_pass.run(device, school)
        device.release_screen()
    result["batch"] = newest_batch(school)
    result["account_status"] = stored_account_status(school, started, folder)
    result["moves"] = moves_since(school, started)
    result["timings"] = timings(result)
    result["claude_runs"] = claude_runs_since(started)
    result["run_folder"] = copy_run_folder(started, folder)
    result["public_post"] = public_post((result["batch"] or {}).get("permalink"))
    result["checks"] = checklist(school, result)
    (folder / "report.json").write_text(json.dumps(result, indent=2, default=str))
    write_html(result, folder / "report.html")
    failed = [check for check in result["checks"] if check["ok"] is False]
    for check in result["checks"]:
        print(f"{_verdict(check['ok'])}  {check['name']}: {check['detail']}")
    print(f"timings: {json.dumps(result['timings'])}")
    print(f"\n{len(result['checks']) - len(failed)}/{len(result['checks'])} passed. {folder}")
    return 1 if failed else 0


# --- the draft -------------------------------------------------------------------


def clone_draft(
    source: str | None, folder: Path, day: str | None = None, positions_slide: str | None = None
) -> dict[str, Any]:
    """Copy a carousel already drawn today (or on ``day``) to testu as today's ready draft,
    with ``positions_slide`` as its positions slide when given."""
    today = datetime.now(sitting.TORONTO).date().isoformat()
    original = _source_batch(source, day or today)
    testu_id = _school_id(TEST_SCHOOL)
    old = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select("*")
        .eq("account_key", TEST_SCHOOL)
        .eq("local_date", today)
        .eq("batch_kind", "events")
        .execute()
        .data
    )
    if old:
        (folder / "replaced-testu-batch.json").write_text(json.dumps(old, default=str))
        get_sb().table(INSTAGRAM_PUBLISH_BATCHES).delete().eq("id", old[0]["id"]).execute()
    row = {key: original[key] for key in BATCH_COLUMNS.split(",")}
    if positions_slide:
        row["published_positions_url"] = positions_slide
    batch = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .insert(
            {
                **row,
                "account_key": TEST_SCHOOL,
                "school_id": testu_id,
                "local_date": today,
                "status": "ready_for_review",
                "batch_kind": "events",
            }
        )
        .execute()
        .data[0]
    )
    items = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_ITEMS)
        .select("event_id,position,published_asset_url")
        .eq("batch_id", original["id"])
        .order("position")
        .execute()
        .data
    )
    get_sb().table(INSTAGRAM_PUBLISH_ITEMS).insert(
        [{**item, "batch_id": batch["id"], "account_key": TEST_SCHOOL} for item in items]
    ).execute()
    others = ("published_cover_url", "published_outro_url", "published_positions_url")
    return {
        "batch_id": batch["id"],
        "copied_from": original["id"],
        "slides": len(items),
        "images": len(items) + sum(bool(row[key]) for key in others),
    }


def _source_batch(source: str | None, day: str) -> dict[str, Any]:
    query = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(f"id,account_key,{BATCH_COLUMNS}")
        .eq("local_date", day)
        .eq("status", "published")
        .eq("batch_kind", "events")
        .neq("account_key", TEST_SCHOOL)
        .order("published_at", desc=True)
    )
    if source:
        query = query.eq("account_key", source)
    minimum = controlbox.instagram_publishing.minimum_event_slides
    for batch in query.execute().data or []:
        items = (
            get_sb()
            .table(INSTAGRAM_PUBLISH_ITEMS)
            .select("published_asset_url")
            .eq("batch_id", batch["id"])
            .execute()
            .data
            or []
        )
        drawn = batch["published_cover_url"] and all(i["published_asset_url"] for i in items)
        if len(items) >= minimum and drawn:
            return dict(batch)
    raise SystemExit(f"No carousel posted on {day} to copy{f' from {source}' if source else ''}")


def _school_id(slug: str) -> int:
    return int(get_sb().table(SCHOOLS).select("id").eq("slug", slug).execute().data[0]["id"])


def newest_batch(school: str) -> dict[str, Any] | None:
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(
            "id,status,permalink,published_at,music_status,music_track,music_attempts,"
            "music_error,story_status,story_error"
        )
        .eq("account_key", school)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
        .data
    )
    return dict(rows[0]) if rows else None


# --- what the screen shows ---------------------------------------------------------


def check_on_screen(
    device: EmulatorDevice,
    school: str,
    user: int,
    folder: Path,
    batch: dict[str, Any] | None = None,
    prefix: str = "",
) -> dict[str, Any]:
    """Open the account's post (by its link when the batch has one, else the grid's
    newest, from a fresh start of the app while that one is not as old as the batch) and
    its story, and keep what each shows."""
    permalink = (batch or {}).get("permalink")
    published_at = (batch or {}).get("published_at")
    account = school_account_username(school)
    seen: dict[str, Any] = {}
    try:
        for _ in range(_OPEN_ATTEMPTS):
            _open_profile(device, user, account)
            seen["profile"] = _keep(device, folder, f"{prefix}profile")
            if permalink and "/p/" in permalink:
                # The app's profile page can be minutes stale (2026-12-02 19:49: it still
                # showed 30 posts and the day-old post first after the new one went up).
                device.open_instagram(user, permalink)
            else:
                newest = _newest_post(device.screen())
                if newest is None:
                    seen["error"] = "No post in the profile grid"
                    return seen
                device.tap(newest)
            time.sleep(SETTLE_SECONDS)
            seen["post"] = _keep(device, folder, f"{prefix}post")
            seen["post"]["texts"] = _first_post(seen["post"]["texts"])
            if published_at is None or _age_fits(seen["post"], published_at):
                break
            device.reset_app(user)
        comments = _node(device.screen(), "Comment")
        if comments is not None:
            device.tap(comments)
            time.sleep(SETTLE_SECONDS)
            seen["comments"] = _keep(device, folder, f"{prefix}comments")
            device.back()
        device.open_instagram(user, f"https://www.instagram.com/stories/{account}/")
        time.sleep(SETTLE_SECONDS)
        seen["story"] = _keep(device, folder, f"{prefix}story")
        device.back()
    except EmulatorError as exc:
        seen["error"] = str(exc)
    return seen


def first_pass(device: EmulatorDevice, school: str, user: int, folder: Path) -> dict[str, Any]:
    """Post the draft as the morning post does (the test account's stand-in), run the
    sitting's first pass on it, and look at the post after it: the song set, no story, no
    like and no GIF comment yet."""
    started = datetime.now(timezone.utc)
    seen: dict[str, Any] = {"posted": test_account.run("publish-draft", school)}
    seen["report"] = sitting.run(device, school, first_pass=True)
    seen["ended_at"] = datetime.now(timezone.utc).isoformat()
    seen["minutes"] = round((datetime.now(timezone.utc) - started).total_seconds() / 60, 2)
    seen["moves"] = moves_since(school, started)
    seen["batch"] = newest_batch(school)
    device.use_android_user(user)
    seen["screen"] = check_on_screen(device, school, user, folder, seen["batch"], "first-pass-")
    return seen


def post_count(device: EmulatorDevice, school: str, user: int, folder: Path) -> int | None:
    """The profile's post count, read before the sitting so the check can tell a post
    that never went up (2026-12-02: a by-hand Share left no new post while the agent
    went on finishing the day-old one)."""
    _open_profile(device, user, school_account_username(school))
    return _posts(_keep(device, folder, "profile-before")["texts"])


def _first_post(texts: list[str]) -> list[str]:
    """What the opened post shows, without the posts listed under it."""
    headers = [n for n, text in enumerate(texts) if _POST_HEADER.search(text)]
    return texts[: headers[1]] if len(headers) > 1 else texts


def _age_fits(post: dict[str, Any], published_at: str) -> bool:
    """The post on screen went up when the batch did, give or take the unit it is shown in."""
    shown = next((match for text in post["texts"] if (match := _AGE.search(text))), None)
    if shown is None:
        return False
    unit = _UNIT_MINUTES[shown.group(2)]
    age = datetime.fromisoformat(post["at"]) - datetime.fromisoformat(published_at)
    return abs(int(shown.group(1)) * unit - age.total_seconds() / 60) <= unit + _AGE_SLACK_MINUTES


def _open_profile(device: EmulatorDevice, user: int, account: str) -> None:
    """The profile, pulled down once so the app shows it fresh, not from its cache."""
    device.open_instagram(user, f"https://www.instagram.com/{account}/")
    time.sleep(SETTLE_SECONDS)
    device.fling_up()
    time.sleep(SETTLE_SECONDS)


def _posts(texts: list[str]) -> int | None:
    for text in texts:
        match = re.fullmatch(r"([\d,]+)\s*posts", text.strip())
        if match:
            return int(match.group(1).replace(",", ""))
    return None


def _keep(device: EmulatorDevice, folder: Path, name: str) -> dict[str, Any]:
    """What the screen says, with its picture. A screen that is still opening can list no
    text at all (a story on a busy Mac, 2026-12-26), so it is read again."""
    for _ in range(_OPEN_ATTEMPTS):
        nodes = device.screen()
        texts = [text for node in nodes for text in (node.text, node.description) if text]
        if texts:
            break
        time.sleep(SETTLE_SECONDS)
    (folder / f"check-{name}.png").write_bytes(device.screenshot())
    at = datetime.now(timezone.utc).isoformat()
    return {"screenshot": f"check-{name}.png", "texts": texts, "at": at}


def _newest_post(nodes: list[Node]) -> Node | None:
    """The profile grid's first post (row 1, column 1)."""
    for node in nodes:
        if "row 1, column 1" in node.description.lower():
            return node
    return None


def _node(nodes: list[Node], label: str) -> Node | None:
    return next((node for node in nodes if node.description == label or node.text == label), None)


def stored_account_status(school: str, started: datetime, folder: Path) -> dict[str, Any] | None:
    """Today's ``instagram_account_status`` row of the school, with the Account Status
    screen the move kept copied into the report folder."""
    rows = (
        get_sb()
        .table(INSTAGRAM_ACCOUNT_STATUS)
        .select("checked_on,checked_at,account,status,headline,summary,items")
        .eq("school_id", _school_id(school))
        .order("checked_at", desc=True)
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        return None
    row = dict(rows[0])
    row["fresh"] = datetime.fromisoformat(row["checked_at"]) >= started
    screen = moves.ACCOUNT_STATUS_DIR / str(row["checked_on"]) / f"{school}.png"
    if screen.exists():
        shutil.copy(screen, folder / "check-account-status.png")
        row["screenshot"] = "check-account-status.png"
    return row


# --- logs ---------------------------------------------------------------------------


def moves_since(school: str, started: datetime) -> list[dict[str, Any]]:
    path = MOVES_LOG / f"{datetime.now(sitting.TORONTO).date().isoformat()}.jsonl"
    rows = []
    for entry in _json_lines(path):
        if entry.get("school") == school and (entry.get("ended") or "") >= started.isoformat():
            rows.append(entry)
    return rows


def claude_runs_since(started: datetime) -> list[dict[str, Any]]:
    path = CLAUDE_RUNS / f"{datetime.now().date().isoformat()}.jsonl"
    runs = []
    for entry in _json_lines(path):
        when = str(entry.get("ended") or entry.get("at") or entry.get("started") or "")
        if entry.get("job") == "sitting" and when >= started.isoformat()[:19]:
            runs.append(entry)
    return runs


def _json_lines(path: Path) -> list[dict[str, Any]]:
    """Each line of a JSON-lines log, skipping one that two writers interleaved."""
    entries = []
    for line in path.read_text().splitlines() if path.exists() else []:
        try:
            entries.append(json.loads(line))
        except ValueError:
            continue
    return entries


def copy_run_folder(started: datetime, folder: Path) -> str | None:
    day = KEPT_RUNS / datetime.now().date().isoformat()
    # The harness holds the emulator, so the only sitting since it started is its own.
    runs = [path for path in day.glob("sitting-*") if path.stat().st_mtime >= started.timestamp()]
    if not runs:
        return None
    newest = max(runs, key=lambda path: path.stat().st_mtime)
    shutil.copytree(newest, folder / "run", dirs_exist_ok=True)
    return str(newest)


# --- timings -------------------------------------------------------------------------


def timings(result: dict[str, Any]) -> dict[str, Any]:
    """The sitting's minutes (lock taken to the sitting's end, the draft's post through the
    composer included), and the story phase's: from ``ig record stories --started`` to the
    ``ig record stories --shared`` after the last share, in all and per story shared."""

    def minutes(start: str | None, end: str | None) -> float | None:
        if not start or not end:
            return None
        delta = datetime.fromisoformat(end) - datetime.fromisoformat(start)
        return round(delta.total_seconds() / 60, 2)

    recorded = [
        (move, move.get("result") or {})
        for move in result.get("moves", [])
        if move.get("move") == "record" and move.get("ok")
    ]
    started = next((m for m, r in recorded if r.get("recorded") == "stories started"), None)
    done = next(
        (r | {"ended": m["ended"]} for m, r in recorded if r.get("recorded") == "stories"), None
    )
    story_minutes = minutes((started or {}).get("started"), (done or {}).get("ended"))
    shared = int((done or {}).get("shared") or 0)
    return {
        "first_pass_minutes": (result.get("first_pass") or {}).get("minutes"),
        "sitting_minutes": minutes(result.get("lock_held_at"), result.get("sitting_ended_at")),
        "stories_minutes": story_minutes,
        "stories_shared": shared,
        "minutes_per_story": round(story_minutes / shared, 2) if story_minutes and shared else None,
    }


# --- the checklist -------------------------------------------------------------------


def checklist(school: str, result: dict[str, Any]) -> list[dict[str, Any]]:
    batch = result.get("batch") or {}
    seen = result.get("screen_checks") or {}
    post = " | ".join((seen.get("post") or {}).get("texts", []))
    comments = " | ".join((seen.get("comments") or {}).get("texts", []))
    story = seen.get("story") or {}
    report = result.get("report") or {}
    track = str(batch.get("music_track") or "")
    title = track.split(" by ")[0] if track else ""
    place = moves.planned_place(school, SimpleNamespace(name=_school_name(school)))
    gifs = [
        move.get("result") or {}
        for move in result.get("moves", [])
        if move.get("move") == "record" and (move.get("result") or {}).get("recorded") == "gif"
    ]
    failures = [move for move in result.get("moves", []) if move.get("ok") is False]
    denied = [run for run in result.get("claude_runs", []) if run.get("denied")]
    public = result.get("public_post") or {}
    before = result.get("posts_before")
    after = _posts((seen.get("profile") or {}).get("texts", []))
    checks = [
        ("posted", batch.get("status") == "published", f"batch {batch.get('status')}"),
        (
            "the posted carousel on screen",
            bool(seen.get("post"))
            and bool(batch.get("published_at"))
            and _age_fits(seen["post"], batch["published_at"]),
            f"posted {batch.get('published_at')}; an older post says nothing of this one",
        ),
        ("song recorded", batch.get("music_status") == "added", track or "no song"),
        ("song on the post", bool(title) and title in post, f"looked for {title!r}"),
        (
            "place on the post",
            place in post or place in str(public.get("location")),
            f"looked for {place!r}; Instagram lists {public.get('location')!r}",
        ),
        ("liked", "Liked" in post.split(" | "), "the like button reads Liked"),
        # The repost button reads "Repost" before and after; only its icon changes.
        (
            "reposted",
            None,
            "look at the check mark on the repost icon in check-post.png",
        ),
        _club_tags_check(school, result.get("public_post")),
        (
            "GIF comment",
            "Author" in comments and "Reply" in comments,
            "a comment of ours in the comments sheet",
        ),
        (
            "GIF recorded as seen on screen",
            any(gif.get("posted") for gif in gifs) if "report" in result else None,
            f"ig record gif: {gifs}" if gifs else "no ig record gif",
        ),
        _story_check(school, batch, story, result.get("moves", [])),
    ]
    if "report" in result:
        checks.append(_account_status_check(school, result))
        checks += [
            (
                "a new post on the profile",
                before is not None and after == before + 1,
                f"{before} posts before, {after} after",
            ),
            _images_check(result["draft"]["images"], post),
            ("report schema", REPORT_KEYS <= set(report), f"keys {sorted(report)}"),
            ("no failed moves", not failures, f"{len(failures)} failed"),
            ("no denied tool calls", not denied, f"{len(denied)} runs with denials"),
        ]
    if "first_pass" in result:
        checks += _first_pass_checks(result["first_pass"])
    return [
        {"name": name, "ok": None if ok is None else bool(ok), "detail": detail}
        for name, ok, detail in checks
    ]


def _images_check(drawn: int, post: str) -> tuple[str, bool, str]:
    """The post shows every image of the draft ("Photo 1 of 11 by ...")."""
    shown = re.search(r"(?:Photo|Video) \d+ of (\d+) ", post)
    count = int(shown.group(1)) if shown else None
    return ("every image on the post", count == drawn, f"{count} shown, {drawn} drawn")


def _first_pass_checks(seen: dict[str, Any]) -> list[tuple[str, bool | None, str]]:
    """The first pass set the song and left the story, the like, the GIF and the repost
    for the later sitting."""
    batch = seen.get("batch") or {}
    screen = seen.get("screen") or {}
    post = (screen.get("post") or {}).get("texts", [])
    comments = " | ".join((screen.get("comments") or {}).get("texts", []))
    recorded = [
        (move.get("result") or {}).get("recorded")
        for move in seen.get("moves", [])
        if move.get("move") == "record" and move.get("ok")
    ]
    return [
        ("first pass: posted first", batch.get("status") == "published", str(seen.get("posted"))),
        (
            "first pass: song recorded",
            batch.get("music_status") == "added" and "song" in recorded,
            str(batch.get("music_track") or "no song"),
        ),
        ("first pass: no story yet", "stories" not in recorded, f"records {recorded}"),
        ("first pass: no like yet", "Liked" not in post, "the like button does not read Liked"),
        (
            "first pass: no GIF yet",
            "gif" not in recorded and "Author" not in comments,
            "no ig record gif and no comment of ours",
        ),
        (
            "first pass: repost left",
            None,
            "look at the repost icon in first-pass-post.png (no check mark)",
        ),
    ]


def _account_status_check(school: str, result: dict[str, Any]) -> tuple[str, bool, str]:
    """The sitting no longer reads the Account Status (2026-12-04): the worker's evening
    pass does (``status_pass``). Its read on the test account succeeded and stored a row
    during this test, with every area read and the account's own name, and the sitting
    itself ran no ``ig account-status``."""
    reads = [move for move in result.get("moves", []) if move.get("move") == "account-status"]
    by_pass = [move for move in reads if move.get("by") == "status pass"]
    by_sitting = [move for move in reads if move.get("by") != "status pass"]
    row = result.get("account_status") or {}
    items = row.get("items") or []
    ok = (
        len(by_pass) == 1
        and bool(by_pass[0].get("ok"))
        and not by_sitting
        and bool(row.get("fresh"))
        and row.get("account") == school_account_username(school)
        and row.get("status") in ("clear", "restricted", "unknown")
        and bool(items)
    )
    detail = (
        f"evening pass reads {[m.get('ok') for m in by_pass]}, sitting reads {len(by_sitting)}; "
        f"stored {row.get('status')!r} at {row.get('checked_at')} ({row.get('headline')!r}; "
        f"{[(item.get('name'), item.get('state')) for item in items]})"
    )
    return ("account status read by the evening pass, not the sitting", ok, detail)


def _story_check(
    school: str, batch: dict[str, Any], story: dict[str, Any], moves: list[dict[str, Any]]
) -> tuple[str, bool | None, str]:
    """A school's events go to its story. The test school's carousels reuse real clubs'
    events, which must never be shared from the test account (Tony, 2026-12-02), so it
    shares only its stand-in posts (``story_posts``, Instagram's own) and every one of
    them must have gone up; with none configured, any share fails the test."""
    shares = [
        move.get("result") or {}
        for move in moves
        if move.get("move") in ("record", "stories")
        and (move.get("result") or {}).get("recorded", "").startswith("stories")
    ]
    hidden = controlbox.instagram_emulator.hidden_school_accounts.get(school)
    if hidden is not None and not hidden.story_posts:
        return (
            "no story shared on the test account",
            not shares and batch.get("story_status") != "posted",
            f"story_status {batch.get('story_status')}, story records {shares}",
        )
    if hidden is not None:
        planned = stories.original_posts(batch["id"]) if batch.get("id") else []
        done = [share for share in shares if share.get("recorded") == "stories"]
        return (
            "story: only the test account's stand-in posts, all shared",
            planned == list(hidden.story_posts)
            and batch.get("story_status") == "posted"
            and not batch.get("story_error")
            and len(done) == 1
            and done[0].get("shared") == done[0].get("of") == len(hidden.story_posts)
            and bool(story.get("texts")),
            f"planned {planned}; story_status {batch.get('story_status')} "
            f"({batch.get('story_error')!r}); story records {shares}",
        )
    return (
        "story",
        batch.get("story_status") == "posted" and bool(story.get("texts")),
        f"story_status {batch.get('story_status')}",
    )


def _club_tags_check(school: str, public: dict[str, Any] | None) -> tuple[str, bool | None, str]:
    """A school's post carries its clubs' tags; the test school's carries none at all: its
    carousels reuse real clubs' slides, and a real club must never be tagged on a test
    post (Tony, 2026-12-02), so any tag there fails the test."""
    if not public or "tags" not in public:
        return ("club tags", None, "the public post could not be read")
    tags = public["tags"] or []
    if school in controlbox.instagram_emulator.hidden_school_accounts:
        mentions = public.get("mentions") or []
        return (
            "no club tagged or mentioned on the test post",
            not tags and not mentions,
            f"tags {tags}, caption mentions {mentions}",
        )
    return ("club tags", bool(tags), f"Instagram lists {tags}")


def _verdict(ok: bool | None) -> str:
    return "LOOK" if ok is None else "PASS" if ok else "FAIL"


def public_post(permalink: str | None) -> dict[str, Any] | None:
    """The post's place and tagged accounts as Instagram serves them logged out (the
    public post page, read the way ingestion reads posts), or None without a post link."""
    match = re.search(r"/p/([\w-]+)", permalink or "")
    if not match:
        return None
    code = match.group(1)
    page = requests.get(f"https://www.instagram.com/p/{code}/", impersonate="chrome", timeout=30)
    for blob in re.findall(r'<script type="application/json"[^>]*>(.*?)</script>', page.text, re.S):
        try:
            media = _find_media(json.loads(blob), code)
        except ValueError:
            continue
        if media is not None:
            slides = media.get("carousel_media") or [media]
            caption = str((media.get("caption") or {}).get("text") or "")
            return {
                "location": (media.get("location") or {}).get("name"),
                "mentions": re.findall(r"@[A-Za-z0-9._]+", caption),
                "tags": [
                    tag["user"]["username"]
                    for slide in slides
                    for tag in (slide.get("usertags") or {}).get("in") or []
                ],
            }
    return {}


def _find_media(value: Any, code: str) -> dict[str, Any] | None:
    if isinstance(value, dict):
        if value.get("code") == code and "taken_at" in value:
            return value
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            found = _find_media(item, code)
            if found is not None:
                return found
    return None


def _school_name(slug: str) -> str:
    rows = get_sb().table(SCHOOLS).select("name").eq("slug", slug).execute().data
    return str(rows[0]["name"]) if rows else slug


def write_html(result: dict[str, Any], path: Path) -> None:
    rows = "".join(
        f"<tr><td>{_verdict(c['ok'])}</td><td>{html.escape(c['name'])}</td>"
        f"<td>{html.escape(str(c['detail']))}</td></tr>"
        for c in result["checks"]
    )
    shots = "".join(
        f"<figure><img src='{html.escape(s['screenshot'])}' width='270'>"
        f"<figcaption>{html.escape(name)}</figcaption></figure>"
        for name, s in (result.get("screen_checks") or {}).items()
        if isinstance(s, dict) and s.get("screenshot")
    )
    moves = "".join(
        f"<tr><td>{html.escape(str(m.get('move', 'report')))}</td>"
        f"<td>{html.escape(str(m.get('started', ''))[11:19])}</td>"
        f"<td>{html.escape(str(m.get('ok', '')))}</td>"
        f"<td>{html.escape(str(m.get('error', ''))[:200])}</td></tr>"
        for m in result.get("moves", [])
    )
    path.write_text(
        "<!doctype html><meta charset='utf-8'><title>Sitting test</title>"
        "<style>body{font:14px system-ui;margin:16px}td{padding:2px 8px}"
        "figure{display:inline-block;margin:4px}</style>"
        f"<h1>Sitting test {html.escape(result['started'][:19])}</h1>"
        f"<table>{rows}</table><h2>Screens</h2>{shots}"
        f"<h2>Moves</h2><table>{moves}</table>"
    )


if __name__ == "__main__":
    raise SystemExit(main())
