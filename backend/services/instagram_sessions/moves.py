"""`ig`: the moves a Claude sitting makes on the emulator, one command per move.

A sitting (``sitting.py``) runs Claude Code with this command and raw ``adb`` on its
PATH: since 2026-12-02 the agent does the visible work by hand, and ``ig`` keeps the
plan (``ig status``), the draft's slides and caption for the app's composer (``ig prepare``,
``ig caption``), the gallery sticker and the records (``ig record``). ``ig post`` puts a
draft up through the API only while the control box says so (``post_through_api``).
Every move works on the sitting's own school account (``WAT2DO_SITTING_SCHOOL``), on the
emulator the worker already holds for it (``WAT2DO_EMULATOR_HELD``), and prints one
JSON object. Each move appends when it started and ended and how it went to the day's
sitting log, never a message's text.

The notification agent (``notification.py``) uses the same command for one DM, mention
or comment at a time: its moves reply, react with a heart, boost a shared post, accept a
request, mute an account that asked to be left out, and send the claim-link message
(``ig claim``) to a club that asked us to repost or feature its post (Tony, 2026-11-24),
at most once to each club. ``ig claim-url`` gives the claim link the agent types by hand
when an unclaimed club asks us to share its post (Tony, 2026-12-02: we only share posts
for clubs onboarding to Wat2Do). Every move that others can see waits a random pause first,
stays within its daily cap per account, works only in the thread it names, refuses a
thread whose sender asked to be left out, and stops at any challenge Instagram shows,
which pauses the account (``notification.pause``). ``ig shot``, ``ig screen`` and
``ig back`` look for one on the screen they read, before Back can close it, and from
then on the run's ``adb`` refuses every tap (``_rest``). With ``WAT2DO_NOTIFICATION_DRY_RUN``
set, the moves read a recorded thread instead and only say what they would do
(``_dry_run``).
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import random
import re
import sys
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from core.constants import (
    INSTAGRAM_BATCH_PUBLISHED,
    INSTAGRAM_MUSIC_ADDED,
    INSTAGRAM_MUSIC_FAILED,
    INSTAGRAM_MUSIC_PENDING,
)
from core.controlbox import controlbox
from core.database import get_sb
from core.tables import (
    CLUB_MEMBERS,
    CLUBS,
    EVENTS,
    INSTAGRAM_ACCOUNT_STATUS,
    INSTAGRAM_EXCLUDED_CLUBS,
    INSTAGRAM_PUBLISH_BATCHES,
    INSTAGRAM_PUBLISH_ITEMS,
    OUTREACH_LEADS,
)
from schemas.event_date import OccurrenceUpdate
from services import event_date_service, event_service, school_service
from services.event_feed_revalidation import event_feed_revalidation_service
from services.ingestion import items
from services.instagram_accounts import android_user, school_account_username
from services.instagram_emulator.account_status import read_account_status
from services.instagram_emulator.audio import like_and_repost
from services.instagram_emulator.comments import (
    PinLimitReached,
    like_comment,
    pin_comment,
    read_comments,
)
from services.instagram_emulator.device import (
    EmulatorDevice,
    EmulatorError,
    Node,
    challenge_on,
    exclusive,
)
from services.instagram_emulator.direct import (
    CLAIM_LINK,
    LeftOut,
    ThreadReader,
    asks_to_be_left_out,
    dms_refused,
    exclude_club,
    plain_handle,
    refuse_dms,
    refuse_if_excluded,
)
from services.instagram_emulator.following import FollowingReader
from services.instagram_emulator.inbox import open_row, read_inbox
from services.instagram_emulator.story import share_to_story
from services.instagram_publishing import milestones, music, stories
from services.instagram_sessions import hand_post, notification, sitting, test_account

EMULATOR = controlbox.instagram_emulator
DMS = controlbox.instagram_dms
PUBLISHING = controlbox.instagram_publishing
TORONTO = ZoneInfo("America/Toronto")
LOG_DIR = Path.home() / ".local/state/wat2do/instagram-sittings"
# Each day's Account Status screens, one per school account.
ACCOUNT_STATUS_DIR = LOG_DIR / "account-status"

CLAIM_MESSAGE = {
    "en": (
        "Hey! We're happy to keep featuring your events. One small favour: could you claim "
        "your club on Wat2Do? It adds a verified check to your page and events and really "
        "helps us build credibility with students. Here's your club's link: {link} Thank you!"
    ),
    "fr": (
        "Salut ! On continue avec plaisir a partager vos evenements. Petite faveur : "
        "pourriez-vous reclamer votre club sur Wat2Do ? Ca ajoute un crochet verifie a votre "
        "page et a vos evenements, et ca nous aide vraiment a gagner la confiance des "
        "etudiants. Voici le lien de votre club : {link} Merci !"
    ),
}

_ADDRESS = re.compile(r"(?:https?://)?(?:[a-z0-9-]+\.)+[a-z]{2,}\S*", re.IGNORECASE)
_OUR_ADDRESS = re.compile(r"^(?:https?://)?(?:[a-z0-9-]+\.)?wat2do\.io(?:/\S*)?$", re.IGNORECASE)
# A long number may be a code or a phone number a message tried to smuggle out.
_DIGITS = re.compile(r"\d{5,}")
# Anything that sends a message or a post to someone: only a move's own code taps it.
_SENDS = re.compile(r"^(?:send|send post|send separately|send to)$", re.IGNORECASE)
_PLAIN_QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"'})
# Moves that act on the account, refused while it rests after a challenge.
_ACTING = frozenset(
    {
        "post",
        "prepare",
        "caption",
        "finish",
        "stories",
        "reply",
        "heart",
        "boost",
        "accept",
        "mute",
        "claim",
        "share",
        "feature",
        "correction",
        "opt-out",
        "milestone-story",
        "fix-event",
        "like-comment",
        "pin-comment",
    }
)
# Moves that send a DM, refused outright on a French-language school's account.
_MESSAGING = frozenset({"reply", "claim"})
# Moves that only read what is on the device, or never touch it.
_READING = frozenset(
    {
        "status",
        "inbox",
        "read",
        "latest",
        "left-out",
        "claim-url",
        "composer",
        "screen",
        "shot",
        "milestones",
        "comments",
        "sticker",
        "record",
    }
)
# Left in the run's folder once the account rests: the ``adb`` next to ``ig`` then
# refuses every input but Back.
RESTING_MARKER = ".resting"
# In the sitting's folder: the carousel it was given the like, GIF and repost of.
_ENGAGEMENT_FILE = ".engagement.json"
# How many songs ``ig status`` gives the sitting agent to try, in play order.
_PLANNED_SONGS = 8
# How many of the account's newest posts ``ig comments`` reads.
_COMMENTED_POSTS = 3
# Tries at liking and reposting a boosted post, each from a fresh open of the app.
_LIKE_ATTEMPTS = 2
# ``ig tap --label``: how long it waits for the control, and with ``--until`` for what the
# tap should bring up, before it taps again, this many times in all.
_TAP_SECONDS = 15
_UNTIL_SECONDS = 8
_TAP_TRIES = 3
# How far back the daily caps and the per-thread repeats look.
_LOG_DAYS = 2


class MoveError(RuntimeError):
    """The move refused or failed; its message is printed for Claude to read."""


class ClaimUrlRefused(MoveError):
    """``ig claim-url`` gives no link; ``status`` says why, for the agent to act on:
    ``claimed`` (share as usual), ``left_out`` (nothing at all), ``no_club`` or
    ``unverified`` (no link is sent)."""

    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class ClaimTarget:
    """An unclaimed club of this school that may get its claim link."""

    club_id: int
    name: str
    handle: str
    # The claim token its link carries.
    token: str
    # Every claim token of its outreach leads: a draft typed earlier may carry any of them.
    tokens: frozenset[str]


def school() -> str:
    return os.environ["WAT2DO_SITTING_SCHOOL"]


def user() -> int:
    return android_user(school())


# --- the carousel ------------------------------------------------------------------


def status(_device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Today's draft and how to post it (``post_through``: "app", by hand in the Instagram
    app with ``ig prepare``, or "api", with ``ig post``), the posted carousel waiting for its
    follow-up, if any, and the plan for doing that follow-up by hand (``_plan``)."""
    record = school_service.get_school(school())
    draft = _todays_draft()
    waiting = _waiting_carousel()
    story = _story_carousel()
    left = _left_for_later_carousel()
    return {
        "school": school(),
        "school_name": record.name if record else school(),
        "account": school_account_username(school()),
        "language": record.language if record else "en",
        "todays_draft": draft,
        "post_through": "api" if PUBLISHING.post_through_api else "app",
        # Only the post itself (or the edit) this sitting: the rest comes in a later one.
        "first_pass": bool(os.environ.get("WAT2DO_SITTING_FIRST_PASS")),
        # A draft claimed by `ig prepare` and not yet recorded or released.
        "prepared_draft": _prepared_draft(),
        "posted_carousel_waiting": waiting,
        "minimum_slides": PUBLISHING.minimum_event_slides,
        "carousel_plan": _plan(
            waiting or story or left,
            record,
            song=waiting is not None,
            story=story,
            left=left,
            first_pass=bool(os.environ.get("WAT2DO_SITTING_FIRST_PASS")),
        ),
    }


