"""Like, repost and add a song to a school's published carousel from the Instagram app.

Instagram's API publishes a carousel without music and cannot like or repost, so the
app on the emulator opens the live post the way a person would: it likes and reposts
it, comments a GIF from a movie or show scene that fits the carousel's first event
when one is given, then edits it: More actions, Edit, Add location with the school's
own place when one is given, Tag people with each event slide's club, Add audio, search
for a song, pick a track, keep the suggested clip, then Done.

The same Edit screen also takes slides off a posted carousel (``remove_slides``): each
slide in its strip has a delete button, Instagram asks "Delete media?", and a carousel
can be cut down to a single slide; the caption is typed again in full.
"""

from __future__ import annotations

import hashlib
import io
import logging
import re
import string
import time
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from PIL import Image

from services.instagram_accounts import android_user, school_account_username
from services.instagram_emulator.device import (
    CONTROL,
    EmulatorDevice,
    EmulatorError,
    Node,
    labels,
)

_POST_URL = re.compile(r"^https://www\.instagram\.com/p/[A-Za-z0-9_-]+/$")
_POST_OPTIONS = labels("More actions for this post")
# Right after an account switch a post link can land on the feed instead.
_POST_OPEN_ATTEMPTS = 2
# The home feed's title, which a post's own page does not show.
_HOME_FEED = labels("Instagram Home Feed")
# A feed card's header, the picture or slides under it, and the feed's list.
_FEED_CARD_HEADER = "row_feed_profile_header"
_FEED_CARD_MEDIA = ("carousel_video_media_group", "media_group")
_FEED_LIST = "list"
_FEED_CARD_WAIT_SECONDS = 5
# Where the card's header is dragged to, below the list's top.
_FEED_CARD_MARGIN = 80
_FEED_AGE = re.compile(
    r" (?:(?P<count>\d+) (?P<unit>second|minute|hour|day|week)s? ago"
    r"|(?P<date>[A-Z][a-z]+ \d{1,2})(?:, (?P<year>\d{4}))?)$"
)
_AGE_UNIT_SECONDS = {"second": 1, "minute": 60, "hour": 3600, "day": 86_400, "week": 604_800}
_AGE_SLACK_SECONDS = 300
# The emulator's clock, which dates a week-old card.
_DEVICE_TIMEZONE = ZoneInfo("America/Toronto")
_SHORTCODE = re.compile(r"/(?:p|reel)/([A-Za-z0-9_-]{11})")
_SHORTCODE_ALPHABET = string.ascii_uppercase + string.ascii_lowercase + string.digits + "-_"
# Instagram's media IDs start with the milliseconds since this moment, shifted left 23 bits.
_MEDIA_ID_EPOCH_MS = 1_314_220_021_721
_EDIT = re.compile(r"^Edit$")
_EDIT_INFO = re.compile(r"^Edit info$")
_ADD_AUDIO = re.compile(r"^Add audio$")
# A post that already has a song shows it in place of Add audio.
_AUDIO_ROW = re.compile(r"^(?:Add audio|m2_audio_primary_text)$")
_SEARCH = re.compile(r"^Search\.\.\.$")
_CLEAR_SEARCH = re.compile(r"^Clear text$")
# Suggestions (a For you tab) show until a search runs; the results replace them,
# under a Lyrics tab, a Filter button or no filter at all, depending on the account.
# Results load a moment after the suggestions go.
_SUGGESTIONS = re.compile(r"^For you$")
_TRACK = re.compile(r"^Select track (?P<label>.+)$")
_CLIP = re.compile(r"^\d+ second clip$")
_DONE = re.compile(r"^Done$")
# The clip screen's check mark is the one control Instagram leaves unlabelled.
_DISCARD = re.compile(r"^Discard$")
_MIN_ROW_HEIGHT = 45
_KEEP_CLIP = re.compile(r"^action_bar_button_action$")
_LIKE = re.compile(r"^Like$")
_LIKED = re.compile(r"^Liked$")
_LIKE_BUTTON = re.compile(r"^Liked?$")
_REPOST = re.compile(r"^Repost$")
_COMMENT = re.compile(r"^Comment$")
_COMMENTS_TITLE = re.compile(r"^Comments$")
_GIF_BUTTON = re.compile(r"^comment_composer_animated_image_picker_button$")
_GIF_SEARCH = re.compile(r"^search_edit_text$")
# GIPHY's results load a moment after typing; a cell shorter than this is cut off by the keyboard.
_GIF_CELL = "gif_image"
_MIN_GIF_HEIGHT = 150
# The edit screen's location row reads Add location until the post has a place.
_LOCATION_ROW = re.compile(r"^m2_location_primary_text$")
_ADD_LOCATION = re.compile(r"^Add location$")
_LOCATION_SEARCH = re.compile(r"^row_search_edit_text$")
# Places load a moment after typing, like GIPHY's results.
_PLACE_TITLE = "row_venue_title"
# The edit screen's people row names the accounts tagged once the post has any.
_PEOPLE_ROW = re.compile(r"^m2_people_tagging_primary_text$")
_PEOPLE_TAGGED = re.compile(r"^m2_people_tagging_count$")
# The tagging screen shows one slide at a time; a tap on it opens the user search there.
_TAG_PHOTO = re.compile(r"^Photo\. Tap to tag people$")
_USER_SEARCH = re.compile(r"^search_edit_text$")
_USER_RESULT = "row_search_user_username"
# An account that lets only the accounts it follows tag it says so when tapped.
_CANT_TAG = re.compile(r"^Can't tag$")
_OK = re.compile(r"^OK$")
_SLIDE_TURN_ATTEMPTS = 2
# The Edit screen's strip of slides: each whole slide in it has its own delete button.
_SLIDE_STRIP = "carousel_reorder_recycler_view"
_SLIDE_THUMBNAIL = "thumbnail_container"
_SLIDE_DELETE = "carousel_thumbnail_delete"
_DELETE_MEDIA = re.compile(r"^Delete media\?$")
_DELETE = re.compile(r"^Delete$")
_CAPTION_FIELD = re.compile(r"^edit_media_caption$")
# The post's own page names its slide count: "Photo 1 of 8 by Angry Goose, 1 like".
_SLIDE_COUNT = re.compile(r"^(?:Photo|Video) \d+ of (\d+) ")
# A slide on screen is the posted image when its centre square, shrunk to this many
# pixels a side in grey, is within _MATCH_DISTANCE of it (an exact slide measured 1 to 2
# on 2026-12-05 and 2.1 on 2026-12-06; a crop 8 pixels off measured 7.5 to 10.9) and
# the next nearest slide is at least _MATCH_RATIO times as far and _MATCH_GAP further
# off. The margin is relative because every event slide shares the same frame, which
# dilutes the distance between two of them: on 2026-12-06 uqam's Apres-ski slide was
# 2.1 from itself and 20.8 from another party poster, which a fixed margin of 20
# refused. A slide from another carousel measured 28.8 and more from every slide.
_MATCH_PIXELS = 24
_MATCH_DISTANCE = 12
_MATCH_RATIO = 2
_MATCH_GAP = 8
_STRIP_SETTLE_SECONDS = 1.0
_CAPTION_TYPINGS = 2

