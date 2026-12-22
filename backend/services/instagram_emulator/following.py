"""Follow, unfollow and mute accounts from the emulator's Instagram app.

Following an account also turns its post notifications to All, since ingestion only
hears about posts from accounts whose bell is set that way. Unfollowing taps the same
button and confirms in the sheet it opens. Instagram's "Try again later" block stops
the account for the day; it is never pushed through. A profile that fails starts the
app afresh, so a sheet it left open never covers the profiles after it.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from services.instagram_emulator.device import EmulatorDevice, EmulatorError, Node, labels

_PROFILE_TITLE = re.compile(r"^action_bar_title$")
_FOLLOW_BUTTON = re.compile(r"^profile_header_follow_button$")
_HIDDEN = labels(
    "This account is private",
    "This Account is Private",
    "Sorry, this page isn't available",
    "User not found",
)
_BLOCKED = labels(
    "Try Again Later", "Try again later", "We restrict certain activity", "We limit how often"
)
_BELL = re.compile(r"^Open notification settings$")
_POSTS = re.compile(r"^Posts$")
_ALL = re.compile(r"^All$")
_OFF = re.compile(r"^Off$")
# The bell's rows a mute turns off; Instagram shows only those the account has.
_MUTED_ROWS = (_POSTS, re.compile(r"^Stories$"), re.compile(r"^Reels$"))
_UNFOLLOW = labels("Unfollow", "Cancel request", "Cancel Request")
_FOLLOWED_LABELS = ("Message", "Following", "Requested")
_UNFOLLOWED_LABELS = ("Follow", "Follow back")
# What Instagram asks after the menu's Unfollow for a private account, over the menu.
_PRIVATE_UNFOLLOW_QUESTION = re.compile(r"^If you change your mind")
# The longest a changed bell setting waits for its sheet to close.
_SETTLE_SECONDS = 3
# The longest the page shown before a profile's link stays on screen after it opens.
_LAST_PAGE_SECONDS = 5


class ActionBlocked(EmulatorError):
    """Instagram refused an action from this account for now ("Try again later")."""


class FollowNotConfirmed(EmulatorError):
    """The Follow tap never turned into Following; several in a row is Instagram's silent limit."""


class FollowedWithoutBell(EmulatorError):
    """This call followed the account, but its post notifications could not be set to All."""


@dataclass(frozen=True)
class FollowOutcome:
    label: str
    # False when the school account already followed it and only its bell was checked.
    tapped: bool


@dataclass(frozen=True)
class _Profile:
    """A profile that finished loading: the control looked for, or None when it is gone or hidden."""

    control: Node | None


