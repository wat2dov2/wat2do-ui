"""Stand-ins for ``wat2do-instagram``'s draft commands on a hidden test school (``testu``).

A hidden school's Instagram account (angrygooseinuw for testu, ``hidden_school_accounts``
in the emulator control box) has no Graph API connection, so the Rust commands that claim
a draft (they load the account's token) and record a post (they list the account's media
through the API) cannot run for it. ``scripts/agent_test.py`` gives testu a draft cloned
from a carousel already drawn today, and these stand-ins do the same bookkeeping on it in
the database, so a test sitting goes through the very moves and emulator steps a real
sitting does: everything but the slide drawing and the Graph calls, which production
exercises every morning.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from core.constants import INSTAGRAM_BATCH_PUBLISHED
from core.controlbox import controlbox
from core.database import get_sb
from core.tables import INSTAGRAM_PUBLISH_BATCHES, INSTAGRAM_PUBLISH_ITEMS
from services.instagram_accounts import school_account_username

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
    return {"error": f"The test account has no Instagram API connection: {command} posts by hand"}


def _prepare(school: str) -> dict[str, Any]:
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
        return {"status": "no_draft"}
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
    slides = [batch["published_cover_url"]] + [item["published_asset_url"] for item in items]
    if batch.get("published_outro_url"):
        slides.append(batch["published_outro_url"])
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
    now = datetime.now(timezone.utc).isoformat()
    _set(
        batch_id,
        status=INSTAGRAM_BATCH_PUBLISHED,
        published_at=now,
        permalink=link,
        music_status="pending",
        music_attempts=0,
        music_track=None,
        music_error=None,
        story_status="pending",
        story_error=None,
    )
    get_sb().table(INSTAGRAM_PUBLISH_ITEMS).update({"published_at": now}).eq(
        "batch_id", batch_id
    ).execute()
    return {"status": "published", "batch_id": batch_id, "permalink": link}


def _release(batch_id: str) -> dict[str, Any]:
    _set(batch_id, status=READY)
    return {"batch_id": batch_id, "released": True}


def _set(batch_id: str, **values: Any) -> None:
    get_sb().table(INSTAGRAM_PUBLISH_BATCHES).update(values).eq("id", batch_id).execute()
