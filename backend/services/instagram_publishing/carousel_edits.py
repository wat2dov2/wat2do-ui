"""A removed club's slides, taken off the carousels we already posted, in the Instagram app.

An admin's "Remove (added by mistake)" (``POST /clubs/{id}/remove``) queues, before it
deletes the club's events, each of their slides on a carousel the school posted in the
last 60 days in ``instagram_carousel_edits`` with the slide's image and its caption
entry (Chewtle, 2026-12-05: "remove 1 item from a carousel and from the description").
Instagram's API can neither delete a slide nor edit a caption, so the emulator worker
(``services/instagram_worker.py``) takes the queue between visits, after every sitting
that is due, one school account a visit: per carousel, one edit in the app deletes each
slide, found in the Edit screen by its picture, and types the caption again without the
slides' entries, the entries after them numbered again and a count in the intro lowered
(``caption_without``). The cover's picture, which may count the events too, cannot be
changed.

The new caption is built from the one the batch keeps, never read off the screen; the
test school's posts carry it without mentions, as they were posted. Once the post shows
as many slides fewer, ``finish_carousel_edit`` drops the slides from the batch, so the
database matches the post. A carousel that would keep no event slide (only its cover,
outro and positions) is never edited: its rows wait as ``needs_decision`` for a person. A
failed edit is tried again ``carousel_edit_retry_minutes`` later, ``carousel_edit_attempts`` times in
all; Instagram's "Try Again Later" or any other challenge rests the whole account
(``notification.pause``, as every emulator step does; 2026-12-05: five accounts were told
so when saving edits) and the try does not count. Each edit is a line in the day's
sitting log (move ``carousel-edit``).
"""

from __future__ import annotations

import io
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from PIL import Image

from core.controlbox import controlbox
from core.database import get_sb
from core.tables import (
    INSTAGRAM_CAROUSEL_EDITS,
    INSTAGRAM_PUBLISH_BATCHES,
    INSTAGRAM_PUBLISH_ITEMS,
)
from services import school_service
from services.instagram_emulator import audio
from services.instagram_emulator.device import EmulatorDevice, EmulatorError
from services.instagram_sessions import hand_post, moves, notification, test_account

log = logging.getLogger(__name__)

PUBLISHING = controlbox.instagram_publishing
EMULATOR = controlbox.instagram_emulator
TORONTO = ZoneInfo("America/Toronto")
PENDING = "pending"
DONE = "done"
FAILED = "failed"
NEEDS_DECISION = "needs_decision"

_HEADING = re.compile(r"^(\d+)\. (.*)$")
# An intro that counts its events: "7 new events added ...", "7 nouveaux événements ...".
_COUNT = re.compile(r"^(\d+) (new events?|nouveaux événements|nouvel événement)\b")
_COUNTED = {
    False: {
        "new events": "new events",
        "new event": "new events",
        "nouveaux événements": "nouveaux événements",
        "nouvel événement": "nouveaux événements",
    },
    True: {
        "new events": "new event",
        "new event": "new event",
        "nouveaux événements": "nouvel événement",
        "nouvel événement": "nouvel événement",
    },
}
_PARTICIPLE = re.compile(r"^ (ajoutés|ajouté)\b")


def caption_without(caption: str, numbers: set[int]) -> str:
    """The caption with the numbered entries ``numbers`` taken out (each heading, its
    indented date and place lines and the blank line after them), the entries after
    them numbered again so the list still runs 1..N, and a count in the intro lowered by
    as many. Everything else stays as posted."""
    lines = caption.split("\n")
    kept: list[str] = []
    removed = 0
    index = 0
    while index < len(lines):
        line = lines[index]
        heading = _HEADING.match(line)
        if heading and int(heading.group(1)) in numbers:
            removed += 1
            index += 1
            while index < len(lines) and lines[index].startswith(" ") and lines[index].strip():
                index += 1
            if index < len(lines) and not lines[index].strip():
                index += 1
            continue
        if heading and removed:
            line = f"{int(heading.group(1)) - removed}. {heading.group(2)}"
        kept.append(line)
        index += 1
    if removed and kept:
        kept[0] = _lower_count(kept[0], removed)
    return "\n".join(kept)


