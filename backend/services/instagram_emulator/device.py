"""One Android emulator, read through its accessibility tree and tapped at a human pace.

Every screen is located by the labels Instagram exposes to accessibility tools, never
by fixed coordinates, and every tap lands at a random point inside its control after
a random pause, so the app sees a person's rhythm rather than a script's. The tree is
read by a ``ScreenReader`` kept running on the device while the emulator is held.
"""

from __future__ import annotations

import base64
import fcntl
import hashlib
import io
import logging
import math
import os
import random
import re
import shlex
import shutil
import subprocess
import threading
import time
import weakref
import xml.etree.ElementTree as ElementTree
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import TypeVar

from PIL import Image

from core.controlbox import controlbox
from services.instagram_emulator import logins
from services.instagram_emulator.screen_reader import ScreenReader, ScreenReaderError

log = logging.getLogger(__name__)

CONTROL = controlbox.instagram_emulator
_BOUNDS = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
_LAUNCHER_ACTIVITY = "com.instagram.mainactivity.LauncherActivity"
# How long one read of the screen keeps trying. An Instagram that is starting on a busy Mac
# answers nothing for over 20 s, and only then does Android offer to wait for it (2026-12-26:
# a read that gave up after five tries missed that by 4 s).
_SCREEN_READ_SECONDS = 60
# Where a drag that turns a pager left goes down, moves and lifts, as shares of its width.
_DRAG_LEFT = (0.917, 0.824, 0.685, 0.512, 0.338, 0.164, 0.049, 0.014)
# Every job that drives the emulator holds this lock, so two never tap at once.
_LOCK_PATH = Path.home() / ".local/state/wat2do/instagram-emulator.lock"
# Android's `input text` types plain ASCII only, and a carousel's caption has emoji and
# accents. This input method (AdbKeyboard from uiautomator2's server app,
# com.github.uiautomator 2.4.0, MIT, https://github.com/openatx/uiautomator2) commits
# whatever UTF-8 text a broadcast carries into the focused field.
_UNICODE_IME = "com.github.uiautomator/.AdbKeyboard"
_UNICODE_IME_PACKAGE = "com.github.uiautomator"
_UNICODE_IME_APK = Path(__file__).parent / "assets" / "unicode-keyboard.apk"
_UNICODE_IME_SHA256 = "6f85594700ad96de89d012b3767049c2c6988510b68b31b439dd2a6dd93a30c9"
# How long it gets to become the input method, and then to start typing into the field: on
# a busy Mac Android started it a moment after three quick sends had given up (2026-12-26).
_UNICODE_IME_SECONDS = 60
# Activity.RESULT_OK, which the input method answers a broadcast it typed with.
_BROADCAST_OK = "result=-1"
# Touched after each reclaim; the caches it deletes refill as the app is used, so
# clearing them on every visit only keeps the disk busy.
_RECLAIMED_PATH = Path.home() / ".local/state/wat2do/instagram-emulator-reclaimed"
# Deleting one Android user's caches (over 1 GB) took more than 30 s on a busy Mac (2026-12-24).
_RECLAIM_SECONDS = 300
# One line per emulator restart the worker or the keep-alive asks for, with why; their
# own output goes nowhere, and a restart costs every school's pushes while it is down.
RESTART_LOG = Path.home() / ".local/state/wat2do/instagram-emulator-restarts.log"
_held = threading.local()
# Every device's screen reader; the end of each hold on the emulator stops them, so
# Android's accessibility service is connected only while a job drives the app.
_readers: weakref.WeakSet[ScreenReader] = weakref.WeakSet()
# Set to "1" in a child process whose parent holds the emulator's lock for it.
EMULATOR_HELD = "WAT2DO_EMULATOR_HELD"
_RESTART_POLL_SECONDS = 5
# The Instagram app's API host: Android's ping of it tells its network works.
_NETWORK_CHECK_HOST = "i.instagram.com"
# How often a fresh boot's network is looked at while a restart waits for it.
_NETWORK_POLL_SECONDS = 5
# How often a wait reads the screen again; a read of a screen that has gone still is
# almost free, and one still changing waits for it to settle first.
_POLL_SECONDS = 0.5
# Dialogs one wait answers before it stops expecting the screen to change for them.
_PROMPTS_PER_WAIT = 5
# How often one wait gives an app that isn't responding more time before it closes
# Instagram.
_WAITS_PER_WAIT = 2
# Finger moves in one ``drag`` after its first.
_DRAG_STEPS = 8
_DRAG_REST_SECONDS = 0.08
# The rest between a double tap's taps, inside Android's double-tap window (40-300 ms).
_DOUBLE_TAP_GAP_SECONDS = (0.08, 0.16)
# How far a drag's first move goes: well past Android's touch slop (8 dp, 21 px on the
# emulator), so the finger is never taken for a long press.
_DRAG_LEAD = 64
# How long a scroll's finger move takes: a slow drag moves a list only as far as the
# finger, a quick flick sends it on by itself.
_DRAG_MILLISECONDS = (500, 900)
_FLING_MILLISECONDS = (100, 160)
_TOUCH_SLOP = 21
# A finger still this long before it lifts leaves the list no speed to fling on with
# (Android measures a lift's speed over its last 100 ms).
_HOLD_STILL_SECONDS = 0.3
_SELECT_ALL = ("113", "29")  # KEYCODE_CTRL_LEFT + KEYCODE_A
_END_OF_TEXT = ("113", "123")  # KEYCODE_CTRL_LEFT + KEYCODE_MOVE_END
# Share of dark pixels in an icon's middle that means a check mark is drawn there.
_MARKED_DARK_SHARE = 0.2


class EmulatorError(RuntimeError):
    """The emulator or the Instagram app is not in a state the automation expects."""


class AccountNotSwitched(EmulatorError):
    """The app answered every step, but its inbox never showed the account: the
    account itself is the problem (not in the switcher), not a stalled emulator."""


class AccountChallenged(EmulatorError):
    """Instagram holds the account the app is on behind a checkpoint, back on every
    start, so no account on that Android user can be reached until a person clears it.
    A restart cannot (2026-11-27: wat2do.uwindsor's checkpoint restarted the emulator
    four times in two hours)."""


_Seen = TypeVar("_Seen")


@dataclass(frozen=True)
class Node:
    text: str
    description: str
    bounds: tuple[int, int, int, int]
    # The app's own name for the view, for the few controls Instagram leaves unlabelled.
    resource_id: str = ""

    @property
    def label(self) -> str:
        return self.text or self.description

    def inside(self, outer: Node) -> bool:
        x1, y1, x2, y2 = self.bounds
        ox1, oy1, ox2, oy2 = outer.bounds
        return ox1 <= x1 and oy1 <= y1 and x2 <= ox2 and y2 <= oy2

    def labelled(self, pattern: re.Pattern[str]) -> bool:
        return bool(
            pattern.match(self.text)
            or pattern.match(self.description)
            or (self.resource_id and pattern.match(self.resource_id))
        )