log = logging.getLogger(__name__)


class SongNotFound(EmulatorError):
    """None of the songs had a matching track in Instagram's music library."""


@dataclass(frozen=True)
class AddedTrack:
    query: str
    track: str


# Given the admin's song and the visible tracks, the index of the one they meant.
ChooseTrack = Callable[[str, Sequence[str]], int | None]
# Given a screenshot and the result cells' bounds, the index of the GIF to post, or None.
PickGif = Callable[[bytes, Sequence[tuple[int, int, int, int]]], int | None]


@dataclass(frozen=True)
class GifComment:
    """A GIPHY search for a movie or show scene, and who decides which result fits."""

    query: str
    pick: PickGif


# The GIF to comment, or None; asked for only once the post is open, so Claude can name
# its scene while the app opens the post.
GifScene = Callable[[], GifComment | None]


# Given the school's name and the places Instagram found for it, the index of the school.
ChoosePlace = Callable[[str, Sequence[str]], int | None]


@dataclass(frozen=True)
class SlideTag:
    """The club to tag on one slide: ``slide`` counts from the cover, which is 0."""

    slide: int
    handle: str


@dataclass(frozen=True)
class PlaceTag:
    """The school whose own place tags the post, and who decides which result it is."""

    name: str
    choose: ChoosePlace


def finish_post(
    device: EmulatorDevice,
    school: str,
    permalink: str,
    queries: Sequence[str],
    choose: ChooseTrack,
    gif: GifScene | None = None,
    place: PlaceTag | None = None,
    clubs: Sequence[SlideTag] = (),
) -> AddedTrack:
    """Like and repost the post, add the first song in ``queries`` that Instagram has,
    tag the post with the school's place and each slide with its club, then return the
    track used. A retry only does what is still missing.

    The worker has already switched the app to the school's account and holds the lock.
    A try that fails starts the app afresh, so nothing it left open covers the next post.
    """
    if not _POST_URL.fullmatch(permalink):
        raise EmulatorError("Only an exact Instagram post can get audio")
    user = android_user(school)
    try:
        return _finish(device, user, permalink, queries, choose, gif, place, clubs)
    except EmulatorError:
        device.reset_app(user)
        raise


