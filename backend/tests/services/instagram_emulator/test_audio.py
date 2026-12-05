from datetime import datetime, timedelta, timezone

import pytest

from services.instagram_emulator import audio as module
from services.instagram_emulator.device import EmulatorDevice, EmulatorError, Node

POST = "https://www.instagram.com/p/ABC123/"


def _screen(*labels):
    return [
        Node("", "", (0, 0, 100, 100), label.removeprefix("#"))
        if label.startswith("#")
        else Node(label, "", (0, 0, 100, 100))
        for label in labels
    ]


# The screen the worker leaves the app on after switching accounts.
HOME = _screen("Home")
POST_PAGE = _screen("More actions for this post", "Like", "Repost")
LIKED_PAGE = _screen("More actions for this post", "Liked", "Repost")
FIRST_REPOST = _screen("You reposted wat2do.uwaterloo's post", "Close", "Undo")
MENU = _screen("Archive", "Edit", "Delete")
EDIT_INFO = _screen("Edit info", "Done", "Tag people")
EDIT_INFO_AUDIO = _screen("Edit info", "Done", "Add audio")
SUGGESTIONS = _screen("Search...", "For you", "Select track Timeless by The Weeknd,4:16")
NO_MATCH = _screen("Clear text", "Lyrics", "Select track Hours by Someone Else,2:00")
RESULTS = _screen(
    "Clear text",
    "Lyrics",
    "Select track After Hours (Live) by The Weeknd,4:27",
    "Select track After Hours by The Weeknd,6:01",
)
CLIP = _screen("30 second clip", "#action_bar_button_action")
EDITED = _screen("Edit info", "Done", "After Hours")
DISCARD = _screen("Discard changes?", "Discard", "Cancel")
WITH_SONG = [
    *_screen("Edit info", "Done"),
    Node("These Nights", "", (0, 0, 100, 100), "m2_audio_primary_text"),
]
# Open the menu and Edit; a post that already has its song is left without saving.
# The edit saved: the post, opened again, liked and reposted.
SAVED = (POST_PAGE, POST_PAGE, LIKED_PAGE, LIKED_PAGE)
EDIT_TAPS = ["More actions for this post", "Edit", "back"]


class _Device(EmulatorDevice):
    """Shows each screen in turn, moving on after every tap, typed text or opened post."""

    def __init__(self, screens, reposted=(False, True)):
        clock = iter(range(0, 10_000))
        super().__init__(sleep=lambda _seconds: None, monotonic=lambda: next(clock))
        self.screens = list(screens)
        self.taps = []
        self.typed = []
        # What the Repost icon's check mark shows each time it is read.
        self.reposted = list(reposted)

    def adb(self, *args):
        return "0\n" if args[:3] == ("shell", "am", "get-current-user") else ""

    def screen(self):
        return self.screens[0]

    def marked(self, icon):
        return self.reposted.pop(0)

    def _advance(self):
        if len(self.screens) > 1:
            self.screens.pop(0)

    def _press(self, node, hold_ms):
        self.taps.append(node.text or node.resource_id)
        self._advance()

    def type_text(self, text):
        self.typed.append(text)
        self._advance()

    def scroll_down(self):
        self._advance()

    def back(self):
        self.taps.append("back")
        self._advance()

    def nudge_up(self, node, pixels):
        self.taps.append(f"nudge {pixels}")
        self._advance()

    def open_instagram(self, user, url=None):
        if url is not None:
            self._advance()


@pytest.fixture
def screens(monkeypatch):
    def use(*sequence, reposted=(False, True)):
        device = _Device(sequence, reposted)
        return device

    return use


def test_tries_songs_until_one_matches_then_saves_the_post(screens) -> None:
    device = screens(
        HOME,
        POST_PAGE,
        MENU,
        EDIT_INFO,
        EDIT_INFO_AUDIO,
        SUGGESTIONS,
        SUGGESTIONS,
        NO_MATCH,
        SUGGESTIONS,
        RESULTS,
        CLIP,
        EDITED,
        POST_PAGE,
        POST_PAGE,
        LIKED_PAGE,
        LIKED_PAGE,
    )
    seen = []

    def choose(query, tracks):
        seen.append((query, list(tracks)))
        return 1 if query == "the weeknd after hours" else None

    added = module.finish_post(
        device, "uwaterloo", POST, ["Beyoncé  halo", "the weeknd after hours"], choose
    )
    assert added == module.AddedTrack("the weeknd after hours", "After Hours by The Weeknd,6:01")
    assert device.typed == ["Beyonce halo", "the weeknd after hours"]
    assert seen[1][1] == ["After Hours (Live) by The Weeknd,4:27", "After Hours by The Weeknd,6:01"]
    assert device.taps == [
        "More actions for this post",
        "Edit",
        "Add audio",
        "Search...",
        "Clear text",
        "Select track After Hours by The Weeknd,6:01",
        "action_bar_button_action",
        "Done",
        "Like",
        "Repost",
    ]


