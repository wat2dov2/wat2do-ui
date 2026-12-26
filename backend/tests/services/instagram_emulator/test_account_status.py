import io
import re

import pytest
from PIL import Image, ImageDraw

from services.instagram_emulator import account_status as module
from services.instagram_emulator.device import EmulatorError, Node


def _node(text, bounds, resource_id="", description=None):
    return Node(text, text if description is None else description, bounds, resource_id)


# The Account Status screen of angrygooseinuw (a creator account), 2026-12-03.
SCREEN = [
    # Every dump starts with the window's root, as wide as the screen.
    _node("", (0, 0, 1080, 2400), "action_bar_root", ""),
    _node("", (414, 349, 666, 664), description="Profile picture"),
    _node("Your profile meets all our guidelines", (84, 685, 996, 825)),
    _node(
        "You don't have removed content or messages, feature restrictions or recommendation "
        "limits. Learn more about profile status.",
        (84, 846, 996, 979),
    ),
    _node("Learn more about profile status.", (762, 894, 945, 936), description=""),
    _node("Features", (42, 1085, 964, 1142)),
    _node("Content and message removals", (42, 1206, 964, 1263)),
    _node("Availability to people under 18", (42, 1327, 964, 1384)),
    _node("", (775, 2128, 1038, 2232), description="Get support"),
    _node("Get support", (817, 2160, 996, 2200), description=""),
    _node("", (0, 128, 147, 275), "action_bar_button_back", "Back"),
    _node("Account Status", (189, 170, 588, 233), "action_bar_title"),
]
# Instagram's green check, as the screenshot showed it.
GREEN = (17, 136, 65)
ORANGE = (230, 120, 20)


def _screenshot(icons):
    """A white 1080x2400 screen with an icon of each colour at each row's right."""
    image = Image.new("RGB", (1080, 2400), "white")
    draw = ImageDraw.Draw(image)
    for (_, top, _, bottom), colour in icons:
        middle = (top + bottom) // 2
        if colour is not None:
            draw.ellipse((995, middle - 20, 1035, middle + 20), fill=colour)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


ROWS = [
    node.bounds
    for node in SCREEN
    if node.text in {"Features", "Content and message removals", "Availability to people under 18"}
]


def test_the_rows_headline_and_summary_are_read_from_the_screen():
    assert [row.text for row in module.rows(SCREEN)] == [
        "Features",
        "Content and message removals",
        "Availability to people under 18",
    ]
    headline, summary = module.texts(SCREEN)
    assert headline == "Your profile meets all our guidelines"
    assert summary.startswith("You don't have removed content")


def test_every_green_check_is_clear():
    items = module.items_on(SCREEN, _screenshot([(row, GREEN) for row in ROWS]))
    assert [item.state for item in items] == ["ok", "ok", "ok"]
    status = module.AccountStatus("", "", tuple(items), b"")
    assert status.status == "clear"


def test_a_warning_icon_on_any_area_is_restricted():
    icons = [(ROWS[0], GREEN), (ROWS[1], ORANGE), (ROWS[2], GREEN)]
    items = module.items_on(SCREEN, _screenshot(icons))
    assert [(item.name, item.state) for item in items][1] == (
        "Content and message removals",
        "warning",
    )
    assert module.AccountStatus("", "", tuple(items), b"").status == "restricted"


def test_a_row_without_a_readable_icon_is_unknown_never_clear():
    icons = [(ROWS[0], GREEN), (ROWS[1], None), (ROWS[2], GREEN)]
    items = module.items_on(SCREEN, _screenshot(icons))
    assert items[1].state == "unknown"
    assert module.AccountStatus("", "", tuple(items), b"").status == "unknown"
    assert module.AccountStatus("", "", (), b"").status == "unknown"


class _Device:
    """The app as a person would see it: the profile, then Settings, then Account Status."""

    def __init__(self, account, shot):
        self.account = account
        self.shot = shot
        self.page = "home"
        self.steps = []

    def reset_app(self, user):
        self.steps.append("reset")
        self.page = "home"

    def open_instagram(self, user, url=None):
        self.steps.append("open")

    def screen(self):
        return {
            "home": [_node("", (864, 2148, 1080, 2274), "profile_tab", "Profile")],
            "profile": [
                _node(self.account, (295, 128, 720, 275), "action_bar_title"),
                _node("", (932, 128, 1059, 275), description="Options"),
                _node("", (0, 2148, 216, 2274), "feed_tab", "Home"),
            ],
            "settings": [
                _node("Settings and activity", (189, 174, 661, 230), description=""),
                _node("Account Status", (137, 1600, 400, 1650), description=""),
            ],
            "status": SCREEN,
        }[self.page]

    def find(self, pattern, nodes=None):
        return next((n for n in (nodes or self.screen()) if n.labelled(pattern)), None)

    def watch(self, look, seconds=None, fresh=False):
        assert fresh, "the kept-running screen reader returns earlier screens here"
        return look(self.screen())

    def wait_for(self, pattern, seconds=None):
        node = self.find(pattern)
        if node is None:
            raise EmulatorError(pattern.pattern)
        return node

    def tap(self, node, hold_ms=0):
        self.steps.append(f"tap {node.label}")
        self.page = {
            "Profile": "profile",
            "Options": "settings",
            "Account Status": "status",
            "Home": "home",
        }.get(node.label, self.page)

    def pause(self):
        pass

    def release_screen(self):
        pass

    def scroll_down(self):
        self.steps.append("scroll")

    def screenshot(self):
        return self.shot

    def back(self):
        self.steps.append("back")
        self.page = {"status": "settings", "settings": "profile"}.get(self.page, self.page)