def _finish(
    device: EmulatorDevice,
    user: int,
    permalink: str,
    queries: Sequence[str],
    choose: ChooseTrack,
    gif: GifScene | None,
    place: PlaceTag | None,
    clubs: Sequence[SlideTag],
) -> AddedTrack:
    # The song goes on first, right after the post (Tony, 2026-12-01: posts sat without
    # music for minutes while the app liked, reposted and commented first).
    open_post(device, user, permalink)
    try:
        added = _edit(device, permalink, queries, choose, place, clubs)
    except Exception:
        # A song that cannot be set never keeps the post from its like and repost.
        open_post(device, user, permalink)
        _like_and_repost(device)
        raise
    # Saving the edit leaves the edit screen; open the post again for its buttons.
    open_post(device, user, permalink)
    _like_and_repost(device)
    comment = gif() if gif is not None else None
    if comment is not None:
        try:
            _comment_gif(device, comment)
        except EmulatorError:
            # The GIF is a nice extra; it never holds the post's other steps up.
            log.warning("Could not comment a GIF on %s", permalink, exc_info=True)
    return added


def _edit(
    device: EmulatorDevice,
    permalink: str,
    queries: Sequence[str],
    choose: ChooseTrack,
    place: PlaceTag | None,
    clubs: Sequence[SlideTag],
) -> AddedTrack:
    """Set the open post's song, place and slide tags in one edit; the track used."""
    device.tap_when(_POST_OPTIONS)
    device.tap_when(_EDIT)
    device.wait_for(_EDIT_INFO)
    # The place goes first, while the edit screen is as it opened: a song just added
    # grows its row, and the rows below it move under a tap read before they did.
    tagged = place is not None and _tagged(device, place, permalink)
    clubs_tagged = bool(clubs) and _clubs_tagged(device, clubs, permalink)
    audio = _scroll_to(device, _AUDIO_ROW)
    adding_song = audio.labelled(_ADD_AUDIO)
    if adding_song:
        device.tap(audio)
        try:
            added = _pick_track(device, queries, choose)
        except Exception:
            # Whatever went wrong (the screen, or the track picker), leave without saving,
            # so the post keeps no half-made edit.
            _discard(device)
            raise
    else:
        # An earlier try saved a song but failed before it was recorded.
        added = AddedTrack("", audio.text)
    if adding_song or tagged or clubs_tagged:
        device.tap_when(_DONE)
        device.wait_until_gone(_EDIT_INFO, seconds=CONTROL.audio_save_wait_seconds)
    else:
        _discard(device)
    return added


def like_and_repost(device: EmulatorDevice, user: int, url: str) -> None:
    """Like a club's post and repost it to our followers' feeds, each only if not done
    yet: the notification agent's boost of a post a club shared with us."""
    if not _POST_URL.fullmatch(url):
        raise EmulatorError("Only an exact Instagram post can be liked and reposted")
    try:
        open_post(device, user, url)
        _like_and_repost(device)
    except EmulatorError:
        device.reset_app(user)
        raise


def open_post(
    device: EmulatorDevice, user: int, permalink: str, *, owner: str | None = None
) -> None:
    """Open the live post on its own page; a link that lands before the app is ready, or
    on the home feed, is opened again.

    The home feed can show the linked post under an ad, whose buttons come first: a
    story share there put a restaurant's ad on wat2do.queensu's story (2026-11-28).

    Some accounts open a link to one of their own posts that is a few hours old only
    in the home feed, as its first post under the stories (and under an ad at times),
    never on its own page (2026-11-29: wat2do.queensu, uwaterloo, yorku, berkeley and
    four more could not read their comments for two days). Given ``owner``, the account
    the post is ours on, that card is used: its header must name ``owner`` and give the
    age the post's own media ID says, and it is dragged to the top of the list so its
    controls are the first on screen.
    """
    for _ in range(_POST_OPEN_ATTEMPTS):
        device.open_instagram(user, permalink)
        try:
            device.wait_for(_POST_OPTIONS)
        except EmulatorError:
            device.back()
            continue
        if device.find(_HOME_FEED) is None:
            return
        if owner is not None and _own_card_on_top(device, permalink, owner):
            return
        device.back()
    raise EmulatorError("Instagram did not open the post")


