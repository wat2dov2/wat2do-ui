import fcntl
import io
import itertools
import os
import random
import re
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from services.instagram_emulator import device as module
from services.instagram_emulator.screen_reader import ScreenReaderError

SCREEN = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="" content-desc="Send post. Button. Double tap to choose who to send this post to." bounds="[398,1544][461,1665]" />
<node text="Your story" content-desc="" bounds="[121,2098][379,2161]" />
<node text="" content-desc="Flat" bounds="[5,5][5,9]" />
</hierarchy>"""


class _Reader:
    """Hands out queued screens; a queued error is raised, as a failing reader would."""

    def __init__(self, screens):
        self.screens = list(screens)
        self.stops = 0

    def read(self):
        screen = self.screens.pop(0)
        if isinstance(screen, Exception):
            raise screen
        return screen

    def stop(self):
        self.stops += 1


def _device(outputs, commands, screens=()):
    def run(command, **_kwargs):
        commands.append(command)
        returncode, stdout = outputs.pop(0)
        return subprocess.CompletedProcess(command, returncode, stdout=stdout, stderr="")

    return module.EmulatorDevice(
        run=run, sleep=lambda _seconds: None, rng=random.Random(4), reader=_Reader(screens)
    )


def test_screen_reads_labelled_controls_and_skips_empty_bounds() -> None:
    nodes = _device([], [], [SCREEN]).screen()
    assert [node.text or node.description for node in nodes] == [
        "Send post. Button. Double tap to choose who to send this post to.",
        "Your story",
    ]


def test_screen_retries_while_the_reader_starts_again() -> None:
    device = _device([], [], [ScreenReaderError(), ScreenReaderError(), SCREEN])
    assert len(device.screen()) == 2
    assert device._reader.screens == []


def test_screen_retries_while_no_window_is_active() -> None:
    device = _device([], [], ["", SCREEN])
    assert len(device.screen()) == 2
    assert device._reader.screens == []


def test_a_screen_that_cannot_be_read_for_a_minute_raises(monkeypatch) -> None:
    device = _device([], [], [ScreenReaderError()] * 200)
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.EmulatorError):
        device.screen()
    assert 200 - len(device._reader.screens) == module._SCREEN_READ_SECONDS + 1


def test_a_frozen_app_is_read_once_android_offers_to_wait_for_it(monkeypatch) -> None:
    device = _device([], [], [""] * 40 + [SCREEN])
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    assert len(device.screen()) == 2


def test_the_network_works_while_android_pings_instagram() -> None:
    commands = []
    assert _device([(0, "1 packets transmitted, 1 received")], commands).has_network()
    assert commands[0][-7:] == ["shell", "ping", "-c", "1", "-W", "5", "i.instagram.com"]
    # "connect: Network is unreachable" exits non-zero.
    assert not _device([(2, "")], []).has_network()


def test_labels_match_a_control_name_but_not_a_longer_word() -> None:
    share = module.labels("Send post", "Share")
    assert module.Node("", "Send post. Button.", (0, 0, 1, 1)).labelled(share)
    assert module.Node("Share", "", (0, 0, 1, 1)).labelled(share)
    assert not module.Node("", "uwbiochem shared a note", (0, 0, 1, 1)).labelled(share)
    assert not module.Node("Shared", "", (0, 0, 1, 1)).labelled(share)


def test_taps_land_inside_the_middle_of_the_control() -> None:
    commands = []
    device = _device([(0, "")] * 20, commands)
    node = module.Node("Your story", "", (100, 200, 300, 400))
    for _ in range(20):
        device.tap(node)
    for command in commands:
        x, y = int(command[-2]), int(command[-1])
        assert 150 <= x <= 250 and 250 <= y <= 350


def test_a_double_tap_rests_inside_androids_double_tap_window() -> None:
    # Two taps back to back come about 10 ms apart, under Android's 40 ms minimum, and
    # count as two single taps (2026-11-26 to 11-29: no heart ever showed).
    commands = []
    device = _device([(0, "")] * 20, commands)
    node = module.Node("thank you", "", (100, 200, 300, 400))
    for _ in range(20):
        device.double_tap(node)
    for command in commands:
        first, rest, second = command[-1].split("; ")
        assert first == second and first.startswith("input tap ")
        assert 0.08 <= float(rest.removeprefix("sleep ")) <= 0.16


def test_a_nudge_holds_still_before_lifting_so_the_list_does_not_fling() -> None:
    commands = []
    device = _device([(0, "")], commands)
    device.nudge_up(module.Node("", "", (0, 757, 1080, 2107), "carousel_video_media_group"), 400)
    steps = commands[0][-1].split("; ")
    down, *rest = [step for step in steps if step.startswith("input")]
    x, y = (int(value) for value in down.split()[-2:])
    lift = rest[-1].split()
    assert down.startswith("input motionevent DOWN") and lift[2] == "UP"
    # The finger goes the touch slop further than the list is to move, all of it upwards.
    assert int(lift[-2]) == x and y - int(lift[-1]) == 400 + module._TOUCH_SLOP
    # The last move repeats where the finger already is, after a rest, before it lifts.
    assert rest[-2] == f"input motionevent MOVE {lift[-2]} {lift[-1]}" == rest[-3]
    assert f"sleep {module._HOLD_STILL_SECONDS}" in steps


SWITCHING = "  mCurrentFocus=Window{7f8d89e u0 android}\n"
BLANK = "  mCurrentFocus=null\n"
LAUNCHER = "  mCurrentFocus=Window{3401685 u10 com.google.android.apps.nexuslauncher/x}\n"


def test_a_user_switch_waits_until_the_users_own_screen_is_up() -> None:
    commands = []
    outputs = [
        (0, "0\n"),  # current user before the switch
        (0, ""),  # switch-user
        (0, "0\n"),  # still switching
        (0, "10\n"),
        (0, "RUNNING_LOCKED\n"),
        (0, "10\n"),
        (0, "RUNNING_UNLOCKED\n"),
        (0, ""),  # wake
        (0, ""),
        (0, SWITCHING),  # Android's switching screen
        (0, BLANK),
        (0, LAUNCHER),  # the user's home screen, still being drawn
        (0, LAUNCHER),
    ]
    device = _device(outputs, commands, ["", SCREEN])
    device.use_android_user(10)
    assert outputs == []
    assert commands[1][-3:] == ["am", "switch-user", "10"]
    assert device._reader.screens == []


def test_a_stopped_user_is_started_in_the_background() -> None:
    commands = []
    outputs = [
        (0, "RUNNING_UNLOCKED\n"),
        (0, "BOOTING\n"),
        (0, "User is not started: 12\n"),
        (0, "Success: user started\n"),
    ]
    device = _device(outputs, commands)
    assert device.user_started(10)
    assert device.user_started(11)
    assert not device.user_started(12)
    device.start_user(12)
    assert commands[2][-3:] == ["am", "get-started-user-state", "12"]
    # Started without switching to it: the user in front stays there.
    assert commands[3][-4:] == ["am", "start-user", "-w", "12"]
    assert not any("switch-user" in command for command in commands)


def test_a_user_whose_screen_is_slow_to_come_up_is_used_anyway(monkeypatch) -> None:
    ready = [(0, "0\n"), (0, ""), (0, "10\n"), (0, "RUNNING_UNLOCKED\n"), (0, ""), (0, "")]
    device = _device(ready + [(0, BLANK)] * 20, [])
    clock = iter(range(0, 1_000, 5))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    device.use_android_user(10)


def test_a_user_that_never_comes_to_the_front_fails(monkeypatch) -> None:
    device = _device([(0, "0\n"), (0, "")] + [(0, "0\n")] * 20, [])
    clock = iter(range(0, 1_000, 10))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.EmulatorError, match="switch Android users"):
        device.use_android_user(10)


def test_the_current_android_user_is_not_switched_again() -> None:
    commands = []
    _device([(0, "10\n")], commands).use_android_user(10)
    assert len(commands) == 1


def test_a_photo_goes_into_the_gallery_under_a_new_name_replacing_its_earlier_copies(
    tmp_path,
) -> None:
    """Android keeps an overwritten picture's added time, so a sticker copied over its
    old file stayed behind the other language's sticker in Instagram's picker; each
    copy is a new picture, and the earlier copies of that sticker leave the gallery."""
    photo = tmp_path / "featured_sticker_en.png"
    photo.write_bytes(b"png")
    listing = "featured_sticker_en.png\nfeatured_sticker_en-0a1b2c3d.png\nfeatured_sticker_fr.png\n"
    commands = []
    device = _device([(0, listing)] + [(0, "")] * 5, commands)

    device.put_photo(10, photo)

    shell = commands[2][-1]
    new_name = re.search(r"featured_sticker_en-[0-9a-f]{8}\.png", shell.split("cp ")[1]).group()
    assert new_name not in listing
    assert "rm -f /data/media/10/Pictures/featured_sticker_en.png" in shell
    assert "rm -f /data/media/10/Pictures/featured_sticker_en-0a1b2c3d.png" in shell
    assert "featured_sticker_fr" not in shell
    scanned = [command[-1] for command in commands[3:]]
    assert scanned == [
        "file:///storage/emulated/10/Pictures/featured_sticker_en.png",
        "file:///storage/emulated/10/Pictures/featured_sticker_en-0a1b2c3d.png",
        f"file:///storage/emulated/10/Pictures/{new_name}",
    ]


def test_unlabelled_controls_are_found_by_their_resource_id() -> None:
    screen = SCREEN.replace(
        "</hierarchy>",
        '<node text="" content-desc="" resource-id="com.instagram.android:id/action_bar_button_action" bounds="[912,128][1059,275]" />\n</hierarchy>',
    )
    nodes = _device([], [], [screen]).screen()
    check = module.Node("", "", (912, 128, 1059, 275), "action_bar_button_action")
    assert check in nodes
    assert check.labelled(re.compile(r"^action_bar_button_action$"))


def test_typing_sends_one_escaped_character_at_a_time() -> None:
    commands = []
    _device([(0, "")] * 6, commands).type_text("a b'&")
    assert [command[-1] for command in commands] == ["a", "%s", "b", "\\'", "\\&"]


def test_typing_waits_a_random_human_pause_before_every_character() -> None:
    # Tony (2026-10-20, 2026-11-28): every keystroke on Instagram is spaced 200-500 ms
    # apart at random, so typing never looks like a bot.
    control = module.CONTROL
    assert control.keystroke_delay_min_seconds >= 0.2
    assert control.keystroke_delay_max_seconds >= 0.5
    pauses: list[float] = []
    commands: list[list[str]] = []

    def run(command, **_kwargs):
        commands.append(command)
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    device = module.EmulatorDevice(
        run=run, sleep=pauses.append, rng=random.Random(4), reader=_Reader([])
    )
    device.type_text("hey there")
    assert len(commands) == len(pauses) == len("hey there")
    assert all(
        control.keystroke_delay_min_seconds <= pause <= control.keystroke_delay_max_seconds
        for pause in pauses
    )
    assert len(set(pauses)) > 1


def test_nothing_types_a_whole_string_at_once() -> None:
    # set_text puts a whole string in a field at once; only paced typing may enter text.
    backend = Path(module.__file__).resolve().parents[2]
    callers = [
        str(path.relative_to(backend))
        for folder in ("services", "jobs")
        for path in (backend / folder).rglob("*.py")
        if ".set_text(" in path.read_text(encoding="utf-8")
        or re.search(
            r"[\"']input[\"'],\s*[\"']text[\"'],\s*+(?!escaped)", path.read_text(encoding="utf-8")
        )
    ]
    assert callers == []


def test_scrolling_drags_the_way_the_content_should_move() -> None:
    commands = []
    device = _device([(0, ""), (0, "")], commands)
    device.scroll_down()
    device.scroll_up()
    down, up = ([int(value) for value in command[-5:-1]] for command in commands)
    # Older content is above: scrolling down drags up, scrolling up drags a little down.
    assert down[3] < down[1] and up[3] > up[1]
    assert up[3] - up[1] < down[1] - down[3]


def test_a_fling_up_is_a_quick_long_flick_towards_the_top() -> None:
    commands = []
    device = _device([(0, ""), (0, "")], commands)
    device.scroll_up()
    device.fling_up()
    drag, fling = ([int(value) for value in command[-5:]] for command in commands)
    # Both move the content down, towards the list's top; the fling further and faster.
    assert fling[3] > fling[1] and fling[3] - fling[1] > drag[3] - drag[1]
    assert fling[4] < drag[4]


def test_the_end_of_a_hold_stops_the_screen_reader(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(module, "_LOCK_PATH", tmp_path / "emulator.lock")
    device = _device([], [], [SCREEN])
    with module.exclusive():
        with module.exclusive():
            device.screen()
        # A nested hold ending leaves the reader running for the rest of the job.
        assert device._reader.stops == 0
    assert device._reader.stops == 1


def test_holding_the_emulator_is_reentrant_but_exclusive(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(module, "_LOCK_PATH", tmp_path / "emulator.lock")
    with module.exclusive():
        with module.exclusive():
            pass
        other = (tmp_path / "emulator.lock").open("a")
        with pytest.raises(BlockingIOError):
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
        other.close()
    with (tmp_path / "emulator.lock").open("a") as other:
        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)


PROMPT = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="Introducing instants" content-desc="" bounds="[126,1720][780,1790]" />
<node text="Not now" content-desc="" bounds="[466,2080][612,2140]" />
</hierarchy>"""


