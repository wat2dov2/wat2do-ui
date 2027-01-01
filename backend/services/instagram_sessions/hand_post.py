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
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from services.instagram_emulator.device import EmulatorDevice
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
    if prepared(school) is not None:
        raise HandPostError(
            "A draft is already prepared for posting by hand: post it, or `ig release` it"
        )
    line = run_instagram(school, "prepare-draft", school)
    if line.get("status") != "prepared":
        return line
    PREPARED_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    _path(school).write_text(json.dumps(line, ensure_ascii=False))
    files = []
    try:
        for number, url in enumerate(line["slides"], start=1):
            local = folder / f"wat2do-slide-{number:02d}.jpg"
            local.write_bytes(download_slide(url))
            if number > 1:
                time.sleep(_GALLERY_GAP_SECONDS)
            device.put_photo(user, local)
            files.append(local.name)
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
    chunks = caption_chunks(str(draft["caption"]))
    device.type_unicode(user, chunks, pause=CAPTION_PAUSE_SECONDS)
    return {"typed_lines": len(chunks), "characters": len(str(draft["caption"]))}


def record(school: str, permalink: str | None = None) -> dict[str, Any]:
    """Record the post made by hand from the prepared draft; waits while Instagram's API
    does not list it yet."""
    if prepared(school) is None:
        raise HandPostError("No draft is prepared for posting by hand")
    extra = ["--permalink", permalink] if permalink else []
    line: dict[str, Any] = {}
    for attempt in range(RECORD_TRIES):
        if attempt:
            time.sleep(RECORD_WAIT_SECONDS)
        line = run_instagram(school, "record-post", str(_path(school)), *extra)
        if line.get("status") == "published":
            _path(school).unlink(missing_ok=True)
            return line
        if _NOT_LISTED_YET not in str(line.get("error", "")):
            break
    raise HandPostError(str(line.get("error") or "record-post failed"))


def release(school: str) -> dict[str, Any]:
    """Hand the prepared draft, never posted, back to review."""
    draft = prepared(school)
    if draft is None:
        raise HandPostError("No draft is prepared for posting by hand")
    line = run_instagram(school, "release-draft", str(draft["batch_id"]))
    _path(school).unlink(missing_ok=True)
    return line


def settle(school: str) -> str | None:
    """After a sitting: record the draft it prepared if Instagram has the post, else hand
    it back to review; what was done, or None when nothing was left prepared."""
    if prepared(school) is None:
        return None
    try:
        line = record(school)
        return f"recorded the post the sitting left unrecorded: {line.get('permalink')}"
    except (HandPostError, OSError, ValueError, subprocess.SubprocessError) as exc:
        log.warning("The prepared draft of %s was not recorded: %s", school, exc)
    try:
        release(school)
        return "released the prepared draft, which was never posted, back to review"
    except (HandPostError, OSError, ValueError, subprocess.SubprocessError) as exc:
        log.error("The prepared draft of %s could not be released: %s", school, exc)
        return f"the prepared draft is stuck being posted: {exc}"


def _path(school: str) -> Path:
    return PREPARED_DIR / f"{school}.json"