def _own_card_on_top(device: EmulatorDevice, permalink: str, owner: str) -> bool:
    """Bring the home feed's card of ``owner``'s post at ``permalink`` to the top of the
    list; False when the feed shows no such card, or it would not come first."""
    posted = posted_at(permalink)
    if posted is None:
        return False

    def card(nodes: list[Node]) -> Node | None:
        return _feed_card(nodes, owner, posted, datetime.now(timezone.utc))

    header = device.watch(card, seconds=_FEED_CARD_WAIT_SECONDS)
    if header is None:
        return False
    nodes = device.screen()
    media = next(
        (
            node
            for node in nodes
            if node.resource_id in _FEED_CARD_MEDIA and node.bounds[1] >= header.bounds[3]
        ),
        None,
    )
    top = _list_top(nodes)
    if media is None or top is None:
        return False
    device.nudge_up(media, header.bounds[1] - top - _FEED_CARD_MARGIN)
    nodes = device.screen()
    header = card(nodes)
    return header is not None and _controls_are_its(nodes, header)


def _feed_card(nodes: list[Node], owner: str, posted: datetime, now: datetime) -> Node | None:
    """The header of ``owner``'s feed card that is as old as the post ``posted`` then:
    "wat2do.queensu posted a carousel in Queen's University 23 hours ago"."""
    return next(
        (
            node
            for node in nodes
            if node.resource_id == _FEED_CARD_HEADER
            and node.label.startswith(f"{owner} posted ")
            and _shows_age(node.label, posted, now)
        ),
        None,
    )


def _shows_age(label: str, posted: datetime, now: datetime) -> bool:
    """Whether a feed card's age ("23 hours ago", "2 days ago", or "November 20" once a
    week old) is how long ago ``posted`` was at ``now``. Instagram rounds hours to the
    nearest (23 h 45 min reads "24 hours ago"), so an age stands for half a unit under
    it to a whole unit over it, which still keeps posts a day apart from each other."""
    match = _FEED_AGE.search(label)
    if match is None:
        return False
    if match["count"]:
        unit = _AGE_UNIT_SECONDS[match["unit"]]
        elapsed = (now - posted).total_seconds()
        count = int(match["count"])
        return (
            (count - 0.5) * unit - _AGE_SLACK_SECONDS
            <= elapsed
            < (count + 1) * unit + _AGE_SLACK_SECONDS
        )
    local = posted.astimezone(_DEVICE_TIMEZONE)
    return match["date"] == f"{local:%B} {local.day}" and match["year"] in (None, str(local.year))


def _controls_are_its(nodes: list[Node], header: Node) -> bool:
    """Whether the first post menu and Comment button on screen are the card's under
    ``header``, which then sits fully below the list's top."""
    top = _list_top(nodes)
    below = [
        n for n in nodes if n.resource_id == _FEED_CARD_HEADER and n.bounds[1] > header.bounds[1]
    ]
    end = min((n.bounds[1] for n in below), default=10**6)
    menu = next((n for n in nodes if n.labelled(_POST_OPTIONS)), None)
    comment = next((n for n in nodes if n.labelled(_COMMENT)), None)
    return (
        top is not None
        and header.bounds[1] > top
        and menu is not None
        and header.bounds[1] <= menu.bounds[1] < header.bounds[3]
        and comment is not None
        and header.bounds[3] <= comment.bounds[1] < end
    )


def _list_top(nodes: list[Node]) -> int | None:
    return next((n.bounds[1] for n in nodes if n.resource_id == _FEED_LIST), None)


def posted_at(permalink: str) -> datetime | None:
    """When the post at ``permalink`` was made, from its shortcode: its media ID in base
    64, whose bits above the lowest 23 count milliseconds since Instagram's media ID epoch."""
    match = _SHORTCODE.search(permalink)
    if match is None:
        return None
    media_id = 0
    for character in match.group(1):
        media_id = media_id * 64 + _SHORTCODE_ALPHABET.index(character)
    return datetime.fromtimestamp(((media_id >> 23) + _MEDIA_ID_EPOCH_MS) / 1000, tz=timezone.utc)


def _tagged(device: EmulatorDevice, place: PlaceTag, permalink: str) -> bool:
    """Tag the post with the school's place; True when this edit added one.

    The place is a nice extra like the GIF: when tagging fails, the edit goes on without it.
    """
    try:
        return _tag_location(device, place)
    except EmulatorError:
        log.warning("Could not tag the school's place on %s", permalink, exc_info=True)
        _back_to_edit(device)
        return False


