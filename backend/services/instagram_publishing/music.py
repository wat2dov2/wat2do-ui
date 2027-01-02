"""Songs for posted carousels, added on the Mac from the Instagram app.

Admins keep a list of songs, typed loosely, through the API
(``rust/src/api/routes/instagram_publishing/songs.rs``). Right after a sitting posts a
carousel, its ``ig finish`` move (``services/instagram_sessions/moves.py``) calls
``finish``: it opens the live post, sets its song, then likes and reposts it. It tries
the school's songs in play order: Instagram's music search finds candidates and Claude Haiku picks
the track the admin meant, or none so the next song is tried. The control box's
``french_song_schools`` play only the songs marked French, its ``asian_song_schools`` only the songs marked Asian or K-pop (or, while
``asian_song_override`` lists any, only those), and every other school plays only the
rest. The play order is the list in the order songs were added, with every song the
school played on a recent carousel moved to the end, the most recently played last
(Tony, 2026-12-01). On the first try it also comments a GIF: Haiku names a
movie or show scene that fits the carousel's first event (or none), and picks a real
movie or show clip from GIPHY's results (or none, so nothing is commented). The same
edit tags the post with the school's own place: the first one Instagram's location
search lists under the school's exact name, else the one Haiku recognizes as the
school itself, or none, and tags each event slide with the club behind its event
(``slide_tags``); a club that lets only accounts it follows tag it is left untagged.
"""

from __future__ import annotations

import io
import json
import logging
import re
import shutil
import tempfile
import unicodedata
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from core.constants import (
    INSTAGRAM_MUSIC_ADDED,
    INSTAGRAM_MUSIC_FAILED,
    INSTAGRAM_MUSIC_PENDING,
)
from core.controlbox import controlbox
from core.database import get_sb
from core.prompts import read_prompt, render_prompt
from core.tables import INSTAGRAM_PUBLISH_BATCHES, INSTAGRAM_PUBLISH_ITEMS, INSTAGRAM_SONGS
from services import school_service
from services.claude_code import ClaudeCodeError, ClaudeLimited, run_agent
from services.instagram_emulator.audio import (
    GifComment,
    GifScene,
    PlaceTag,
    SlideTag,
    SongNotFound,
    finish_post,
)
from services.instagram_emulator.device import EmulatorDevice
from services.instagram_publishing.stories import hidden_school_account

log = logging.getLogger(__name__)

_CONTROL = controlbox.instagram_publishing
WORKDIR_PREFIX = "wat2do-music-"
# The GIF searches used lately, so 37 schools' carousels do not all get the same scene.
RECENT_GIFS_PATH = Path.home() / ".local/state/wat2do/instagram-gifs/recent.json"
# The only GIPHY searches a sitting's GIF comment uses (Tony, 2026-12-07: a made-up "sigh
# Emma Stone" search posted a glamour shot of an attractive woman), each checked on GIPHY
# for plain, clothed, everyday scenes. The sitting prompt lists the same searches.
GIF_SEARCHES = (
    "cillian murphy sigh",
    "michael scott sigh",
    "jim halpert stare",
    "jim halpert sigh",
    "ron swanson sigh",
    "stanley hudson sigh",
    "larry david sigh",
    "gordon ramsay sigh",
    "kevin malone sigh",
    "mr bean sigh",
    "chandler bing sigh",
    "ross geller sigh",
    "tom hanks sigh",
    "harrison ford sigh",
    "nick miller sigh",
)
# How many of them a sitting searches at most before it posts no GIF.
GIF_SEARCHES_A_SITTING = 3
GIF_QUERY_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"query": {"type": ["string", "null"]}, "reason": {"type": "string"}},
    "required": ["query", "reason"],
    "additionalProperties": False,
}

ANSWER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "index": {"type": ["integer", "null"]},
        "reason": {"type": "string"},
    },
    "required": ["index", "reason"],
    "additionalProperties": False,
}


def list_songs() -> list[dict[str, Any]]:
    # Oldest first: the order the admin added them, which the rotation walks in turn.
    response = get_sb().table(INSTAGRAM_SONGS).select("*").order("created_at").execute()
    return response.data or []