def test_the_status_is_read_from_the_profile_and_the_app_goes_back_home():
    device = _Device("wat2do.tmu", _screenshot([(row, GREEN) for row in ROWS]))
    status = module.read_account_status(device, 3, "wat2do.tmu")
    assert status.status == "clear"
    assert [item.name for item in status.items][0] == "Features"
    assert device.steps == [
        "reset",
        "open",
        "tap Profile",
        "tap Options",
        "tap Account Status",
        "back",
        "back",
        "tap Home",
    ]


def test_another_accounts_profile_stops_before_settings_open():
    device = _Device("wat2do.yorku", b"")
    with pytest.raises(EmulatorError, match="wat2do.yorku, not wat2do.tmu"):
        module.read_account_status(device, 3, "wat2do.tmu")
    assert "tap Options" not in device.steps


def test_no_tap_on_these_screens_can_change_a_setting():
    """Only Profile, Options, Account Status, Back and Home are ever tapped."""
    source = open(module.__file__).read()
    tapped = set(re.findall(r"_tap\(device, lambda nodes: device\.find\((_[A-Z_]+)", source))
    assert tapped == {"_PROFILE_TAB", "_OPTIONS", "_HOME_TAB"}
    # Besides those, only a control a read found is tapped: Options again, Account Status.
    assert re.findall(r"device\.tap\((\w+)\)", source) == ["node", "shown", "row"]


class _EndedStarts(_Device):
    """An app Android ends while it starts, a few times: the phone's home screen shows."""

    def __init__(self, account, shot, ended):
        super().__init__(account, shot)
        self.ended = ended

    def screen(self):
        if self.steps.count("open") <= self.ended:
            return [_node("", (90, 1970, 250, 2130), description="Instagram")]
        return super().screen()


def test_an_app_android_ended_while_it_started_is_opened_again():
    device = _EndedStarts("wat2do.yorku", _screenshot([(row, GREEN) for row in ROWS]), 2)
    assert module.read_account_status(device, 0, "wat2do.yorku").status == "clear"
    assert device.steps[:4] == ["reset", "open", "open", "open"]


def test_an_app_that_never_starts_fails_the_read():
    device = _EndedStarts("wat2do.yorku", _screenshot([]), 99)
    with pytest.raises(EmulatorError, match="never started"):
        module.read_account_status(device, 0, "wat2do.yorku")
    assert device.steps == ["reset"] + ["open"] * 4


class _LongSettings(_Device):
    """A business account's settings: "Account Status" shows only after many drags."""

    def __init__(self, account, shot, drags):
        super().__init__(account, shot)
        self.drags = drags

    def screen(self):
        if self.page == "settings" and self.drags > 0:
            return [_node("Settings and activity", (189, 174, 661, 230), description="")]
        return super().screen()

    def scroll_down(self):
        super().scroll_down()
        self.drags -= 1


def test_account_status_found_on_the_last_drag_is_still_opened():
    device = _LongSettings("wat2do.yorku", _screenshot([(row, GREEN) for row in ROWS]), 24)
    assert module.read_account_status(device, 0, "wat2do.yorku").status == "clear"
    assert device.steps.count("scroll") == 24


def test_settings_that_end_without_account_status_fail_the_read():
    device = _LongSettings("wat2do.yorku", b"", 99)
    with pytest.raises(EmulatorError, match="never showed Account Status"):
        module.read_account_status(device, 0, "wat2do.yorku")


# wat2do.utm's Account Status, 2026-12-03: rows indented behind their own icons, the
# status icon before a chevron, the account's name as the headline.
UTM = [
    _node("", (0, 0, 1080, 2400), "action_bar_root", ""),
    _node("", (414, 349, 666, 664), description="Profile picture"),
    _node("wat2do.utm", (381, 685, 700, 757)),
    _node(
        "Your activity follows our guidelines. Learn more about Account Status",
        (84, 778, 996, 869),
    ),
    _node("Learn more about Account Status", (688, 778, 973, 826), description=""),
    _node("", (0, 943, 1080, 1070), description="Removed content and messaging issues"),
    _node("Removed content and messaging issues", (137, 978, 901, 1035)),
    _node("", (0, 1070, 1080, 1197), description="Limits to your reach"),
    _node("Limits to your reach", (137, 1105, 901, 1162)),
    _node("Features you can't use", (137, 1232, 901, 1289)),
    _node("Monetization", (137, 1359, 901, 1416)),
    _node("Account Status", (189, 170, 588, 233), "action_bar_title"),
]


def _indented(colours):
    """Status icons at x 935-975 and a grey chevron at x 1010-1025 on each indented row."""
    image = Image.new("RGB", (1080, 2400), "white")
    draw = ImageDraw.Draw(image)
    for node, colour in zip(module.rows(UTM), colours, strict=True):
        middle = (node.bounds[1] + node.bounds[3]) // 2
        draw.ellipse((935, middle - 20, 975, middle + 20), fill=colour)
        draw.line((1010, middle - 15, 1025, middle), fill=(120, 120, 120), width=4)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def test_the_indented_layout_reads_every_area_and_its_icon():
    assert [row.text for row in module.rows(UTM)] == [
        "Removed content and messaging issues",
        "Limits to your reach",
        "Features you can't use",
        "Monetization",
    ]
    assert module.texts(UTM)[0] == "wat2do.utm"
    items = module.items_on(UTM, _indented([GREEN, ORANGE, GREEN, GREEN]))
    assert [item.state for item in items] == ["ok", "warning", "ok", "ok"]