def labels(*names: str) -> re.Pattern[str]:
    """Match a control whose text or accessibility label starts with one of ``names``."""
    return re.compile("^(?:" + "|".join(re.escape(name) for name in names) + r")(?:\b|$)")


# What Instagram shows when it limits what the account does in the app ("Try Again
# Later"): the app's actions rest, while its API posts still go up (2026-12-05: the
# morning's API posts went through for accounts the app had just limited).
_ACTION_LIMIT_TEXTS = (
    "Try again later",
    "Try Again Later",
    "We restrict certain activity",
    "We limit how often",
    "Action blocked",
    "Action Blocked",
)
_ACTION_LIMITS = labels(*_ACTION_LIMIT_TEXTS)
# What Instagram shows when it doubts the account is a person or limits what it does, and
# its login screen. A move that meets one stops, and the account rests: pushing through
# is what gets accounts locked (2026-11-20: two challenges after one outreach DM each).
_CHALLENGES = labels(
    "Confirm you're human",
    "Confirm it's you",
    "Help us confirm",
    "We suspect automated",
    *_ACTION_LIMIT_TEXTS,
    "Forgot password?",
    "Enter confirmation code",
    "Your email may not be secure",
)


def action_limit(shown: str) -> bool:
    """Whether what Instagram showed limits only the app's actions, not the whole account."""
    return bool(_ACTION_LIMITS.match(shown))


def challenge_on(nodes: list[Node]) -> str | None:
    """What a screen shows instead of going on, when it shows a challenge, an action limit
    or its login screen; a message in a DM thread saying the same never counts."""
    messages = [node for node in nodes if node.resource_id == "message_list"]
    for node in nodes:
        if node.labelled(_CHALLENGES) and not any(node.inside(box) for box in messages):
            return node.label[:120]
    return None


_CHALLENGE_ACTIVITY = "com.instagram.challenge.activity.ChallengeActivity"
# The challenge page's top-right Menu offers "Log out <account>" for the account it holds.
_CHALLENGE_MENU = re.compile(r"^Menu$")
_LOG_OUT_HELD = re.compile(r"^Log out (?P<account>[\w.]+)$")
_LOG_OUT = re.compile(r"^Log out$")


INBOX_URL = "instagram://direct-inbox"
# Instagram is moving accounts to a new inbox header with a large auto-sized title.
_INBOX_TITLE = re.compile(r"^(igds_action_bar_title|action_bar_large_title_auto_size)$")
_INBOX_ATTEMPTS = 2
_SWITCH_ATTEMPTS = 2
_PROFILE_TAB = re.compile(r"^Profile$")
_SAVE_LOGIN = labels("Save your login info")
_SAVE = re.compile(r"^Save$")
_NOT_NOW = re.compile(r"^Not now$")
_LOW_STORAGE = labels("Low device storage")
# Instagram drops an account from the app ("The account owner may have changed the
# password") and says so over whatever opens next, until OK.
_LOGGED_OUT = re.compile(r"^You've been logged out of (?P<account>[\w.]+?)\.(?:\s|$)")
_OK = re.compile(r"^OK$")
# Android's own dialog when the app freezes for a few seconds on a busy emulator.
_NOT_RESPONDING = re.compile(r"^.+ isn't responding$")
_INSTAGRAM_NOT_RESPONDING = re.compile(r"^Instagram isn't responding$")
_WAIT = labels("Wait")
_CLOSE_APP = labels("Close app")
_CLOSE = re.compile(r"^Close$")
# Shown once per account, the first time it reposts anything; Close keeps the repost.
_FIRST_REPOST_NOTE = re.compile(r"^You reposted ")
# Rows in the account switcher read "wat2do.school, 3 follows and 2 more".
_SWITCHER_ROW = re.compile(r"^wat2do\.[a-z0-9._]+(?:, .*)?$")
# Instagram sometimes loses an account's name in the switcher, and its row then reads
# only its activity, "1 chat and 22 more"; tapping it still switches to that account.
_NAMELESS_SWITCHER_ROW = re.compile(r"^\d+ [a-z]+(?: and \d+ more)?$")
_SWITCHER_SCROLLS = 3


