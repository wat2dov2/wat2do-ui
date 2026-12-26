"""Read a school account's Account Status in the Instagram app, changing nothing.

Instagram says there whether it restricts the account (Tony, 2026-12-03: know every day
whether any school account is "shadowbanned"). The way in, as the app showed it on
2026-12-03: the Profile tab, its Options menu ("Settings and activity"), scrolled down to
"More info and support", then "Account Status". The screen has a headline ("Your profile
meets all our guidelines"), a line under it ("You don't have removed content or
messages, feature restrictions or recommendation limits") and one row per area
(on a creator account: Features, Content and message removals, Availability to people
under 18), each with a status icon at its right that carries no label. A clear area's
icon is a green check, so each row's state is read from the icon's colours: green is
clear, red, orange or yellow is a warning, anything else (or no icon) is unknown.

Only taps that open a screen or go back are made, each after a person's pause; nothing
on these screens is ever switched or sent. The app is left on the home feed.
"""

from __future__ import annotations

import colorsys
import io
import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, TypeVar

from PIL import Image

from services.instagram_emulator.device import EmulatorDevice, EmulatorError, Node

ItemState = Literal["ok", "warning", "unknown"]
_Seen = TypeVar("_Seen")
Status = Literal["clear", "restricted", "unknown"]

_PROFILE_TAB = re.compile(r"^Profile$")
_HOME_TAB = re.compile(r"^Home$")
_OPTIONS = re.compile(r"^Options$")
_SETTINGS_TITLE = re.compile(r"^Settings and activity$")
_ACCOUNT_STATUS = re.compile(r"^Account Status$")
_TITLE_ID = "action_bar_title"
_GET_SUPPORT = "Get support"
# "Account Status" sits near the bottom of a long settings list: about seven drags down
# on a creator account, nearly fourteen on a business account.
_SETTINGS_SCROLLS = 24
# The settings list's last row.
_LIST_END = re.compile(r"^Log out$")
# How far off the screen's middle (in summed left and right edges) centred words may be.
_CENTRED_SLACK = 12
# How far above and below a row's label its icon may reach.
_ICON_REACH = 30
# A colour counts when its brightest and darkest channels are this far apart.
_SATURATED = 60
# Fewer coloured pixels than this beside a row means no status icon is drawn there.
_ICON_PIXELS_MIN = 150
# Rows that reach this far down the screen may have more below them.
_LOW_ON_SCREEN = 0.8
# Settings and Account Status load from the network: on a busy emulator a screen took
# over the usual wait to draw (2026-12-03, wat2do.uwaterloo's Settings).
_LOAD_SECONDS = 40
_START_ATTEMPTS = 4
_MORE_ROWS_SCROLLS = 3


@dataclass(frozen=True)
class Item:
    name: str
    state: ItemState


@dataclass(frozen=True)
class AccountStatus:
    headline: str
    summary: str
    items: tuple[Item, ...]
    # The Account Status screen as it was read, PNG.
    screenshot: bytes

    @property
    def status(self) -> Status:
        """Restricted when any area shows a warning, clear when every area shows its
        green check, else unknown (an icon that could not be read)."""
        if any(item.state == "warning" for item in self.items):
            return "restricted"
        if self.items and all(item.state == "ok" for item in self.items):
            return "clear"
        return "unknown"


def read_account_status(device: EmulatorDevice, user: int, account: str) -> AccountStatus:
    """Open the account's Account Status from its profile, read it, and go back to the
    home feed. The app must already be on ``account``; another account's profile stops
    the read before Settings is opened."""
    _start_on_home_feed(device, user)
    _tap(device, lambda nodes: device.find(_PROFILE_TAB, nodes), "the Profile tab")
    shown = _look(device, lambda nodes: _title(nodes) if device.find(_OPTIONS, nodes) else None)
    if shown != account:
        raise EmulatorError(f"The profile shows {shown or 'no account'}, not {account}")
    _open_settings(device)
    _open_account_status(device)
    status = _read(device)
    device.back()
    device.back()
    _tap(device, lambda nodes: device.find(_HOME_TAB, nodes), "the Home tab")
    return status


def _look(device: EmulatorDevice, look: Callable[[list[Node]], _Seen]) -> _Seen:
    """What ``look`` finds on the screen, waited for at most ``_LOAD_SECONDS``.

    Each read starts a new screen reader: on 2026-12-03 the kept-running one went on
    returning an earlier screen of these pages on wat2do.yorku and wat2do.uwaterloo
    (Settings' top after the list had scrolled, the profile after Settings opened), while
    a fresh one read the screen as shown.
    """
    return device.watch(look, seconds=_LOAD_SECONDS, fresh=True)


def _start_on_home_feed(device: EmulatorDevice, user: int) -> None:
    """Start the app afresh, which lands on the home feed with its tab bar, wherever the
    sitting left it.

    Android ends an Instagram that takes too long to start and goes back to the phone's
    home screen without a dialog (2026-12-25: 2 of 4 starts on a busy Mac), so it is opened
    again until the tab bar shows; opening one that is still starting changes nothing.
    """
    device.reset_app(user)
    for _ in range(_START_ATTEMPTS):
        device.open_instagram(user)
        if _look(device, lambda nodes: device.find(_PROFILE_TAB, nodes)) is not None:
            return
    raise EmulatorError("Instagram never started")


def _tap(device: EmulatorDevice, look: Callable[[list[Node]], Node | None], what: str) -> None:
    """Tap the control ``look`` finds after a person's pause, read once the pause is over."""
    device.pause()
    node = _look(device, look)
    if node is None:
        raise EmulatorError(f"Instagram never showed {what}")
    device.tap(node)