def test_waiting_declines_an_announcement_covering_the_app() -> None:
    commands = []
    tap = (0, "")
    node = _device([tap], commands, [PROMPT, SCREEN]).wait_for(re.compile("^Your story$"))
    assert node.text == "Your story"
    assert commands[0][-3:-2] == ["tap"]


LOGGED_OUT = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="Error" content-desc="" bounds="[300,800][780,870]" />
<node text="You've been logged out of wat2do.queensu. The account owner may have changed the password." content-desc="" bounds="[180,880][900,1100]" />
<node text="OK" content-desc="" bounds="[180,1150][900,1270]" />
</hierarchy>"""


def test_instagrams_note_that_it_logged_an_account_out_is_acknowledged(caplog) -> None:
    # It covers the app until OK, which kept every account on the Android user unreachable.
    commands = []
    node = _device([(0, "")], commands, [LOGGED_OUT, SCREEN]).wait_for(re.compile("^Your story$"))
    assert node.text == "Your story"
    assert commands[0][-3:-2] == ["tap"]
    assert "wat2do.queensu" in caplog.text


def test_an_account_below_the_switcher_fold_is_scrolled_into_view(monkeypatch) -> None:
    device = _device([], [])
    row = module.Node("", "wat2do.ubc, 2 follows", (42, 1130, 1038, 1303))
    name = module.Node("wat2do.dalhousie", "", (221, 1900, 534, 1955))
    screens = [[row], [row], [row, name]]
    scrolls = []
    monkeypatch.setattr(device, "screen", lambda: screens[min(len(scrolls), 2)])
    monkeypatch.setattr(device, "scroll_down", lambda: scrolls.append(1))
    assert device._account_in_switcher("wat2do.dalhousie") == name
    assert len(scrolls) == 2


def test_an_account_whose_name_instagram_lost_is_reached_by_its_nameless_row(monkeypatch) -> None:
    device = _device([], [])
    named = module.Node("", "wat2do.ocadu, 1 comment and 19 more", (42, 1543, 1038, 1716))
    nameless = module.Node("", "2 chats and 22 more", (42, 1889, 1038, 2062))
    scrolls = []
    monkeypatch.setattr(device, "screen", lambda: [named, nameless])
    monkeypatch.setattr(device, "scroll_down", lambda: scrolls.append(1))
    assert device._account_in_switcher("wat2do.mcgill") == nameless
    # A second nameless row is tried on the next attempt.
    other = module.Node("", "1 chat and 22 more", (42, 2062, 1038, 2235))
    monkeypatch.setattr(device, "screen", lambda: [named, nameless, other])
    assert device._account_in_switcher("wat2do.mcgill", 1) == other


def test_a_switch_through_a_nameless_row_that_lands_elsewhere_fails_as_not_switched(
    monkeypatch,
) -> None:
    device = _device([], [])
    profile = module.Node("", "Profile", (933, 2172, 1012, 2251), "profile_tab")
    row = module.Node("", "wat2do.sfu, 2 follows", (42, 1130, 1038, 1303))
    nameless = module.Node("", "1 chat and 22 more", (42, 1889, 1038, 2062))
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "screen", lambda: _inbox("wat2do.sfu") + [profile, row, nameless])
    monkeypatch.setattr(device, "scroll_down", lambda: None)
    monkeypatch.setattr(device, "_press", lambda node, hold_ms: None)
    with pytest.raises(module.AccountNotSwitched):
        device.use_account(11, "wat2do.ubc")


LOW_STORAGE = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="Low device storage" content-desc="" bounds="[370,1000][710,1060]" />
<node text="Close" content-desc="" bounds="[490,1440][590,1500]" />
</hierarchy>"""