def _songs_for(school: str | None, songs: list[dict[str, Any]]) -> list[str]:
    """French-language campuses play only the French songs; Asian campuses only the Asian
    and K-pop songs, or the control box's ``asian_song_override`` while it lists any;
    every other campus only the songs marked neither. A school also plays its own
    ``school_songs`` from the control box."""
    own = list(_CONTROL.school_songs.get(school or "", []))
    if school in _CONTROL.french_song_schools:
        group = "french"
    elif school in _CONTROL.asian_song_schools:
        if _CONTROL.asian_song_override:
            return list(_CONTROL.asian_song_override) + own
        group = "asian"
    else:
        group = "general"
    return [song["query"] for song in songs if _song_group(song) == group] + own


def _song_group(song: dict[str, Any]) -> str:
    """The one group of campuses a song plays at (the table allows at most one flag)."""
    if song.get("french_campuses_only"):
        return "french"
    if song.get("asian_campuses_only"):
        return "asian"
    return "general"


_PLAYED_HISTORY = 60


def play_order(songs: Sequence[str], played: Sequence[str]) -> list[str]:
    """``songs`` (in the order they were added) in the order to try them: those not among
    the school's ``played`` tracks (newest first) keep their order, then the played ones,
    the one played longest ago first and the most recent last."""

    def last_played(query: str) -> int | None:
        words = _words(query)
        return next(
            (index for index, track in enumerate(played) if words and words <= _words(track)),
            None,
        )

    plays = {query: last_played(query) for query in songs}
    fresh = [query for query in songs if plays[query] is None]
    replayed = sorted(
        (query for query in songs if plays[query] is not None),
        key=lambda query: -(plays[query] or 0),
    )
    return fresh + replayed


def _words(text: str) -> set[str]:
    """The words of a song query or track label, without accents, case or punctuation; a
    track label ("Dope by BTS,3:57") holds every word of a query that names it."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return set(re.findall(r"[a-z0-9]+", plain.casefold()))


def _played_tracks(school: str) -> list[str]:
    """The tracks on the school's recent carousels, newest first."""
    school_id = school_service.get_school_id(school)
    if school_id is None:
        return []
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_BATCHES)
        .select("music_track")
        .eq("school_id", school_id)
        .eq("music_status", INSTAGRAM_MUSIC_ADDED)
        .order("published_at", desc=True)
        .limit(_PLAYED_HISTORY)
        .execute()
    ).data or []
    return [row["music_track"] for row in rows if row.get("music_track")]


def song_order(school: str) -> list[str]:
    """The school's songs in the order a carousel tries them: what ``finish`` tries, and
    what the sitting agent is told to try by hand (``ig status``)."""
    playable = _songs_for(school, list_songs())
    return play_order(playable, _played_tracks(school)) if playable else []


def finish(device: EmulatorDevice, batch: dict[str, Any]) -> str:
    """Like, repost, comment, tag and set the song of the posted ``batch`` (its ``id``,
    ``permalink``, ``published_at``, ``music_attempts`` and ``school``); the outcome.

    The sitting holds the emulator on the school's account. A failed try counts, and
    the carousel's song is given up after the control box's ``music_attempts`` tries.
    """
    songs = song_order(batch["school"])
    if not songs:
        return "no_songs"
    attempts = int(batch["music_attempts"]) + 1
    # Only the first try comments, so a retry never posts a second GIF.
    gif = _gif_scene(batch["id"]) if attempts == 1 and _CONTROL.gif_comments else None
    place = _place_tag(batch["school"])
    clubs = slide_tags(batch["id"])
    try:
        added = finish_post(
            device, batch["school"], batch["permalink"], songs, choose_track, gif, place, clubs
        )
    except SongNotFound as exc:
        record(batch["id"], INSTAGRAM_MUSIC_FAILED, attempts, error=str(exc))
        return INSTAGRAM_MUSIC_FAILED
    except ClaudeLimited as exc:
        # No song can be picked until Claude's usage limit resets. The try still counts,
        # so the GIF is never commented twice, but it never gives the carousel up.
        log.warning("Adding music to Instagram batch %s waits: %s", batch["id"], exc)
        record(batch["id"], INSTAGRAM_MUSIC_PENDING, attempts, error=str(exc)[:500])
        return INSTAGRAM_MUSIC_PENDING
    except Exception as exc:
        log.exception("Adding music to Instagram batch %s failed", batch["id"])
        final = attempts >= _CONTROL.music_attempts
        status = INSTAGRAM_MUSIC_FAILED if final else INSTAGRAM_MUSIC_PENDING
        record(batch["id"], status, attempts, error=str(exc)[:500])
        return status
    record(batch["id"], INSTAGRAM_MUSIC_ADDED, attempts, track=added.track)
    return INSTAGRAM_MUSIC_ADDED


