import pytest

from services.instagram_emulator.device import EmulatorDevice, EmulatorError, Node
from services.instagram_emulator.following import (
    ActionBlocked,
    FollowedWithoutBell,
    FollowingReader,
    FollowOutcome,
)


def _node(text="", description="", resource_id="", top=0, bottom=100):
    return Node(text, description, (0, top, 1080, bottom), resource_id)


HOME = [_node(description="Home")]


def _profile(username, *, button="Follow"):
    nodes = [
        _node(username, resource_id="action_bar_title"),
        _node(button, f"{button} {username}", "profile_header_follow_button"),
    ]
    # Only a followed public profile has a bell in its top bar.
    return (
        nodes + [_node(description="Open notification settings")]
        if button == "Following"
        else nodes
    )


def _bell(posts_value):
    return [
        _node(description="Posts", resource_id="context_menu_item", top=391, bottom=549),
        _node("Posts", resource_id="context_menu_item_label", top=423, bottom=476),
        _node(posts_value, resource_id="context_menu_item_sub_label", top=476, bottom=517),
    ]


class _Device(EmulatorDevice):
    """Shows each screen in turn, moving on after every action that changes the app."""

    def __init__(self, screens):
        clock = iter(range(0, 10_000))
        super().__init__(sleep=lambda _seconds: None, monotonic=lambda: next(clock))
        self.screens = list(screens)
        self.actions = []

    def adb(self, *args):
        return ""

    def screen(self):
        return self.screens[0]

    def _advance(self, action):
        self.actions.append(action)
        if len(self.screens) > 1:
            self.screens.pop(0)

    def _press(self, node, hold_ms):
        self._advance(node.text or node.description or node.resource_id)

    def back(self):
        self._advance("back")

    def open_instagram(self, user, url=None):
        self._advance(url)

    def reset_app(self, user):
        self.actions.append(f"fresh start for user {user}")


def _reader(device):
    return FollowingReader(device, 0, profile_wait_seconds=30)


class _LaggingDevice(_Device):
    """Keeps showing the page from before a link for the first read after it opens, as the
    app does."""

    def __init__(self, screens):
        super().__init__(screens)
        self.last_page = None
        self.stale_reads = 0

    def open_instagram(self, user, url=None):
        self.last_page, self.stale_reads = self.screens[0], 1
        super().open_instagram(user, url)

    def screen(self):
        if self.stale_reads:
            self.stale_reads -= 1
            return self.last_page
        return super().screen()


GONE = [_node("User not found"), _node(description="Profile picture")]


def test_a_private_account_we_do_not_follow_is_requested_not_given_up() -> None:
    private = [_node("This account is private"), *_profile("private.club")]
    device = _Device([HOME, private, _profile("private.club", button="Requested")])
    assert _reader(device).follow("private.club") == FollowOutcome("Requested", tapped=True)


def test_an_unavailable_profile_while_offline_is_not_called_gone() -> None:
    device = _Device([HOME, [_node("Sorry, this page isn't available")]])
    device.has_network = lambda: False
    with pytest.raises(EmulatorError, match="no network"):
        _reader(device).follow("club")


def test_a_gone_profile_has_nothing_to_follow() -> None:
    device = _Device([HOME, [_node("Sorry, this page isn't available")]])

    assert _reader(device).follow("gone.club") is None


def test_the_last_gone_page_still_showing_is_not_taken_for_the_next_profile() -> None:
    # 2026-12-21: each live club opened right after a dead handle was rejected as gone.
    following = _profile("dgcucf", button="Following")
    device = _LaggingDevice([GONE, _profile("dgcucf"), following, _bell("All"), following])

    assert _reader(device).follow("dgcucf") == FollowOutcome("Following", tapped=True)


def test_a_gone_profile_after_another_is_still_gone() -> None:
    device = _Device([GONE, list(GONE)])

    assert _reader(device).follow("gone.club") is None


def test_another_accounts_private_page_is_not_taken_for_this_one() -> None:
    requested = [_node("This account is private"), *_profile("private.club", button="Requested")]
    device = _Device([HOME, requested])

    with pytest.raises(EmulatorError, match="never loaded"):
        _reader(device).follow("club")


def test_following_turns_post_notifications_to_all() -> None:
    following = _profile("utmaclub", button="Following")
    device = _Device(
        [
            HOME,
            _profile("utmaclub"),
            following,
            _bell("Most relevant"),
            [_node("All")],
            following,
            _bell("All"),
            following,
        ]
    )

    assert _reader(device).follow("utmaclub") == FollowOutcome("Following", tapped=True)
    assert device.actions[1:] == [
        "Follow",
        "Open notification settings",
        "Posts",
        "All",
        "Open notification settings",
        "back",
    ]


def test_a_missing_bell_reopens_the_profile() -> None:
    following = _profile("utmaclub", button="Following")
    no_bell = following[:-1]
    device = _Device([HOME, _profile("utmaclub"), no_bell, following, _bell("All"), following])

    assert _reader(device).follow("utmaclub") == FollowOutcome("Following", tapped=True)
    assert device.actions[1:] == [
        "Follow",
        "instagram://user?username=utmaclub",
        "Open notification settings",
        "back",
    ]


def test_an_account_already_on_all_is_left_alone() -> None:
    following = _profile("utmmsa", button="Following")
    device = _Device([HOME, following, _bell("All"), following])

    assert _reader(device).follow("utmmsa") == FollowOutcome("Following", tapped=False)
    assert device.actions[1:] == ["Open notification settings", "back"]