def _prepared_draft() -> dict[str, Any] | None:
    """The draft an earlier try claimed, and whether its Share was tapped (then it may be
    up already)."""
    draft = hand_post.prepared(school())
    if draft is None:
        return None
    tapped = draft.get("share_tapped_at")
    return {
        "batch_id": draft["batch_id"],
        "slides": len(draft["slides"]),
        "prepared_minutes_ago": _minutes_since(draft["prepared_at"]),
        "share_tapped_minutes_ago": _minutes_since(tapped) if tapped else None,
    }


def _plan(
    batch: dict[str, Any] | None,
    record: Any,
    *,
    song: bool,
    story: dict[str, Any] | None,
    left: dict[str, Any] | None,
    first_pass: bool,
) -> dict[str, Any] | None:
    """What the sitting agent needs to finish a posted carousel by hand (Tony,
    2026-12-02): its link, the songs in play order, the place, each slide's club, the first
    event for the GIF and the GIF searches to make in turn, and the posts to share to the
    story. Only what is still due is given: ``song_due`` (the edit: song, place, tags),
    ``engage_due`` (like, GIF, repost) and ``story_due``. A first pass (``sitting``, Tony
    2026-12-07) leaves the story, like, GIF and repost to the school's later sitting, which
    gets them for the carousel that pass ``left`` even once its song is set. Given once,
    the last three stay due for the whole sitting (``_keep_engagement``), the GIF until it
    is recorded."""
    if batch is None:
        return None
    left_here = left is not None and left["id"] == batch["id"]
    engage = not first_pass and (song or left_here)
    # The test account (a hidden school) never shares real clubs' events to its story,
    # only its stand-in posts when it has some.
    story_due = (
        not first_pass
        and story is not None
        and story["id"] == batch["id"]
        and stories.hidden_school_story_posts(batch["id"]) != ()
    )
    plan: dict[str, Any] = {
        "batch_id": batch["id"],
        "permalink": batch["permalink"],
        "published_at": batch["published_at"],
        "posted_minutes_ago": _minutes_since(batch["published_at"]),
        "song_due": song,
        "engage_due": engage,
        "story_due": story_due,
    }
    if song:
        plan.update(
            song_attempts_so_far=int(batch.get("music_attempts") or 0),
            **_tagging_plan(batch["id"], record),
        )
    if engage:
        # One GIF a carousel: a retried song's sitting gets none, unless the first pass
        # left the GIF for it.
        kept = _kept_engagement()
        if kept is not None and kept["batch_id"] == batch["id"]:
            gif_due = kept["gif_due"]
        else:
            gif_due = (
                int(batch.get("music_attempts") or 0) == 0 or left_here
            ) and not sitting.gif_done(batch["id"])
            _keep_engagement(batch["id"], gif_due)
        plan["gif"] = _gif_plan(batch["id"]) if gif_due and PUBLISHING.gif_comments else None
    if story_due:
        plan["story_posts"] = stories.original_posts(batch["id"])
    return plan


