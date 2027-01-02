"""A carousel the sitting agent posts by hand in the Instagram app (Tony, 2026-12-02:
"go raw", "posts included"), how every sitting posts since 2027-01-01.

``prepare`` claims the school's ready draft for today and draws its slides
(``wat2do-instagram prepare-draft``), downloads them into the sitting's folder for the
agent to look at and puts them in the gallery, cover first, for the composer. The
prepared draft is kept in ``PREPARED_DIR`` (one file a school) until ``record`` records
the post (``record-post``: the media ID and link Instagram's API lists for the newest
carousel since, exactly as an API post is recorded) or ``release`` hands a draft that was
never posted back to review, where its picks carry over to the next day's draft (or, with
``post_through_api`` on, ``ig post`` can post it). ``settle`` runs after every sitting: a
prepared draft the agent left behind is recorded if Instagram has the post, else released.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from itertools import zip_longest
from pathlib import Path
from typing import Any

from services.instagram_emulator.device import EmulatorDevice, Node
from services.instagram_sessions import test_account

log = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
CARGO = Path.home() / ".cargo/bin/cargo"
PREPARED_DIR = Path.home() / ".local/state/wat2do/instagram-sittings/prepared"
# A post waits for a curation run holding the carousel lock (up to its 30 minute timeout).
TIMEOUT_SECONDS = 2700
# Instagram's API lists a post made in the app a little after it is up.
RECORD_TRIES = 6
RECORD_WAIT_SECONDS = 10
_NOT_LISTED_YET = "lists no carousel"
# The gallery orders pictures by the second each was added; a second apart keeps the
# slides in their order there.
_GALLERY_GAP_SECONDS = 1.1
_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
_DOWNLOAD_TIMEOUT_SECONDS = 60
# Between two lines of the caption, as a person pausing.
CAPTION_PAUSE_SECONDS = (0.45, 1.8)  # raised 50% (Tony, 2026-12-02)


# Once Share was tapped the post may be up, whatever the screen or the API says.
_SHARE_TAPPED = (
    "Share was already tapped for this draft: look at our profile. The post is there: "
    '`ig record post`. Surely not there: `ig release --not-posted "<what the profile shows>"`'
)


class HandPostError(RuntimeError):
    """The step refused or failed; its message is printed for Claude to read."""


def run_instagram(school: str, *args: str) -> dict[str, Any]:
    """Run one ``wat2do-instagram`` command on ``school``'s draft the way the carousel
    LaunchAgents run it, from the backend for its .env, and return the JSON line it
    printed. A hidden test school has no Instagram API connection, so its stand-ins
    (``test_account``) answer instead."""
    if test_account.is_test_school(school):
        return test_account.run(*args)
    result = subprocess.run(
        [str(CARGO), "run", "--release", "--quiet"]
        + ["--manifest-path", str(BACKEND_DIR.parent / "rust/Cargo.toml")]
        + ["--bin", "wat2do-instagram", "--", *args],
        cwd=BACKEND_DIR,
        env={**os.environ, "PATH": f"{CARGO.parent}{os.pathsep}{os.environ.get('PATH', '')}"},
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
    )
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        raise HandPostError(f"wat2do-instagram {args[0]} failed (exit {result.returncode})")
    return dict(json.loads(lines[-1]))


def prepared(school: str) -> dict[str, Any] | None:
    try:
        return dict(json.loads(_path(school).read_text()))
    except (OSError, ValueError):
        return None


def download_slide(url: str) -> bytes:
    """A slide's bytes. media.wat2do.io answers urllib's default User-Agent with 403
    (2026-12-02: every sitting's `ig prepare` failed on it), so ask as a browser."""
    request = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(request, timeout=_DOWNLOAD_TIMEOUT_SECONDS) as response:
        return bytes(response.read())


def prepare(device: EmulatorDevice, user: int, school: str, folder: Path) -> dict[str, Any]:
    """Claim today's draft and draw its slides; each slide goes into ``folder`` and the
    gallery, in posting order. What the agent needs to post it."""
    line = prepared(school)
    if line is not None and line.get("share_tapped_at"):
        raise HandPostError(_SHARE_TAPPED)
    if line is None:
        line = run_instagram(school, "prepare-draft", school)
        if line.get("status") != "prepared":
            return line
        PREPARED_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        _path(school).write_text(json.dumps(line, ensure_ascii=False))
    # Run again before Share (the composer closed, or an earlier sitting broke off), it
    # puts the same slides in this sitting's folder and the gallery once more.
    files = []
    try:
        for number, url in enumerate(line["slides"], start=1):
            local = folder / f"wat2do-slide-{number:02d}.jpg"
            local.write_bytes(download_slide(url))
            files.append(local.name)
        # Another school's slides on the same Android user would sit right behind ours.
        device.remove_photos(user, "wat2do-slide-")
        # The last slide first, so the gallery (newest first) reads the cover, then slide
        # 2, 3, ... from left to right: the composer opens on the cover, its multiple
        # selection starts with the cover as number 1, and the rest are tapped as they
        # stand (2027-01-01: with the cover oldest, number 1 was always the last slide).
        for count, name in enumerate(reversed(files)):
            if count:
                time.sleep(_GALLERY_GAP_SECONDS)
            device.put_photo(user, folder / name)
    except Exception:
        # The draft was claimed above: hand it back instead of leaving it stuck in
        # "prepared".
        release(school)
        raise
    caption = str(line["caption"])
    return {
        "status": "prepared",
        "batch_id": line["batch_id"],
        "slides": files,
        "caption_characters": len(caption),
        "caption_lines": caption.count("\n") + 1,
        "caption_first_line": caption.split("\n", 1)[0],
    }


# The composer's last screen: its caption field, its Share button and the slides' pictures.
_CAPTION_FIELD = "caption_input_text_view"
_CAPTION_OK = "next_button_textview"
_CAPTION_EMPTY = re.compile(r"^(?:add|write) a caption", re.IGNORECASE)
_FIELD_SECONDS = 1.0
_SHARE_BUTTON = "share_footer_button"
_SLIDE_PREVIEW = "photo_media_preview_image_view"
# Every slide is drawn 1080 x 1350.
_SLIDE_SHAPE = 0.8
_SHAPE_MARGIN = 0.02
_LOOKS = 4


def caption_chunks(caption: str) -> list[str]:
    """The caption a line at a time, each with its line break; a blank line rides on the
    line before it, so no chunk is only a line break."""
    chunks: list[str] = []
    for line in caption.split("\n"):
        if chunks and not line.strip():
            chunks[-1] += "\n"
        elif chunks:
            chunks[-1] += "\n"
            chunks.append(line)
        else:
            chunks.append(line)
    return [chunk for chunk in chunks if chunk]


def type_caption(device: EmulatorDevice, user: int, school: str) -> dict[str, Any]:
    """Type the prepared draft's caption into the focused field, a line at a time."""
    draft = prepared(school)
    if draft is None:
        raise HandPostError("No draft is prepared for posting by hand: run `ig prepare`")
    wanted = str(draft["caption"])
    chunks = caption_chunks(wanted)
    _open_caption(device)
    # The space after the last hashtag closes Instagram's suggestions: they cover the
    # screen's OK, and a tap meant for it took one ("#Wat2Do" became "#wat2do", 2027-01-01).
    device.type_unicode(user, [*chunks[:-1], chunks[-1] + " "], pause=CAPTION_PAUSE_SECONDS)
    differs = _first_difference(device, wanted)
    if differs:
        # The last lines can still be on their way into the field.
        time.sleep(_FIELD_SECONDS)
        differs = _first_difference(device, wanted)
    result = {"typed_lines": len(chunks), "characters": len(wanted), "field_matches": not differs}
    return {**result, "first_difference": differs} if differs else result


def _first_difference(device: EmulatorDevice, wanted: str) -> dict[str, Any] | None:
    """The first line the caption field shows otherwise than the draft has it, or None."""
    typed = next((n.text for n in device.screen() if n.resource_id == _CAPTION_FIELD), "")
    lines = zip_longest(_words(wanted), _words(typed))
    return next(
        (
            {"line": number, "draft": draft, "field": field}
            for number, (draft, field) in enumerate(lines, start=1)
            if draft != field
        ),
        None,
    )


def _open_caption(device: EmulatorDevice) -> None:
    """Open the composer's caption field, empty, and wait until it takes text: typed right
    after the tap, the first line was lost (2027-01-01)."""

    def field(nodes: list[Node]) -> Node | None:
        return next((n for n in nodes if n.resource_id == _CAPTION_FIELD), None)

    def opened(nodes: list[Node]) -> Node | None:
        ready = any(n.resource_id == _CAPTION_OK for n in nodes)
        return field(nodes) if ready else None

    if opened(device.screen()) is None:
        device.tap_found(field)
    node = device.watch(opened)
    if node is None:
        raise HandPostError("The composer's caption field did not open")
    if node.text and not _CAPTION_EMPTY.match(node.text):
        # Left from a try that went wrong: Ctrl+A, then delete.
        device.adb("shell", "input", "keycombination", "113", "29")
        device.adb("shell", "input", "keyevent", "67")
    time.sleep(_FIELD_SECONDS)


def _words(caption: str) -> list[str]:
    """The caption as compared with what the field shows: word for word and line by line,
    but not how many spaces stand between two words or at a line's end."""
    return [" ".join(line.split()) for line in caption.strip().split("\n")]


def record(
    school: str, permalink: str | None = None, *, tries: int = RECORD_TRIES
) -> dict[str, Any]:
    """Record the post made by hand from the prepared draft; waits while Instagram's API
    does not list it yet."""
    draft = prepared(school)
    if draft is None:
        raise HandPostError("No draft is prepared for posting by hand")
    extra = ["--permalink", permalink] if permalink else []
    line: dict[str, Any] = {}
    for attempt in range(tries):
        if attempt:
            time.sleep(RECORD_WAIT_SECONDS)
        line = run_instagram(school, "record-post", str(_path(school)), *extra)
        if line.get("status") == "published":
            _path(school).unlink(missing_ok=True)
            return {**line, "batch_id": str(draft["batch_id"])}
        if _NOT_LISTED_YET not in str(line.get("error", "")):
            break
    raise HandPostError(str(line.get("error") or "record-post failed"))


def sharing(device: EmulatorDevice, school: str) -> dict[str, Any]:
    """Look the composer over once more, then remember, right before the tap on Share, that
    this draft may be up from now on, so nothing posts it a second time (``release``,
    ``settle``, ``prepare``)."""
    draft = prepared(school)
    if draft is None:
        raise HandPostError("No draft is prepared for posting by hand: run `ig prepare`")
    if draft.get("share_tapped_at"):
        raise HandPostError(_SHARE_TAPPED)
    wrong = not_ready(device, str(draft["caption"]))
    if wrong:
        raise HandPostError(f"Not ready to share: {wrong}")
    draft["share_tapped_at"] = datetime.now(timezone.utc).isoformat()
    _path(school).write_text(json.dumps(draft, ensure_ascii=False))
    return {"recorded": "sharing", "batch_id": draft["batch_id"]}


def not_ready(device: EmulatorDevice, caption: str) -> str | None:
    """What is wrong on the composer's last screen, or None: the slides' pictures must be
    4:5 (a square crop cuts every slide, 2026-12-02) and the caption the draft's own."""
    shape = None
    for _ in range(_LOOKS):
        nodes = device.screen()
        if not any(n.resource_id == _SHARE_BUTTON for n in nodes):
            return "the New post screen with its Share button is not open"
        shape = _preview_shape(nodes)
        if shape is not None and abs(shape - _SLIDE_SHAPE) <= _SHAPE_MARGIN:
            break
        # A long caption scrolls the pictures out of view, whole or in part.
        device.fling_up()
    else:
        seen = f"{shape:.2f}" if shape else "nothing"
        return f"the slides are not shown whole (width to height {seen}, not {_SLIDE_SHAPE})"
    typed = next((n.text for n in nodes if n.resource_id == _CAPTION_FIELD), "")
    if _words(typed) != _words(caption):
        return "the caption is not the draft's, word for word"
    return None


def _preview_shape(nodes: list[Node]) -> float | None:
    """Width to height of the first slide's picture on the composer's last screen."""
    for node in nodes:
        x1, y1, x2, y2 = node.bounds
        if node.resource_id == _SLIDE_PREVIEW and y2 > y1:
            return (x2 - x1) / (y2 - y1)
    return None


def release(school: str, *, not_posted: str | None = None) -> dict[str, Any]:
    """Hand the prepared draft, never posted, back to review. Once Share was tapped it
    needs ``not_posted``, what the agent saw on the profile instead of the post."""
    draft = prepared(school)
    if draft is None:
        raise HandPostError("No draft is prepared for posting by hand")
    if draft.get("share_tapped_at") and not (not_posted or "").strip():
        raise HandPostError(_SHARE_TAPPED)
    line = run_instagram(school, "release-draft", str(draft["batch_id"]))
    _path(school).unlink(missing_ok=True)
    return line


def settle(school: str) -> str | None:
    """After a sitting: record the draft it prepared if Instagram has the post, else hand
    it back to review; what was done, or None when nothing was left prepared. A draft whose
    Share was tapped is never handed back here: the API can list a post late (or refuse the
    account), and a draft in review is posted again. It stays claimed for the next sitting,
    which looks at the profile."""
    draft = prepared(school)
    if draft is None:
        return None
    try:
        line = record(school)
        return f"recorded the post the sitting left unrecorded: {line.get('permalink')}"
    except (HandPostError, OSError, ValueError, subprocess.SubprocessError) as exc:
        log.warning("The prepared draft of %s was not recorded: %s", school, exc)
    if draft.get("share_tapped_at"):
        return "kept the draft claimed: Share was tapped, but the post is not listed yet"
    try:
        release(school)
        return "released the prepared draft, which was never posted, back to review"
    except (HandPostError, OSError, ValueError, subprocess.SubprocessError) as exc:
        log.error("The prepared draft of %s could not be released: %s", school, exc)
        return f"the prepared draft is stuck being posted: {exc}"


def _path(school: str) -> Path:
    return PREPARED_DIR / f"{school}.json"