def _tag_location(device: EmulatorDevice, place: PlaceTag) -> bool:
    row = _scroll_to(device, _LOCATION_ROW)
    if not row.labelled(_ADD_LOCATION):
        # The post already has a place, such as from an earlier try.
        return False
    device.tap(row)
    device.tap_when(_LOCATION_SEARCH)
    device.type_text(_typeable(place.name))
    places = device.watch(_places)
    index = place.choose(place.name, [title for title, _ in places]) if places else None
    if index is None or not 0 <= index < len(places):
        _back_to_edit(device)
        return False
    _tap_result(device, places[index][1], _EDIT_INFO)
    return True


def _places(nodes: list[Node]) -> list[tuple[str, Node]]:
    """The places Instagram's location search lists for the typed name, best match first."""
    return [(node.text, node) for node in nodes if node.resource_id == _PLACE_TITLE and node.text]


def _clubs_tagged(device: EmulatorDevice, clubs: Sequence[SlideTag], permalink: str) -> bool:
    """Tag each slide with its club; True when this edit tagged any.

    The tags are a nice extra like the place: when tagging fails, the edit goes on
    without the rest of them.
    """
    try:
        return _tag_clubs(device, clubs)
    except EmulatorError:
        log.warning("Could not tag the clubs on %s", permalink, exc_info=True)
        _back_to_edit(device)
        return False


def _tag_clubs(device: EmulatorDevice, clubs: Sequence[SlideTag]) -> bool:
    row = _scroll_to(device, _PEOPLE_ROW)
    if device.find(_PEOPLE_TAGGED) is not None:
        # The post already has its tags, such as from an earlier try.
        return False
    device.tap(row)
    photo = device.wait_for(_TAG_PHOTO)
    shown = 0
    tagged = False
    for club in sorted(clubs, key=lambda club: club.slide):
        while shown < club.slide:
            _next_slide(device, photo)
            shown += 1
        tagged = _tag_club(device, photo, club.handle) or tagged
    device.tap_when(_DONE)
    device.wait_for(_EDIT_INFO)
    return tagged


def _next_slide(device: EmulatorDevice, photo: Node) -> None:
    """Turn the tagging screen to the next slide, confirmed by the picture changing,
    so no club is ever tagged on another club's slide."""
    before = _picture(device, photo)
    for _ in range(_SLIDE_TURN_ATTEMPTS):
        device.swipe_left(photo)
        device.pause()
        if _picture(device, photo) != before:
            return
    raise EmulatorError("The tagging screen did not turn to the next slide")


def _picture(device: EmulatorDevice, photo: Node) -> str:
    """A fingerprint of the slide the tagging screen shows."""
    with Image.open(io.BytesIO(device.screenshot())) as shot:
        image = shot.convert("RGB").crop(photo.bounds).resize((32, 32))
    return hashlib.sha256(image.tobytes()).hexdigest()


def _tag_club(device: EmulatorDevice, photo: Node, handle: str) -> bool:
    """Tag ``handle`` near the top left of the slide on screen; True when it took.

    The search lists every account, so only the row with the exact handle is tapped.
    """
    x1, y1, x2, y2 = photo.bounds
    width, height = x2 - x1, y2 - y1
    spot = (
        x1 + width * 2 // 10,
        y1 + height * 2 // 10,
        x1 + width * 3 // 10,
        y1 + height * 3 // 10,
    )
    device.tap(Node("", "", spot))
    device.wait_for(_USER_SEARCH)
    device.type_text(handle)
    result = device.watch(
        lambda nodes: next(
            (node for node in nodes if node.resource_id == _USER_RESULT and node.text == handle),
            None,
        )
    )
    if result is None:
        _back_to_tagging(device)
        return False
    device.tap(result)
    tagged = re.compile(rf"^Tagged user {re.escape(handle)}$")
    shown = device.watch(lambda nodes: device.find(tagged, nodes) or device.find(_CANT_TAG, nodes))
    if shown is not None and shown.labelled(tagged) and device.find(_USER_SEARCH) is None:
        return True
    if shown is not None and shown.labelled(_CANT_TAG):
        device.tap_when(_OK)
    _back_to_tagging(device)
    return False


def _back_to_tagging(device: EmulatorDevice) -> None:
    """Leave the user search, its keyboard first, for the tagging screen."""
    for _ in range(3):
        nodes = device.screen()
        if device.find(_USER_SEARCH, nodes) is None and device.find(_TAG_PHOTO, nodes):
            return
        device.back()
    if device.find(_USER_SEARCH) is not None:
        raise EmulatorError("The user search on the tagging screen did not close")