def test_waiting_closes_the_low_storage_warning() -> None:
    commands = []
    tap = (0, "")
    node = _device([tap], commands, [LOW_STORAGE, SCREEN]).wait_for(re.compile("^Your story$"))
    assert node.text == "Your story"
    assert commands[0][-3:-2] == ["tap"]


NOT_RESPONDING = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="Instagram isn't responding" content-desc="" bounds="[90,1300][990,1380]" />
<node text="Close app" content-desc="" bounds="[90,1420][990,1520]" />
<node text="Wait" content-desc="" bounds="[90,1560][990,1660]" />
</hierarchy>"""


def test_an_instagram_that_is_slow_to_start_is_waited_for() -> None:
    commands = []
    node = _device([(0, "")], commands, [NOT_RESPONDING, SCREEN]).wait_for(
        re.compile("^Your story$")
    )
    assert node.text == "Your story"
    x, y = int(commands[0][-2]), int(commands[0][-1])
    assert 90 <= x <= 990 and 1560 <= y <= 1660


def test_an_instagram_that_stays_frozen_is_closed() -> None:
    commands = []
    screens = [NOT_RESPONDING] * (module._WAITS_PER_WAIT + 1) + [SCREEN]
    taps = [(0, "")] * (module._WAITS_PER_WAIT + 1)
    _device(taps, commands, screens).wait_for(re.compile("^Your story$"))
    heights = [int(command[-1]) for command in commands]
    assert all(1560 <= height <= 1660 for height in heights[:-1])
    assert 1420 <= heights[-1] <= 1520


def test_pressing_wait_starts_the_waits_time_again() -> None:
    clock = iter([0, 14, 16])
    device = _device([(0, "")], [], [NOT_RESPONDING, "<hierarchy />", SCREEN])
    device._monotonic = lambda: next(clock)
    # Without the new start the wait would end at the second screen, seen at 16 seconds.
    assert device.wait_for(re.compile("^Your story$"), seconds=15).text == "Your story"


def test_a_fresh_watch_starts_a_new_screen_reader_for_each_read() -> None:
    device = _device([], [], ["<hierarchy />", SCREEN])
    assert device.watch(lambda nodes: len(nodes) == 2, fresh=True)
    assert device._reader.stops == 2


def test_waiting_waits_for_a_frozen_android_process() -> None:
    commands = []
    tap = (0, "")
    dialog = NOT_RESPONDING.replace("Instagram isn't", "System UI isn't")
    _device([tap], commands, [dialog, SCREEN]).wait_for(re.compile("^Your story$"))
    assert 1560 <= int(commands[0][-1]) <= 1660


def test_free_space_is_read_from_the_data_partition() -> None:
    df = "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-44 10167132 9541120 626012 94% /data\n"
    commands = []
    assert _device([(0, df)], commands).free_data_megabytes() == 611
    assert commands[0][-3:] == ["df", "-k", "/data"]


def _df(free_kilobytes):
    return f"Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-44 10167132 0 {free_kilobytes} 0% /data\n"


@pytest.fixture(autouse=True)
def reclaimed_path(monkeypatch, tmp_path):
    path = tmp_path / "reclaimed"
    monkeypatch.setattr(module, "_RECLAIMED_PATH", path)
    return path


@pytest.fixture(autouse=True)
def restart_log(monkeypatch, tmp_path):
    path = tmp_path / "restarts.log"
    monkeypatch.setattr(module, "RESTART_LOG", path)
    return path


def test_reclaiming_waits_for_the_next_reclaim_hour(reclaimed_path) -> None:
    reclaimed_path.touch()
    commands = []
    assert _device([(0, _df(200_000))], commands).reclaim_data() == 195
    assert len(commands) == 1


def test_the_reclaim_is_due_once_a_day_from_its_hour(reclaimed_path) -> None:
    hour = module.CONTROL.reclaim_hour
    today = datetime.now().astimezone().replace(hour=hour, minute=0, second=0, microsecond=0)
    assert module.reclaim_due(today)
    # Last done the morning before: due again from today's hour, not 24 hours later.
    yesterday = (today - timedelta(days=1, minutes=-5)).timestamp()
    reclaimed_path.touch()
    os.utime(reclaimed_path, (yesterday, yesterday))
    assert not module.reclaim_due(today - timedelta(minutes=1))
    assert module.reclaim_due(today)
    # Done late today, it is not done again before tomorrow's hour.
    late = (today + timedelta(hours=5)).timestamp()
    os.utime(reclaimed_path, (late, late))
    assert not module.reclaim_due(today + timedelta(hours=23))
    assert module.reclaim_due(today + timedelta(days=1))


def test_reclaiming_deletes_instagram_caches_and_leaves_it_out_of_the_stopped_state(
    reclaimed_path, restart_log
) -> None:
    users = sorted(set(module.CONTROL.android_user_by_school.values()))
    commands = []
    # kill; the old one is gone; the new one booted; wake; its network answers.
    restart = [(0, ""), (1, ""), (0, "1\n"), (0, "RUNNING_UNLOCKED\n"), (0, ""), (0, ""), (0, "")]
    outputs = [(0, _df(200_000))] + [(0, "")] * (2 * len(users) + 1) + [(0, _df(900_000))]
    outputs += restart + [(0, _df(800_000))]
    assert _device(outputs, commands).reclaim_data() == 781
    del commands[0]
    for index, user in enumerate(users):
        delete, unstop = commands[2 * index : 2 * index + 2]
        assert delete[3:8] == ["shell", "su", "0", "sh", "-c"]
        script = delete[-1]
        assert f"am force-stop --user {user} com.instagram.android" in script
        assert f"/data/user/{user}/com.instagram.android/files/one_cache_path" in script
        assert "databases" not in script and "shared_prefs" not in script
        # The force stop leaves the app stopped, getting nothing in the background, until this.
        assert unstop[3:] == ["shell", "pm", "unstop", "--user", str(user), "com.instagram.android"]
    # Nothing else is cleared: clearing Google Play services dropped the users' registration.
    assert not any("clear" in command for command in commands)
    # What it freed, before and after the restart, so files that came back are seen.
    assert reclaimed_path.read_text() == (
        "MB free: 195 before, 878 after deleting, 781 after the restart\n"
    )
    # The deletions are written to the disk before the emulator is stopped, or its next boot
    # undoes them. The restart comes last, and waits for the new Android's network like any other.
    sync, _free, kill = commands[2 * len(users) : 2 * len(users) + 3]
    assert sync[3:] == ["shell", "sync"] and kill[3:] == ["emu", "kill"]
    assert commands[-2][3:5] == ["shell", "ping"]
    (line,) = restart_log.read_text().splitlines()
    assert "restart after: the daily reclaim" in line


def _inbox(account):
    return [module.Node(account, "", (293, 167, 787, 236), "igds_action_bar_title")]


def test_the_account_already_open_is_confirmed_from_the_inbox_title(monkeypatch) -> None:
    device = _device([], [])
    opened, taps = [], []
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: opened.append(url))
    monkeypatch.setattr(device, "screen", lambda: _inbox("wat2do.ubc"))
    monkeypatch.setattr(device, "_press", lambda node, hold_ms: taps.append(node))
    device.use_account(11, "wat2do.ubc")
    assert opened == [module.INBOX_URL] and taps == []


def test_switching_accounts_is_confirmed_from_the_inbox_title(monkeypatch) -> None:
    device = _device([], [])
    profile = module.Node("", "Profile", (933, 2172, 1012, 2251), "profile_tab")
    row = module.Node("", "wat2do.ubc, 2 follows", (42, 1130, 1038, 1303))
    name = module.Node("wat2do.ubc", "", (221, 1300, 534, 1355))
    screens = iter([_inbox("wat2do.sfu") + [profile]] * 2 + [[row, name]] * 2)
    after = _inbox("wat2do.ubc")
    taps = []
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "screen", lambda: next(screens, after))
    monkeypatch.setattr(device, "_press", lambda node, hold_ms: taps.append((node, hold_ms)))
    device.use_account(11, "wat2do.ubc")
    assert taps == [(profile, 1200), (name, 0)]


def test_a_missed_switch_is_tried_again(monkeypatch) -> None:
    device = _device([], [])
    profile = module.Node("", "Profile", (933, 2172, 1012, 2251), "profile_tab")
    row = module.Node("", "wat2do.ubc, 2 follows", (42, 1130, 1038, 1303))
    name = module.Node("wat2do.ubc", "", (221, 1300, 534, 1355))
    sfu = _inbox("wat2do.sfu") + [profile]
    screens = iter([sfu, sfu, [row, name], [row, name]] * 2)
    taps = []
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "screen", lambda: next(screens, _inbox("wat2do.ubc")))
    monkeypatch.setattr(device, "_press", lambda node, hold_ms: taps.append(node))
    device.use_account(11, "wat2do.ubc")
    assert taps == [profile, name, profile, name]


def test_an_inbox_covered_by_a_sheet_is_reopened_after_back(monkeypatch) -> None:
    device = _device([], [])
    sheet = [module.Node("", "wat2do.ubc, 2 follows", (42, 1130, 1038, 1303))]
    backs = []
    clock = iter(range(0, 10_000, 5))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "back", lambda: backs.append(1))
    monkeypatch.setattr(device, "on_challenge", lambda user: False)
    monkeypatch.setattr(device, "screen", lambda: _inbox("wat2do.ubc") if backs else sheet)
    assert device.open_inbox(11) == "wat2do.ubc"
    assert backs == [1]


def test_an_inbox_behind_a_checkpoint_is_reported_before_back(monkeypatch) -> None:
    device = _device([], [])
    checkpoint = [module.Node("Your email may not be secure", "", (126, 1683, 954, 1841))]
    backs = []
    clock = iter(range(0, 10_000, 5))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "back", lambda: backs.append(1))
    monkeypatch.setattr(device, "on_challenge", lambda user: user == 12)
    monkeypatch.setattr(device, "screen", lambda: checkpoint)
    with pytest.raises(module.AccountChallenged):
        device.open_inbox(12)
    # Back would show the inbox for a moment and hide the checkpoint from the check.
    assert backs == []


def test_a_switch_behind_a_checkpoint_stops_without_starting_the_app_afresh(monkeypatch) -> None:
    device = _device([], [])
    resets = []

    def open_inbox(user):
        raise module.AccountChallenged("Instagram shows a challenge instead of the inbox")

    monkeypatch.setattr(device, "open_inbox", open_inbox)
    monkeypatch.setattr(device, "reset_app", resets.append)
    # "Your email may not be secure" offers no way to log the account out.
    monkeypatch.setattr(device, "log_out_challenged", lambda user: None)
    with pytest.raises(module.AccountChallenged):
        device.use_account(12, "wat2do.columbia")
    assert resets == []


def _checkpoint_menu(device, monkeypatch, *, menu=True):
    """A challenge page over wat2do.sfu on user 11 whose Menu logs it out; the taps."""
    page = [
        module.Node(
            "Confirm you're human to use your profile, wat2do.sfu", "", (0, 900, 1080, 1000)
        )
    ]
    if menu:
        page.append(module.Node("", "Menu", (950, 100, 1050, 200)))
    sheet = [*page, module.Node("Log out wat2do.sfu", "", (0, 2000, 1080, 2100))]
    dialog = [
        module.Node("Log out", "", (600, 1300, 900, 1400), "igds_alert_dialog_primary_button")
    ]
    state = {"screen": page, "challenge": True}
    taps, holds = [], []

    def press(node, hold_ms):
        taps.append(node.label)
        if node.label == "Menu":
            state["screen"] = sheet
        elif node.label == "Log out wat2do.sfu":
            state["screen"] = dialog
        elif node.label == "Log out":
            state["challenge"] = False
            state["screen"] = _inbox("wat2do.mun")

    monkeypatch.setattr(device, "screen", lambda: state["screen"])
    monkeypatch.setattr(device, "on_challenge", lambda user: user == 11 and state["challenge"])
    monkeypatch.setattr(device, "_press", press)
    monkeypatch.setattr(
        module.logins, "hold_for_person", lambda account, reason: holds.append((account, reason))
    )
    return taps, holds


def test_a_checkpointed_account_is_logged_out_after_its_breaker_opens(monkeypatch) -> None:
    device = _device([], [])
    taps, holds = _checkpoint_menu(device, monkeypatch)
    assert device.log_out_challenged(11) == "wat2do.sfu"
    assert taps == ["Menu", "Log out wat2do.sfu", "Log out"]
    assert holds == [
        (
            "wat2do.sfu",
            "Instagram checkpoint on the emulator: "
            "Confirm you're human to use your profile, wat2do.sfu",
        )
    ]


def test_a_checkpoint_with_no_menu_is_left_for_a_person(monkeypatch) -> None:
    device = _device([], [])
    taps, holds = _checkpoint_menu(device, monkeypatch, menu=False)
    assert device.log_out_challenged(11) is None
    assert taps == [] and holds == []


def test_a_switch_logs_out_the_checkpointed_account_and_goes_on(monkeypatch) -> None:
    device = _device([], [])
    _checkpoint_menu(device, monkeypatch)
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "back", lambda: None)
    clock = iter(range(0, 10_000, 5))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    device.use_account(11, "wat2do.mun")


def test_a_switch_to_the_checkpointed_account_itself_still_fails(monkeypatch) -> None:
    device = _device([], [])
    _checkpoint_menu(device, monkeypatch)
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "back", lambda: None)
    clock = iter(range(0, 10_000, 5))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.AccountChallenged):
        device.use_account(11, "wat2do.sfu")


def test_a_switch_attempt_that_fails_starts_the_app_afresh(monkeypatch) -> None:
    device = _device([], [])
    resets = []
    titles = iter([module.EmulatorError("Instagram's DM inbox could not be opened"), "wat2do.ubc"])

    def open_inbox(user):
        title = next(titles)
        if isinstance(title, Exception):
            raise title
        return title

    monkeypatch.setattr(device, "open_inbox", open_inbox)
    monkeypatch.setattr(device, "reset_app", resets.append)
    device.use_account(11, "wat2do.ubc")
    # A sheet left open by an earlier step can hide the inbox until the app starts afresh.
    assert resets == [11]


def test_starting_the_app_afresh_stops_instagram_on_that_user_only() -> None:
    commands = []
    _device([(0, ""), (0, "")], commands).reset_app(11)
    assert [command[3:] for command in commands] == [
        ["shell", "am", "force-stop", "--user", "11", "com.instagram.android"],
        # The app is closed, not left stopped as if it had never been opened.
        ["shell", "pm", "unstop", "--user", "11", "com.instagram.android"],
    ]


def test_a_switch_that_does_not_land_on_the_account_fails(monkeypatch) -> None:
    device = _device([], [])
    profile = module.Node("", "Profile", (933, 2172, 1012, 2251), "profile_tab")
    name = module.Node("wat2do.ubc", "", (221, 1300, 534, 1355))
    row = module.Node("", "wat2do.ubc, 2 follows", (42, 1130, 1038, 1303))
    screens = iter(([_inbox("wat2do.sfu") + [profile]] * 2 + [[row, name]] * 2) * 2)
    monkeypatch.setattr(device, "open_instagram", lambda user, url=None: None)
    monkeypatch.setattr(device, "screen", lambda: next(screens, _inbox("wat2do.sfu")))
    monkeypatch.setattr(device, "_press", lambda node, hold_ms: None)
    with pytest.raises(module.EmulatorError, match="did not switch"):
        device.use_account(11, "wat2do.ubc")


SAVE_LOGIN = """<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="Save your login info?" content-desc="" bounds="[90,1300][990,1380]" />
<node text="Save" content-desc="" bounds="[90,1420][990,1520]" />
<node text="Not now" content-desc="" bounds="[90,1560][990,1660]" />
</hierarchy>"""


def test_waiting_saves_login_info_when_offered() -> None:
    commands = []
    _device([(0, "")], commands, [SAVE_LOGIN, SCREEN]).wait_for(re.compile("^Your story$"))
    assert 1420 <= int(commands[0][-1]) <= 1520


def test_a_tap_on_a_control_waits_its_pause_before_reading_the_screen(monkeypatch) -> None:
    device = _device([(0, "")], [], [SCREEN])
    steps = []
    read = device.screen
    monkeypatch.setattr(device, "pause", lambda: steps.append("pause"))
    monkeypatch.setattr(device, "screen", lambda: steps.append("read") or read())
    device.tap_when(re.compile("^Your story$"))
    # The screen settles during the pause, so the control is tapped where it ended up.
    assert steps == ["pause", "read"]


def test_a_dialog_that_will_not_go_away_cannot_hold_a_wait_forever(monkeypatch) -> None:
    commands = []
    taps = [(0, "")] * module._PROMPTS_PER_WAIT
    device = _device(taps, commands, [PROMPT] * 50)
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.EmulatorError, match="never showed"):
        device.wait_for(re.compile("^Your story$"), seconds=10)
    assert len(commands) == module._PROMPTS_PER_WAIT


def test_watching_returns_what_the_screen_shows_once_it_shows_it(monkeypatch) -> None:
    device = _device([], [], ["", SCREEN, SCREEN])
    story = re.compile("^Your story$")
    nodes = device.watch(lambda nodes: [node for node in nodes if node.labelled(story)])
    assert [node.text for node in nodes] == ["Your story"]


def test_watching_waits_out_a_screen_that_cannot_be_read_yet(monkeypatch) -> None:
    # A cold start of the app leaves no window to read for longer than one read retries.
    unreadable = [ScreenReaderError()] * (module._SCREEN_READ_SECONDS * 2)
    device = _device([], [], [*unreadable, SCREEN])
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    assert device.wait_for(re.compile("^Your story$"), seconds=90).text == "Your story"


def test_a_screen_that_never_becomes_readable_still_fails_the_wait(monkeypatch) -> None:
    device = _device([], [], [ScreenReaderError()] * 200)
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.EmulatorError, match="could not be read"):
        device.wait_for(re.compile("^Your story$"), seconds=5)


def test_watching_gives_up_with_the_last_answer(monkeypatch) -> None:
    device = _device([], [], [SCREEN] * 50)
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    assert device.watch(lambda nodes: [], seconds=5) == []


def _screenshot(checked):
    image = Image.new("RGB", (300, 300), "white")
    draw = ImageDraw.Draw(image)
    # The repost arrows run around the icon's edge; a check mark fills its middle.
    draw.rectangle((100, 100, 200, 200), outline="black", width=6)
    if checked:
        draw.line((130, 150, 148, 172, 175, 125), fill="black", width=14)
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


@pytest.mark.parametrize("checked", [True, False])
def test_a_check_mark_is_read_from_the_icons_middle(checked) -> None:
    def run(command, **kwargs):
        assert command[-3:] == ["exec-out", "screencap", "-p"] and "text" not in kwargs
        return subprocess.CompletedProcess(command, 0, stdout=_screenshot(checked), stderr=b"")

    device = module.EmulatorDevice(run=run, sleep=lambda _seconds: None)
    icon = module.Node("", "Repost", (100, 100, 200, 200))
    assert device.marked(icon) is checked


_PING = ["shell", "ping", "-c", "1", "-W", "5", "i.instagram.com"]
_RADIOS_ON = [["shell", "svc", "data", "enable"], ["shell", "svc", "wifi", "enable"]]


def _restarting_device(outputs, commands, clock):
    def run(command, **_kwargs):
        commands.append(command[3:])
        returncode, stdout = outputs.pop(0) if outputs else (1, "")
        return subprocess.CompletedProcess(command, returncode, stdout=stdout, stderr="")

    def sleep(seconds):
        clock[0] += seconds

    return module.EmulatorDevice(
        run=run, sleep=sleep, monotonic=lambda: clock[0], rng=random.Random(4)
    )


def test_restart_waits_for_the_old_emulator_to_exit_before_trusting_a_boot() -> None:
    commands = []
    # kill; the old one still answers and reports booted; then it is gone; then a new
    # one is booting, then booted; then wake.
    outputs = [
        (0, ""),
        (0, "device\n"),
        (1, ""),
        (0, "0\n"),
        (0, "1\n"),
        (0, "RUNNING_UNLOCKED\n"),
        (0, ""),
        (0, ""),
        (0, ""),
    ]
    _restarting_device(outputs, commands, [0.0]).restart("a test")
    assert commands[0] == ["emu", "kill"]
    assert commands.count(["get-state"]) == 2
    assert commands.count(["shell", "getprop", "sys.boot_completed"]) == 2
    assert commands[-3:-1] == [
        ["shell", "input", "keyevent", "KEYCODE_WAKEUP"],
        ["shell", "wm", "dismiss-keyguard"],
    ]
    assert commands[-1] == _PING


def test_restart_waits_for_android_to_finish_starting_after_the_boot() -> None:
    commands = []
    # kill; the old one is gone; the new one reports booted while its first user is still
    # booting, then once more with the user running; then wake.
    outputs = [
        (0, ""),
        (1, ""),
        (0, "1\n"),
        (0, "BOOTING\n"),
        (0, "1\n"),
        (0, "RUNNING_UNLOCKED\n"),
        (0, ""),
        (0, ""),
        (0, ""),
    ]
    _restarting_device(outputs, commands, [0.0]).restart("a test")
    assert commands.count(["shell", "am", "get-started-user-state", "0"]) == 2
    assert commands[-3] == ["shell", "input", "keyevent", "KEYCODE_WAKEUP"]


def test_a_challenge_is_seen_only_on_its_own_android_user() -> None:
    challenge = (
        "  mCurrentFocus=Window{3bbba76 u12 com.instagram.android/"
        "com.instagram.challenge.activity.ChallengeActivity}\n"
    )
    inbox = (
        "  mCurrentFocus=Window{60b0a6a u12 com.instagram.android/"
        "com.instagram.mainactivity.InstagramMainActivity}\n"
    )
    assert _device([(0, challenge)], []).on_challenge(12)
    assert not _device([(0, challenge)], []).on_challenge(11)
    assert not _device([(0, inbox)], []).on_challenge(12)
    # Android that answers nothing is not a challenge; the restart rule handles it.
    assert not _device([(1, "")], []).on_challenge(12)


def test_uptime_is_read_from_android() -> None:
    commands = []
    assert _device([(0, "1234.56 4000.00\n")], commands).uptime_seconds() == 1234.56
    assert commands[0][-3:] == ["shell", "cat", "/proc/uptime"]


def test_restart_gives_up_when_the_emulator_never_comes_back(restart_log) -> None:
    commands = []
    with pytest.raises(module.EmulatorError, match="did not come back"):
        _restarting_device([(0, "")], commands, [0.0]).restart("a test")
    # A boot that never got ready is not waited on for its network, nor restarted again.
    assert _PING not in commands
    assert commands.count(["emu", "kill"]) == 1
    assert len(restart_log.read_text().splitlines()) == 1


def _rebooting_device(failed_pings, commands, clock):
    """An emulator the keep-alive boots again as soon as it is killed, whose Android is
    ready at once; the n-th boot's pings of Instagram fail ``failed_pings[n]`` times
    before one gets through (every one, for None)."""
    pings = []

    def run(command, **_kwargs):
        args = command[3:]
        commands.append(args)
        returncode, stdout = 0, ""
        if args == ["emu", "kill"]:
            failures = failed_pings[len(pings)]
            pings.append(iter([1] * failures) if failures is not None else itertools.repeat(1))
        elif args == ["get-state"]:
            returncode = 1
        elif args == ["shell", "getprop", "sys.boot_completed"]:
            stdout = "1\n"
        elif args[:3] == ["shell", "am", "get-started-user-state"]:
            stdout = "RUNNING_UNLOCKED\n"
        elif args == _PING:
            returncode = next(pings[-1], 0)
        return subprocess.CompletedProcess(command, returncode, stdout=stdout, stderr="")

    def sleep(seconds):
        clock[0] += seconds

    return module.EmulatorDevice(
        run=run, sleep=sleep, monotonic=lambda: clock[0], rng=random.Random(4)
    )


def _network_looks():
    """How many times a boot's network is looked at before it counts as down."""
    return module.CONTROL.boot_network_wait_seconds // module._NETWORK_POLL_SECONDS + 1