class FollowingReader:
    """One school account's view of profiles on the emulator; the caller holds the lock."""

    def __init__(self, device: EmulatorDevice, user: int, *, profile_wait_seconds: float) -> None:
        self._device = device
        self._user = user
        self._profile_wait_seconds = profile_wait_seconds

    def follow(self, username: str) -> FollowOutcome | None:
        """Follow the account unless we already do, and set its posts to All.

        The label is "Following" for a public account and "Requested" for a private one
        waiting on its owner; ``tapped`` says whether this call followed it. None when
        the profile is gone or hidden. ``FollowedWithoutBell`` when this call followed
        it but the bell step failed.
        """
        with self._recovering():
            button = self._open_profile(username, _FOLLOW_BUTTON)
            if button is None:
                return None
            tapped = button.text in _UNFOLLOWED_LABELS
            if tapped:
                self._device.tap(button)
                try:
                    button = self._wait_for_button(_FOLLOWED_LABELS)
                except ActionBlocked:
                    raise
                except EmulatorError as exc:
                    raise FollowNotConfirmed(str(exc)) from exc
            if button.text == "Following":
                try:
                    self._show_bell(username)
                    self._set_posts_to_all()
                except EmulatorError as exc:
                    # The follow already happened, so it must still count toward the day's.
                    if tapped:
                        raise FollowedWithoutBell(str(exc)) from exc
                    raise
            return FollowOutcome(button.text, tapped)

    def unfollow(self, username: str) -> bool | None:
        """Unfollow the account, or withdraw the request to a private one.

        False when the school account did not follow it anyway, None when the profile
        is gone or hidden.
        """
        with self._recovering():
            button = self._open_profile(username, _FOLLOW_BUTTON)
            if button is None:
                return None
            if button.text in _UNFOLLOWED_LABELS:
                return False
            self._device.tap(button)
            self._confirm_unfollow()
            return True

    def mute(self, username: str) -> str:
        """Turn our notifications of the account's posts, stories and reels off, so
        ingestion never hears of its posts again (an account that asked to be left out).
        What was done, in words."""
        with self._recovering():
            button = self._open_profile(username, _FOLLOW_BUTTON)
            if button is None:
                return "the profile is gone or hidden"
            if button.text != "Following":
                return "not followed, so no notifications to turn off"
            self._show_bell(username)
            for row in _MUTED_ROWS:
                self._set_off(row)
            return "notifications turned off"

    def _set_off(self, row: re.Pattern[str]) -> None:
        """Set one of the bell's rows to Off, if the sheet has it and it is not off yet."""
        if self._setting(row) in ("", "Off"):
            self._device.back()
            return
        self._device.tap_when(row)
        self._device.tap_when(_OFF)
        self._device.watch(
            lambda nodes: self._device.find(row, nodes) is None, seconds=_SETTLE_SECONDS
        )
        if self._setting(row) != "Off":
            raise EmulatorError("Instagram kept the account's notifications on")
        self._device.back()

    @contextmanager
    def _recovering(self) -> Iterator[None]:
        """Start the app afresh after a step fails: a sheet it left open, such as the
        bell's, would cover every profile opened after it."""
        try:
            yield
        except EmulatorError:
            self._device.reset_app(self._user)
            raise

    def _open_profile(self, username: str, control: re.Pattern[str]) -> Node | None:
        """The profile's ``control`` once the profile shows; None when it is gone or hidden."""
        last_page = self._device.screen()
        self._device.open_instagram(self._user, f"instagram://user?username={username}")
        # The page shown before stays a moment after the link opens, and a gone profile's
        # page names no account, so it would pass for this one's (2026-12-21: 17 live ucf
        # and fiu clubs were each rejected as gone the second after a dead handle). A next
        # gone profile looks the same, so it shows once the wait is over.
        self._device.watch(lambda nodes: nodes != last_page, seconds=_LAST_PAGE_SECONDS)
        loaded = self._device.watch(
            lambda nodes: self._loaded(nodes, username, control),
            seconds=self._profile_wait_seconds,
        )
        if loaded is None:
            raise EmulatorError("Instagram profile never loaded")
        return loaded.control

    def _loaded(
        self, nodes: list[Node], username: str, control: re.Pattern[str]
    ) -> _Profile | None:
        self._raise_if_blocked(nodes)
        title = self._device.find(_PROFILE_TITLE, nodes)
        shown = title.text.strip().casefold() if title is not None else ""
        node = self._device.find(control, nodes)
        # A private account we do not follow says "This account is private" above its Follow
        # button, which sends a request: the control decides before the notice does.
        if shown == username and node is not None:
            return _Profile(node)
        if shown and shown != username:
            # Another account's page, still showing: its notice says nothing of this one.
            return None
        if self._device.find(_HIDDEN, nodes) is not None:
            if not self._device.has_network():
                # Offline, a profile can read as unavailable; that is no reason to give it up.
                raise EmulatorError("The emulator has no network, so the profile did not load")
            return _Profile(None)
        return None

    def _wait_for_button(
        self, wanted: tuple[str, ...], error: str = "Instagram never confirmed the follow"
    ) -> Node:
        def look(nodes: list[Node]) -> Node | None:
            self._raise_if_blocked(nodes)
            button = self._device.find(_FOLLOW_BUTTON, nodes)
            return button if button is not None and button.text in wanted else None

        button = self._device.watch(look, seconds=self._profile_wait_seconds)
        if button is None:
            raise EmulatorError(error)
        return button

    def _confirm_unfollow(self) -> None:
        """Answer what Instagram asks until the account shows as not followed: nothing when a
        pending request is withdrawn, the menu's Unfollow, then for a private account a second
        question with its own Unfollow (2026-12-22: private accounts were never unfollowed)."""
        for asked in (_UNFOLLOW, _PRIVATE_UNFOLLOW_QUESTION):
            if not self._answer_unfollow(asked):
                return
        self._wait_for_button(_UNFOLLOWED_LABELS, "Instagram never confirmed the unfollow")

    def _answer_unfollow(self, asked: re.Pattern[str]) -> bool:
        """Tap Unfollow once ``asked`` is on screen; False when the account already shows as
        not followed.

        The second question is known by its words, never by another Unfollow: the menu slides
        as it closes, and its own Unfollow, moved a few pixels, was once tapped again on the
        page under it (2026-12-22). The question's Unfollow lies above the menu's.
        """

        def look(nodes: list[Node]) -> Node | None:
            self._raise_if_blocked(nodes)
            button = self._device.find(_FOLLOW_BUTTON, nodes)
            if button is not None and button.text in _UNFOLLOWED_LABELS:
                return button
            if self._device.find(asked, nodes) is None:
                return None
            answers = [node for node in nodes if node.labelled(_UNFOLLOW)]
            return min(answers, key=lambda node: node.bounds[1], default=None)

        # Whatever opens slides in, so it is read after a person's pause, where it ended up.
        self._device.pause()
        answer = self._device.watch(look, seconds=self._profile_wait_seconds)
        if answer is None:
            raise EmulatorError("Instagram never confirmed the unfollow")
        if answer.text in _UNFOLLOWED_LABELS:
            return False
        self._device.tap(answer)
        return True

    def _show_bell(self, username: str) -> None:
        """Instagram often leaves the bell off a followed profile's first load; the next open shows it."""
        if self._device.find(_BELL) is None:
            self._open_profile(username, _BELL)

    def _set_posts_to_all(self) -> None:
        if self._posts_setting() != "All":
            self._device.tap_when(_POSTS)
            self._device.tap_when(_ALL)
            self._device.watch(
                lambda nodes: self._device.find(_POSTS, nodes) is None, seconds=_SETTLE_SECONDS
            )
            if self._posts_setting() != "All":
                raise EmulatorError("Instagram kept the account's post notifications off All")
        self._device.back()

    def _posts_setting(self) -> str:
        return self._setting(_POSTS)

    def _setting(self, row: re.Pattern[str]) -> str:
        """Open the bell's sheet and read the value under one of its rows ("" without it)."""
        self._device.tap_when(_BELL)
        self._device.wait_for(_POSTS)
        nodes = self._device.screen()
        shown = self._device.find(row, nodes)
        if shown is None:
            return ""
        values = [
            node.text
            for node in nodes
            if node.resource_id == "context_menu_item_sub_label" and node.inside(shown)
        ]
        return values[0] if values else ""

    def _raise_if_blocked(self, nodes: list[Node]) -> None:
        if self._device.find(_BLOCKED, nodes) is not None:
            raise ActionBlocked("Instagram asked this account to try again later")