@pytest.mark.parametrize("filters", [("Lyrics",), ("Filter",), ()])
def test_results_are_read_whatever_filters_the_account_shows(filters) -> None:
    # Accounts show a Lyrics tab, a Filter button or nothing above the results.
    results = _screen(
        "Clear text",
        *filters,
        "Select track After Hours (Live) by The Weeknd,4:27",
        "Select track After Hours by The Weeknd,6:01",
    )
    assert [label for label, _ in module._tracks(results)] == [
        "After Hours (Live) by The Weeknd,4:27",
        "After Hours by The Weeknd,6:01",
    ]


def test_a_search_that_finds_nothing_has_no_results() -> None:
    assert module._tracks(_screen("Clear text", "No results")) == []


def test_a_cleared_search_waits_for_the_empty_field_not_the_suggestions(screens) -> None:
    # Some accounts never show For you again after Clear text.
    cleared = _screen("Search...", "Trending")
    device = screens(SUGGESTIONS, SUGGESTIONS, NO_MATCH, cleared, RESULTS, CLIP, EDITED)

    def choose(query, tracks):
        return 1 if query == "the weeknd after hours" else None

    added = module._pick_track(device, ["beyonce halo", "the weeknd after hours"], choose)
    assert added.track == "After Hours by The Weeknd,6:01"
    assert device.typed == ["beyonce halo", "the weeknd after hours"]


def test_no_matching_song_discards_the_edit(screens) -> None:
    device = screens(
        HOME,
        POST_PAGE,
        MENU,
        EDIT_INFO_AUDIO,
        SUGGESTIONS,
        NO_MATCH,
        NO_MATCH,
        DISCARD,
        POST_PAGE,
        POST_PAGE,
        LIKED_PAGE,
        LIKED_PAGE,
    )
    with pytest.raises(module.SongNotFound):
        module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: None)
    # The edit is left first, then the post is still liked and reposted.
    assert device.taps[-4:] == ["back", "Discard", "Like", "Repost"]
    assert "Done" not in device.taps


def test_a_track_picker_that_fails_discards_the_edit(screens) -> None:
    device = screens(
        HOME,
        POST_PAGE,
        MENU,
        EDIT_INFO_AUDIO,
        SUGGESTIONS,
        NO_MATCH,
        NO_MATCH,
        DISCARD,
        POST_PAGE,
        POST_PAGE,
        LIKED_PAGE,
        LIKED_PAGE,
    )

    def choose(_query, _tracks):
        raise RuntimeError("The track picker is unavailable")

    with pytest.raises(RuntimeError, match="track picker"):
        module.finish_post(device, "uwaterloo", POST, ["halo"], choose)
    assert device.taps[-4:] == ["back", "Discard", "Like", "Repost"]
    assert "Done" not in device.taps


@pytest.mark.parametrize(
    "url", ["https://www.instagram.com/reel/ABC/", "https://evil.example/p/ABC/", POST + "x"]
)
def test_only_exact_post_urls_get_audio(screens, url) -> None:
    device = screens(POST_PAGE)
    with pytest.raises(EmulatorError, match="exact Instagram post"):
        module.finish_post(device, "uwaterloo", url, ["halo"], lambda *_: 0)
    assert device.taps == []


def test_a_post_link_that_lands_on_the_feed_is_opened_again(screens) -> None:
    # Right after an account switch the link can land on the home feed instead.
    device = screens(HOME, HOME, HOME, POST_PAGE)
    module.open_post(device, 0, POST)
    assert device.taps == ["back"]


def test_a_post_link_that_lands_on_the_home_feed_is_opened_again(screens) -> None:
    # The feed shows posts too, an ad first, so its post options are not the post's.
    feed = _screen("Instagram Home Feed", "More actions for this post", "Like", "Repost")
    device = screens(HOME, feed, feed, POST_PAGE)
    module.open_post(device, 0, POST)
    assert device.taps == ["back"] and device.screen() == POST_PAGE