def test_a_restart_waits_until_the_new_android_reaches_instagram(restart_log) -> None:
    # The worker's own restarts (the daily reclaim, failed switches) used to go on as soon
    # as Android was unlocked, network or not.
    commands = []
    clock = [0.0]
    _rebooting_device([3], commands, clock).restart("switches failed")
    assert commands.count(["emu", "kill"]) == 1
    assert commands.count(_PING) == 4
    assert commands[-1] == _PING
    # Up within the first half of the wait: the radios are left alone.
    assert not any(command in _RADIOS_ON for command in commands)
    (line,) = restart_log.read_text().splitlines()
    assert line.endswith("restart after: switches failed")


def test_a_restart_turns_the_radios_on_halfway_through_the_wait(restart_log) -> None:
    halfway = module.CONTROL.boot_network_wait_seconds // 2 // module._NETWORK_POLL_SECONDS
    commands = []
    _rebooting_device([halfway + 3], commands, [0.0]).restart("switches failed")
    assert commands.count(["emu", "kill"]) == 1
    assert [command for command in commands if command in _RADIOS_ON] == _RADIOS_ON
    assert commands[-1] == _PING
    assert len(restart_log.read_text().splitlines()) == 1


def test_a_restart_that_comes_back_with_no_network_is_restarted_again(restart_log) -> None:
    # 2026-12-09: two restarts came back with no network interface, and every job failed
    # for about 15 minutes until the keep-alive's offline restart.
    commands = []
    _rebooting_device([None, 0], commands, [0.0]).restart("the daily reclaim")
    assert commands.count(["emu", "kill"]) == 2
    assert commands.count(_PING) == _network_looks() + 1
    assert commands[-1] == _PING
    first, second = restart_log.read_text().splitlines()
    assert first.endswith("restart after: the daily reclaim")
    wait = module.CONTROL.boot_network_wait_seconds
    assert second.endswith(
        f"restart after: Android came back with no network after a restart (none {wait} s after it booted)"
    )