def _minutes_since(moment: str) -> int:
    """How old the post on screen must be: Instagram's profile can go on showing an older
    post first long after ours went up (2026-12-26, on the test account: the song, place,
    like and GIF went to the post before it, whose cover was the same)."""
    return int((datetime.now(timezone.utc) - datetime.fromisoformat(moment)).total_seconds() // 60)


def _kept_engagement() -> dict[str, Any] | None:
    """The carousel this sitting was given the like, GIF and repost of, and whether its GIF
    is still due; None before its first plan with them."""
    folder = os.environ.get("WAT2DO_SITTING_DIR")
    path = Path(folder) / _ENGAGEMENT_FILE if folder else None
    if path is None or not path.exists():
        return None
    kept: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return kept


def _keep_engagement(batch_id: str, gif_due: bool) -> None:
    """Remember it for the rest of the sitting. A recorded song is no longer due, and with
    it went the like, GIF and repost: an agent that read ``ig status`` again before them
    skipped all three (2026-12-24, on the test account)."""
    folder = os.environ.get("WAT2DO_SITTING_DIR")
    if folder:
        (Path(folder) / _ENGAGEMENT_FILE).write_text(
            json.dumps({"batch_id": batch_id, "gif_due": gif_due}), encoding="utf-8"
        )


def _gif_plan(batch_id: str) -> dict[str, Any]:
    """The first event, which may keep the GIF off, and the searches to make in turn:
    ``next_search``, then each of ``then`` until one shows a clip safe to post. Code picks
    them, since the agents misread the rotation (``music.gif_searches_to_try``)."""
    searches = music.gif_searches_to_try()
    return {
        "first_event": music.first_event(batch_id),
        "next_search": searches[0],
        "then": searches[1:],
    }


def _tagging_plan(batch_id: str, record: Any) -> dict[str, Any]:
    """The songs to try in play order, the place to search for and each slide's club
    (slides count from 1, the cover being slide 1): set in the composer when the agent
    posts by hand, or in an edit of a carousel posted otherwise."""
    return {
        "songs": music.song_order(school())[:_PLANNED_SONGS],
        "place": planned_place(school(), record),
        "slide_tags": [
            {"slide": tag.slide + 1, "handle": tag.handle} for tag in music.slide_tags(batch_id)
        ],
    }


def planned_place(slug: str, record: Any) -> str:
    """The Instagram place a carousel tags: the school's name, or a hidden test school's
    stand-in place, since "Test University" has no Instagram location."""
    hidden = EMULATOR.hidden_school_accounts.get(slug)
    if hidden is not None and hidden.place:
        return hidden.place
    return record.name if record else slug


def sticker(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Put the school's Featured sticker in the gallery as its newest photo, so it is the
    first one the story editor's photo sticker picker shows."""
    record = school_service.get_school(school())
    name = device.put_photo(user(), stories.featured_sticker(record.language if record else "en"))
    return {"gallery_photo": name}


def record_move(_device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Record what the agent did by hand on the posted carousel, as the canned moves did,
    so autopublish, stats, the song rotation and the next carousels keep working."""
    if args.kind == "post":
        if args.sharing:
            return hand_post.sharing(_device, school())
        posted = hand_post.record(school(), args.permalink)
        # Still due whatever happens to this sitting from here on.
        sitting.keep_for_later(school(), posted["batch_id"])
        if not os.environ.get("WAT2DO_SITTING_FIRST_PASS"):
            # Its like, GIF and repost are this sitting's too, also when its song is
            # recorded before the plan is read again (2027-01-01: that hid all three).
            _keep_engagement(posted["batch_id"], gif_due=True)
        return posted
    if args.kind == "song":
        return _record_song(args)
    if args.kind == "gif":
        return _record_gif(_device, args)
    return _record_stories(args)


# How recent a comment of ours must read to be the GIF just posted: Instagram dates a
# comment in its sheet "2 seconds ago", "1 minute ago" (or "2s", "1m" in tight rows).
_FRESH_COMMENT = re.compile(
    r"^(?:just now|now|\d+\s*(?:s|secs?|seconds?)|(?:[1-9]|10)\s*(?:m|mins?|minutes?))"
    r"(?:\s+ago)?$",
    re.IGNORECASE,
)
# How far apart (pixels) the username, its time and the "Author" label of one comment row
# may sit vertically.
_ROW_PIXELS = 60


def _record_gif(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Record the GIF step: a search, when one was made, is remembered either way (with the
    planned searches made before it), so the next carousels pick other scenes. A GIF skipped before any search records only
    ``--none "<why>"`` (2026-12-18: tmu's sitting skipped it for a religious first event,
    and the record refused it for want of a search). ``--posted`` needs the search and is
    believed only when the open comments sheet shows a comment of ours that just went up
    (2026-12-02: usask's sitting recorded its search after GIPHY found nothing, and the
    record read as a GIF that was never there)."""
    if bool(args.posted) == bool(args.none):
        raise MoveError(
            'Say --posted (our GIF comment shows in the open comments sheet) or --none "<why>"'
        )
    query = " ".join((args.query or "").split()) or None
    if args.posted and query is None:
        raise MoveError("Give the GIPHY search you posted from with --query")
    result: dict[str, Any] = {"recorded": "gif", "query": query, "posted": bool(args.posted)}
    if args.posted:
        seen = own_fresh_comment(device.screen(), school_account_username(school()))
        if seen is None:
            raise MoveError(
                "No comment of ours that just went up shows on screen. Open the post's "
                "comments so our GIF comment is in view (it reads our name, Author and "
                'seconds ago), then record again; if no GIF went up, record --none "<why>"'
            )
        result["seen"] = seen
    else:
        result["why"] = " ".join(str(args.none).split())[:200]
    if query is not None:
        music.remember_gif_search(query)
    kept = _kept_engagement()
    if kept is not None:
        _keep_engagement(kept["batch_id"], gif_due=False)
        sitting.note_gif(kept["batch_id"])
    return result


def own_fresh_comment(nodes: list[Node], account: str) -> str | None:
    """The comments sheet's row of a comment ``account`` posted in the last minutes, as
    its username, time and "Author" label read, or None when the screen shows none."""
    if not any(node.label == "Comments" for node in nodes):
        return None
    names = [node for node in nodes if node.text.strip() == account]
    times = [node for node in nodes if _FRESH_COMMENT.match(node.label.strip())]
    authors = [node for node in nodes if node.label.strip() == "Author"]

    def middle(node: Node) -> int:
        return (node.bounds[1] + node.bounds[3]) // 2

    for name in names:
        when = next((t for t in times if abs(middle(t) - middle(name)) <= _ROW_PIXELS), None)
        author = next((a for a in authors if abs(middle(a) - middle(name)) <= _ROW_PIXELS), None)
        if when is not None and author is not None:
            return f"{name.text.strip()} {when.label.strip()} Author"
    return None


def _record_song(args: argparse.Namespace) -> dict[str, Any]:
    batch = _waiting_carousel()
    if batch is None:
        raise MoveError("No posted carousel of this school is waiting for its song")
    tries = int(batch.get("music_attempts") or 0) + 1
    if not args.track and notification.paused_until(school()) is not None:
        why = args.failed or "the account rests after an Instagram challenge"
        tries = music.keep_for_after_rest(batch["id"], why)
        return {
            "recorded": "song",
            "status": INSTAGRAM_MUSIC_PENDING,
            "tries": tries,
            "rests": True,
        }
    if args.track:
        music.record(batch["id"], INSTAGRAM_MUSIC_ADDED, tries, track=args.track[:200])
        return {"recorded": "song", "status": INSTAGRAM_MUSIC_ADDED, "track": args.track}
    if args.not_found:
        # Instagram had none of the songs: trying again would find none either.
        status = INSTAGRAM_MUSIC_FAILED
        error = "Instagram had none of the songs"
    elif args.failed:
        status = (
            INSTAGRAM_MUSIC_FAILED
            if tries >= PUBLISHING.music_attempts
            else INSTAGRAM_MUSIC_PENDING
        )
        error = args.failed[:500]
    else:
        raise MoveError("Give --track, --not-found or --failed")
    music.record(batch["id"], status, tries, error=error)
    return {"recorded": "song", "status": status, "tries": tries}


def _record_stories(args: argparse.Namespace) -> dict[str, Any]:
    if args.started:
        batch = _story_carousel()
        if batch is None:
            raise MoveError("No posted carousel of this school is waiting for its story")
        # Recorded before the first share, so a sitting stopped halfway never shares twice.
        stories.record(batch["id"], stories.STORY_FAILED, stories.STARTED)
        return {"recorded": "stories started", "batch_id": batch["id"]}
    if args.shared is None or args.of is None:
        raise MoveError("Give --started before the first share, or --shared N --of M after")
    batch = _story_started_carousel()
    if batch is None and args.of == 0:
        # With no post to share there is no first share to mark (brocku, 2026-12-23).
        waiting = _story_carousel()
        if waiting is not None and not stories.original_posts(waiting["id"]):
            batch = waiting
    if batch is None:
        raise MoveError("Run `ig record stories --started` before the first share")
    shared = max(0, min(args.shared, args.of))
    failed = (args.failed or "").strip()[:1500]
    error = None
    if shared < args.of or failed:
        error = f"{shared} of {args.of} posts shared." + (
            f" Not shared: {failed}" if failed else ""
        )
    # A carousel whose events have no Instagram post (all from a school directory) has
    # nothing to share: that story is done, not failed (brocku, 2026-12-23).
    done = shared > 0 or (args.of == 0 and not failed)
    stories.record(batch["id"], stories.STORY_POSTED if done else stories.STORY_FAILED, error)
    return {"recorded": "stories", "shared": shared, "of": args.of}


def post(_device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Post today's draft through Instagram's API (`wat2do-instagram publish-draft`), only
    while ``post_through_api`` is on (Tony, 2027-01-01: "I prefer we use the emulator")."""
    if not PUBLISHING.post_through_api:
        raise MoveError(
            "Posting through the API is off: post the draft in the Instagram app "
            "(`ig prepare`, `ig caption`, then `ig record post`)"
        )
    if hand_post.prepared(school()) is not None:
        raise MoveError("A draft is prepared for posting by hand: `ig release` it first")
    return hand_post.run_instagram(school(), "publish-draft", school())


def prepare(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Claim today's draft for posting by hand: its slides drawn, saved in the sitting's
    folder and put in the gallery, cover first, with the songs, place and club tags to
    set in the composer."""
    prepared = hand_post.prepare(device, user(), school(), Path(os.environ["WAT2DO_SITTING_DIR"]))
    if prepared.get("status") != "prepared":
        return prepared
    return {**prepared, **_tagging_plan(prepared["batch_id"], school_service.get_school(school()))}


def caption(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Type the prepared draft's caption into the focused field, a line at a time."""
    return hand_post.type_caption(device, user(), school())


def release(_device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Hand the prepared draft, never posted, back to review."""
    return hand_post.release(school(), not_posted=args.not_posted)


def finish(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Like, repost, GIF comment, place, club tags and song on the posted carousel."""
    batch = _waiting_carousel()
    if batch is None:
        raise MoveError("No posted carousel of this school is waiting for its song")
    outcome = music.finish(device, {**batch, "school": school()})
    row = _batch(batch["id"])
    return {"status": outcome, "track": row.get("music_track"), "error": row.get("music_error")}


def share_stories(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Share each event's original post to the story, once per carousel."""
    batch = _story_carousel()
    if batch is None:
        raise MoveError("No posted carousel of this school is waiting for its story")
    story = stories.share(device, school(), batch["id"])
    return {"shared": story.shared, "of": story.total, "not_shared": story.failed}


def milestone_report(_device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """The account's follower history, like record and celebrated milestones, and the
    milestones this check opened for a thank-you story."""
    return milestones.report(_school_id())


def milestone_story(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Post the thank-you story for an open milestone: a hundred followers, or a post's
    like record."""
    # Tony 2026-11-28: no milestone or like-record stories, ever.
    raise MoveError("Milestone stories are turned off")
    record = school_service.get_school(school())
    if record is None:
        raise MoveError("This school is not in the database")
    if args.followers is not None:
        wanted = milestones.Milestone("followers", args.followers)
    else:
        wanted = milestones.Milestone("likes", 0, milestones.Post("", args.likes, 0))
    try:
        return milestones.post_story(
            device,
            school_id=record.id,
            user=user(),
            username=school_account_username(school()),
            language=record.language,
            milestone=wanted,
        )
    except milestones.MilestoneError as exc:
        raise MoveError(str(exc)) from exc


def account_status(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Read the account's Account Status and store it (``store_account_status``). The
    worker's night pass (``status_pass.py``) reads every account once a day; this move is
    for reading one by hand."""
    return store_account_status(device, school(), user(), _school_id())


def store_account_status(
    device: EmulatorDevice, slug: str, android_user_id: int, school_id: int
) -> dict[str, Any]:
    """Read the school account's Account Status (Settings and activity > Account Status)
    and keep it as today's row of ``instagram_account_status``, so a restricted account
    shows on the admin's social dashboard and in the watchdog (Tony, 2026-12-03). Only
    opens and reads; the app is left on the home feed. Its screen is kept in
    ``ACCOUNT_STATUS_DIR``. The app must already be on the school's account."""
    account = school_account_username(slug)
    seen = read_account_status(device, android_user_id, account)
    checked = datetime.now(timezone.utc)
    folder = ACCOUNT_STATUS_DIR / _today()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{slug}.png").write_bytes(seen.screenshot)
    items = [{"name": item.name, "state": item.state} for item in seen.items]
    get_sb().table(INSTAGRAM_ACCOUNT_STATUS).upsert(
        {
            "school_id": school_id,
            "account": account,
            "checked_on": _today(),
            "checked_at": checked.isoformat(),
            "status": seen.status,
            "headline": seen.headline[:300],
            "summary": seen.summary[:500],
            "items": items,
        },
        on_conflict="school_id,checked_on",
    ).execute()
    return {
        "status": seen.status,
        "headline": seen.headline,
        "items": items,
        "screenshot": str(folder / f"{slug}.png"),
    }


# --- direct messages ---------------------------------------------------------------


def inbox(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Every listed thread once; a message request's own row wins."""
    rows = {row.name: row for row in read_inbox(device, user(), requests=False)}
    rows.update({row.name: row for row in read_inbox(device, user(), requests=True)})
    handled = _requests_handled()
    claimed = {entry.get("thread") for entry in _logged(("claim",))}
    messaging = not dms_refused(school())
    return {
        "threads": [
            {
                "name": row.name,
                "preview": _without_claim_links(row.preview),
                "age_days": row.age_days,
                "unread": row.unread,
                "request": row.request,
                "ours_last": row.ours,
                # A claim follows up a request we handled a day ago, once nothing is new.
                "claim_due": messaging
                and row.ours
                and row.name not in claimed
                and _follow_up_due(handled.get(row.name)),
            }
            for row in rows.values()
        ]
    }


def read(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    reader = _reader(device, args.thread)
    messages = [
        {**message, "text": _without_claim_links(message["text"])} for message in reader.read()
    ]
    # Whether its newest dated message is over a week old, known once it is read.
    return {"thread": args.thread, "stale": reader.stale, "messages": messages}


def left_out(_device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Every account that may get nothing from us (``instagram_excluded_clubs``, the list
    ``refuse_if_excluded`` checks), for an agent that replies on the emulator itself to
    check a thread's sender against before it types anything (Tony, 2026-12-01)."""
    rows = get_sb().table(INSTAGRAM_EXCLUDED_CLUBS).select("ig_handle").execute().data
    return {"left_out": sorted({plain_handle(row["ig_handle"]) for row in rows})}


def latest(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Who sent the thread's newest message and when, never its text: the notification
    pull's look at a thread the inbox shows no time for (``ThreadReader.newest``)."""
    return {"thread": args.thread, **_reader(device, args.thread).newest(datetime.now(TORONTO))}


def claim(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Send the club behind ``username`` its claim-link message in the thread.

    The one DM a sitting sends, at most once to each club, and only in the club's own
    thread (``ThreadReader.send_claim`` checks the thread before touching it). It only
    follows up: at least ``claim_follow_up_hours`` after we shared or featured the post
    the thread asked for, with our message still the newest there, never alongside that
    reply (Tony, 2026-11-25). A claim-link draft already waiting there is sent as it is
    when it carries the club's own link. Each account sends at most
    ``claim_sends_per_account_per_day`` a day, each a random ``claim_send_gap_*_seconds``
    after its last, so it never sends in a burst.
    """
    if DMS.claim_sends_per_account_per_day == 0:
        raise MoveError("Claim messages are switched off; send nothing")
    if not _follow_up_due(_requests_handled().get(args.thread)):
        raise MoveError(
            "Not due: a claim only follows up a day after we shared or featured a post "
            "this thread asked for"
        )
    target = claim_target(args.username)
    sent_today = _claims_sent_today()
    if len(sent_today) >= DMS.claim_sends_per_account_per_day:
        raise MoveError("This account sent its claim messages for today; try again tomorrow")
    if sent_today:
        gap = random.uniform(DMS.claim_send_gap_min_seconds, DMS.claim_send_gap_max_seconds)
        wait = gap - (datetime.now(timezone.utc) - max(sent_today)).total_seconds()
        if wait > 0:
            time.sleep(wait)
    outcome = _reader(device, args.thread).send_claim(
        _claim_message(target.token), handle=target.handle, tokens=target.tokens
    )
    return {
        "thread": args.thread,
        "claim_for": target.name,
        "club_id": target.club_id,
        "status": outcome,
    }


def _claim_message(token: str) -> str:
    record = school_service.get_school(school())
    language = "fr" if record and record.language == "fr" else "en"
    link = f"https://{school()}.wat2do.io/claim/{token}"
    return plain(CLAIM_MESSAGE[language].format(link=link))


def _claims_sent_today() -> list[datetime]:
    """When this account's claim messages went out today, from the sitting log."""
    return [
        datetime.fromisoformat(entry["ended"])
        for entry in _logged(("claim",), [LOG_DIR / f"{_today()}.jsonl"])
    ]


def _claimed_before(club_id: int, name: str) -> bool:
    """Whether this account ever sent the club its claim message, from every sitting log.
    Logs from before 2026-11-25 name the club only (``claim_for``)."""
    return any(
        entry["result"].get("club_id") == club_id or entry["result"].get("claim_for") == name
        for entry in _logged(("claim",))
    )


def _requests_handled() -> dict[str, datetime]:
    """When this account last shared or featured a post each thread asked for, by thread."""
    handled: dict[str, datetime] = {}
    for entry in _logged(("share", "feature", "boost")):
        ended = datetime.fromisoformat(entry["ended"])
        handled[entry.get("thread", "")] = max(ended, handled.get(entry.get("thread", ""), ended))
    return handled


def _follow_up_due(handled_at: datetime | None) -> bool:
    """Whether a request handled at ``handled_at`` is old enough for its claim follow-up."""
    follow_up = timedelta(hours=DMS.claim_follow_up_hours)
    return handled_at is not None and datetime.now(timezone.utc) - handled_at >= follow_up


def _logged(moves: tuple[str, ...], paths: list[Path] | None = None) -> list[dict[str, Any]]:
    """This account's moves of these kinds that succeeded, from the given days' sitting
    logs (every day's by default)."""
    entries = []
    for path in sorted(LOG_DIR.glob("*.jsonl")) if paths is None else paths:
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if entry.get("school") == school() and entry.get("move") in moves and entry.get("ok"):
                entries.append({**entry, "result": entry.get("result") or {}})
    return entries


def share(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Share a post they shared in the thread to our story; its event joins a carousel."""
    url = _their_share(device, args.thread, args.post)
    if device.free_data_megabytes() < EMULATOR.min_free_data_megabytes:
        raise MoveError("The emulator is low on storage; story shares wait")
    items.request_carousel(url, school=school())
    share_to_story(device, school(), url)
    return {"status": "shared to the story", "post": url}


def feature(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Put the events of a post they shared in the thread into an upcoming carousel."""
    url = _their_share(device, args.thread, args.post)
    items.request_carousel(url, school=school())
    return {"status": "requested for an upcoming carousel", "post": url}


def correction(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Queue what they wrote since our last message for the listing they say is wrong."""
    thread = _reader(device, args.thread).read()
    words = their_latest_words(thread)
    if not words:
        raise MoveError("They wrote nothing since our last message")
    items.queue_dm(words, school=school(), sender=sender(thread) or None)
    return {"status": "queued for the listing fix"}


def opt_out(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Leave the sender's club out of every carousel from now on."""
    handle = sender(_reader(device, args.thread).read())
    if not handle:
        raise MoveError("The sender's username could not be read")
    exclude_club(handle, reason=f"Asked in {school_account_username(school())}'s DMs")
    return {"status": "left out of carousels", "club": handle}


# --- the notification agent's moves ------------------------------------------------


def reply(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Send a short reply in the thread, only while their newest message is newer than
    ours (one reply per message of theirs), at most ``replies_per_thread_per_day`` in one
    thread and ``replies_per_account_per_day`` in all a day. A thread whose sender asked
    to be left out gets only the acknowledgement of that opt-out."""
    text = safe_reply(args.text)
    if text is None:
        raise MoveError(
            "Refused: the reply must be plain text up to "
            f"{DMS.reply_max_characters} characters, with no tag, no email but "
            f"{DMS.contact_email}, no link outside wat2do.io and no long number"
        )
    if _count("reply", thread=args.thread, hours=24) >= DMS.replies_per_thread_per_day:
        raise MoveError(
            f"Refused: this thread already got {DMS.replies_per_thread_per_day} replies today"
        )
    _within_cap("reply", DMS.replies_per_account_per_day)
    reader = _reader(device, args.thread)
    thread = reader.read()
    if thread and thread[-1]["from"] == "us":
        raise MoveError("Refused: we already answered their newest message")
    if _left_out(thread) and not _done("opt-out", thread=args.thread):
        raise MoveError("Refused: they asked to be left out; only an opt-out is acknowledged")
    _pace()
    reader.send_reply(text)
    return {"thread": args.thread, "status": "reply sent"}


def heart(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """React with a heart to their newest message, once per thread within
    ``thread_repeat_hours``."""
    _once_per_thread("heart", args.thread)
    _within_cap("heart", DMS.hearts_per_account_per_day)
    reader = _reader(device, args.thread)
    _refuse_if_left_out(reader.read())
    _pace()
    hearted = reader.heart()
    status = (
        "hearted their newest message" if hearted else "their newest message already had our heart"
    )
    return {"thread": args.thread, "status": status}


def boost(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Like and repost a post they shared in the thread, put its events in an upcoming
    carousel and share it to our story; each post once."""
    if any(
        args.post in (entry.get("post"), entry["result"].get("post"))
        for entry in _logged(("boost", "share"))
    ):
        raise MoveError("Refused: this post was already boosted or shared to our story")
    _within_cap("boost", DMS.boosts_per_account_per_day)
    reader = _reader(device, args.thread)
    thread = reader.read()
    _refuse_if_left_out(thread)
    url = _shared_in(thread, args.post)
    if device.free_data_megabytes() < EMULATOR.min_free_data_megabytes:
        raise MoveError("The emulator is low on storage; story shares wait")
    _pace()
    liked = _like_and_repost(device, url)
    items.request_carousel(url, school=school())
    share_to_story(device, school(), url)
    result: dict[str, Any] = {
        "status": "shared to the story",
        "post": url,
        "liked_and_reposted": liked,
    }
    if not liked:
        result["problem"] = (
            "Instagram would not like or repost the post (tried twice); say so in problems"
        )
    return result


def _like_and_repost(device: EmulatorDevice, url: str) -> bool:
    """Like and repost the post, once more from a fresh open of the app when the first
    try fails; False when both failed. The story share matters most, so a failure is
    reported in the move's answer (and the agent's problems), never raised (Tony,
    2026-11-30: a boost's failed like went unseen)."""
    for _attempt in range(_LIKE_ATTEMPTS):
        try:
            like_and_repost(device, user(), url)
            return True
        except EmulatorError:
            continue
    return False


def accept(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Accept the thread's message request."""
    reader = _reader(device, args.thread)
    _refuse_if_left_out(reader.read())
    _pace()
    accepted = reader.accept()
    return {"thread": args.thread, "status": "accepted" if accepted else "not a request"}


def mute(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Turn off our notifications of the sender's posts, stories and reels, so nothing
    of theirs is picked up again (after ``ig opt-out``)."""
    handle = sender(_reader(device, args.thread).read())
    if not handle:
        raise MoveError("The sender's username could not be read")
    _pace()
    reader = FollowingReader(device, user(), profile_wait_seconds=EMULATOR.screen_wait_seconds)
    outcome = reader.mute(handle)
    return {"status": outcome, "account": handle}


def find_event(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """The sender's club's events at this school from the last week on, each with the
    posted carousels it is a slide of, so a correction can name the event it fixes."""
    handle = sender(_reader(device, args.thread).read())
    if not handle:
        raise MoveError("The sender's username could not be read")
    events = _club_events(handle)
    slides = _posted_slides([event["id"] for event in events])
    return {
        "club": handle,
        "events": [{**event, "carousels": slides.get(event["id"], [])} for event in events],
    }


def fix_event(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Correct one of the sender's club's events the way the app's own edit does
    (``update_event_with_occurrences``), with only what they said was wrong."""
    handle = sender(_reader(device, args.thread).read())
    if not handle:
        raise MoveError("The sender's username could not be read")
    if args.event not in {event["id"] for event in _club_events(handle)}:
        raise MoveError(f"Event {args.event} is not one of {handle}'s events here")
    event = event_service.get_event(args.event)
    if event is None:
        raise MoveError(f"Event {args.event} is gone")
    patch: dict[str, Any] = {}
    if args.title:
        patch["title"] = plain(args.title)[:200]
    if args.location:
        # The map finds the new place again.
        patch.update(location=plain(args.location)[:200], map_location=None)
    if args.cancelled:
        patch["cancelled"] = True
    occurrences = _moved(event, args.start, args.end) if args.start or args.end else None
    if not patch and occurrences is None:
        raise MoveError("Nothing to fix: give --title, --location, --start, --end or --cancelled")
    event_service.update_event_and_occurrences(args.event, patch, occurrences)
    event_feed_revalidation_service.revalidate_schools([school()], resources=("events", "clubs"))
    return {"event": args.event, "fixed": sorted([*patch, *(["dates"] if occurrences else [])])}


def comments(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """The comments on this account's newest posted carousels: who wrote each, and
    whether we liked or pinned it. ``ig shot`` shows their words."""
    posts = [row for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED) if row.get("permalink")]
    found = []
    for row in posts[:_COMMENTED_POSTS]:
        found.append(
            {
                "post": row["permalink"],
                "comments": [
                    {"author": c.author, "liked": c.liked, "pinned": c.pinned}
                    for c in read_comments(
                        device, user(), row["permalink"], owner=school_account_username(school())
                    )
                ],
            }
        )
    return {"posts": found}


def like_comment_move(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Like a comment on one of our posts (every one but spam, scams and hate)."""
    _ours(args.post)
    _within_cap("like-comment", DMS.comment_likes_per_account_per_day)
    _pace()
    liked = like_comment(
        device, user(), args.post, args.author, owner=school_account_username(school())
    )
    return {"post": args.post, "status": "liked" if liked else "already liked"}


def pin_comment_move(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Pin a genuine comment on one of our posts; at most three stay pinned per post."""
    _ours(args.post)
    _within_cap("pin-comment", DMS.pins_per_account_per_day)
    _pace()
    try:
        pinned = pin_comment(
            device, user(), args.post, args.author, owner=school_account_username(school())
        )
    except PinLimitReached as exc:
        raise MoveError(f"{exc}; leave the pins as they are") from exc
    return {"post": args.post, "status": "pinned" if pinned else "already pinned"}


# --- looking and touching ----------------------------------------------------------


def screen(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """What the screen shows: each labelled element with its tap point."""
    nodes = device.screen()
    stop = _stop_if_challenged(nodes)
    return {**stop, "keyboard": keyboard_up(device), "elements": _elements(nodes)}


def shot(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Save a screenshot in the sitting's folder for Claude to look at, with the screen's
    elements and their tap points.

    The screen is read first, which waits until it stops changing, so a shot taken right
    after a tap, a Back or a scroll shows where it landed, not the screen in motion, and
    the agent needs no wait of its own and no second command for the tap points.
    """
    nodes = device.screen()
    stop = _stop_if_challenged(nodes)
    folder = Path(os.environ["WAT2DO_SITTING_DIR"])
    path = folder / f"screen-{int(time.time() * 1000)}.png"
    path.write_bytes(device.screenshot())
    return {
        **stop,
        "path": path.name,
        "keyboard": keyboard_up(device),
        "elements": _elements(nodes),
    }


def keyboard_up(device: EmulatorDevice) -> bool | None:
    """Whether Android shows the on-screen keyboard (None when it cannot tell): a tap meant
    for the screen under it types a letter instead (2026-12-02: sfu's and ucalgary's sweeps
    typed a stray letter into a club's message box)."""
    try:
        state = device.adb("shell", "dumpsys", "input_method")
    except EmulatorError:
        return None
    return "mInputShown=true" in state if isinstance(state, str) else None


def _elements(nodes: list[Node]) -> list[dict[str, str]]:
    shown = []
    for node in nodes:
        text = node.label.strip()
        if not text and not node.resource_id:
            continue
        x1, y1, x2, y2 = node.bounds
        shown.append(
            {"text": text[:120], "id": node.resource_id, "at": f"{(x1 + x2) // 2},{(y1 + y2) // 2}"}
        )
    return shown[:150]


def _area(node: Node) -> int:
    """Of two elements with one label the smaller is the control itself: the composer's
    "Add location" row also holds the text under it, where a tap does nothing."""
    x1, y1, x2, y2 = node.bounds
    return (x2 - x1) * (y2 - y1)


def tap(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """Tap an element by its label, or a point; never anything that sends a message."""
    nodes = device.screen()
    if args.at:
        x, y = (int(value) for value in args.at.split(","))
        under = [
            n for n in nodes if n.bounds[0] <= x <= n.bounds[2] and n.bounds[1] <= y <= n.bounds[3]
        ]
        if any(_SENDS.match(n.label.strip()) for n in under):
            raise MoveError("Refused: that point is a Send button")
        device.adb("shell", "input", "tap", str(x), str(y))
        return {"tapped": args.at}
    if _SENDS.match(args.label.strip()):
        raise MoveError("Refused: a person sends every message")
    wanted = re.compile(rf"^{re.escape(args.label)}$", re.IGNORECASE)
    until = re.compile(rf"^{re.escape(args.until)}", re.IGNORECASE) if args.until else None
    for tapped in range(_TAP_TRIES if until else 1):
        # The control can still be on its way, or moving (the composer's rows jump down when
        # Instagram's song suggestions load, 2027-01-01): wait for it, tap it where it is.
        node = device.watch(
            lambda nodes: min(
                (n for n in nodes if wanted.match(n.label.strip())), key=_area, default=None
            ),
            seconds=_TAP_SECONDS,
        )
        if node is None:
            if tapped and until and device.find(until) is not None:
                return {"tapped": args.label, "shows": args.until}
            raise MoveError(f"Nothing labelled {args.label!r} is on screen")
        device.tap(node)
        if until is None:
            return {"tapped": args.label}
        # A tap while a screen still opens or closes is lost: tap again until it worked.
        if device.watch(lambda nodes: device.find(until, nodes), seconds=_UNTIL_SECONDS):
            return {"tapped": args.label, "shows": args.until}
    raise MoveError(f"Tapped {args.label!r} {_TAP_TRIES} times, {args.until!r} never showed")


def back(device: EmulatorDevice, _args: argparse.Namespace) -> dict[str, Any]:
    """Press Back, after looking for a challenge on the screen: Back closes Instagram's
    "Try Again Later" dialog, and the look after the move would then find nothing
    (2026-12-05: five accounts were never rested and hit it five times each)."""
    stop = _stop_if_challenged(device.screen())
    device.back()
    return {**stop, "status": "back"}


def scroll(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    (device.scroll_up if args.direction == "up" else device.scroll_down)()
    return {"scrolled": args.direction}


# --- helpers -----------------------------------------------------------------------


def safe_reply(text: object) -> str | None:
    """The reply as one line of plain text the emulator can type, or None if unsafe.

    Accents are folded to plain letters and anything else outside printable ASCII is
    dropped, since the emulator types through adb. A tag, an email address other than
    ours, a link to anywhere but Wat2Do, or a long number rejects the reply instead of
    being trimmed.
    """
    reply = plain(str(text or ""))
    if not reply or len(reply) > DMS.reply_max_characters:
        return None
    if "@" in reply.replace(DMS.contact_email, "") or _DIGITS.search(reply):
        return None
    if any(not _OUR_ADDRESS.match(address.rstrip(".,!?)")) for address in _ADDRESS.findall(reply)):
        return None
    return reply


def plain(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text.translate(_PLAIN_QUOTES))
    ascii_only = folded.encode("ascii", "ignore").decode()
    return " ".join("".join(ch for ch in ascii_only if ch.isprintable()).split())


def sender(thread: list[dict[str, Any]]) -> str:
    """The other account's username, or "" when the screen never showed it."""
    return next(
        (plain_handle(item.get("sender")) for item in thread if plain_handle(item.get("sender"))),
        "",
    )


def their_latest_words(thread: list[dict[str, Any]]) -> str:
    """What they wrote since our last message."""
    last_ours = max((i for i, item in enumerate(thread) if item.get("from") == "us"), default=-1)
    return "\n".join(
        str(item["text"])
        for item in thread[last_ours + 1 :]
        if item.get("from") == "them" and item.get("text")
    )


def claim_target(handle: str) -> ClaimTarget:
    """The club this school lists under ``handle``, unclaimed, not left out and never sent
    its claim message, with an outreach lead made for it if it has none."""
    wanted = plain_handle(handle)
    record = school_service.get_school(school())
    if record is None:
        raise MoveError("This school is not in the database")
    clubs = (
        get_sb()
        .table(CLUBS)
        .select("id,club_name,ig,created_by")
        .eq("school_id", record.id)
        # Any case, with or without "@"; the exact handle is checked below.
        .ilike("ig", f"%{wanted}")
        .execute()
    ).data or []
    club = next((c for c in clubs if plain_handle(c.get("ig")) == wanted), None)
    if club is None:
        raise MoveError(f"No club at this school has the Instagram account {wanted}")
    refuse_if_excluded(wanted)
    members = (
        get_sb().table(CLUB_MEMBERS).select("club_id").eq("club_id", club["id"]).limit(1).execute()
    ).data
    if club.get("created_by") or members:
        raise MoveError("This club already has an owner, so it has nothing to claim")
    if _claimed_before(club["id"], club["club_name"]):
        raise MoveError("This club was already sent its claim message; send it nothing more")
    leads = (
        get_sb()
        .table(OUTREACH_LEADS)
        .select("claim_token,status")
        .eq("club_id", club["id"])
        .execute()
    ).data or []
    lead = next((lead for lead in leads if lead.get("status") != "claimed"), None)
    if lead is None:
        lead = (
            get_sb()
            .table(OUTREACH_LEADS)
            .insert({"club_id": club["id"], "notes": "Claim link drafted in a DM sitting."})
            .execute()
        ).data[0]
        leads.append(lead)
    return ClaimTarget(
        club_id=club["id"],
        name=club["club_name"],
        handle=wanted,
        token=str(lead["claim_token"]),
        tokens=frozenset(str(lead["claim_token"]).casefold() for lead in leads),
    )


_COMPOSER = re.compile(r"^row_thread_composer_edittext$")
# Outreach lead statuses of a club that said no to us: it never gets a claim link.
_SAID_NO = frozenset({"not_interested", "dismissed"})
_CLAIM_LINK_CHECK_SECONDS = 15


def claim_url(_device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """The claim link of the club behind ``username``, the thread's sender, for the agent
    to type on its own line when that club asks us to share its post (Tony, 2026-12-02:
    we only share posts for clubs onboarding to Wat2Do).

    Weeks ago wrong clubs' links went out, so the link is only given when this school
    lists exactly one club under that very account, nobody manages it yet, it never
    asked to be left out or said no to outreach, and the public claim page's API names
    that same club at this school for the token. A club with no open outreach lead gets
    one (its token), as ``claim_target`` does; no other club's lead is ever made.
    """
    wanted = plain_handle(args.username)
    if not wanted:
        raise ClaimUrlRefused("no_club", "Give the sender's Instagram username")
    clubs = (
        get_sb()
        .table(CLUBS)
        .select("id,club_name,ig,created_by")
        .eq("school_id", _school_id())
        # Any case, with or without "@"; the exact handle is checked below.
        .ilike("ig", f"%{wanted}")
        .execute()
    ).data or []
    matches = [c for c in clubs if plain_handle(c.get("ig")) == wanted]
    if not matches:
        raise ClaimUrlRefused(
            "no_club", f"No club at this school has the Instagram account {wanted}"
        )
    if len(matches) > 1:
        raise ClaimUrlRefused(
            "unverified", f"{len(matches)} clubs at this school have the account {wanted}"
        )
    club = matches[0]
    try:
        refuse_if_excluded(wanted)
    except LeftOut as exc:
        raise ClaimUrlRefused("left_out", str(exc)) from exc
    members = (
        get_sb().table(CLUB_MEMBERS).select("club_id").eq("club_id", club["id"]).limit(1).execute()
    ).data
    if club.get("created_by") or members:
        raise ClaimUrlRefused("claimed", "This club already has an owner on Wat2Do")
    leads = (
        get_sb()
        .table(OUTREACH_LEADS)
        .select("claim_token,status")
        .eq("club_id", club["id"])
        .execute()
    ).data or []
    if any(lead.get("status") in _SAID_NO for lead in leads):
        raise ClaimUrlRefused("left_out", "This club said no to our outreach; send it nothing")
    lead = next((lead for lead in leads if lead.get("status") != "claimed"), None)
    if lead is None:
        lead = (
            get_sb()
            .table(OUTREACH_LEADS)
            .insert({"club_id": club["id"], "notes": "Claim link for a DM share request."})
            .execute()
        ).data[0]
    token = str(lead["claim_token"])
    _check_claim_link(token, club)
    return {
        "club": club["club_name"],
        "handle": wanted,
        "status": "unclaimed",
        "url": f"https://{school()}.wat2do.io/claim/{token}",
    }


def composer(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    """The open thread's unsent text in full (``ig shot`` cuts texts at 120 characters),
    and with ``--url`` whether its last line is exactly that link, the only link in it:
    the check before a claim-link reply is sent."""
    nodes = device.screen()
    field = device.find(_COMPOSER, nodes)
    if field is None:
        raise MoveError("No message field is on screen; open the thread first")
    header = next((n.text for n in nodes if n.resource_id == "header_title"), "")
    text = field.text
    shown: dict[str, Any] = {"thread_header": header, "text": text}
    if args.url:
        lines = [line.strip() for line in text.strip().splitlines()]
        shown["url_ok"] = (
            len(lines) > 1
            and lines[-1] == args.url
            and len(_ADDRESS.findall(text)) == 1
            and len(CLAIM_LINK.findall(text)) == 1
        )
    return shown


def _check_claim_link(token: str, club: dict[str, Any]) -> None:
    """Refuse unless the live claim page would hand over ``club`` at this school."""
    api = f"https://{school()}.wat2do.io/api/clubs/claim-links/{token}"
    try:
        response = httpx.get(api, timeout=_CLAIM_LINK_CHECK_SECONDS)
        shown = response.json() if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        shown = None
    if not isinstance(shown, dict) or (
        shown.get("club_id"),
        shown.get("club_name"),
        shown.get("school"),
    ) != (club["id"], club["club_name"], school()):
        raise ClaimUrlRefused(
            "unverified", "The claim page does not show this club at this school; send no link"
        )


def _reader(device: EmulatorDevice, thread: str) -> ThreadReader:
    return ThreadReader(device, school(), thread, lambda: open_row(device, user(), thread))


def _club_events(handle: str) -> list[dict[str, Any]]:
    """The club's events at this school, by its account or its club's, from a week ago on."""
    clubs = (
        get_sb()
        .table(CLUBS)
        .select("id,ig")
        .eq("school_id", _school_id())
        .ilike("ig", f"%{handle}")
        .execute()
    ).data or []
    club_ids = [club["id"] for club in clubs if plain_handle(club.get("ig")) == handle]
    owned = f"ig_handle.eq.{handle}" + (
        f",club_id.in.({','.join(str(club_id) for club_id in club_ids)})" if club_ids else ""
    )
    rows = (
        get_sb()
        .table(EVENTS)
        .select("id,title,location,cancelled")
        .eq("school_id", _school_id())
        .or_(owned)
        .order("id", desc=True)
        .limit(40)
        .execute()
    ).data or []
    since = datetime.now(timezone.utc) - timedelta(days=7)
    dates = event_date_service.list_for_events([row["id"] for row in rows])
    tz = ZoneInfo(school_service.get_school(school()).timezone)  # type: ignore[union-attr]
    events = []
    for row in rows:
        occurrences = [
            o for o in dates.get(row["id"], []) if (o.dtend_utc or o.dtstart_utc) >= since
        ]
        if occurrences:
            events.append(
                {
                    **row,
                    "dates": [
                        {
                            "start": o.dtstart_utc.astimezone(tz).strftime("%Y-%m-%dT%H:%M"),
                            "end": o.dtend_utc.astimezone(tz).strftime("%Y-%m-%dT%H:%M")
                            if o.dtend_utc
                            else None,
                        }
                        for o in occurrences
                    ],
                }
            )
    return events


def _posted_slides(event_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    """For each event, the posted carousels of this school it is a slide of."""
    if not event_ids:
        return {}
    items = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_ITEMS)
        .select("event_id,batch_id,position")
        .in_("event_id", event_ids)
        .execute()
    ).data or []
    posted = {row["id"]: row for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED)}
    found: dict[int, list[dict[str, Any]]] = {}
    for item in items:
        batch = posted.get(item["batch_id"])
        if batch is not None:
            found.setdefault(item["event_id"], []).append(
                {"batch": batch["id"], "permalink": batch["permalink"]}
            )
    return found


def _moved(event: Any, start: str | None, end: str | None) -> list[OccurrenceUpdate]:
    """The event's dates with its first one moved to ``start``/``end`` (local times)."""
    record = school_service.get_school(school())
    tz = ZoneInfo(record.timezone if record else "America/Toronto")
    occurrences = sorted(event.occurrences, key=lambda o: o.dtstart_utc)
    if not occurrences:
        raise MoveError("The event has no date to move")
    first = occurrences[0]
    try:
        new_start = datetime.fromisoformat(start).replace(tzinfo=tz) if start else first.dtstart_utc
        new_end = datetime.fromisoformat(end).replace(tzinfo=tz) if end else None
    except ValueError as exc:
        raise MoveError("Give times as YYYY-MM-DDTHH:MM, local to the school") from exc
    if new_end is None and first.dtend_utc is not None:
        # A moved start keeps the event's length.
        new_end = new_start + (first.dtend_utc - first.dtstart_utc)
    moved = [OccurrenceUpdate(id=first.id, dtstart_utc=new_start, dtend_utc=new_end, tz=first.tz)]
    moved += [
        OccurrenceUpdate(
            id=o.id, dtstart_utc=o.dtstart_utc, dtend_utc=o.dtend_utc, duration=o.duration, tz=o.tz
        )
        for o in occurrences[1:]
    ]
    return moved


def _ours(permalink: str) -> None:
    """Refuse a post that is not one of this account's posted carousels."""
    posts = {row.get("permalink") for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED)}
    if permalink not in posts:
        raise MoveError("That is not one of this account's posts")


def _left_out(thread: list[dict[str, Any]]) -> bool:
    """Whether the sender asked to be left out: their club is excluded, or their own
    words in the thread ask us to stop or to ask first."""
    if asks_to_be_left_out(thread):
        return True
    handle = sender(thread)
    try:
        if handle:
            refuse_if_excluded(handle)
    except LeftOut:
        return True
    return False


def _refuse_if_left_out(thread: list[dict[str, Any]]) -> None:
    if _left_out(thread):
        raise MoveError("Refused: they asked to be left out; nothing is done in this thread")


def _shared_in(thread: list[dict[str, Any]], url: str) -> str:
    """``url`` when they shared it in this thread with its owner readable."""
    if not any(
        item.get("from") == "them"
        and item.get("shared_url") == url
        and plain_handle(item.get("shared_owner"))
        for item in thread
    ):
        raise MoveError("That post was not shared by them in this thread")
    return url


def _entries(move: str) -> list[dict[str, Any]]:
    """This account's successful ``move``s in the last ``_LOG_DAYS`` days' logs."""
    today = datetime.now(TORONTO).date()
    days = [today - timedelta(days=offset) for offset in range(_LOG_DAYS)]
    return _logged((move,), [LOG_DIR / f"{day.isoformat()}.jsonl" for day in days])


def _done(move: str, *, thread: str | None = None, hours: float | None = None) -> bool:
    """Whether ``move`` succeeded (in ``thread``) within ``hours`` (``thread_repeat_hours``)."""
    since = datetime.now(timezone.utc) - timedelta(hours=hours or DMS.thread_repeat_hours)
    return any(
        datetime.fromisoformat(entry["ended"]) >= since
        and (thread is None or entry.get("thread") == thread)
        for entry in _entries(move)
    )


def _count(move: str, *, thread: str, hours: float) -> int:
    """How many times ``move`` succeeded in ``thread`` within ``hours``."""
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    return sum(
        1
        for entry in _entries(move)
        if datetime.fromisoformat(entry["ended"]) >= since and entry.get("thread") == thread
    )


def _once_per_thread(move: str, thread: str) -> None:
    if _done(move, thread=thread):
        raise MoveError(
            f"Refused: this thread already got a {move} in the last {DMS.thread_repeat_hours} h"
        )


def _within_cap(move: str, cap: int) -> None:
    today = datetime.now(TORONTO).date()
    sent = [
        entry
        for entry in _entries(move)
        if datetime.fromisoformat(entry["ended"]).astimezone(TORONTO).date() == today
    ]
    if len(sent) >= cap:
        raise MoveError(f"This account has done its {cap} {move} moves for today")


def _pace() -> None:
    """A person's pause before anything others can see, so the account never acts in a burst."""
    time.sleep(random.uniform(DMS.send_wait_min_seconds, DMS.send_wait_max_seconds))


def _without_claim_links(text: str) -> str:
    """A claim link carries its club's token, which a sitting never needs to see: one we
    typed shows in its thread and in the inbox once the draft or message is there."""
    return CLAIM_LINK.sub("[claim link]", text)


def _their_share(device: EmulatorDevice, thread: str, url: str) -> str:
    """``url`` when they shared it in this thread with its owner readable; a message
    can be written to trick Claude, so acting on a post needs proof from the thread."""
    return _shared_in(_reader(device, thread).read(), url)


def _today() -> str:
    return datetime.now(TORONTO).date().isoformat()


def _batches(**filters: str) -> list[dict[str, Any]]:
    query = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select(
            "id,status,permalink,published_at,updated_at,music_status,music_attempts,"
            "music_track,story_status,story_error"
        )
        .eq("school_id", _school_id())
        .eq("batch_kind", "events")
    )
    for column, value in filters.items():
        query = query.eq(column, value)
    return query.order("created_at", desc=True).limit(5).execute().data or []


def _school_id() -> int:
    record = school_service.get_school(school())
    if record is None:
        raise MoveError("This school is not in the database")
    return record.id


def _batch(batch_id: str) -> dict[str, Any]:
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select("music_track,music_error")
        .eq("id", batch_id)
        .execute()
    ).data or [{}]
    return rows[0]


def _slides(batch_id: str) -> int:
    rows = (
        get_sb().table(INSTAGRAM_PUBLISH_ITEMS).select("id").eq("batch_id", batch_id).execute()
    ).data or []
    return len(rows)


def _todays_draft() -> dict[str, Any] | None:
    """Today's carousel as the sitting sees it. While drafts wait for a person
    (``post_drafts_automatically`` off) one still in review is none of its business; the
    test school's drafts always post, since nobody reviews them."""
    rows = _batches(local_date=_today())
    if not rows:
        return None
    row = rows[0]
    if (
        row.get("status") == test_account.READY
        and not PUBLISHING.post_drafts_automatically
        and not test_account.is_test_school(school())
    ):
        return None
    return {**row, "slides": _slides(row["id"])}


def _waiting_carousel() -> dict[str, Any] | None:
    """The newest posted carousel still waiting for its like and song."""
    oldest = datetime.now(timezone.utc) - timedelta(hours=PUBLISHING.music_max_age_hours)
    rows = [
        row
        for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED)
        if row.get("music_status") == INSTAGRAM_MUSIC_PENDING
        and row.get("published_at")
        and datetime.fromisoformat(row["published_at"]) >= oldest
    ]
    return rows[0] if rows else None


def _story_carousel() -> dict[str, Any] | None:
    oldest = datetime.now(timezone.utc) - timedelta(hours=PUBLISHING.story_max_age_hours)
    rows = [
        row
        for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED)
        if row.get("story_status") == stories.STORY_PENDING
        and row.get("published_at")
        and datetime.fromisoformat(row["published_at"]) >= oldest
    ]
    return rows[0] if rows else None


def _left_for_later_carousel() -> dict[str, Any] | None:
    """The posted carousel whose like, GIF and repost this school's first pass today left
    for this sitting (``sitting``, ``WAT2DO_SITTING_LEFT_FOR_LATER``), or whose plan this
    sitting already had with them (``_keep_engagement``)."""
    kept = _kept_engagement()
    batch_id = kept["batch_id"] if kept else os.environ.get("WAT2DO_SITTING_LEFT_FOR_LATER")
    if not batch_id:
        return None
    rows = [row for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED) if row["id"] == batch_id]
    return rows[0] if rows else None


def _story_started_carousel() -> dict[str, Any] | None:
    """The newest posted carousel whose story shares the agent started by hand."""
    oldest = datetime.now(timezone.utc) - timedelta(hours=PUBLISHING.story_max_age_hours)
    rows = [
        row
        for row in _batches(status=INSTAGRAM_BATCH_PUBLISHED)
        if row.get("story_status") == stories.STORY_FAILED
        and row.get("story_error") == stories.STARTED
        and row.get("published_at")
        and datetime.fromisoformat(row["published_at"]) >= oldest
    ]
    return rows[0] if rows else None


def log_move(entry: dict[str, Any]) -> None:
    """Append one move's line to the day's sitting log."""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    path = LOG_DIR / f"{_today()}.jsonl"
    with path.open("a") as handle:
        handle.write(json.dumps(entry) + "\n")


MOVES: dict[str, Callable[[EmulatorDevice, argparse.Namespace], dict[str, Any]]] = {
    "status": status,
    "latest": latest,
    "left-out": left_out,
    "post": post,
    "finish": finish,
    "stories": share_stories,
    "sticker": sticker,
    "prepare": prepare,
    "caption": caption,
    "release": release,
    "record": record_move,
    "milestones": milestone_report,
    "milestone-story": milestone_story,
    "account-status": account_status,
    "inbox": inbox,
    "read": read,
    "claim": claim,
    "claim-url": claim_url,
    "composer": composer,
    "share": share,
    "feature": feature,
    "correction": correction,
    "opt-out": opt_out,
    "reply": reply,
    "heart": heart,
    "boost": boost,
    "accept": accept,
    "mute": mute,
    "find-event": find_event,
    "comments": comments,
    "like-comment": like_comment_move,
    "pin-comment": pin_comment_move,
    "fix-event": fix_event,
    "screen": screen,
    "shot": shot,
    "tap": tap,
    "back": back,
    "scroll": scroll,
}
# Moves whose answer the log keeps (never a message's text).
_LOGGED_RESULTS = frozenset(
    {
        "post",
        "prepare",
        "caption",
        "release",
        "sticker",
        "record",
        "finish",
        "stories",
        "milestones",
        "milestone-story",
        "account-status",
        "share",
        "claim",
        "feature",
        "boost",
        "accept",
        "mute",
        "fix-event",
        "like-comment",
        "pin-comment",
    }
)


def parser() -> argparse.ArgumentParser:
    parse = argparse.ArgumentParser(prog="ig", description=__doc__)
    commands = parse.add_subparsers(dest="move", required=True)
    for name in ("status", "post", "finish", "stories", "milestones", "inbox", "screen"):
        commands.add_parser(name)
    for name in ("shot", "back", "comments", "left-out", "account-status"):
        commands.add_parser(name)
    for name in (
        "read",
        "latest",
        "correction",
        "opt-out",
        "heart",
        "accept",
        "mute",
        "find-event",
    ):
        commands.add_parser(name).add_argument("thread")
    answer = commands.add_parser("reply")
    answer.add_argument("thread")
    answer.add_argument("--text", required=True)
    story = commands.add_parser("milestone-story").add_mutually_exclusive_group(required=True)
    story.add_argument("--followers", type=int)
    story.add_argument("--likes", metavar="POST")
    for name in ("like-comment", "pin-comment"):
        comment = commands.add_parser(name)
        comment.add_argument("--post", required=True)
        comment.add_argument("--author", required=True)
    fix = commands.add_parser("fix-event")
    fix.add_argument("thread")
    fix.add_argument("--event", type=int, required=True)
    fix.add_argument("--title")
    fix.add_argument("--location")
    fix.add_argument("--start")
    fix.add_argument("--end")
    fix.add_argument("--cancelled", action="store_true")
    send = commands.add_parser("claim")
    send.add_argument("thread")
    send.add_argument("username")
    commands.add_parser("claim-url").add_argument("username")
    commands.add_parser("composer").add_argument("--url")
    for name in ("share", "feature", "boost"):
        action = commands.add_parser(name)
        action.add_argument("thread")
        action.add_argument("--post", required=True)
    touch = commands.add_parser("tap")
    where = touch.add_mutually_exclusive_group(required=True)
    where.add_argument("--label")
    where.add_argument("--at")
    touch.add_argument(
        "--until",
        metavar="LABEL",
        help="with --label: tap again until a label starting like this shows",
    )
    commands.add_parser("scroll").add_argument("direction", choices=("up", "down"))
    for name in ("sticker", "prepare", "caption"):
        commands.add_parser(name)
    commands.add_parser("release").add_argument(
        "--not-posted", metavar="SEEN", help="after Share was tapped: what the profile shows"
    )
    keep = commands.add_parser("record")
    keep.add_argument("kind", choices=("post", "song", "gif", "stories"))
    keep.add_argument("--permalink", help="post: its link, when known")
    keep.add_argument("--sharing", action="store_true", help="post: right before tapping Share")
    keep.add_argument("--track", help="song: the track set, as Instagram lists it")
    keep.add_argument("--not-found", action="store_true", help="song: Instagram had none")
    keep.add_argument("--failed", help="song: why it could not be set; stories: what failed")
    keep.add_argument("--query", help="gif: the GIPHY search used (left out when none was made)")
    keep.add_argument(
        "--posted",
        action="store_true",
        help="gif: our GIF comment shows in the open comments sheet (checked on screen)",
    )
    keep.add_argument("--none", metavar="WHY", help="gif: no GIF went up, and why")
    keep.add_argument("--started", action="store_true", help="stories: before the first share")
    keep.add_argument("--shared", type=int, help="stories: how many posts were shared")
    keep.add_argument("--of", type=int, help="stories: how many posts there were")
    return parse


def main(argv: list[str] | None = None) -> int:
    # Claude reads only the move's JSON answer, not the libraries' request logs.
    logging.disable(logging.INFO)
    args = parser().parse_args(argv)
    if args.move == "claim" and os.environ.get(notification.RUN):
        print(json.dumps({"error": "Refused: a claim is only a follow-up from the daily sitting"}))
        return 1
    recording = os.environ.get(notification.DRY_RUN)
    if recording:
        print(json.dumps(_dry_run(args, Path(recording)), ensure_ascii=False, default=str))
        return 0
    started = datetime.now(timezone.utc)
    entry: dict[str, Any] = {"school": school(), "move": args.move, "started": started.isoformat()}
    if getattr(args, "thread", None):
        entry["thread"] = args.thread
    if getattr(args, "post", None):
        entry["post"] = args.post
    device = EmulatorDevice()
    try:
        with exclusive():
            try:
                result = _move(device, args)
            finally:
                _stop_at_a_challenge(device, args.move)
        entry["ok"] = True
        code = 0
    except (MoveError, EmulatorError, hand_post.HandPostError) as exc:
        result = {"error": str(exc)}
        if isinstance(exc, ClaimUrlRefused):
            result["status"] = exc.status
        entry.update(ok=False, error=str(exc)[:200])
        code = 1
    entry["ended"] = datetime.now(timezone.utc).isoformat()
    if args.move in _LOGGED_RESULTS:
        entry["result"] = {k: v for k, v in result.items() if k not in ("messages",)}
    log_move(entry)
    print(json.dumps(result, ensure_ascii=False, default=str))
    return code


def _move(device: EmulatorDevice, args: argparse.Namespace) -> dict[str, Any]:
    paused = notification.paused_until(school())
    if args.move in _ACTING and paused is not None:
        raise MoveError(
            f"Refused: this account's notification handling is paused until {paused} "
            "after Instagram showed a challenge"
        )
    if args.move in _MESSAGING:
        refuse_dms(school())
    return MOVES[args.move](device, args)


def _stop_at_a_challenge(device: EmulatorDevice, move: str) -> None:
    """After any move but a plain look, a challenge, an action limit or a login screen
    pauses the account and stops the move, so nothing pushes through it."""
    if move in _READING - {"read", "latest"}:
        return
    try:
        shown = device.challenge()
    except EmulatorError:
        return
    if shown is not None:
        raise MoveError(f"Stopped: {_rest(shown)}")


def _stop_if_challenged(nodes: list[Node]) -> dict[str, str]:
    """``{"stop": why}`` when the screen just read shows a challenge, which rests the
    account; said on stderr too, since the agent often greps a look's output."""
    shown = challenge_on(nodes)
    if shown is None:
        return {}
    message = f"STOP: {_rest(shown)}"
    print(message, file=sys.stderr)
    return {"stop": message}


def _rest(shown: str) -> str:
    """Rest the account after Instagram showed ``shown``: ``notification.pause`` keeps
    every sitting, post, edit, like, story share, follow and DM run off it for
    ``challenge_pause_hours``, and the marker makes this run's ``adb`` refuse every tap
    and typed text, so nothing pushes through the limit. What to tell the agent."""
    notification.pause(school(), shown)
    folder = os.environ.get("WAT2DO_SITTING_DIR")
    if folder:
        (Path(folder) / RESTING_MARKER).write_text(shown)
    return (
        f"Instagram showed {shown!r}. This account now rests for "
        f"{DMS.challenge_pause_hours} h. Stop the whole run now: tap nothing more "
        "(adb refuses taps from here; `ig back` may close the dialog), record what you "
        "already did, and report it in problems. A song not set is kept for after the rest."
    )


def _dry_run(args: argparse.Namespace, recording: Path) -> dict[str, Any]:
    """What the move would do, from a recorded thread (``notification.DryRun``); nothing
    touches the emulator or the database."""
    recorded = json.loads(recording.read_text())
    thread = recorded["messages"]
    if args.move == "inbox":
        return {"threads": recorded["inbox"]}
    if args.move == "read":
        if args.thread != recorded["thread"]:
            return {"error": "The DM thread is no longer in the inbox"}
        return {"thread": args.thread, "stale": False, "messages": thread}
    if args.move == "comments":
        return {"posts": recorded.get("posts", [])}
    if args.move == "find-event":
        return {"club": recorded.get("club", ""), "events": recorded.get("events", [])}
    if args.move == "claim-url":
        return recorded.get("claim_url") or {
            "error": "No club has that account",
            "status": "no_club",
        }
    if args.move == "reply" and safe_reply(args.text) is None:
        return {"error": "Refused: the reply is not safe to send"}
    if args.move in ("boost", "share", "feature"):
        try:
            _shared_in(thread, args.post)
        except MoveError as exc:
            return {"error": str(exc)}
    if args.move in ("reply", "heart", "boost", "accept", "claim", "share", "feature"):
        if asks_to_be_left_out(thread) and not (
            args.move == "reply" and "opt-out" in recorded.get("done", [])
        ):
            return {"error": "Refused: they asked to be left out; nothing is done in this thread"}
    recorded.setdefault("done", []).append(args.move)
    recording.write_text(json.dumps(recorded))
    return {"thread": getattr(args, "thread", None), "status": f"{args.move} done"}


if __name__ == "__main__":
    sys.exit(main())