def test_a_post_that_never_opens_is_an_error(screens) -> None:
    device = screens(HOME)
    with pytest.raises(EmulatorError, match="did not open the post"):
        module.open_post(device, 0, POST)
    assert device.taps == ["back"] * module._POST_OPEN_ATTEMPTS


def _shortcode_posted(when):
    """A post link whose media ID says it was posted at ``when``."""
    media_id = (round(when.timestamp() * 1000) - module._MEDIA_ID_EPOCH_MS) << 23
    code = ""
    while media_id:
        media_id, digit = divmod(media_id, 64)
        code = module._SHORTCODE_ALPHABET[digit] + code
    return f"https://www.instagram.com/p/{code}/"


def _card(top, owner, age, *, ad=False):
    """One feed card as wat2do.queensu's home feed drew it on 2026-11-29: its header,
    menu, slides and, 1,450 px under the header, its Comment button."""
    what = "a photo" if ad else "a carousel in Queen's University"
    return [
        Node(
            "", f"{owner} posted {what} {age}", (0, top, 1080, top + 137), "row_feed_profile_header"
        ),
        Node(
            "", "More actions for this post", (965, top + 5, 1080, top + 132), "media_option_button"
        ),
        Node("", "", (0, top + 137, 1080, top + 1487), "carousel_video_media_group"),
        Node("", "Comment", (150, top + 1500, 250, top + 1600), ""),
    ]


FEED_TOP = [
    Node("", "Instagram Home Feed", (0, 128, 1080, 275), ""),
    Node("", "", (0, 128, 1080, 2211), "list"),
]


def test_a_post_time_is_read_from_its_shortcode() -> None:
    # wat2do.queensu's carousel of 2026-11-28, posted at 16:19 UTC in its sitting.
    assert module.posted_at("https://www.instagram.com/p/DgSqylwofHR/") == datetime(
        2026, 11, 28, 16, 19, 33, 178000, tzinfo=timezone.utc
    )


@pytest.mark.parametrize(
    ("label", "hours", "shown"),
    [
        ("wat2do.queensu posted a carousel 23 hours ago", 23.3, True),
        # 23 h 45 min, rounded (wat2do.queensu 2026-11-29).
        ("wat2do.queensu posted a carousel 24 hours ago", 23.75, True),
        ("wat2do.queensu posted a carousel 23 hours ago", 47.3, False),
        ("wat2do.queensu posted a carousel 1 day ago", 30, True),
        ("wat2do.queensu posted a carousel 2 days ago", 30, False),
        ("wat2do.queensu posted a carousel 12 minutes ago", 0.21, True),
        ("wat2do.queensu posted a carousel", 23.3, False),
    ],
)
def test_a_feed_cards_age_must_be_the_posts(label, hours, shown) -> None:
    now = datetime(2026, 11, 29, 15, 37, tzinfo=timezone.utc)
    assert module._shows_age(label, now - timedelta(hours=hours), now) is shown


def test_a_week_old_card_is_dated_on_the_emulators_clock() -> None:
    # 2026-11-21 02:00 UTC is still November 20 in Toronto.
    posted = datetime(2026, 11, 21, 2, 0, tzinfo=timezone.utc)
    now = datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc)
    assert module._shows_age("wat2do.berkeley posted a carousel November 20", posted, now)
    assert not module._shows_age("wat2do.berkeley posted a carousel November 21", posted, now)


def test_an_own_post_the_link_shows_only_in_the_feed_is_used_from_there(screens) -> None:
    # wat2do.queensu 2026-11-29: every link to its day-old carousel opened the home feed,
    # the post under an ad, so its comments could never be read.
    post = _shortcode_posted(datetime.now(timezone.utc) - timedelta(hours=23, minutes=20))
    landed = [
        *FEED_TOP,
        *_card(275, "countrytouch87", "September 7", ad=True),
        *_card(1800, "wat2do.queensu", "23 hours ago"),
    ]
    on_top = [*FEED_TOP, *_card(200, "wat2do.queensu", "23 hours ago")]
    device = screens(HOME, landed, on_top)
    module.open_post(device, 0, post, owner="wat2do.queensu")
    assert device.taps == [f"nudge {1800 - 128 - module._FEED_CARD_MARGIN}"]
    assert device.screen() == on_top