def test_a_private_account_is_requested_without_touching_its_bell() -> None:
    device = _Device([HOME, _profile("private.club"), _profile("private.club", button="Requested")])

    assert _reader(device).follow("private.club") == FollowOutcome("Requested", tapped=True)
    assert "Open notification settings" not in device.actions


def test_try_again_later_stops_the_account() -> None:
    device = _Device([HOME, _profile("utmaclub"), [_node("Try Again Later"), _node("OK")]])

    with pytest.raises(ActionBlocked):
        _reader(device).follow("utmaclub")


def test_a_follow_whose_bell_never_shows_still_reports_the_follow() -> None:
    no_bell = _profile("utmaclub", button="Following")[:-1]
    device = _Device([HOME, _profile("utmaclub"), no_bell])

    with pytest.raises(FollowedWithoutBell):
        _reader(device).follow("utmaclub")
    assert device.actions[1] == "Follow"


def test_a_missing_bell_on_an_account_already_followed_is_a_plain_failure() -> None:
    no_bell = _profile("utmmsa", button="Following")[:-1]
    device = _Device([HOME, no_bell])

    with pytest.raises(EmulatorError) as raised:
        _reader(device).follow("utmmsa")
    assert not isinstance(raised.value, FollowedWithoutBell)


def test_a_bell_sheet_left_open_by_a_failed_follow_is_cleared_by_a_fresh_start() -> None:
    # 11-08: the sheet stayed over umich's app and 148 profiles after it never loaded.
    following = _profile("utmaclub", button="Following")
    device = _Device(
        [
            HOME,
            _profile("utmaclub"),
            following,
            _bell("Most relevant"),
            [_node("All")],
            following,
            _bell("Most relevant"),
        ]
    )

    with pytest.raises(FollowedWithoutBell):
        _reader(device).follow("utmaclub")
    assert device.actions[-1] == "fresh start for user 0"


def test_a_profile_that_never_loads_starts_the_app_afresh() -> None:
    device = _Device([HOME, [_node("Loading")]])

    with pytest.raises(EmulatorError, match="never loaded"):
        _reader(device).unfollow("club")
    assert device.actions[-1] == "fresh start for user 0"


def test_a_profile_that_works_leaves_the_app_as_it_is() -> None:
    following = _profile("utmmsa", button="Following")
    device = _Device([HOME, following, _bell("All"), following])

    _reader(device).follow("utmmsa")
    assert not any(action.startswith("fresh start") for action in device.actions)


def test_unfollowing_taps_following_then_confirms() -> None:
    sheet = _profile("club", button="Following") + [_node("Unfollow")]
    device = _Device([HOME, _profile("club", button="Following"), sheet, _profile("club")])
    assert _reader(device).unfollow("club") is True
    assert device.actions[-2:] == ["Following", "Unfollow"]


def test_an_account_we_do_not_follow_needs_no_unfollow() -> None:
    device = _Device([HOME, _profile("club")])
    assert _reader(device).unfollow("club") is False
    assert "Unfollow" not in device.actions


def test_a_private_account_has_its_request_withdrawn() -> None:
    sheet = _profile("club", button="Requested") + [_node("Cancel request")]
    device = _Device([HOME, _profile("club", button="Requested"), sheet, _profile("club")])
    assert _reader(device).unfollow("club") is True
    assert device.actions[-1] == "Cancel request"


def test_a_followed_private_account_is_unfollowed_past_instagrams_second_question() -> None:
    sheet = _profile("club", button="Following") + [_node("Unfollow")]
    question = [
        _node("If you change your mind, you'll have to request to follow club again."),
        _node("Unfollow", top=500, bottom=600),
        _node("Cancel", top=600, bottom=700),
    ]
    device = _Device(
        [HOME, _profile("club", button="Following"), sheet, question, _profile("club")]
    )
    assert _reader(device).unfollow("club") is True
    assert device.actions[-3:] == ["Following", "Unfollow", "Unfollow"]


class _ClosingMenuDevice(_Device):
    """Keeps showing the menu, a few pixels lower, for the first read after its Unfollow is
    tapped, as the app does while the menu slides shut."""

    def __init__(self, screens):
        super().__init__(screens)
        self.closing = None

    def _press(self, node, hold_ms):
        if node.text == "Unfollow":
            self.closing = _profile("club", button="Following") + [
                _node("Unfollow", top=node.bounds[1] + 7, bottom=node.bounds[3] + 7)
            ]
        super()._press(node, hold_ms)

    def screen(self):
        closing, self.closing = self.closing, None
        return closing or super().screen()


def test_a_menu_still_closing_is_not_instagrams_second_question() -> None:
    sheet = _profile("club", button="Following") + [_node("Unfollow")]
    device = _ClosingMenuDevice(
        [HOME, _profile("club", button="Following"), sheet, _profile("club"), HOME]
    )
    assert _reader(device).unfollow("club") is True
    assert device.actions[-2:] == ["Following", "Unfollow"]


def test_a_request_withdrawn_by_the_first_tap_needs_no_menu() -> None:
    device = _Device([HOME, _profile("club", button="Requested"), _profile("club")])
    assert _reader(device).unfollow("club") is True
    assert device.actions[-1] == "Requested"


def test_an_unfollow_instagram_never_confirms_raises() -> None:
    sheet = _profile("club", button="Following") + [_node("Unfollow")]
    device = _Device(
        [HOME, _profile("club", button="Following"), sheet, _profile("club", button="Following")]
    )
    with pytest.raises(EmulatorError, match="unfollow"):
        _reader(device).unfollow("club")