def _gif_scene(batch_id: str) -> GifScene:
    """Start Claude naming the carousel's GIF scene now, while the app opens, likes and
    reposts the post; asking for the comment waits for its answer."""
    scenes = ThreadPoolExecutor(max_workers=1, thread_name_prefix="instagram-gif-scene")
    answer = scenes.submit(gif_comment, batch_id)
    # The thread ends once this one answer is in.
    scenes.shutdown(wait=False)
    return answer.result


def gif_comment(batch_id: str) -> GifComment | None:
    """The GIF search for the carousel: a nonchalant, worn-out moment from a movie or
    show, none used lately, or None for an event too serious for one."""
    try:
        event = first_event(batch_id)
        if event is None:
            return None
        recent = recent_gif_searches()
        workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
        try:
            (Path(workdir) / "event.json").write_text(json.dumps(event, ensure_ascii=False))
            (Path(workdir) / "recent.json").write_text(json.dumps(recent, ensure_ascii=False))
            answer = run_agent(
                read_prompt("instagram_publishing/gif_query_prompt.md"),
                job="gif-query",
                workdir=workdir,
                model=_CONTROL.music_model,
                tools=("Read",),
                allowed_tools=("Read(./**)",),
                schema=GIF_QUERY_SCHEMA,
                timeout=_CONTROL.music_agent_timeout_seconds,
            )
        finally:
            shutil.rmtree(workdir, ignore_errors=True)
    except Exception:
        log.warning("No GIF search for Instagram batch %s", batch_id, exc_info=True)
        return None
    query = " ".join(str(answer.get("query") or "").split())[:60]
    if not query:
        return None
    _remember_gif_searches(recent, [query])
    return GifComment(query, lambda screenshot, boxes: pick_gif(event, query, screenshot, boxes))


def recent_gif_searches() -> list[str]:
    """The GIF searches used lately, oldest first."""
    try:
        searches = json.loads(RECENT_GIFS_PATH.read_text())
    except (OSError, ValueError):
        return []
    return [str(search) for search in searches][-_CONTROL.gif_recent_searches :]


def gif_searches_to_try() -> list[str]:
    """The searches a sitting makes for its GIF, in order, until one shows a clip safe to
    post: the allowed searches not used lately first, in the list's order, then the one
    whose latest use is furthest back (2026-12-18: the sitting agents rotated by
    themselves, read the oldest-first recent searches as newest first, and every sitting
    tried "nick miller sigh", "cillian murphy sigh" and "harrison ford sigh", the ones used
    last; their results were interview clips, and 3 of 5 sittings posted no GIF)."""
    last_use = {_search_key(search): at for at, search in enumerate(recent_gif_searches())}
    in_turn = sorted(GIF_SEARCHES, key=lambda search: last_use.get(_search_key(search), -1))
    return in_turn[:GIF_SEARCHES_A_SITTING]