def test_a_feed_card_of_another_of_our_posts_is_never_used(screens) -> None:
    # Yesterday's carousel at the top of the feed is not the day-before's the link names.
    post = _shortcode_posted(datetime.now(timezone.utc) - timedelta(hours=47, minutes=20))
    landed = [*FEED_TOP, *_card(620, "wat2do.queensu", "23 hours ago")]
    device = screens(HOME, landed)
    with pytest.raises(EmulatorError, match="did not open the post"):
        module.open_post(device, 0, post, owner="wat2do.queensu")
    assert device.taps == ["back"] * module._POST_OPEN_ATTEMPTS


def test_a_feed_card_whose_controls_stay_under_an_ad_is_never_used(screens) -> None:
    post = _shortcode_posted(datetime.now(timezone.utc) - timedelta(hours=23, minutes=20))
    landed = [
        *FEED_TOP,
        *_card(275, "countrytouch87", "September 7", ad=True),
        *_card(1800, "wat2do.queensu", "23 hours ago"),
    ]
    # The drag did nothing: the ad's menu and Comment button still come first.
    device = screens(HOME, landed, landed)
    with pytest.raises(EmulatorError, match="did not open the post"):
        module.open_post(device, 0, post, owner="wat2do.queensu")


def test_an_accounts_first_repost_closes_instagrams_note(screens) -> None:
    device = screens(LIKED_PAGE, FIRST_REPOST, LIKED_PAGE, reposted=(False, True))
    module._like_and_repost(device)
    assert device.taps == ["Repost", "Close"]


def test_a_repost_that_never_shows_is_an_error(screens) -> None:
    device = screens(LIKED_PAGE, LIKED_PAGE, reposted=(False,) * 100)
    with pytest.raises(EmulatorError, match="reposted"):
        module._like_and_repost(device)
    assert device.taps == ["Repost"]


def test_a_failed_try_starts_the_app_afresh(screens, monkeypatch) -> None:
    device = screens(HOME, _screen("Loading"))
    resets = []
    monkeypatch.setattr(device, "reset_app", resets.append)
    with pytest.raises(EmulatorError, match="did not open the post"):
        module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: 0)
    assert resets == [module.CONTROL.android_user_by_school["uwaterloo"]]


def test_the_gif_is_asked_for_only_once_the_post_is_liked_and_reposted(screens) -> None:
    device = screens(
        HOME, POST_PAGE, MENU, WITH_SONG, POST_PAGE, POST_PAGE, LIKED_PAGE, LIKED_PAGE, LIKED_PAGE
    )
    asked = []

    def scene():
        asked.append(list(device.taps))
        return None

    module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: 0, scene)
    assert asked == [[*EDIT_TAPS, "Like", "Repost"]]


def test_the_song_is_saved_before_the_post_is_liked(screens) -> None:
    device = screens(
        HOME,
        POST_PAGE,
        MENU,
        EDIT_INFO,
        EDIT_INFO_AUDIO,
        SUGGESTIONS,
        SUGGESTIONS,
        RESULTS,
        CLIP,
        EDITED,
        *SAVED,
    )
    module.finish_post(device, "uwaterloo", POST, ["the weeknd after hours"], lambda *_: 1)
    assert device.taps.index("Done") < device.taps.index("Like") < device.taps.index("Repost")


def test_a_post_that_already_has_a_song_is_left_as_it_is(screens) -> None:
    with_song = [
        *_screen("Edit info", "Done"),
        Node("These Nights", "", (0, 0, 100, 100), "m2_audio_primary_text"),
    ]
    device = screens(HOME, POST_PAGE, MENU, with_song, *SAVED)
    added = module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: 0)
    assert added == module.AddedTrack("", "These Nights")
    assert "Done" not in device.taps and "Add audio" not in device.taps


def _edit_rows(song: str, location: str) -> list[Node]:
    """The edit screen scrolled to its rows: the song (or Add audio) and the location."""
    return [
        *_screen("Edit info", "Done"),
        Node(song, "", (0, 0, 100, 100), "m2_audio_primary_text"),
        Node(location, "", (0, 0, 100, 100), "m2_location_primary_text"),
    ]


LOCATION_SEARCH = _screen("#row_search_edit_text", "Cancel", "Select a location")
PLACES = [
    *_screen("#row_search_edit_text", "Select a location"),
    Node("University of Waterloo Bookstore", "", (0, 0, 100, 100), "row_venue_title"),
    Node("University of Waterloo", "", (0, 0, 100, 100), "row_venue_title"),
]
WATERLOO = module.PlaceTag(
    "University of Waterloo", lambda name, places: places.index(name) if name in places else None
)