def _back_to_edit(device: EmulatorDevice) -> None:
    """Leave the location search, its keyboard first, for the edit screen."""
    for _ in range(3):
        if device.find(_EDIT_INFO) is not None:
            return
        device.back()
    device.wait_for(_EDIT_INFO)


def _comment_gif(device: EmulatorDevice, gif: GifComment) -> bool:
    """Comment the GIF the picker chooses from GIPHY's results; True when one was posted.

    Tapping a result posts it at once, so nothing is tapped unless the picker chose it.
    """
    device.tap_when(_COMMENT)
    device.wait_for(_COMMENTS_TITLE)
    device.tap_when(_GIF_BUTTON)
    device.tap_when(_GIF_SEARCH)
    device.type_text(gif.query)
    cells = device.watch(_gif_cells)
    if not cells:
        return False
    # Each cell's picture draws a moment after the cell itself, and the picker looks at them.
    device.pause()
    index = gif.pick(device.screenshot(), [cell.bounds for cell in cells])
    if index is None or not 0 <= index < len(cells):
        return False
    device.tap(cells[index])
    device.pause()
    return True


def _gif_cells(nodes: list[Node]) -> list[Node]:
    """GIPHY's results in reading order, leaving out any the keyboard cuts off."""
    return sorted(
        (
            node
            for node in nodes
            if node.resource_id == _GIF_CELL and node.bounds[3] - node.bounds[1] >= _MIN_GIF_HEIGHT
        ),
        key=lambda node: (node.bounds[1], node.bounds[0]),
    )


def _like_and_repost(device: EmulatorDevice) -> None:
    """Like the post and share it to our followers' feeds, each only if not done yet.

    Tapping Repost again would take the repost back, and its label never changes, so
    the check mark Instagram draws in the icon decides whether to tap.
    """
    device.wait_for(_POST_OPTIONS)
    # A tall first slide can push the buttons below the screen.
    like = _scroll_to(device, _LIKE_BUTTON)
    if like.labelled(_LIKE):
        device.tap(like)
        device.wait_for(_LIKED)
    if device.marked(device.wait_for(_REPOST)):
        return
    device.tap_when(_REPOST)
    # An account's first repost also shows a note, which the wait closes.
    if not device.watch(lambda nodes: _reposted(device, nodes)):
        raise EmulatorError("Instagram did not show the post as reposted")


def _reposted(device: EmulatorDevice, nodes: list[Node]) -> bool:
    repost = device.find(_REPOST, nodes)
    return repost is not None and device.marked(repost)


def _pick_track(device: EmulatorDevice, queries: Sequence[str], choose: ChooseTrack) -> AddedTrack:
    device.tap_when(_SEARCH)
    for number, query in enumerate(queries):
        if number:
            device.tap_when(_CLEAR_SEARCH)
            # An empty field shows its placeholder again, whatever the account shows below.
            device.wait_for(_SEARCH)
        device.type_text(_typeable(query))
        device.wait_until_gone(_SUGGESTIONS, seconds=CONTROL.screen_wait_seconds)
        tracks = device.watch(_tracks)
        index = choose(query, [label for label, _ in tracks]) if tracks else None
        if index is None:
            continue
        label, node = tracks[index]
        _tap_result(device, node, _CLIP)
        # The clip screen opens on Instagram's suggested part of the song.
        device.tap_when(_KEEP_CLIP)
        device.wait_for(_EDIT_INFO)
        return AddedTrack(query, label)
    raise SongNotFound("Instagram had none of the songs")


def _tracks(nodes: list[Node]) -> list[tuple[str, Node]]:
    """The tracks the search found, in order; none while they load or when it found nothing."""
    tracks: list[tuple[str, Node]] = []
    for node in nodes:
        match = _TRACK.match(node.description) or _TRACK.match(node.text)
        if match and match["label"] not in (label for label, _ in tracks):
            tracks.append((match["label"], node))
    return tracks


def _tap_result(device: EmulatorDevice, result: Node, opens: re.Pattern[str]) -> None:
    """Tap a search result until the screen it ``opens`` shows.

    With the keyboard still open from typing the search, the first tap only closes it.
    """
    for _ in range(2):
        device.tap(result)
        try:
            device.wait_for(opens, seconds=CONTROL.screen_wait_seconds / 2)
            return
        except EmulatorError:
            continue
    raise EmulatorError(f"Instagram never showed {opens.pattern} for the chosen result")