def _open_settings(device: EmulatorDevice) -> None:
    """Options opens Settings and activity; a tap the profile was still too busy to take
    leaves Options on screen, and is made once more."""
    _tap(device, lambda nodes: device.find(_OPTIONS, nodes), "Options")
    shown = _look(
        device, lambda nodes: device.find(_SETTINGS_TITLE, nodes) or device.find(_OPTIONS, nodes)
    )
    if shown is not None and shown.labelled(_OPTIONS):
        device.tap(shown)
        shown = _look(device, lambda nodes: device.find(_SETTINGS_TITLE, nodes))
    if shown is None:
        raise EmulatorError("Instagram never showed Settings and activity")


def _open_account_status(device: EmulatorDevice) -> None:
    """Scroll Settings down until "Account Status" shows, checking after every drag, and
    stop at the list's end (its "Log out" row): a business account's list is longer than
    a creator's."""
    for _ in range(_SETTINGS_SCROLLS + 1):
        device.release_screen()
        nodes = device.screen()
        row = device.find(_ACCOUNT_STATUS, nodes)
        if row is not None:
            device.tap(row)
            if not _look(device, lambda nodes: _title(nodes) == "Account Status"):
                raise EmulatorError("Account Status did not open")
            return
        if device.find(_LIST_END, nodes) is not None:
            break
        device.scroll_down()
    raise EmulatorError("Settings never showed Account Status")


def _read(device: EmulatorDevice) -> AccountStatus:
    """The headline, its summary and every row with its icon's state; rows low on the
    screen are followed by a scroll, at most a few, so a longer list is read whole."""
    nodes = _look(device, lambda nodes: nodes if rows(nodes) else None)
    if not nodes:
        raise EmulatorError("Account Status showed no areas to read")
    first = device.screenshot()
    headline, summary = texts(nodes)
    items = {item.name: item for item in items_on(nodes, first)}
    with Image.open(io.BytesIO(first)) as picture:
        low = picture.height * _LOW_ON_SCREEN
    for _ in range(_MORE_ROWS_SCROLLS):
        if not rows(nodes) or max(row.bounds[3] for row in rows(nodes)) < low:
            break
        device.scroll_down()
        device.release_screen()
        nodes = device.screen()
        new = [item for item in items_on(nodes, device.screenshot()) if item.name not in items]
        if not new:
            break
        items.update({item.name: item for item in new})
    return AccountStatus(headline, summary, tuple(items.values()), first)


def _title(nodes: list[Node]) -> str:
    return next((node.text.strip() for node in nodes if node.resource_id == _TITLE_ID), "")


def _labelled(nodes: list[Node]) -> list[Node]:
    """The screen's own words: nodes whose text is also their accessibility label."""
    return [
        node
        for node in nodes
        if node.text.strip()
        and node.text == node.description
        and node.resource_id != _TITLE_ID
        and node.text.strip() != _GET_SUPPORT
    ]


def _centred(nodes: list[Node]) -> list[Node]:
    """The headline and the line under it: words centred across the screen."""
    width = max((node.bounds[2] for node in nodes), default=0)
    return [
        node
        for node in _labelled(nodes)
        if abs(node.bounds[0] + node.bounds[2] - width) <= _CENTRED_SLACK
    ]


def rows(nodes: list[Node]) -> list[Node]:
    """Each area's row: every label below the centred words. Instagram draws the screen
    three ways (2026-12-03): rows from the left margin with the icon at the right edge
    (testu, yorku), or indented behind an icon of their own with the status icon before
    a chevron (utm: "Removed content and messaging issues", "Limits to your reach",
    "Features you can't use", "Monetization")."""
    centred = _centred(nodes)
    below = max((node.bounds[3] for node in centred), default=0)
    return [node for node in _labelled(nodes) if node not in centred and node.bounds[1] >= below]


def texts(nodes: list[Node]) -> tuple[str, str]:
    """The headline and the line under it, the centred words above the rows."""
    centred = [node.text.strip() for node in _centred(nodes)]
    return (centred[0] if centred else "", centred[1] if len(centred) > 1 else "")


def items_on(nodes: list[Node], screenshot: bytes) -> list[Item]:
    with Image.open(io.BytesIO(screenshot)) as picture:
        image = picture.convert("RGB")
        found = []
        for row in rows(nodes):
            _, top, right, bottom = row.bounds
            icon = image.crop(
                (
                    right,
                    max(0, top - _ICON_REACH),
                    image.width,
                    min(image.height, bottom + _ICON_REACH),
                )
            )
            found.append(Item(row.text.strip(), icon_state(icon)))
    return found


def icon_state(icon: Image.Image) -> ItemState:
    """Green is clear; red, orange or yellow is a warning; else unknown."""
    hues: Counter[ItemState] = Counter()
    for count, (red, green, blue) in icon.getcolors(icon.width * icon.height) or []:
        if max(red, green, blue) - min(red, green, blue) < _SATURATED:
            continue
        hue = colorsys.rgb_to_hsv(red / 255, green / 255, blue / 255)[0] * 360
        if 80 <= hue <= 170:
            hues["ok"] += count
        elif hue < 70 or hue >= 300:
            hues["warning"] += count
        else:
            hues["unknown"] += count
    if sum(hues.values()) < _ICON_PIXELS_MIN:
        return "unknown"
    return hues.most_common(1)[0][0]