def _edit_with_place(*after_place):
    """Like and repost, open Edit and tag the place, then show ``after_place``."""
    return (
        HOME,
        POST_PAGE,
        MENU,
        _edit_rows("Add audio", "Add location"),
        LOCATION_SEARCH,
        LOCATION_SEARCH,
        PLACES,
        *after_place,
    )


# Picking After Hours from Add audio, back to the edit screen with the song.
SONG = (SUGGESTIONS, SUGGESTIONS, RESULTS, CLIP, EDITED)


def test_the_school_place_is_tagged_before_the_song_in_the_same_edit(screens) -> None:
    device = screens(
        *_edit_with_place(_edit_rows("Add audio", "University of Waterloo"), *SONG, *SAVED)
    )
    added = module.finish_post(
        device, "uwaterloo", POST, ["the weeknd after hours"], lambda *_: 1, place=WATERLOO
    )
    assert added.track == "After Hours by The Weeknd,6:01"
    assert device.typed == ["University of Waterloo", "the weeknd after hours"]
    assert device.taps[-10:-2] == [
        "Add location",
        "row_search_edit_text",
        "University of Waterloo",
        "Add audio",
        "Search...",
        "Select track After Hours by The Weeknd,6:01",
        "action_bar_button_action",
        "Done",
    ]


def test_no_place_for_the_school_still_adds_and_saves_the_song(screens) -> None:
    device = screens(*_edit_with_place(_edit_rows("Add audio", "Add location"), *SONG, *SAVED))
    nowhere = module.PlaceTag("University of Waterloo", lambda name, places: None)
    added = module.finish_post(
        device, "uwaterloo", POST, ["the weeknd after hours"], lambda *_: 1, place=nowhere
    )
    assert added.track == "After Hours by The Weeknd,6:01"
    assert device.taps[-8:-6] == ["back", "Add audio"]
    assert device.taps[-3] == "Done"


def test_a_place_tapped_while_the_keyboard_is_open_is_tapped_again(screens) -> None:
    # The first tap on the place only closes the keyboard left open by the search.
    device = screens(
        *_edit_with_place(PLACES, _edit_rows("Add audio", "University of Waterloo"), *SONG, *SAVED)
    )
    module.finish_post(
        device, "uwaterloo", POST, ["the weeknd after hours"], lambda *_: 1, place=WATERLOO
    )
    assert device.taps.count("University of Waterloo") == 2
    assert "back" not in device.taps
    assert device.taps[-3] == "Done"


def test_a_post_with_its_song_and_place_is_left_as_it_is(screens) -> None:
    done = _edit_rows("These Nights", "University of Waterloo")
    device = screens(HOME, POST_PAGE, MENU, done, *SAVED)
    module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: 0, place=WATERLOO)
    assert "Done" not in device.taps and "Add location" not in device.taps


def test_a_post_with_its_song_gets_its_missing_place_and_is_saved(screens) -> None:
    device = screens(
        HOME,
        POST_PAGE,
        MENU,
        _edit_rows("These Nights", "Add location"),
        LOCATION_SEARCH,
        LOCATION_SEARCH,
        PLACES,
        _edit_rows("These Nights", "University of Waterloo"),
        *SAVED,
    )
    added = module.finish_post(device, "uwaterloo", POST, ["halo"], lambda *_: 0, place=WATERLOO)
    assert added == module.AddedTrack("", "These Nights")
    assert device.taps[-4:-2] == ["University of Waterloo", "Done"]


def test_buttons_below_a_tall_first_slide_are_scrolled_into_view(screens) -> None:
    tall = _screen("More actions for this post")
    device = screens(tall, POST_PAGE, LIKED_PAGE, LIKED_PAGE, reposted=(False, True))
    module._like_and_repost(device)
    assert device.taps == ["Like", "Repost"]