def remember_gif_search(query: str) -> None:
    """Keep the GIF searches a sitting made, ending with ``query`` (the one it posted from,
    or its last), so the next carousels pick other scenes. A sitting makes the searches
    ``gif_searches_to_try`` gives in order, so the ones before ``query`` showed nothing
    safe: they go to the back of the rotation too (2026-12-18: only the last search was
    kept, so the searches that showed nothing safe stayed first for every sitting)."""
    query = " ".join(query.split())[:60]
    if not query:
        return
    planned = gif_searches_to_try()
    keys = [_search_key(search) for search in planned]
    key = _search_key(query)
    made_before = planned[: keys.index(key)] if key in keys else []
    _remember_gif_searches(recent_gif_searches(), [*made_before, query])


def _search_key(search: str) -> tuple[str, ...]:
    """A search's words, ignoring case and word order ("sigh Michael Scott" is "michael
    scott sigh": a sitting types the name last when the keyboard changed it)."""
    return tuple(sorted(search.lower().split()))


def _remember_gif_searches(recent: list[str], searches: list[str]) -> None:
    try:
        RECENT_GIFS_PATH.parent.mkdir(parents=True, exist_ok=True)
        RECENT_GIFS_PATH.write_text(
            json.dumps([*recent, *searches][-_CONTROL.gif_recent_searches :], ensure_ascii=False)
        )
    except OSError:
        log.warning("Could not remember the GIF searches %r", searches, exc_info=True)


def pick_gif(
    event: dict[str, Any],
    query: str,
    screenshot: bytes,
    boxes: Sequence[tuple[int, int, int, int]],
) -> int | None:
    """The index of the result that is a fitting movie or show clip, or None."""
    from PIL import Image, ImageDraw

    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    try:
        with Image.open(io.BytesIO(screenshot)) as shot:
            image = shot.convert("RGB")
        draw = ImageDraw.Draw(image)
        for index, (x1, y1, x2, y2) in enumerate(boxes):
            draw.rectangle((x1, y1, x2, y2), outline=(255, 0, 0), width=6)
            draw.rectangle((x1, y1, x1 + 70, y1 + 70), fill=(255, 0, 0))
            draw.text((x1 + 18, y1 + 8), str(index), fill=(255, 255, 255), font_size=50)
        top = min(box[1] for box in boxes)
        bottom = max(box[3] for box in boxes)
        image.crop((0, top, image.width, bottom)).save(Path(workdir) / "results.png")
        (Path(workdir) / "event.json").write_text(json.dumps(event, ensure_ascii=False))
        answer = run_agent(
            render_prompt("instagram_publishing/gif_pick_prompt.md", {"query": query}),
            job="gif-pick",
            workdir=workdir,
            model=_CONTROL.music_model,
            tools=("Read",),
            allowed_tools=("Read(./**)",),
            schema=ANSWER_SCHEMA,
            timeout=_CONTROL.music_agent_timeout_seconds,
        )
    except Exception:
        log.warning("The GIF picker did not answer", exc_info=True)
        return None
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    index = answer.get("index")
    return index if isinstance(index, int) and 0 <= index < len(boxes) else None


def first_event(batch_id: str) -> dict[str, Any] | None:
    rows = (
        get_sb()
        .table(INSTAGRAM_PUBLISH_ITEMS)
        .select("position,event:events(title,description,category,club)")
        .eq("batch_id", str(batch_id))
        .order("position")
        .limit(1)
        .execute()
    ).data or []
    event = rows[0].get("event") if rows else None
    if not event:
        return None
    return {**event, "description": (event.get("description") or "")[:1500]}


_HANDLE = re.compile(r"^[a-z0-9._]{1,30}$")


def slide_tags(batch_id: str) -> list[SlideTag]:
    """The club to tag on each event slide: the event's Instagram account, counting
    slides from the cover (0), as the carousel was posted. Our own accounts are never
    tagged. On a hidden school's carousel the test account tags itself in place of each
    club: its carousels reuse real clubs' slides, and a real club must never be tagged on
    a test post (Tony, 2026-12-02), yet the tagging steps are tested all the same."""
    try:
        own = hidden_school_account(batch_id)
        rows = (
            get_sb()
            .table(INSTAGRAM_PUBLISH_ITEMS)
            .select("position,event:events(ig_handle)")
            .eq("batch_id", str(batch_id))
            .order("position")
            .execute()
        ).data or []
    except Exception:
        # The tags are a nice extra; they never hold up the song.
        log.warning("Could not read the clubs of Instagram batch %s", batch_id, exc_info=True)
        return []
    tags = []
    for slide, row in enumerate(rows, start=1):
        handle = ((row.get("event") or {}).get("ig_handle") or "").strip().lstrip("@").lower()
        if own is not None:
            handle = own
        if _HANDLE.fullmatch(handle) and not handle.startswith("wat2do"):
            tags.append(SlideTag(slide, handle))
    return tags


