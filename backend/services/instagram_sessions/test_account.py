"""Stand-ins for ``wat2do-instagram``'s draft commands on a hidden test school (``testu``).

A hidden school's Instagram account (angrygooseinuw for testu, ``hidden_school_accounts``
in the emulator control box) has no Graph API connection, so the Rust commands that claim
a draft (they load the account's token) and record a post (they list the account's media
through the API) cannot run for it. ``scripts/agent_test.py`` gives testu a draft cloned
from a carousel already drawn today, and these stand-ins do the same bookkeeping on it in
the database, so a test sitting goes through the very moves and emulator steps a real
sitting does: everything but the slide drawing and the Graph calls, which production
exercises every morning.

``publish-draft`` (``ig post``, the way every sitting posts since 2026-12-02) has no API to
call either, so its stand-in posts the draft from code through the app's composer on the
test account, slides in order and caption typed, and records it like an API post: the
sitting then finds a fresh carousel with no place, tags, song, like, repost or GIF, exactly
as after a real ``ig post``. The composer's crop does not matter on the test account.
A draft with no event slide is an outro-only post (Tony, 2026-12-17): one picture, its
outro, posted as a single photo with no cover and no story, as the API posts it.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from core.constants import INSTAGRAM_BATCH_PUBLISHED
from core.controlbox import controlbox
from core.database import get_sb
from core.tables import INSTAGRAM_PUBLISH_BATCHES, INSTAGRAM_PUBLISH_ITEMS
from services.instagram_accounts import android_user, school_account_username
from services.instagram_emulator.device import EmulatorDevice, EmulatorError, Node, labels

log = logging.getLogger(__name__)

READY = "ready_for_review"
PUBLISHING = "publishing"
TORONTO = ZoneInfo("America/Toronto")


def is_test_school(school: str) -> bool:
    return school in controlbox.instagram_emulator.hidden_school_accounts


def run(*args: str) -> dict[str, Any]:
    """What ``wat2do-instagram <args>`` would print, for a test school's draft."""
    command, rest = args[0], args[1:]
    if command == "prepare-draft":
        return _prepare(rest[0])
    if command == "record-post":
        permalink = rest[rest.index("--permalink") + 1] if "--permalink" in rest else None
        return _record(rest[0], permalink)
    if command == "release-draft":
        return _release(rest[0])
    if command == "publish-draft":
        return _publish(rest[0])
    return {"error": f"The test account has no Instagram API connection for {command}"}


def _ready_draft(school: str) -> tuple[dict[str, Any], list[dict[str, Any]], list[str]] | None:
    """Today's ready draft of the test school, its items and every slide's image."""
    today = datetime.now(TORONTO).date().isoformat()
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select("id,caption,published_cover_url,published_outro_url")
        .eq("account_key", school)
        .eq("batch_kind", "events")
        .eq("local_date", today)
        .eq("status", READY)
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        return None
    batch = rows[0]
    items = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_ITEMS)
        .select("event_id,position,published_asset_url")
        .eq("batch_id", batch["id"])
        .order("position")
        .execute()
        .data
        or []
    )
    # An outro-only draft (no event slide) has no cover: its outro is the whole post.
    cover = [batch["published_cover_url"]] if items else []
    slides = cover + [item["published_asset_url"] for item in items]
    if batch.get("published_outro_url"):
        slides.append(batch["published_outro_url"])
    return batch, items, slides


def _prepare(school: str) -> dict[str, Any]:
    draft = _ready_draft(school)
    if draft is None:
        return {"status": "no_draft"}
    batch, items, slides = draft
    if not slides:
        return {"status": "skipped", "error": _NO_SLIDES}
    if not all(slides):
        return {"status": "failed", "batch_id": batch["id"], "error": "A slide was never drawn"}
    _set(batch["id"], status=PUBLISHING)
    return {
        "status": "prepared",
        "batch_id": batch["id"],
        "caption": batch["caption"],
        "slides": slides,
        "asset_urls": [[item["event_id"], item["published_asset_url"]] for item in items],
        "prepared_at": datetime.now(timezone.utc).isoformat(),
    }