PEOPLE_ROW = Node(
    "Tag people and collaborators", "", (0, 0, 100, 100), "m2_people_tagging_primary_text"
)
PHOTO = Node("", "Photo. Tap to tag people", (108, 275, 972, 1355), "tag_image_view")
TAGGING = [PHOTO, Node("", "Done", (932, 128, 1059, 275))]
USER_SEARCH = [*TAGGING, Node("", "Search for a user", (189, 133, 975, 228), "search_edit_text")]
USERS = [
    *USER_SEARCH,
    Node("western.newmanclub", "", (242, 297, 535, 344), "row_search_user_username"),
    Node("western.newman", "", (242, 487, 535, 534), "row_search_user_username"),
]
TAGGED = [*TAGGING, Node("western.newman", "Tagged user western.newman", (206, 597, 455, 638))]
CANT_TAG = [Node("Can't tag", "", (301, 948, 779, 995)), Node("OK", "", (238, 1280, 842, 1408))]
NEWMAN = [module.SlideTag(2, "western.newman")]


class _TaggingDevice(_Device):
    def __init__(self, screens):
        super().__init__(screens)
        self.swipes = 0

    def swipe_left(self, node):
        self.swipes += 1


@pytest.fixture
def pictures(monkeypatch):
    """A new slide shows after every swipe unless the list says it did not."""
    shown = iter(range(1000))
    monkeypatch.setattr(module, "_picture", lambda device, photo: next(shown))


def test_each_club_is_tagged_on_its_own_slide_by_its_exact_handle(pictures) -> None:
    device = _TaggingDevice([[PEOPLE_ROW], TAGGING, USER_SEARCH, USERS, TAGGED, EDIT_INFO])
    assert module._tag_clubs(device, NEWMAN)
    # The cover is slide 0, so the second event slide is two swipes away.
    assert device.swipes == 2
    assert device.typed == ["western.newman"]
    assert device.taps == ["Tag people and collaborators", "", "western.newman", ""]


def test_a_club_that_does_not_allow_tags_is_left_untagged(pictures) -> None:
    device = _TaggingDevice(
        [[PEOPLE_ROW], TAGGING, USER_SEARCH, USERS, CANT_TAG, USER_SEARCH, TAGGING, EDIT_INFO]
    )
    assert not module._tag_clubs(device, NEWMAN)
    assert device.taps[-4:] == ["western.newman", "OK", "back", ""]


def test_a_post_with_tags_already_is_left_as_it_is(pictures) -> None:
    tagged_row = Node("western.newman", "", (0, 0, 100, 100), "m2_people_tagging_count")
    device = _TaggingDevice([[PEOPLE_ROW, tagged_row]])
    assert not module._tag_clubs(device, NEWMAN)
    assert device.taps == []


def test_a_slide_that_does_not_turn_tags_nothing_on_the_wrong_slide(monkeypatch) -> None:
    monkeypatch.setattr(module, "_picture", lambda device, photo: "the cover")
    device = _TaggingDevice([[PEOPLE_ROW], TAGGING, EDIT_INFO])
    assert not module._clubs_tagged(device, NEWMAN, POST)
    assert device.typed == []
    assert device.swipes == module._SLIDE_TURN_ATTEMPTS


class _CaptionDevice:
    """A caption field whose first typing loses its first chunk, as the unicode keyboard
    did right after being switched to (2026-12-05)."""

    def __init__(self, lose_first: int) -> None:
        self.text = "old caption"
        self.lose_first = lose_first
        self.typings = 0

    def _nodes(self):
        return [Node(self.text, "", (42, 1126, 1038, 2274), "edit_media_caption")]

    def wait_for(self, pattern, *, seconds=None):
        return self._nodes()[0]

    def tap(self, node, *, hold_ms=0):
        pass

    def pause(self):
        pass

    def clear_field(self):
        self.text = ""

    def type_unicode(self, user, chunks, *, pause):
        self.typings += 1
        kept = chunks[1:] if self.typings <= self.lose_first else chunks
        self.text += "".join(kept)

    def watch(self, look, *, seconds=None):
        return look(self._nodes())

    def screen(self):
        return self._nodes()


def test_a_caption_that_lost_its_first_line_is_typed_again():
    device = _CaptionDevice(lose_first=1)
    module._retype_caption(device, 12, ["Intro!\n\n", "1. A\n", "2. B"], (0, 0))
    assert device.text == "Intro!\n\n1. A\n2. B"
    assert device.typings == 2


def test_a_caption_that_never_reads_right_is_never_saved():
    device = _CaptionDevice(lose_first=5)
    with pytest.raises(EmulatorError, match="reads 9 characters, not the 17 typed"):
        module._retype_caption(device, 12, ["Intro!\n\n", "1. A\n", "2. B"], (0, 0))