def test_restarts_for_a_network_that_never_comes_back_stop_at_the_cap(restart_log) -> None:
    boots = 1 + module.CONTROL.boot_network_restarts
    commands = []
    # No error: the caller lets the lock go and the keep-alive's offline restart takes over.
    _rebooting_device([None] * boots, commands, [0.0]).restart("switches failed")
    assert commands.count(["emu", "kill"]) == boots
    assert commands.count(_PING) == boots * _network_looks()
    restarts = restart_log.read_text().splitlines()
    assert len(restarts) == boots
    assert all("came back with no network" in line for line in restarts[1:])


def test_the_new_inbox_header_title_is_recognized():
    node = module.Node("wat2do.brocku", "", (60, 150, 500, 250), "action_bar_large_title_auto_size")
    assert node.labelled(module._INBOX_TITLE)


def test_a_pager_is_turned_with_one_drag_from_its_right_side_to_its_left() -> None:
    commands = []
    photo = module.Node("", "Photo. Tap to tag people", (108, 275, 972, 1355))
    _device([(0, "")], commands).swipe_left(photo)
    (command,) = commands
    steps = command[-1].split("; ")
    assert steps[0].startswith("input motionevent DOWN ") and steps[-1].startswith(
        "input motionevent UP "
    )
    xs = [int(step.split()[3]) for step in steps]
    assert xs == sorted(xs, reverse=True)
    assert xs[0] > 880 and xs[-1] < 140
    assert all(275 < int(step.split()[4]) < 1355 for step in steps)