def _record(prepared_path: str, permalink: str | None) -> dict[str, Any]:
    prepared = json.loads(Path(prepared_path).read_text())
    batch_id = str(prepared["batch_id"])
    school = Path(prepared_path).stem
    link = permalink or f"https://www.instagram.com/{school_account_username(school)}/"
    _published(batch_id, link)
    return {"status": "published", "batch_id": batch_id, "permalink": link}


def _published(batch_id: str, link: str) -> None:
    """Record the batch as posted, as the API's post records it: song and story waiting,
    no story for an outro-only post, which has no event's post to share."""
    now = datetime.now(timezone.utc).isoformat()
    items = (
        get_sb().table(INSTAGRAM_PUBLISH_ITEMS).select("id").eq("batch_id", batch_id).execute()
    ).data
    _set(
        batch_id,
        status=INSTAGRAM_BATCH_PUBLISHED,
        published_at=now,
        permalink=link,
        music_status="pending",
        music_attempts=0,
        music_track=None,
        music_error=None,
        story_status="pending" if items else None,
        story_error=None,
    )
    get_sb().table(INSTAGRAM_PUBLISH_ITEMS).update({"published_at": now}).eq(
        "batch_id", batch_id
    ).execute()


def _release(batch_id: str) -> dict[str, Any]:
    _set(batch_id, status=READY)
    return {"batch_id": batch_id, "released": True}


def _set(batch_id: str, **values: Any) -> None:
    get_sb().table(INSTAGRAM_PUBLISH_BATCHES).update(values).eq("id", batch_id).execute()


# --- ig post on the test account: the composer, driven from code ---------------------

_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
# The gallery orders pictures by the second each was added; a second apart keeps the
# slides in their order there.
_GALLERY_GAP_SECONDS = 1.1
# Between two lines of the caption, as a person pausing.
_CAPTION_PAUSE_SECONDS = (0.45, 1.8)
_SCREEN_SECONDS = 30
# How long Instagram may take to upload the carousel after Share.
_UPLOAD_SECONDS = 420
_PROFILE_TAB = labels("profile_tab")
_CREATE = labels("Create New", "profile_header_create_button")
_NEW_POST = labels("Create new post")
_MULTI_SELECT = labels("multi_select_slide_button_alt")
_THUMBNAIL = "gallery_grid_item_thumbnail"
_NEXT = re.compile(r"^next_button_textview$")
_EDIT_NEXT = re.compile(r"^media_thumbnail_tray_button$")
_CAPTION = re.compile(r"^caption_input_text_view$")
_SHARE = re.compile(r"^share_footer_button$")
_SHEET_OK = labels("OK")
_POSTS = re.compile(r"^([\d,]+)\s*posts$")
_SELECTED = re.compile(r"^Selected media number (\d+) ")
# A logged-out render of the profile (the post sweep's Lightpanda) lists its grid's posts.
_RENDER_TRIES = 6
_RENDER_WAIT_SECONDS = 10
# What the claim answers for a draft with no event slide and no outro to post alone.
_NO_SLIDES = "Instagram publishing batch has no publishable slides"


def _publish(school: str) -> dict[str, Any]:
    """Post today's ready draft of the test school through the app's composer, then
    record it as ``publish-draft`` records an API post; the line it would print."""
    draft = _ready_draft(school)
    if draft is None:
        return {"status": "none"}
    batch, items, slides = draft
    if 0 < len(items) < controlbox.instagram_publishing.minimum_event_slides:
        return {"status": "too_few_events", "batch_id": batch["id"]}
    if not slides:
        return {"status": "skipped", "error": _NO_SLIDES}
    if not all(slides):
        return {"status": "failed", "batch_id": batch["id"], "error": "A slide was never drawn"}
    _set(batch["id"], status=PUBLISHING)
    device = EmulatorDevice()
    user = android_user(school)
    account = school_account_username(school)
    folder = Path(tempfile.mkdtemp(prefix="wat2do-test-post-"))
    try:
        for number, url in enumerate(slides, start=1):
            local = folder / f"wat2do-slide-{number:02d}.jpg"
            request = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
            with urllib.request.urlopen(request, timeout=60) as response:
                local.write_bytes(response.read())
            if number > 1:
                time.sleep(_GALLERY_GAP_SECONDS)
            device.put_photo(user, local)
        before = _post_count(device, user, account)
        grid_before = _grid_posts(account)
        _compose(device, user, len(slides), without_mentions(str(batch["caption"])))
        link = _wait_for_post(device, user, account, before, grid_before)
    except Exception as exc:
        log.exception("The test account's post did not go up")
        _keep_screen(device)
        _set(batch["id"], status="failed", error_message=str(exc)[:500])
        return {"status": "failed", "batch_id": batch["id"], "error": str(exc)[:300]}
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    _published(str(batch["id"]), link)
    return {"status": INSTAGRAM_BATCH_PUBLISHED, "batch_id": batch["id"], "permalink": link}