def _lower_count(intro: str, removed: int) -> str:
    """The intro's event count lowered by ``removed``, its words in the number's form."""
    match = _COUNT.match(intro)
    if match is None:
        return intro
    count = max(int(match.group(1)) - removed, 0)
    one = count == 1
    rest = intro[match.end() :]
    if match.group(2).startswith(("nouveaux", "nouvel")):
        rest = _PARTICIPLE.sub(" ajouté" if one else " ajoutés", rest)
    return f"{count} {_COUNTED[one][match.group(2)]}{rest}"


def due(now: datetime | None = None) -> list[str]:
    """Schools with a pending edit whose time has come, inside the emulator's action
    hours, leaving out accounts resting after a challenge or action limit."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    if not EMULATOR.action_start_hour <= moment.hour < EMULATOR.action_end_hour:
        return []
    rows = (
        get_sb()
        .table(INSTAGRAM_CAROUSEL_EDITS)
        .select(f"id,{school_service.SCHOOL_SLUG_EMBED}")
        .eq("status", PENDING)
        .lte("not_before", moment.astimezone(timezone.utc).isoformat())
        .order("not_before")
        .execute()
    ).data or []
    schools = (school_service.with_school_slug(row)["school"] for row in rows)
    return [
        school
        for school in dict.fromkeys(schools)
        if school in EMULATOR.android_user_by_school
        and notification.paused_until(school, now=moment) is None
    ]


def run(device: EmulatorDevice, school: str, now: datetime | None = None) -> list[dict[str, Any]]:
    """Edit each of the school's carousels with pending edits; one log entry each. The
    caller holds the emulator on the school's account."""
    moment = now or datetime.now(timezone.utc)
    device.release_screen()
    entries = []
    for batch_id, edits in _pending_by_batch(school, moment).items():
        entry = edit_carousel(device, school, batch_id, edits)
        entries.append(entry)
        if entry.get("restricted"):
            break
    return entries


def edit_carousel(
    device: EmulatorDevice, school: str, batch_id: str, edits: list[dict[str, Any]]
) -> dict[str, Any]:
    """Take ``edits``' slides off one posted carousel and record how it went."""
    entry: dict[str, Any] = {
        "school": school,
        "move": "carousel-edit",
        "batch": batch_id,
        "edits": [edit["id"] for edit in edits],
        "started": datetime.now(timezone.utc).isoformat(),
    }
    try:
        plan = _plan(batch_id, edits)
        entry.update(permalink=plan["permalink"], slides=len(plan["urls"]), remove=plan["remove"])
        if plan["gone"]:
            _set(plan["gone"], status=FAILED, error="The slide is no longer in the carousel")
        if not plan["remove"]:
            entry.update(ok=True, result="nothing left to remove")
        elif len(plan["urls"]) - len(plan["remove"]) <= plan["frames"]:
            reason = "No event slide would be left; a person decides (delete the post?)"
            _set(plan["edit_ids"], status=NEEDS_DECISION, error=reason)
            entry.update(ok=False, needs_decision=reason)
        else:
            slides = [Image.open(io.BytesIO(hand_post.download_slide(url))) for url in plan["urls"]]
            # A caption that lists none of the slides is left as it is.
            chunks = hand_post.caption_chunks(plan["typed_caption"]) if plan["numbers"] else None
            audio.remove_slides(
                device,
                school,
                plan["permalink"],
                slides,
                plan["remove"],
                chunks,
                caption_pause=hand_post.CAPTION_PAUSE_SECONDS,
            )
            get_sb().rpc(
                "finish_carousel_edit",
                {
                    "p_batch_id": batch_id,
                    "p_edit_ids": plan["edit_ids"],
                    "p_caption": plan["caption"],
                },
            ).execute()
            entry.update(ok=True, caption_entries_removed=plan["numbers"])
    except Exception as exc:
        shown = _challenge(device)
        entry.update(ok=False, error=str(exc)[:300])
        if shown is not None:
            notification.pause(school, shown)
            log.warning(
                "Instagram showed %r on %s's carousel edit; the account rests", shown, school
            )
            entry.update(restricted=shown, resting_until=notification.paused_until(school))
            # Instagram refused, not the edit: the try does not count.
            _retry(edits, count=False)
        else:
            log.warning("Could not edit %s's carousel %s", school, batch_id, exc_info=True)
            _retry(edits, count=True, error=str(exc)[:500])
    entry["ended"] = datetime.now(timezone.utc).isoformat()
    moves.log_move(entry)
    return entry