def remove_slides(
    device: EmulatorDevice,
    school: str,
    permalink: str,
    slides: Sequence[Image.Image],
    remove: Sequence[int],
    caption: Sequence[str] | None,
    *,
    caption_pause: tuple[float, float],
) -> None:
    """Take slides off the school's posted carousel at ``permalink`` in one edit.

    ``slides`` are the posted images in order, cover first; ``remove`` the indexes of
    the ones to delete, each found in the Edit screen's strip by its picture before its
    delete button is tapped; ``caption``, when given, the new caption in typing chunks,
    typed in place of the whole old one. The edit is saved only once every slide is
    off and the caption reads exactly as given, and the post must then show as many
    slides fewer. The worker holds the emulator on the school's account; a failure
    leaves the edit unsaved and starts the app afresh.
    """
    if not _POST_URL.fullmatch(permalink):
        raise EmulatorError("Only an exact Instagram post can be edited")
    user = android_user(school)
    signatures = [_signature(slide) for slide in slides]
    try:
        open_post(device, user, permalink, owner=school_account_username(school))
        before = _slide_count(device)
        if before != len(slides):
            raise EmulatorError(f"The post shows {before} slides, not the {len(slides)} posted")
        device.tap_when(_POST_OPTIONS)
        device.tap_when(_EDIT)
        device.wait_for(_EDIT_INFO)
        try:
            for index in sorted(remove):
                _delete_slide(device, signatures, index)
            if caption is not None:
                _retype_caption(device, user, caption, caption_pause)
        except Exception:
            _discard(device)
            raise
        _save_edit(device)
        open_post(device, user, permalink, owner=school_account_username(school))
        after = _slide_count(device)
    except EmulatorError:
        device.reset_app(user)
        raise
    if after != len(slides) - len(remove):
        raise EmulatorError(
            f"The post shows {after} slides after the edit, not {len(slides) - len(remove)}"
        )


def _slide_count(device: EmulatorDevice) -> int:
    def count(nodes: list[Node]) -> int | None:
        for node in nodes:
            match = _SLIDE_COUNT.match(node.description)
            if match:
                return int(match.group(1))
        return None

    found = device.watch(count)
    if found is None:
        raise EmulatorError("The post never showed its slide count")
    return found


def _signature(image: Image.Image) -> list[int]:
    """The image's centre square, shrunk and grey: how a slide shows in the Edit
    screen's strip, which crops each 4:5 slide to a square."""
    grey = image.convert("L")
    width, height = grey.size
    side = min(width, height)
    left, top = (width - side) // 2, (height - side) // 2
    square = grey.crop((left, top, left + side, top + side))
    return list(square.resize((_MATCH_PIXELS, _MATCH_PIXELS)).tobytes())


def slide_shown(shown: Image.Image, signatures: Sequence[list[int]]) -> int | None:
    """Which posted slide ``shown`` (a slide cut from the screen) is; None when it is
    none of them for sure."""
    seen = _signature(shown)
    distances = sorted(
        (sum(abs(a - b) for a, b in zip(seen, signature, strict=True)) / len(seen), index)
        for index, signature in enumerate(signatures)
    )
    best, index = distances[0]
    runner_up = distances[1][0] if len(distances) > 1 else float("inf")
    if (
        best <= _MATCH_DISTANCE
        and runner_up >= _MATCH_RATIO * best
        and runner_up - best >= _MATCH_GAP
    ):
        return index
    return None


def strip_in_order(slides: Sequence[int]) -> bool:
    """Whether slides told apart in the strip, left to right, keep the carousel's order,
    as the strip always does; a match that breaks it is not trusted."""
    return all(left < right for left, right in zip(slides, slides[1:]))