def _keep_screen(device: EmulatorDevice) -> None:
    """The screen where the post stopped, in the sitting's folder (kept with its run), so
    the test's report shows why."""
    folder = os.environ.get("WAT2DO_SITTING_DIR")
    if not folder:
        return
    try:
        stamp = int(time.time() * 1000)
        (Path(folder) / f"test-post-stopped-{stamp}.png").write_bytes(device.screenshot())
        texts = [node.label for node in device.screen() if node.label]
        (Path(folder) / f"test-post-stopped-{stamp}.json").write_text(json.dumps(texts))
    except (EmulatorError, OSError):
        log.warning("Could not keep the screen where the test post stopped", exc_info=True)


def without_mentions(caption: str) -> str:
    """The caption with every "@handle" written as a plain "handle": a mention notifies
    the club, and a real club must never be tagged or mentioned from the test account
    (Tony, 2026-12-02; its carousels reuse real clubs' slides and captions)."""
    return re.sub(r"(?<![\w.])@(?=[A-Za-z0-9._])", "", caption)


def _post_count(device: EmulatorDevice, user: int, account: str) -> int:
    """The profile's post count, pulled down first: the app can show a stale profile for
    minutes (testu 21:24: still 29 posts four minutes after the new one went up)."""
    device.open_instagram(user, f"https://www.instagram.com/{account}/")
    time.sleep(2)
    device.fling_up()
    count = device.watch(lambda nodes: _posts(nodes), seconds=_SCREEN_SECONDS)
    if count is None:
        raise EmulatorError("The profile never showed its post count")
    return count


def _posts(nodes: list[Node]) -> int | None:
    for node in nodes:
        match = _POSTS.match(node.label.strip())
        if match:
            return int(match.group(1).replace(",", ""))
    return None


def _compose(device: EmulatorDevice, user: int, slides: int, caption: str) -> None:
    """From the profile: a new post with the gallery's newest ``slides`` pictures (the
    slides, put there in order) selected oldest first, the caption typed, Share. One
    slide (an outro-only post) is a single photo: the newest picture, no multiple
    selection."""
    # Our own profile from the tab bar: a profile opened by its link shows no Create button.
    device.reset_app(user)
    device.open_instagram(user)
    device.tap_when(_PROFILE_TAB, seconds=_SCREEN_SECONDS)
    device.tap_when(_CREATE, seconds=_SCREEN_SECONDS)
    device.tap_when(_NEW_POST, seconds=_SCREEN_SECONDS)
    if slides == 1:
        _select_newest(device)
    else:
        _select_slides(device, slides)
    device.tap_when(_NEXT, seconds=_SCREEN_SECONDS)
    device.tap_when(_EDIT_NEXT, seconds=_SCREEN_SECONDS)

    def caption_or_sheet(nodes: list[Node]) -> Node | None:
        found = device.find(_CAPTION, nodes)
        if found is None:
            _dismiss_sheet(device, nodes)
        return found

    caption_field = device.watch(caption_or_sheet, seconds=_SCREEN_SECONDS)
    if caption_field is None:
        raise EmulatorError("The composer never showed its caption field")
    device.tap(caption_field)
    time.sleep(1)
    chunks = _caption_chunks(caption)
    if slides == 1:
        # A single photo's caption is typed on the post's own screen, where the hashtag
        # suggestions the closing tag opens cover Share, unseen by the screen reader
        # (testu 2026-12-17: Share's tap picked "#wat2doentertainments"); a space after
        # the tag closes them.
        chunks = [*chunks, " "]
    device.type_unicode(user, chunks, pause=_CAPTION_PAUSE_SECONDS)
    # Back closes the keyboard; the caption screen's OK leads to the post's last screen and
    # its Share. A tap while the keyboard is still closing can be lost, so OK is tapped
    # again until Share shows. A Back with no keyboard up leaves the post's screen
    # (testu 2026-12-17, a single photo: back to the photo editor), so only while it shows.
    if _keyboard_up(device) is not False:
        device.back()
    for _ in range(3):
        seen = device.watch(
            lambda nodes: device.find(_SHARE, nodes) or _caption_ok(device, nodes), seconds=10
        )
        if seen is not None and seen.labelled(_SHARE):
            device.tap(seen)
            return
        if seen is not None:
            device.tap(seen)
        time.sleep(2)
    raise EmulatorError("The caption screen never led to Share")