def _drag_points(command):
    """Each finger event of a ``drag``: its action and point."""
    steps = [step for step in command[-1].split("; ") if step.startswith("input motionevent")]
    return [(step.split()[2], (int(step.split()[3]), int(step.split()[4]))) for step in steps]


def test_a_drag_leads_off_past_the_touch_slop_and_lifts_as_far_past_the_target() -> None:
    # The story editor moves a sticker only from the first move past Android's touch slop
    # on, so the finger lifts that first move's distance past where the sticker should go.
    commands = []
    sticker = module.Node("Sticker. Touch and hold to reposition.", "", (270, 905, 810, 1271))
    _device([(0, "")], commands).drag(sticker, (540, 1388))
    points = _drag_points(commands[0])
    assert points[0] == ("DOWN", (540, 1088))
    assert points[1] == ("MOVE", (540, 1088 + module._DRAG_LEAD))
    assert points[-2:] == [
        ("MOVE", (540, 1388 + module._DRAG_LEAD)),
        ("UP", (540, 1388 + module._DRAG_LEAD)),
    ]
    assert [action for action, _ in points[1:-1]] == ["MOVE"] * (module._DRAG_STEPS + 1)


def test_a_short_correction_still_leads_off_past_the_touch_slop() -> None:
    # On 2026-11-21 every correction whose moves stayed inside the slop left the sticker
    # where it was, and each story's sticker stopped short of the post's corner.
    commands = []
    sticker = module.Node("Sticker. Touch and hold to reposition.", "", (498, 409, 1038, 775))
    _device([(0, "")], commands).drag(sticker, (798, 592))
    points = _drag_points(commands[0])
    assert points[0] == ("DOWN", (768, 592))
    assert points[1] == ("MOVE", (768 + module._DRAG_LEAD, 592))
    assert points[-1] == ("UP", (798 + module._DRAG_LEAD, 592))
    assert module._DRAG_LEAD > 21  # 8 dp at the emulator's 420 dpi