def _delete_slide(device: EmulatorDevice, signatures: Sequence[list[int]], index: int) -> None:
    """Find slide ``index`` in the strip by its picture, dragging the strip towards it,
    then delete it: its delete button, then Delete in "Delete media?"."""
    for _ in range(len(signatures) + 4):
        nodes = device.screen()
        screen = Image.open(io.BytesIO(device.screenshot()))
        shown: list[tuple[int, Node]] = []
        thumbnails = sorted(
            (n for n in nodes if n.resource_id == _SLIDE_THUMBNAIL), key=lambda n: n.bounds[0]
        )
        for thumbnail in thumbnails:
            x1, y1, x2, y2 = thumbnail.bounds
            # Only a slide wholly on screen can be told apart, and has its button.
            if (x2 - x1) < 0.95 * (y2 - y1):
                continue
            slide = slide_shown(screen.crop(thumbnail.bounds), signatures)
            if slide is not None:
                shown.append((slide, thumbnail))
        if not strip_in_order([slide for slide, _ in shown]):
            raise EmulatorError("The Edit screen's slides do not match the carousel's order")
        target = next((thumbnail for slide, thumbnail in shown if slide == index), None)
        if target is not None:
            button = next(
                (n for n in nodes if n.resource_id == _SLIDE_DELETE and n.inside(target)), None
            )
            if button is None:
                raise EmulatorError(f"Slide {index + 1} shows no delete button")
            device.pause()
            device.tap(button)
            device.wait_for(_DELETE_MEDIA)
            device.tap_found(
                lambda nodes: next(
                    (
                        n
                        for n in nodes
                        if n.resource_id == "igds_alert_dialog_primary_button"
                        and n.labelled(_DELETE)
                    ),
                    None,
                )
            )
            device.wait_until_gone(_DELETE_MEDIA, seconds=CONTROL.screen_wait_seconds)
            return
        strip = next((n for n in nodes if n.resource_id == _SLIDE_STRIP), None)
        if strip is None or not shown:
            raise EmulatorError("The Edit screen shows no slide of this carousel")
        device.drag_sideways(strip, towards_end=index > max(slide for slide, _ in shown))
        time.sleep(_STRIP_SETTLE_SECONDS)
    raise EmulatorError(f"Slide {index + 1} never showed in the Edit screen")


def _retype_caption(
    device: EmulatorDevice, user: int, chunks: Sequence[str], pause: tuple[float, float]
) -> None:
    """Clear the caption field and type ``chunks`` into it; it must then read exactly so.

    The unicode keyboard answers the first chunk before it is bound to the field when it
    has only just been switched to, and that chunk is lost (2026-12-05 on testu: the
    caption's opening line went missing), so a field that does not read right is cleared
    and typed once more, with the keyboard by then in place."""
    wanted = "".join(chunks)
    device.tap(device.wait_for(_CAPTION_FIELD))
    for attempt in range(_CAPTION_TYPINGS):
        device.pause()
        device.clear_field()
        device.type_unicode(user, chunks, pause=pause)
        # The field shows the last chunk a moment after it is sent.
        if device.watch(lambda nodes: _caption_text(nodes) == wanted) is True:
            return
        log.warning("The caption field did not read as typed (try %s)", attempt + 1)
    typed = _caption_text(device.screen()) or ""
    at = next(
        (i for i, (a, b) in enumerate(zip(typed, wanted, strict=False)) if a != b),
        min(len(typed), len(wanted)),
    )
    raise EmulatorError(
        f"The caption field reads {len(typed)} characters, not the {len(wanted)} typed; "
        f"they differ from character {at}: {typed[at : at + 40]!r} for {wanted[at : at + 40]!r}"
    )


def _caption_text(nodes: list[Node]) -> str | None:
    return next((n.text for n in nodes if n.labelled(_CAPTION_FIELD)), None)


def _save_edit(device: EmulatorDevice) -> None:
    """Done, once more if the first tap only closed the keyboard, until the edit saves."""
    for attempt in range(2):
        device.tap_when(_DONE)
        try:
            device.wait_until_gone(_EDIT_INFO, seconds=CONTROL.audio_save_wait_seconds)
            return
        except EmulatorError:
            if attempt:
                raise


def _scroll_to(device: EmulatorDevice, pattern: re.Pattern[str]) -> Node:
    for _ in range(4):
        node = device.find(pattern)
        # A control cut off at the screen's edge is scrolled fully into view first.
        if node is not None and node.bounds[3] - node.bounds[1] >= _MIN_ROW_HEIGHT:
            return node
        device.scroll_down()
    raise EmulatorError(f"Instagram never showed {pattern.pattern}")


def _discard(device: EmulatorDevice) -> None:
    """Back out to the post, discarding the edit when Instagram asks."""
    for _ in range(5):
        nodes = device.screen()
        prompt = device.find(_DISCARD, nodes)
        if prompt is not None:
            device.tap(prompt)
            return
        if device.find(_POST_OPTIONS, nodes) is not None:
            return
        device.back()


def _typeable(query: str) -> str:
    """Android's input command types plain ASCII only, and Instagram's search ignores accents."""
    folded = unicodedata.normalize("NFKD", query).encode("ascii", "ignore").decode()
    return " ".join(folded.split())