def _select_slides(device: EmulatorDevice, slides: int) -> None:
    """Select the gallery's newest ``slides`` pictures, oldest first."""
    _select_multiple(device)
    thumbnails = device.watch(
        lambda nodes: found if len(found := _thumbnails(nodes)) >= slides else None,
        seconds=_SCREEN_SECONDS,
    )
    if not thumbnails:
        raise EmulatorError(f"The gallery did not show the {slides} slides")
    # Multiple selection starts with the newest picture (the last slide) as number 1: the
    # other slides are added oldest first, then the newest is taken out and added again,
    # so it comes last. A tap on a selected picture may only show it first, so the order
    # is read after every tap on the newest until it is right.
    numbers = _numbers(device.screen(), slides)
    for index in reversed(range(1, slides)):
        numbers = _tap_and_read(device, index, slides, numbers)
    wanted = list(range(slides, 0, -1))
    for _ in range(4):
        if numbers == wanted:
            break
        newest_first = numbers[0] == 1 and numbers[1:] == list(range(slides, 1, -1))
        if numbers[0] is not None and not newest_first:
            break
        numbers = _tap_and_read(device, 0, slides, numbers)
    if numbers != wanted:
        raise EmulatorError(f"The slides were selected out of order: {numbers}")


def _select_newest(device: EmulatorDevice) -> None:
    """Select the gallery's newest picture alone, the single photo of an outro-only post.
    Multiple selection, when the composer kept it on, starts with the newest picture as
    number 1; anything else selected turns it off first, and a tap then shows the newest
    picture as the post."""
    nodes = device.watch(
        lambda nodes: nodes if _thumbnails(nodes) else None, seconds=_SCREEN_SECONDS
    )
    if not nodes:
        raise EmulatorError("The gallery did not show the slide")
    numbers = _numbers(nodes, len(_thumbnails(nodes)))
    if numbers[0] == 1 and not any(numbers[1:]):
        return
    if any(numbers):
        device.tap_when(_MULTI_SELECT, seconds=_SCREEN_SECONDS)
        time.sleep(1)
    device.tap(_thumbnails(device.screen())[0])
    time.sleep(1)


def _numbers(nodes: list[Node], slides: int) -> list[int | None]:
    """Each of the newest ``slides`` pictures' selection number, newest first."""
    matches = [_SELECTED.match(node.description) for node in _thumbnails(nodes)]
    return [int(match.group(1)) if match else None for match in matches[:slides]]


def _tap_and_read(
    device: EmulatorDevice, index: int, slides: int, before: list[int | None]
) -> list[int | None]:
    """Tap the gallery's ``index``-th newest picture and read the selection once it has
    changed: a read right after the tap can still show the selection before it
    (2026-12-02 testu runs: the newest slide flipped in and out, read one tap late)."""
    device.tap(_thumbnails(device.screen())[index])
    changed = device.watch(
        lambda nodes: numbers if (numbers := _numbers(nodes, slides)) != before else None,
        seconds=5,
    )
    return changed if changed is not None else _numbers(device.screen(), slides)