def _sdk_tool(name: str, folder: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    sdk = Path(os.environ.get("ANDROID_HOME") or Path.home() / "Library/Android/sdk")
    return str(sdk / folder / name)


def adb_path() -> str:
    return _sdk_tool("adb", "platform-tools")


def emulator_command() -> list[str]:
    """Boot the configured virtual device headless on the port its serial names."""
    port = CONTROL.serial.removeprefix("emulator-")
    return [
        _sdk_tool("emulator", "emulator"),
        "-avd",
        CONTROL.avd_name,
        "-port",
        port,
        *CONTROL.emulator_arguments,
    ]


class EmulatorDevice:
    def __init__(
        self,
        *,
        run: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
        sleep: Callable[[float], None] = time.sleep,
        monotonic: Callable[[], float] = time.monotonic,
        rng: random.Random | None = None,
        reader: ScreenReader | None = None,
    ) -> None:
        self._run = run
        self._sleep = sleep
        self._monotonic = monotonic
        # When something was last copied, while Android may still preview it.
        self._copied_at: float | None = None
        self._rng = rng or random.SystemRandom()
        self._adb = adb_path()
        self._reader = reader or ScreenReader(
            self._adb,
            CONTROL.serial,
            self.adb,
            settle_milliseconds=CONTROL.screen_settle_milliseconds,
            settle_wait_seconds=CONTROL.screen_settle_wait_seconds,
            timeout_seconds=CONTROL.adb_timeout_seconds,
        )
        _readers.add(self._reader)

    def is_online(self) -> bool:
        try:
            return self.adb("get-state").strip() == "device"
        except EmulatorError:
            return False

    def answers(self) -> bool:
        """Whether Android runs a shell command. A hung Android still shows in adb as a
        device while every shell command times out, so only this tells it is alive."""
        try:
            self.adb("shell", "true")
        except EmulatorError:
            return False
        return True

    def has_network(self) -> bool:
        """Whether Android reaches Instagram's servers. Android can answer while its
        network is down: on 2026-11-27 the emulator ran for hours with no interface up,
        and a story posted then only stays on the phone, though the editor closes as if
        it went up."""
        try:
            self.adb("shell", "ping", "-c", "1", "-W", "5", _NETWORK_CHECK_HOST)
        except EmulatorError:
            return False
        return True

    def network_after_boot(self) -> bool:
        """Whether Android reaches Instagram within ``boot_network_wait_seconds`` of a boot,
        with mobile data and Wi-Fi turned on once halfway through."""
        started = self._monotonic()
        radios_on = False
        while not self.has_network():
            waited = self._monotonic() - started
            if waited >= CONTROL.boot_network_wait_seconds:
                return False
            if not radios_on and waited >= CONTROL.boot_network_wait_seconds / 2:
                self.radios_on()
                radios_on = True
            self._sleep(_NETWORK_POLL_SECONDS)
        return True

    def radios_on(self) -> None:
        """Turn mobile data and Wi-Fi back on: the emulator reaches the internet through its
        emulated carrier, so data left off keeps it offline across restarts. Each command
        does nothing when that radio is already on."""
        for radio in ("data", "wifi"):
            try:
                self.adb("shell", "svc", radio, "enable")
            except EmulatorError:
                pass

    def adb(self, *args: str, seconds: float = CONTROL.adb_timeout_seconds) -> str:
        try:
            completed = self._run(
                [self._adb, "-s", CONTROL.serial, *args],
                capture_output=True,
                text=True,
                timeout=seconds,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise EmulatorError(f"adb {args[0]} did not complete") from exc
        if completed.returncode != 0:
            # What adb said, so a failure names its cause (Tony, 2026-12-02: "adb push
            # failed" alone hid why the morning's sittings could not read the screen).
            said = " ".join(f"{completed.stderr or ''} {completed.stdout or ''}".split())
            raise EmulatorError(f"adb {args[0]} failed: {said[-300:]}")
        return completed.stdout

    def screen(self) -> list[Node]:
        give_up = None
        while True:
            try:
                root = self._read_screen()
                break
            except EmulatorError:
                # The reader can fail to start or stop answering on a busy emulator (the
                # next read starts it again), and an app that is frozen or still starting
                # leaves no active window to read.
                now = self._monotonic()
                if give_up is None:
                    give_up = now + _SCREEN_READ_SECONDS
                elif now >= give_up:
                    raise
                self._sleep(1)
        nodes = []
        for element in root.iter("node"):
            match = _BOUNDS.fullmatch(element.get("bounds", ""))
            if not match:
                continue
            x1, y1, x2, y2 = (int(value) for value in match.groups())
            if x2 > x1 and y2 > y1:
                nodes.append(
                    Node(
                        element.get("text", ""),
                        element.get("content-desc", ""),
                        (x1, y1, x2, y2),
                        element.get("resource-id", "").rpartition("/")[2],
                    )
                )
        return nodes

    def _read_screen(self) -> ElementTree.Element:
        try:
            # Empty when no window is active, which does not parse either.
            return ElementTree.fromstring(self._reader.read())
        except (ScreenReaderError, ElementTree.ParseError) as exc:
            raise EmulatorError("Emulator screen could not be read") from exc

    def marked(self, icon: Node) -> bool:
        """Whether the icon shows a check mark in its middle.

        Instagram draws a few states, such as a post we reposted, only as a check mark
        inside the icon and leaves its label unchanged, so the screen's pixels are read.
        """
        x1, y1, x2, y2 = icon.bounds
        x, y, half = (x1 + x2) // 2, (y1 + y2) // 2, max(1, (x2 - x1) // 6)
        with Image.open(io.BytesIO(self.screenshot())) as screenshot:
            middle = screenshot.convert("L").crop((x - half, y - half, x + half, y + half))
            shades = middle.histogram()
        return sum(shades[:128]) / sum(shades) > _MARKED_DARK_SHARE

    def screenshot(self) -> bytes:
        """The screen as PNG bytes."""
        try:
            completed = self._run(
                [self._adb, "-s", CONTROL.serial, "exec-out", "screencap", "-p"],
                capture_output=True,
                timeout=CONTROL.adb_timeout_seconds,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise EmulatorError("adb screencap did not complete") from exc
        if completed.returncode != 0:
            raise EmulatorError("adb screencap failed")
        return completed.stdout

    def find(self, pattern: re.Pattern[str], nodes: Iterable[Node] | None = None) -> Node | None:
        return next(
            (
                node
                for node in (self.screen() if nodes is None else nodes)
                if node.labelled(pattern)
            ),
            None,
        )

    def wait_for(self, pattern: re.Pattern[str], *, seconds: float | None = None) -> Node:
        node = self.watch(lambda nodes: self.find(pattern, nodes), seconds=seconds)
        if node is None:
            raise EmulatorError(f"Instagram never showed {pattern.pattern}")
        return node

    def watch(
        self,
        look: Callable[[list[Node]], _Seen],
        *,
        seconds: float | None = None,
        fresh: bool = False,
    ) -> _Seen:
        """Read the screen until ``look`` finds what it is after, for at most ``seconds``
        (``screen_wait_seconds`` when not given), and return its last answer.

        ``look`` answers with something falsy while the screen does not show it yet.
        A screen that cannot be read yet, such as while the app starts afresh or Android
        switches users, is waited out too. A dialog covering the app is answered
        (``_prompt``) unless it is what ``look`` is after, a few at most, so one that
        will not go away cannot hold the wait forever. Pressing Wait on one starts the
        wait's time again.

        With ``fresh`` each read starts a new screen reader, for screens on which the
        kept-running one goes on returning an earlier one.
        """
        limit = seconds or CONTROL.screen_wait_seconds
        deadline = self._monotonic() + limit
        answered = waits = 0
        while True:
            if fresh:
                self.release_screen()
            try:
                nodes = self.screen()
            except EmulatorError:
                if self._monotonic() >= deadline:
                    raise
                continue
            seen = look(nodes)
            if seen:
                return seen
            prompt = self._prompt(nodes, close_frozen=waits >= _WAITS_PER_WAIT)
            if prompt is not None and answered < _PROMPTS_PER_WAIT:
                self.tap(prompt)
                answered += 1
                if prompt.labelled(_WAIT):
                    waits += 1
                    deadline = self._monotonic() + limit
                continue
            if self._monotonic() >= deadline:
                return seen
            self._sleep(_POLL_SECONDS)

    def _prompt(self, nodes: list[Node], *, close_frozen: bool) -> Node | None:
        """The safe answer to a dialog covering the app, if one is showing.

        One-time announcements ("Introducing instants", the note after an account's
        first repost and the like), the low storage warning and Android's
        not-responding dialog cover the app until answered; declining, closing or
        waiting is always safe. An app that isn't responding is waited for: on a busy Mac
        Android says it of an Instagram that is still starting, and closing that one only
        makes it start over (2026-12-25). With ``close_frozen`` Instagram is closed and
        the next step reopens it; Android's own processes never are. Login info is saved
        when offered after an account switch, so a later logout can come
        back without a password. Instagram's note that it logged an account out is
        acknowledged, so the app's other accounts go on; that account needs a person.
        """
        if self.find(_SAVE_LOGIN, nodes) is not None:
            return self.find(_SAVE, nodes)
        prompt = self.find(_NOT_NOW, nodes)
        if prompt is None and (
            self.find(_LOW_STORAGE, nodes) is not None
            or self.find(_FIRST_REPOST_NOTE, nodes) is not None
        ):
            prompt = self.find(_CLOSE, nodes)
        logged_out = self.find(_LOGGED_OUT, nodes)
        if prompt is None and logged_out is not None:
            match = _LOGGED_OUT.match(logged_out.label)
            log.warning(
                "Instagram logged %s out of the emulator; it needs a person to log in again",
                match["account"] if match else "an account",
            )
            prompt = self.find(_OK, nodes)
        if (
            prompt is None
            and close_frozen
            and self.find(_INSTAGRAM_NOT_RESPONDING, nodes) is not None
        ):
            prompt = self.find(_CLOSE_APP, nodes)
        if prompt is None and self.find(_NOT_RESPONDING, nodes) is not None:
            prompt = self.find(_WAIT, nodes)
        return prompt

    def challenge(self) -> str | None:
        """What Instagram shows instead of going on, when it shows a challenge, an action
        limit or its login screen (``challenge_on``)."""
        return challenge_on(self.screen())

    def wait_until_gone(self, pattern: re.Pattern[str], *, seconds: float) -> None:
        deadline = self._monotonic() + seconds
        while self.find(pattern) is not None:
            if self._monotonic() >= deadline:
                raise EmulatorError(f"Instagram kept showing {pattern.pattern}")
            self._sleep(_POLL_SECONDS)

    def tap(self, node: Node, *, hold_ms: int = 0) -> None:
        """Tap a control read earlier, after a person's pause."""
        self.pause()
        self._press(node, hold_ms)

    def tap_when(
        self, pattern: re.Pattern[str], *, seconds: float | None = None, hold_ms: int = 0
    ) -> None:
        """Tap the control once it shows, after a person's pause.

        The pause comes before the screen is read, so the screen settles while a person
        would still be looking at it, and the control is tapped where it ended up.
        """
        self.pause()
        self._press(self.wait_for(pattern, seconds=seconds), hold_ms)

    def tap_found(
        self, look: Callable[[list[Node]], Node | None], *, seconds: float | None = None
    ) -> None:
        """Tap the control ``look`` finds, like ``tap_when``: the screen is read after a
        person's pause, so a list still settling is tapped where the control ended up."""
        self.pause()
        node = self.watch(look, seconds=seconds)
        if node is None:
            raise EmulatorError("The control to tap was no longer on screen")
        self._press(node, 0)

    def double_tap(self, node: Node) -> None:
        """Tap a control twice in quick succession at one point, after a person's pause:
        a direct message's quick reaction (a heart).

        Android takes two taps for a double tap only when the second comes down at least
        40 ms and at most 300 ms after the first lifts; two ``input tap`` commands back to
        back land about 10 ms apart, so every heart was two single taps (2026-11-26 to
        11-29: no heart ever showed, and a tap on a shared post opened it). A person's
        rest goes between them.
        """
        self.pause()
        x, y = self._point(node)
        gap = self._rng.uniform(*_DOUBLE_TAP_GAP_SECONDS)
        self.adb("shell", f"input tap {x} {y}; sleep {gap:.3f}; input tap {x} {y}")

    def _point(self, node: Node) -> tuple[int, int]:
        x1, y1, x2, y2 = node.bounds
        # Somewhere in the middle half of the control, never on its edge.
        x = round(self._rng.uniform(x1 + (x2 - x1) / 4, x2 - (x2 - x1) / 4))
        y = round(self._rng.uniform(y1 + (y2 - y1) / 4, y2 - (y2 - y1) / 4))
        return x, y

    def _press(self, node: Node, hold_ms: int) -> None:
        x, y = self._point(node)
        if hold_ms:
            self.adb("shell", "input", "swipe", str(x), str(y), str(x), str(y), str(hold_ms))
        else:
            self.adb("shell", "input", "tap", str(x), str(y))

    def pause(self) -> None:
        self._sleep(
            self._rng.uniform(CONTROL.step_delay_min_seconds, CONTROL.step_delay_max_seconds)
        )

    def copied(self) -> None:
        """Note that something was just copied, which Android previews over the bottom
        left of the screen for a while (``wait_out_clipboard_preview``)."""
        self._copied_at = self._monotonic()

    def wait_out_clipboard_preview(self) -> None:
        """Wait until Android's preview of the last copy has left the screen.

        Android 13 and later show what was copied, with Share and Nearby buttons, over
        the bottom left corner for a few seconds, in a window the screen reader does not
        see; a tap there in the meantime opens Android's share sheet.
        """
        if self._copied_at is None:
            return
        left = self._copied_at + CONTROL.clipboard_preview_seconds - self._monotonic()
        self._copied_at = None
        if left > 0:
            self._sleep(left)

    def paste(self) -> None:
        self.pause()
        self.adb("shell", "input", "keyevent", "KEYCODE_PASTE")

    def clear_field(self) -> None:
        self.adb("shell", "input", "keycombination", *_SELECT_ALL)
        self.adb("shell", "input", "keyevent", "KEYCODE_DEL")

    def move_to_end(self) -> None:
        """Put the cursor after the focused field's last character."""
        self.adb("shell", "input", "keycombination", *_END_OF_TEXT)

    def delete_backward(self, count: int) -> None:
        """Delete the ``count`` characters before the cursor."""
        if count:
            self.adb("shell", "input", "keyevent", *["KEYCODE_DEL"] * count)

    def back(self) -> None:
        self.pause()
        self.adb("shell", "input", "keyevent", "KEYCODE_BACK")

    def type_text(self, text: str) -> None:
        """Type into the focused field one character at a time, at a person's pace."""
        for character in text:
            self._sleep(
                self._rng.uniform(
                    CONTROL.keystroke_delay_min_seconds, CONTROL.keystroke_delay_max_seconds
                )
            )
            # adb's input text reads %s as a space and needs shell metacharacters escaped.
            escaped = "%s" if character == " " else re.sub(r"([^A-Za-z0-9])", r"\\\1", character)
            self.adb("shell", "input", "text", escaped)

    def type_unicode(self, user: int, chunks: Sequence[str], *, pause: tuple[float, float]) -> None:
        """Type ``chunks`` (any Unicode: emoji, accents, line breaks) into the Android
        user's focused field one after another, a random ``pause`` apart, through the
        unicode input method (``_UNICODE_IME``); the user's own keyboard is put back
        after, whatever happened."""
        self._install_unicode_ime(user)
        previous = self.adb(
            "shell", "settings", "--user", str(user), "get", "secure", "default_input_method"
        ).strip()
        self.adb("shell", "ime", "enable", "--user", str(user), _UNICODE_IME)
        self.adb("shell", "ime", "set", "--user", str(user), _UNICODE_IME)
        try:
            self._wait_for_unicode_ime(user)
            for number, chunk in enumerate(chunks):
                if number:
                    self._sleep(self._rng.uniform(*pause))
                self._send_unicode(user, chunk)
        finally:
            if previous and previous != "null" and previous != _UNICODE_IME:
                self.adb("shell", "ime", "set", "--user", str(user), previous)

    def _install_unicode_ime(self, user: int) -> None:
        """Install the unicode input method once, from the checked APK, and make it
        available to ``user``."""
        if _UNICODE_IME_PACKAGE in self.adb(
            "shell", "pm", "list", "packages", "--user", str(user), _UNICODE_IME_PACKAGE
        ):
            return
        try:
            # `pm path` fails for a package no user has.
            installed = bool(self.adb("shell", "pm", "path", _UNICODE_IME_PACKAGE).strip())
        except EmulatorError:
            installed = False
        if not installed:
            digest = hashlib.sha256(_UNICODE_IME_APK.read_bytes()).hexdigest()
            if digest != _UNICODE_IME_SHA256:
                raise EmulatorError("The unicode keyboard's APK is not the one checked in")
            self.adb("install", "-r", str(_UNICODE_IME_APK))
        self.adb("shell", "pm", "install-existing", "--user", str(user), _UNICODE_IME_PACKAGE)

    def _wait_for_unicode_ime(self, user: int) -> None:
        deadline = self._monotonic() + _UNICODE_IME_SECONDS
        while True:
            current = self.adb(
                "shell", "settings", "--user", str(user), "get", "secure", "default_input_method"
            ).strip()
            if current == _UNICODE_IME:
                return
            if self._monotonic() >= deadline:
                raise EmulatorError("The unicode keyboard did not become the input method")
            self._sleep(_POLL_SECONDS)

    def _send_unicode(self, user: int, text: str) -> None:
        """One broadcast the input method types; tried again while it is still binding to
        the field."""
        encoded = base64.b64encode(text.encode()).decode()
        deadline = self._monotonic() + _UNICODE_IME_SECONDS
        while True:
            answer = self.adb(
                "shell",
                "am",
                "broadcast",
                "--user",
                str(user),
                "-a",
                "ADB_KEYBOARD_INPUT_TEXT",
                "--es",
                "text",
                encoded,
            )
            if _BROADCAST_OK in answer:
                return
            if self._monotonic() >= deadline:
                raise EmulatorError("The unicode keyboard did not type into the field")
            self._sleep(_POLL_SECONDS)

    def scroll_down(self) -> None:
        """Swipe up through the middle of the screen with a slightly uneven hand."""
        self._swipe(start=(1600, 1800), end=(800, 1000))

    def scroll_up(self) -> None:
        """Drag down a little through the middle of the screen, back towards older content.

        A shorter drag than ``scroll_down``, so content just above the screen comes into
        view without what is on screen leaving it.
        """
        self._swipe(start=(850, 950), end=(1250, 1350))

    def fling_up(self) -> None:
        """Flick down through the screen, sending a list a long way back towards its top.

        For getting back to a list's top, never for reading what goes past: one flick
        moves a list as far as about ten ``scroll_up`` drags (2026-12-01: an inbox
        reopened scrolled down took up to 37 drags, about half a minute, to show its
        top again, and every sweep reopened it several times).
        """
        self._swipe(start=(700, 800), end=(1700, 1800), duration=_FLING_MILLISECONDS)

    def swipe_left(self, node: Node) -> None:
        """Drag across ``node`` from its right side to its left, to the next page of a pager.

        A pager such as Instagram's tagging screen reads ``input swipe`` as a tap (and
        drops a tag where it landed), so the drag is sent as a finger going down, moving
        in steps and lifting. The steps keep the shape of a drag that turns Instagram's
        tagging screen every time (a short first move, then even strides, lifting just
        past the last one); drags of other shapes were often ignored.
        """
        self.pause()
        x1, y1, x2, y2 = node.bounds
        width, height = x2 - x1, y2 - y1
        y = round(y1 + height * self._rng.uniform(0.47, 0.51))
        xs = [round(x1 + width * (share + self._rng.uniform(-0.01, 0.01))) for share in _DRAG_LEFT]
        down, *moves, up = xs
        script = "; ".join(
            [
                f"input motionevent DOWN {down} {y}",
                *(f"input motionevent MOVE {x} {y + step}" for step, x in enumerate(moves, 1)),
                f"input motionevent UP {up} {y + len(moves)}",
            ]
        )
        self.adb("shell", script)

    def drag_sideways(self, node: Node, *, towards_end: bool) -> None:
        """Drag a horizontal list, such as an edited carousel's strip of slides, a little
        over half its width: towards its end (the finger going right to left) or back
        towards its start."""
        self.pause()
        x1, y1, x2, y2 = node.bounds
        width = x2 - x1
        y = round(y1 + (y2 - y1) * self._rng.uniform(0.45, 0.55))
        right = round(x1 + width * self._rng.uniform(0.78, 0.84))
        left = round(x1 + width * self._rng.uniform(0.26, 0.32))
        start, end = (right, left) if towards_end else (left, right)
        self.adb(
            "shell",
            "input",
            "swipe",
            str(start),
            str(y),
            str(end),
            str(y + self._rng.randint(-12, 12)),
            str(round(self._rng.uniform(*_DRAG_MILLISECONDS))),
        )

    def drag(self, node: Node, to: tuple[int, int]) -> None:
        """Drag ``node`` by its middle until its middle is at ``to``.

        Sent as a finger going down, moving in even steps and lifting, like ``swipe_left``,
        with a short rest between moves: Instagram's story editor drops moves that come
        all at once, leaving a sticker part of the way. The editor moves a sticker only
        from the first move past Android's touch slop, and takes a finger still inside it
        when the next ``input`` command starts for a long press that moves nothing (every
        correction of a few dozen pixels stayed put on 2026-11-21). So the first move
        leads off ``_DRAG_LEAD`` pixels towards ``to``, and the finger lifts as far past
        ``to``: the sticker follows the finger from that first move on.
        """
        self.pause()
        x1, y1, x2, y2 = node.bounds
        x, y = (x1 + x2) // 2, (y1 + y2) // 2
        dx, dy = to[0] - x, to[1] - y
        length = math.hypot(dx, dy)
        if not length:
            return
        lead_x, lead_y = x + dx * _DRAG_LEAD / length, y + dy * _DRAG_LEAD / length
        moves = [
            (round(lead_x + dx * step / _DRAG_STEPS), round(lead_y + dy * step / _DRAG_STEPS))
            for step in range(_DRAG_STEPS + 1)
        ]
        script = f"; sleep {_DRAG_REST_SECONDS}; ".join(
            [
                f"input motionevent DOWN {x} {y}",
                *(f"input motionevent MOVE {mx} {my}" for mx, my in moves),
                f"input motionevent UP {moves[-1][0]} {moves[-1][1]}",
            ]
        )
        self.adb("shell", script)

    def nudge_up(self, node: Node, pixels: int) -> None:
        """Drag the list ``node`` sits in up by about ``pixels``, starting inside ``node``.

        Sent as a finger going down, moving up in even steps and holding still before it
        lifts, so the list stops where the finger does: a quick lift flings a feed on by
        hundreds of pixels. A list starts moving only past Android's touch slop, so the
        finger goes that much further.
        """
        self.pause()
        x, y = self._point(node)
        travel = pixels + _TOUCH_SLOP
        ys = [round(y - travel * step / _DRAG_STEPS) for step in range(1, _DRAG_STEPS + 1)]
        script = f"; sleep {_DRAG_REST_SECONDS}; ".join(
            [
                f"input motionevent DOWN {x} {y}",
                *(f"input motionevent MOVE {x} {my}" for my in ys),
            ]
        )
        self.adb(
            "shell",
            f"{script}; sleep {_HOLD_STILL_SECONDS}; input motionevent MOVE {x} {ys[-1]}; "
            f"sleep {_DRAG_REST_SECONDS}; input motionevent UP {x} {ys[-1]}",
        )

    def put_photo(self, user: int, photo: Path) -> str:
        """Make ``photo`` the newest picture in the Android user's gallery, and return the
        name it got there.

        Instagram's photo-sticker picker lists the gallery by when each picture was
        added, newest first, so the story editor's first photo is this one. Android
        keeps a picture's added time when its file is overwritten, so a copy over an
        older one would stay behind any photo added since (one school's French sticker
        stayed first for every English school on the same Android user). Each copy
        therefore gets a name of its own, ``<name>-<random hex><suffix>``, and the
        earlier copies of the photo are deleted from the folder and the gallery. The
        file is copied as root into the user's Pictures folder with that folder's owner,
        then Android's media scanner is told about every name that came or went.
        """
        staged = f"/data/local/tmp/{photo.name}"
        pictures = f"/data/media/{user}/Pictures"
        copy = re.compile(rf"{re.escape(photo.stem)}(?:-[0-9a-f]+)?{re.escape(photo.suffix)}")
        listing = self.adb("shell", "su", "0", "sh", "-c", shlex.quote(f"ls {pictures}"))
        earlier = [name for name in listing.split() if copy.fullmatch(name)]
        name = photo.name
        while name == photo.name or name in earlier:
            name = f"{photo.stem}-{self._rng.getrandbits(32):08x}{photo.suffix}"
        target = f"{pictures}/{name}"
        self.adb("push", str(photo), staged)
        removals = "".join(f"rm -f {pictures}/{old} && " for old in earlier)
        command = f"{removals}cp {staged} {target} && chown $(stat -c %u:%g {pictures}) {target}"
        self.adb("shell", "su", "0", "sh", "-c", shlex.quote(command))
        for scanned in [*earlier, name]:
            self.adb(
                "shell",
                "am",
                "broadcast",
                "--user",
                str(user),
                "-a",
                "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
                "-d",
                f"file:///storage/emulated/{user}/Pictures/{scanned}",
            )
        return name

    def remove_photos(self, user: int, prefix: str) -> None:
        """Delete every picture ``put_photo`` left in the Android user's gallery whose name
        starts with ``prefix``."""
        pictures = f"/data/media/{user}/Pictures"
        listing = self.adb("shell", "su", "0", "sh", "-c", shlex.quote(f"ls {pictures}"))
        old = [
            name for name in listing.split() if re.fullmatch(rf"{re.escape(prefix)}[\w.-]+", name)
        ]
        if not old:
            return
        removals = " && ".join(f"rm -f {pictures}/{name}" for name in old)
        self.adb("shell", "su", "0", "sh", "-c", shlex.quote(removals))
        for name in old:
            self._scan(user, name)

    def _scan(self, user: int, name: str) -> None:
        """Tell Android's media scanner that a picture came or went."""
        self.adb(
            "shell",
            "am",
            "broadcast",
            "--user",
            str(user),
            "-a",
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d",
            f"file:///storage/emulated/{user}/Pictures/{name}",
        )

    def _swipe(
        self,
        *,
        start: tuple[int, int],
        end: tuple[int, int],
        duration: tuple[int, int] = _DRAG_MILLISECONDS,
    ) -> None:
        self.pause()
        x = round(self._rng.uniform(400, 680))
        milliseconds = round(self._rng.uniform(*duration))
        self.adb(
            "shell",
            "input",
            "swipe",
            str(x),
            str(round(self._rng.uniform(*start))),
            str(x + self._rng.randint(-20, 20)),
            str(round(self._rng.uniform(*end))),
            str(milliseconds),
        )

    def free_data_megabytes(self) -> int:
        """Free space on the device's data partition, where the app keeps everything."""
        line = self.adb("shell", "df", "-k", "/data").strip().splitlines()[-1]
        return int(line.split()[3]) // 1024

    def reclaim_data(self) -> int:
        """Delete what Instagram keeps piling up; returns the free space.

        Instagram never trims its own image cache, downloaded camera effects or models,
        so on every Android user that holds accounts the app is stopped and those
        folders, listed in the controlbox, are deleted as root. Its login, databases and
        settings stay, so no account is logged out, and the app is left out of Android's
        stopped state (``_unstop``). No other app's data is cleared: clearing Google Play
        services dropped the Android user's device and push registration. The emulator is
        then restarted, since its host process leaks memory. It runs once a day, when
        ``reclaim_due`` says so, and leaves in ``_RECLAIMED_PATH`` what it freed.
        """
        before = self.free_data_megabytes()
        if not reclaim_due():
            return before
        package = CONTROL.instagram_package
        for user in sorted(set(CONTROL.android_users_by_account())):
            folder = f"/data/user/{user}/{package}"
            paths = " ".join(f"{folder}/{path}" for path in CONTROL.instagram_cache_paths)
            self.adb(
                "shell",
                "su",
                "0",
                "sh",
                "-c",
                shlex.quote(f"am force-stop --user {user} {package} && rm -rf {paths}"),
                seconds=_RECLAIM_SECONDS,
            )
            self._unstop(user)
        # The emulator exits as soon as it is told to, and whatever Android has not written
        # to its disk by then is undone at the next boot: on 2026-12-23 and 12-24 every
        # deleted file was back after the restart.
        self.adb("shell", "sync", seconds=_RECLAIM_SECONDS)
        deleted = self.free_data_megabytes()
        _RECLAIMED_PATH.parent.mkdir(parents=True, exist_ok=True)
        _RECLAIMED_PATH.touch()
        self.restart("the daily reclaim (Instagram's caches deleted, qemu's memory given back)")
        free = self.free_data_megabytes()
        _RECLAIMED_PATH.write_text(
            f"MB free: {before} before, {deleted} after deleting, {free} after the restart\n"
        )
        return free

    def release_screen(self) -> None:
        """Stop this process's screen reader, so another process on the emulator can
        read the screen (only one UI automation connection is allowed at a time)."""
        self._reader.stop()

    def restart(self, reason: str) -> None:
        """Stop the emulator and wait for the ``run`` LaunchAgent to boot a fresh one, for
        a job that holds the emulator's lock, until the new Android reaches Instagram
        (``restart_until_online``, which logs ``reason``).

        The emulator's host process grows by about 3 GB a day with ``-gpu host`` and
        only gives the memory back when it exits. Its accounts live on the device's
        disk, so they stay logged in.
        """
        if not restart_until_online(self, reason, self._stop_and_wait_for_boot):
            raise EmulatorError("The emulator did not come back after a restart")

    def _stop_and_wait_for_boot(self) -> bool:
        """Stop the emulator and wait, at most ``restart_timeout_seconds``, until the
        keep-alive has booted a fresh one whose first user runs unlocked; say whether it
        got there."""
        self._reader.stop()
        self.adb("emu", "kill")
        deadline = self._monotonic() + CONTROL.restart_timeout_seconds
        stopped = False
        while self._monotonic() < deadline:
            # The old emulator answers until it exits; only a new one's boot counts.
            if not stopped:
                stopped = not self.is_online()
            elif self.booted() and self.system_ready():
                self._sleep(CONTROL.screen_wait_seconds)
                self.wake()
                return True
            self._sleep(_RESTART_POLL_SECONDS)
        return False

    def booted(self) -> bool:
        try:
            return self.adb("shell", "getprop", "sys.boot_completed").strip() == "1"
        except EmulatorError:
            return False

    def system_ready(self) -> bool:
        """Whether Android has finished starting: its first user runs unlocked.

        ``sys.boot_completed`` turns on minutes earlier on a busy Mac, while the activity
        service is still starting (or starting again), and every user switch fails until
        then (2026-11-23, after the Mac restarted: the emulator restarted every few minutes).
        """
        try:
            return "RUNNING_UNLOCKED" in self.adb("shell", "am", "get-started-user-state", "0")
        except EmulatorError:
            return False

    def on_challenge(self, user: int) -> bool:
        """Whether the Android user's screen is Instagram's challenge (checkpoint) page.

        Instagram puts a checkpoint such as "Your email may not be secure" over the
        account the app is on, and brings it back each time the app starts, so no switch
        on that Android user can reach the inbox until a person clears it. A restart
        cannot either (2026-11-27: wat2do.uwindsor's checkpoint restarted the emulator
        three times in 80 minutes).
        """
        try:
            focus = self.adb("shell", "dumpsys window | grep -m1 mCurrentFocus")
        except EmulatorError:
            return False
        return f" u{user} " in focus and _CHALLENGE_ACTIVITY in focus

    def uptime_seconds(self) -> float:
        """How long Android has been up since the emulator last booted."""
        return float(self.adb("shell", "cat", "/proc/uptime").split()[0])

    def wake(self) -> None:
        self.adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        self.adb("shell", "wm", "dismiss-keyguard")

    def use_android_user(self, user: int) -> None:
        """Bring the Android user that holds the account to the foreground, waiting only
        until it is in front, unlocked and on screen, at most ``user_switch_wait_seconds``.

        For a dozen seconds after Android reports the switch, its own switching screen
        and then a blank one hold the display: nothing can be read, and a link opened
        then lands late. The user's own screen (its last app, or the home screen) comes
        back by itself; a switch whose screen is slower than the wait goes on anyway.
        """
        if self.adb("shell", "am", "get-current-user").strip() == str(user):
            return
        self.adb("shell", "am", "switch-user", str(user))
        deadline = self._monotonic() + CONTROL.user_switch_wait_seconds
        while not self._user_ready(user):
            if self._monotonic() >= deadline:
                raise EmulatorError("Emulator did not switch Android users")
            self._sleep(_POLL_SECONDS)
        self.wake()
        while not self._user_on_screen(user) and self._monotonic() < deadline:
            self._sleep(_POLL_SECONDS)

    def user_started(self, user: int) -> bool:
        """Whether the Android user is running (or booting), so its notifications arrive."""
        state = self.adb("shell", "am", "get-started-user-state", str(user))
        return "RUNNING" in state or "BOOTING" in state

    def start_user(self, user: int) -> None:
        """Start the Android user in the background, leaving the one in front where it is.

        Android stops the least recently used background user when another is switched
        to the front, and a stopped user gets no notifications; ``start-user`` brings it
        back past that cap, and the pushes Instagram held for it then arrive.
        """
        self.adb("shell", "am", "start-user", "-w", str(user))

    def _user_ready(self, user: int) -> bool:
        return self.adb("shell", "am", "get-current-user").strip() == str(
            user
        ) and "RUNNING_UNLOCKED" in self.adb("shell", "am", "get-started-user-state", str(user))

    def _user_on_screen(self, user: int) -> bool:
        """Whether one of the user's own windows has the focus and can be read."""
        try:
            focus = self.adb("shell", "dumpsys window | grep -m1 mCurrentFocus")
            if f" u{user} " not in focus:
                return False
            self._read_screen()
        except EmulatorError:
            return False
        return True

    def use_account(self, user: int, account_username: str) -> None:
        """Switch the app to the account, confirmed by the DM inbox's title.

        The inbox is read rather than the home feed: an autoplaying video there keeps
        the screen from ever going idle, and the screen reader gives up on it. An
        attempt that fails starts the app afresh for the next one, since a sheet or
        dialog left open by an earlier step can keep the inbox from ever showing.
        """
        for attempt in range(_SWITCH_ATTEMPTS):
            try:
                if self.open_inbox(user) == account_username:
                    return
                self.tap_when(_PROFILE_TAB, hold_ms=1200)
                # A tap while the account sheet is still sliding up can miss, leaving the
                # sheet open; the next attempt notices and switches again.
                self.tap(self._account_in_switcher(account_username, attempt))
            except AccountChallenged:
                # The app starts on a checkpointed account every time: log it out so the
                # Android user's other accounts can be reached again.
                held = self.log_out_challenged(user)
                if held is None or held == account_username:
                    raise
                continue
            except EmulatorError:
                self.reset_app(user)
                continue
            # The switch lands on the home feed; let it settle before leaving for the
            # inbox, which opens again if its link still lands too early.
            self._sleep(CONTROL.account_switch_settle_seconds)
        if self.open_inbox(user) != account_username:
            raise AccountNotSwitched("Instagram did not switch to the account")

    def reset_app(self, user: int) -> None:
        """Close Instagram on the Android user, so the next link starts it afresh.

        A step that fails can leave a sheet or dialog open over the app, and every link
        opened after it lands underneath, out of the screen reader's sight. The app
        reopens on the account it was on, and is left out of Android's stopped state
        (``_unstop``).
        """
        self.adb("shell", "am", "force-stop", "--user", str(user), CONTROL.instagram_package)
        self._unstop(user)

    def _unstop(self, user: int) -> None:
        """Take Instagram out of the stopped state ``am force-stop`` leaves it in.

        A force stop also marks the app stopped, as if it had never been opened, and
        Android then delivers it nothing in the background (its broadcasts, alarms,
        scheduled jobs and push messages) until it is launched again. ``pm unstop`` leaves
        it closed the way a person closing it would, so the force stop only closes it.
        """
        self.adb("shell", "pm", "unstop", "--user", str(user), CONTROL.instagram_package)

    def open_inbox(self, user: int) -> str:
        """Open the DM inbox and return the username it belongs to."""
        for _ in range(_INBOX_ATTEMPTS):
            self.open_instagram(user, INBOX_URL)
            try:
                return self.wait_for(_INBOX_TITLE).text.strip()
            except EmulatorError:
                # Checked before Back, which shows the inbox for a moment before the
                # checkpoint comes back over it.
                if self.on_challenge(user):
                    raise AccountChallenged("Instagram shows a challenge instead of the inbox")
                # The link can land before the app is ready right after a switch, or an
                # account sheet left open can cover the inbox; Back closes either.
                self.back()
        raise EmulatorError("Instagram's DM inbox could not be opened")

    def log_out_challenged(self, user: int) -> str | None:
        """Log out the account Instagram holds behind a checkpoint on the Android user,
        from the challenge page's Menu, and return its username; None when the page offers
        no way out ("Your email may not be secure" has no Menu) or the log out failed.

        A checkpoint comes back on every app start, so it cuts off every account on its
        Android user, and only a person can clear it; logging it out (what a person did
        on 2026-11-11, 11-20 and 11-26) lets the others work again. Its account-guard
        breaker opens first, so no login brings it back before a person has cleared the
        checkpoint (``logins``; 2026-11-27: a password login re-added wat2do.sfu, its
        checkpoint came straight back, and user 11's nine other accounts were cut off).
        """
        try:
            if not self.on_challenge(user):
                return None
            menu = self.find(_CHALLENGE_MENU)
            if menu is None:
                return None
            shown = self.challenge() or "a checkpoint"
            self.tap(menu)
            item = self.wait_for(_LOG_OUT_HELD)
            match = _LOG_OUT_HELD.match(item.label)
            if match is None:
                return None
            account = match["account"]
            logins.hold_for_person(account, f"Instagram checkpoint on the emulator: {shown}")
            self.tap(item)
            self.tap_when(_LOG_OUT)
            deadline = self._monotonic() + CONTROL.screen_wait_seconds
            while self.on_challenge(user):
                if self._monotonic() >= deadline:
                    raise EmulatorError("Instagram kept showing its challenge after the log out")
                self._sleep(_POLL_SECONDS)
        except EmulatorError:
            log.exception("Could not log the checkpointed account out of Android user %s", user)
            return None
        log.warning(
            "Logged %s out of Android user %s: Instagram holds it behind a checkpoint",
            account,
            user,
        )
        return account

    def _account_in_switcher(self, account_username: str, attempt: int = 0) -> Node:
        """The account's row in the switcher, scrolled into view: a full Android user's
        tenth account starts below the bottom of the screen.

        When no row carries the account's name, a row whose name Instagram lost is
        tapped instead (the ``attempt``-th one, when there are several), and the inbox
        title then tells whether it was this account. Tapping it also brings the name
        back. From 2026-11-14 McGill, SFU and UTSG showed only such rows, every switch to
        them failed, and the restarts those failures caused came every 15 minutes.
        """
        account = re.compile(rf"^{re.escape(account_username)}$")
        self.wait_for(_SWITCHER_ROW)
        for _ in range(_SWITCHER_SCROLLS):
            node = self.find(account)
            if node is not None:
                return node
            self.scroll_down()
        nodes = self.screen()
        node = self.find(account, nodes)
        if node is not None:
            return node
        nameless = [node for node in nodes if _NAMELESS_SWITCHER_ROW.match(node.description)]
        if nameless:
            return nameless[attempt % len(nameless)]
        return self.wait_for(account)

    def open_instagram(self, user: int, url: str | None = None) -> None:
        if url is None:
            target = ["-n", f"{CONTROL.instagram_package}/{_LAUNCHER_ACTIVITY}"]
        else:
            # adb hands the command to the device's shell, where "?" and "&" are special.
            target = [
                "-a",
                "android.intent.action.VIEW",
                "-d",
                shlex.quote(url),
                CONTROL.instagram_package,
            ]
        self.adb("shell", "am", "start", "--user", str(user), *target)


def restart_until_online(
    device: EmulatorDevice, reason: str, stop_and_boot: Callable[[], bool]
) -> bool:
    """Restart the emulator with ``stop_and_boot`` (which says whether the new Android got
    ready), logging why, for a caller that holds the emulator's lock and keeps it until the
    new Android reaches Instagram, so the job that takes the lock next finds the network
    up; whether the last boot got ready.

    The keep-alive's restarts and the worker's own (the daily reclaim, failed switches)
    all come through here. A boot can come back with no network at all: on 2026-12-09
    both restarts for qemu's memory leak came back with no eth0 or wlan0 ("Network is
    unreachable"), and every Instagram step failed for about 15 minutes until the offline
    restart, which came back fine. So a boot whose network is not up
    ``boot_network_wait_seconds`` after it is ready is restarted again, at most
    ``boot_network_restarts`` times; after that the lock is let go and the keep-alive's
    offline restart takes over as for any other outage. A boot that never gets ready
    skips the wait.
    """
    for _ in range(CONTROL.boot_network_restarts + 1):
        log_restart(reason)
        if not stop_and_boot():
            return False
        if device.network_after_boot():
            return True
        reason = (
            "Android came back with no network after a restart "
            f"(none {CONTROL.boot_network_wait_seconds} s after it booted)"
        )
    return True


def log_restart(reason: str) -> None:
    """Append why the emulator is being restarted to ``RESTART_LOG``."""
    line = f"{datetime.now().astimezone().isoformat(timespec='seconds')} restart after: {reason}"
    try:
        RESTART_LOG.parent.mkdir(parents=True, exist_ok=True)
        with RESTART_LOG.open("a") as handle:
            handle.write(line.replace("\n", " ")[:2000] + "\n")
    except OSError:
        log.exception("Could not write the emulator restart log")


def reclaim_due(now: datetime | None = None) -> bool:
    """Whether the daily reclaim and restart has not run since the last ``reclaim_hour``.

    A fixed hour keeps the restart before the morning's carousels publish, instead of
    drifting into the hours their songs are added.
    """
    moment = (now or datetime.now()).astimezone()
    since = moment.replace(hour=CONTROL.reclaim_hour, minute=0, second=0, microsecond=0)
    if moment < since:
        since -= timedelta(days=1)
    try:
        reclaimed = datetime.fromtimestamp(_RECLAIMED_PATH.stat().st_mtime).astimezone()
    except FileNotFoundError:
        return True
    return reclaimed < since


@contextmanager
def exclusive() -> Iterator[None]:
    """Hold the emulator for one job; another job waits until this one is done.

    A job may nest it, such as a move inside the step that made it; only the outermost
    hold takes the lock, and its end stops the screen readers. A Claude sitting's moves
    run as child processes of the worker, which holds the lock for the whole sitting and
    says so in ``EMULATOR_HELD``; they hold it as if nested.
    """
    if getattr(_held, "depth", 0) or os.environ.get(EMULATOR_HELD) == "1":
        _held.depth = getattr(_held, "depth", 0)
        _held.depth += 1
        try:
            yield
        finally:
            _held.depth -= 1
            if not _held.depth:
                for reader in list(_readers):
                    reader.stop()
        return
    _LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    with _LOCK_PATH.open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        _held.depth = 1
        try:
            yield
        finally:
            _held.depth = 0
            for reader in list(_readers):
                reader.stop()
            fcntl.flock(handle, fcntl.LOCK_UN)