def choose_track(query: str, tracks: Sequence[str]) -> int | None:
    """The index of the track the admin meant by ``query``, or None when none is it."""
    try:
        prompt = render_prompt("instagram_publishing/music_prompt.md", {"query": query})
        return _ask_index(prompt, "track-pick", "tracks.json", tracks)
    except ClaudeLimited:
        # Not an answer about this song: every song would fail the same way.
        raise
    except ClaudeCodeError:
        log.warning("The track picker did not answer for one song")
        return None


def _place_tag(school: str | None) -> PlaceTag | None:
    """The school's own place to tag its carousel with, found by its full name."""
    try:
        record = school_service.get_school(school)
    except Exception:
        # The place is a nice extra; it never holds up the song.
        log.warning("Could not read %s's name to tag its place", school, exc_info=True)
        return None
    return PlaceTag(record.name, choose_place) if record is not None else None


def choose_place(name: str, places: Sequence[str]) -> int | None:
    """The index of the place that is the school: the first Instagram lists under its
    exact name, else the one Claude Haiku recognizes as the school itself, or None."""
    wanted = _comparable(name)
    exact = next((i for i, place in enumerate(places) if _comparable(place) == wanted), None)
    if exact is not None:
        return exact
    try:
        prompt = render_prompt("instagram_publishing/place_prompt.md", {"school": name})
        return _ask_index(prompt, "place-pick", "places.json", places)
    except ClaudeCodeError:
        # The place is a nice extra; without an answer the post stays untagged.
        log.warning("The place picker did not answer")
        return None


def _comparable(name: str) -> str:
    """A place name without accents, case or punctuation, so "Queen’s" and "Queen's" match."""
    folded = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().casefold()
    # A curly apostrophe has no ASCII form and drops out, so a straight one goes too.
    return " ".join(re.sub(r"[^a-z0-9]+", " ", folded.replace("'", "")).split())


def _ask_index(prompt: str, job: str, file_name: str, choices: Sequence[str]) -> int | None:
    """Claude Haiku's pick among ``choices``, written to ``file_name`` for it to read;
    ``job`` names the run in the Claude run log."""
    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    try:
        (Path(workdir) / file_name).write_text(json.dumps(list(choices), ensure_ascii=False))
        answer = run_agent(
            prompt,
            job=job,
            workdir=workdir,
            model=_CONTROL.music_model,
            tools=("Read",),
            allowed_tools=("Read(./**)",),
            schema=ANSWER_SCHEMA,
            timeout=_CONTROL.music_agent_timeout_seconds,
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    index = answer.get("index")
    return index if isinstance(index, int) and 0 <= index < len(choices) else None


def keep_for_after_rest(batch_id: str, why: str) -> int:
    """Keep the carousel waiting for its song while its account rests after an Instagram
    action limit or challenge, with one try left for after the rest: the limit is no try
    of the song, and pushing it again is what gets accounts locked. Its tries so far."""
    attempts = _CONTROL.music_attempts - 1
    record(batch_id, INSTAGRAM_MUSIC_PENDING, attempts, error=f"Rested: {why}"[:500])
    return attempts


def record(
    batch_id: str,
    status: str,
    attempts: int,
    *,
    track: str | None = None,
    error: str | None = None,
) -> None:
    get_sb().table(INSTAGRAM_PUBLISH_BATCHES).update(
        {
            "music_status": status,
            "music_track": track,
            "music_error": error,
            "music_attempts": attempts,
            # When this try ended, which the next try waits from.
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
    ).eq("id", batch_id).execute()