def _plan(batch_id: str, edits: list[dict[str, Any]]) -> dict[str, Any]:
    """What one edit of the carousel does: its slides' images in order (cover first),
    the indexes to remove, the caption entries to drop and the caption it ends with."""
    batch = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(
            "permalink,caption,published_cover_url,published_outro_url,published_positions_url,"
            f"{school_service.SCHOOL_SLUG_EMBED}"
        )
        .eq("id", batch_id)
        .single()
        .execute()
    ).data
    items = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_ITEMS)
        .select("id,position,published_asset_url")
        .eq("batch_id", batch_id)
        .order("position")
        .execute()
    ).data or []
    school = school_service.with_school_slug(batch)["school"]
    urls = [batch["published_cover_url"], *(item["published_asset_url"] for item in items)]
    # The outro and the positions slide, which come after the event slides.
    closing = [batch[key] for key in ("published_outro_url", "published_positions_url")]
    closing = [url for url in closing if url]
    urls += closing
    rank = {item["id"]: number for number, item in enumerate(items, start=1)}
    caption = str(batch["caption"])
    live = [edit for edit in edits if edit.get("item_id") in rank]
    numbers = {
        number
        for edit in live
        if (number := _entry_number(caption, rank[edit["item_id"]], edit.get("caption_entry")))
    }
    new_caption = caption_without(caption, numbers)
    return {
        "permalink": batch["permalink"],
        "urls": urls,
        # The slides that show no event of their own: the cover and the closing slides.
        "frames": 1 + len(closing),
        # Index 0 is the cover, so an event slide's index is its rank.
        "remove": sorted(rank[edit["item_id"]] for edit in live),
        "edit_ids": [edit["id"] for edit in live],
        "gone": [edit["id"] for edit in edits if edit not in live],
        "numbers": sorted(numbers),
        "caption": new_caption,
        "typed_caption": (
            test_account.without_mentions(new_caption)
            if test_account.is_test_school(school)
            else new_caption
        ),
    }


def _entry_number(caption: str, rank: int, entry: str | None) -> int | None:
    """The number of the caption entry for the slide at ``rank``: the entry numbered so,
    when its text is the one recorded for the slide, else the one entry with that text
    (an earlier edit numbered the entries again); None when the caption has neither."""
    if not entry:
        return None
    heading = _HEADING.match(entry)
    text = heading.group(2) if heading else entry
    found = [
        int(match.group(1))
        for line in caption.split("\n")
        if (match := _HEADING.match(line)) and match.group(2) == text
    ]
    if rank in found:
        return rank
    return found[0] if len(found) == 1 else None


def _pending_by_batch(school: str, moment: datetime) -> dict[str, list[dict[str, Any]]]:
    record = school_service.get_school(school)
    if record is None:
        return {}
    rows = (
        get_sb()
        .table(INSTAGRAM_CAROUSEL_EDITS)
        .select("id,batch_id,item_id,caption_entry,attempts")
        .eq("school_id", record.id)
        .eq("status", PENDING)
        .lte("not_before", moment.astimezone(timezone.utc).isoformat())
        .order("id")
        .execute()
    ).data or []
    batches: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        batches.setdefault(str(row["batch_id"]), []).append(row)
    return batches


def _retry(edits: list[dict[str, Any]], *, count: bool, error: str | None = None) -> None:
    """Try the edits again after ``carousel_edit_retry_minutes``; a counted try that was
    the last gives them up."""
    later = datetime.now(timezone.utc) + timedelta(minutes=PUBLISHING.carousel_edit_retry_minutes)
    for edit in edits:
        attempts = int(edit["attempts"]) + (1 if count else 0)
        values: dict[str, Any] = {"attempts": attempts, "not_before": later.isoformat()}
        if error is not None:
            values["error"] = error
        if attempts >= PUBLISHING.carousel_edit_attempts:
            values["status"] = FAILED
        _set([edit["id"]], **values)


def _set(edit_ids: list[int], **values: Any) -> None:
    if edit_ids:
        get_sb().table(INSTAGRAM_CAROUSEL_EDITS).update(
            {**values, "updated_at": datetime.now(timezone.utc).isoformat()}
        ).in_("id", edit_ids).execute()


def _challenge(device: EmulatorDevice) -> str | None:
    try:
        return device.challenge()
    except EmulatorError:
        return None