def _select_multiple(device: EmulatorDevice) -> None:
    """Turn on multiple selection: a picture then reads "Selected media number 1". The
    first tap on the button is often lost (2026-12-02: the agents' by-hand posts had to
    tap it twice), so it is tapped until the numbers show, three times at most."""

    def numbered(nodes: list[Node]) -> bool:
        return any(_SELECTED.match(node.description) for node in _thumbnails(nodes))

    for _ in range(3):
        if numbered(device.screen()):
            return
        device.tap_when(_MULTI_SELECT, seconds=_SCREEN_SECONDS)
        if device.watch(numbered, seconds=5):
            return
    raise EmulatorError("Multiple selection never turned on")


def _thumbnails(nodes: list[Node]) -> list[Node]:
    """The gallery's pictures, newest first (the grid reads left to right, top down;
    cells of one row sit within a few pixels of each other)."""
    found = sorted(
        (node for node in nodes if node.resource_id == _THUMBNAIL),
        key=lambda node: node.bounds[1] + node.bounds[3],
    )
    rows: list[list[Node]] = []
    for node in found:
        middle = (node.bounds[1] + node.bounds[3]) // 2
        if rows and abs(middle - (rows[-1][0].bounds[1] + rows[-1][0].bounds[3]) // 2) <= 40:
            rows[-1].append(node)
        else:
            rows.append([node])
    return [node for row in rows for node in sorted(row, key=lambda node: node.bounds[0])]


def _dismiss_sheet(device: EmulatorDevice, nodes: list[Node]) -> None:
    """Close a one-time sheet over the composer ("Sharing posts" and its OK)."""
    if any(node.label.startswith("Sharing posts") for node in nodes):
        ok = device.find(_SHEET_OK, nodes)
        if ok is not None:
            device.tap(ok)


def _caption_ok(device: EmulatorDevice, nodes: list[Node]) -> Node | None:
    """The caption screen's OK, which leads back to the post's last screen."""
    return next(
        (node for node in nodes if node.labelled(_NEXT) and node.label.strip() == "OK"), None
    )


def _keyboard_up(device: EmulatorDevice) -> bool | None:
    from services.instagram_sessions.moves import keyboard_up

    return keyboard_up(device)


def _caption_chunks(caption: str) -> list[str]:
    from services.instagram_sessions.hand_post import caption_chunks

    return caption_chunks(caption)


def _wait_for_post(
    device: EmulatorDevice, user: int, account: str, before: int, grid_before: list[str]
) -> str:
    """Wait until the post is up, seen either in the refreshed profile's count or in the
    logged-out grid; its link (the profile's when only the count showed it)."""
    deadline = time.monotonic() + _UPLOAD_SECONDS
    while True:
        time.sleep(10)
        new = [code for code in _grid_posts(account) if code not in grid_before]
        if new:
            return f"https://www.instagram.com/p/{new[0]}/"
        if _post_count(device, user, account) > before:
            return _new_post_link(account, grid_before)
        if time.monotonic() >= deadline:
            raise EmulatorError(f"No new post on the profile {_UPLOAD_SECONDS} s after Share")


def _grid_posts(account: str) -> list[str]:
    """The post codes in the profile's grid as Instagram serves it logged out, rendered by
    the post sweep's Lightpanda; empty when the page did not render."""
    renderer = Path.home() / controlbox.ingestion.profile_renderer
    try:
        page = subprocess.run(
            [str(renderer), "fetch", "--dump", "html", "--wait-until", "networkidle"]
            + [f"https://www.instagram.com/{account}/"],
            capture_output=True,
            text=True,
            timeout=controlbox.ingestion.profile_render_timeout_seconds,
            check=False,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        log.warning("Could not render %s's profile", account, exc_info=True)
        return []
    codes = re.findall(rf"/{re.escape(account)}/p/([\w-]+)/", page)
    return list(dict.fromkeys(codes))


def _new_post_link(account: str, before: list[str]) -> str:
    """The link of the post that is in the grid now and was not before; the profile's
    link when it never shows (the agent then opens the newest post from the grid)."""
    for attempt in range(_RENDER_TRIES):
        if attempt:
            time.sleep(_RENDER_WAIT_SECONDS)
        new = [code for code in _grid_posts(account) if code not in before]
        if new:
            return f"https://www.instagram.com/p/{new[0]}/"
    log.warning("The new test post never showed in %s's logged-out grid", account)
    return f"https://www.instagram.com/{account}/"