def test_a_drag_to_where_the_node_already_is_sends_nothing() -> None:
    commands = []
    sticker = module.Node("Sticker", "", (0, 0, 100, 100))
    _device([], commands).drag(sticker, (50, 50))
    assert commands == []


def test_a_tap_after_a_copy_waits_until_androids_clipboard_preview_is_gone() -> None:
    clock = [100.0]
    device = _restarting_device([], [], clock)
    device.copied()
    clock[0] += 2.5
    device.wait_out_clipboard_preview()
    assert clock[0] == 100.0 + module.CONTROL.clipboard_preview_seconds
    # Once waited out, or with nothing copied, there is nothing to wait for.
    device.wait_out_clipboard_preview()
    assert clock[0] == 100.0 + module.CONTROL.clipboard_preview_seconds


def test_no_wait_once_the_clipboard_preview_has_already_gone() -> None:
    clock = [100.0]
    device = _restarting_device([], [], clock)
    device.copied()
    clock[0] += module.CONTROL.clipboard_preview_seconds + 1
    before = clock[0]
    device.wait_out_clipboard_preview()
    assert clock[0] == before


def _shell(command):
    """The adb shell words of a recorded command, after `adb -s <serial> shell`."""
    return command[4:] if command[3] == "shell" else command[3:]


def test_unicode_text_goes_line_by_line_through_the_keyboard_and_the_old_one_comes_back():
    commands = []
    outputs = [
        (0, "package:com.github.uiautomator\n"),  # installed for this user
        (0, "com.google.android.inputmethod.latin/.LatinIME\n"),  # the user's keyboard
        (0, ""),  # ime enable
        (0, ""),  # ime set
        (0, "com.github.uiautomator/.AdbKeyboard\n"),  # ready
        (0, "Broadcast completed: result=0\n"),  # still binding: sent again
        (0, "Broadcast completed: result=-1\n"),
        (0, "Broadcast completed: result=-1\n"),
        (0, ""),  # the user's keyboard back
    ]
    pauses = []
    device = _device(outputs, commands)
    device._sleep = pauses.append
    device.type_unicode(3, ["Fresh events 👀\n", "🗓 Fri · Café"], pause=(0.3, 1.2))
    sent = [_shell(command) for command in commands if "broadcast" in command]
    assert [words[-1] for words in sent] == [
        module.base64.b64encode("Fresh events 👀\n".encode()).decode(),
        module.base64.b64encode("Fresh events 👀\n".encode()).decode(),
        module.base64.b64encode("🗓 Fri · Café".encode()).decode(),
    ]
    assert all(words[:4] == ["am", "broadcast", "--user", "3"] for words in sent)
    assert _shell(commands[-1]) == [
        "ime",
        "set",
        "--user",
        "3",
        "com.google.android.inputmethod.latin/.LatinIME",
    ]
    # A person's pause between the two lines.
    assert any(0.3 <= pause <= 1.2 for pause in pauses)


def test_the_unicode_keyboard_is_installed_from_the_checked_apk_once():
    commands = []
    outputs = [
        (0, ""),  # not installed for this user
        (1, ""),  # nor for any: `pm path` fails
        (0, "Success\n"),  # adb install
        (0, "Package com.github.uiautomator installed for user: 3\n"),
    ]
    _device(outputs, commands)._install_unicode_ime(3)
    assert commands[2][3:5] == ["install", "-r"]
    assert commands[2][5].endswith("unicode-keyboard.apk")
    assert _shell(commands[3]) == [
        "pm",
        "install-existing",
        "--user",
        "3",
        module._UNICODE_IME_PACKAGE,
    ]
    digest = module.hashlib.sha256(module._UNICODE_IME_APK.read_bytes()).hexdigest()
    assert digest == module._UNICODE_IME_SHA256


def test_the_users_keyboard_comes_back_when_typing_fails_for_a_minute(monkeypatch):
    commands = []
    outputs = [
        (0, "package:com.github.uiautomator\n"),
        (0, "com.google.android.inputmethod.latin/.LatinIME\n"),
        (0, ""),
        (0, ""),
        (0, "com.github.uiautomator/.AdbKeyboard\n"),
        *[(0, "Broadcast completed: result=0\n")] * module._UNICODE_IME_SECONDS,
        (0, ""),
    ]
    device = _device(outputs, commands)
    clock = iter(range(0, 1_000))
    monkeypatch.setattr(device, "_monotonic", lambda: next(clock))
    with pytest.raises(module.EmulatorError, match="did not type"):
        device.type_unicode(3, ["x"], pause=(0, 0))
    assert _shell(commands[-1])[:2] == ["ime", "set"]
