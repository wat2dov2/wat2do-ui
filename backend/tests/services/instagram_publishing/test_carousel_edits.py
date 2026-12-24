"""The caption a carousel keeps once a removed club's slides come off it."""

from types import SimpleNamespace

from services.instagram_publishing import carousel_edits
from services.instagram_publishing.carousel_edits import caption_without

ENGLISH = (
    "New events added since Tue, Dec 1! Follow us to stay up to date on events on campus!\n"
    "\n"
    "1. Board Games - @games\n"
    "   🗓 Wed, Dec 2 · 7:00 PM\n"
    "   📍 SLC\n"
    "\n"
    "2. Spaghetti Tower Competition - @asmeuw\n"
    "   🗓 Wed, Dec 2 · 4:00 PM\n"
    "   📍 MEB 235\n"
    "\n"
    "3. Holiday Cards - @uwneuro\n"
    "   🗓 Tue, Dec 1 · 5:00 PM\n"
    "   📍 SLC Lower Flex Space\n"
    "\n"
    "Which one are you going to?\n"
    "\n"
    "#uwaterloo #CampusEvents #Wat2Do"
)


def test_an_entry_leaves_and_the_entries_after_it_are_numbered_again():
    assert caption_without(ENGLISH, {2}) == (
        "New events added since Tue, Dec 1! Follow us to stay up to date on events on campus!\n"
        "\n"
        "1. Board Games - @games\n"
        "   🗓 Wed, Dec 2 · 7:00 PM\n"
        "   📍 SLC\n"
        "\n"
        "2. Holiday Cards - @uwneuro\n"
        "   🗓 Tue, Dec 1 · 5:00 PM\n"
        "   📍 SLC Lower Flex Space\n"
        "\n"
        "Which one are you going to?\n"
        "\n"
        "#uwaterloo #CampusEvents #Wat2Do"
    )


def test_the_first_and_last_entries_leave_cleanly():
    assert caption_without(ENGLISH, {1, 3}) == (
        "New events added since Tue, Dec 1! Follow us to stay up to date on events on campus!\n"
        "\n"
        "1. Spaghetti Tower Competition - @asmeuw\n"
        "   🗓 Wed, Dec 2 · 4:00 PM\n"
        "   📍 MEB 235\n"
        "\n"
        "Which one are you going to?\n"
        "\n"
        "#uwaterloo #CampusEvents #Wat2Do"
    )


def test_a_count_in_the_intro_goes_down_with_the_entries():
    french = (
        "7 nouveaux événements ajoutés dans les dernières 24 heures ! Abonnez-vous !\n"
        "\n"
        "1. Après-Ski - @agraf.uqam\n"
        "   🗓 18/12/2026 · 21 h 00\n"
        "   📍 Bar Nacho Libre\n"
        "\n"
        "2. Boiler Room - @aeesg\n"
        "   🗓 16/12/2026 · 22 h 00\n"
        "   📍 Le Belmont\n"
        "\n"
        "À quel événement allez-vous participer ?"
    )
    assert caption_without(french, {2}) == (
        "6 nouveaux événements ajoutés dans les dernières 24 heures ! Abonnez-vous !\n"
        "\n"
        "1. Après-Ski - @agraf.uqam\n"
        "   🗓 18/12/2026 · 21 h 00\n"
        "   📍 Bar Nacho Libre\n"
        "\n"
        "À quel événement allez-vous participer ?"
    )
    assert caption_without("2 new events added today!\n\n1. A\n\n2. B\n\nBye", {1}) == (
        "1 new event added today!\n\n1. B\n\nBye"
    )
    assert caption_without("2 nouveaux événements ajoutés !\n\n1. A\n\n2. B\n\nFin", {2}) == (
        "1 nouvel événement ajouté !\n\n1. A\n\nFin"
    )


def test_nothing_changes_without_an_entry_to_drop():
    assert caption_without(ENGLISH, set()) == ENGLISH
    assert caption_without(ENGLISH, {9}) == ENGLISH


def test_a_slide_on_screen_is_told_apart_from_the_others_by_its_picture():
    from PIL import Image, ImageDraw

    from services.instagram_emulator.audio import _signature, slide_shown

    def slide(seed: int) -> Image.Image:
        image = Image.new("RGB", (1080, 1350), (20 * seed % 255, 40, 90))
        draw = ImageDraw.Draw(image)
        for step in range(6):
            x = (seed * 97 + step * 151) % 900
            y = (seed * 53 + step * 211) % 1100
            draw.rectangle((x, y, x + 180, y + 220), fill=(255, 255 - 30 * step, 40 * seed % 255))
        return image

    slides = [slide(seed) for seed in range(1, 6)]
    signatures = [_signature(image) for image in slides]
    # The Edit screen's strip shows each slide's centre square, smaller.
    shown = slides[3].crop((0, 135, 1080, 1215)).resize((630, 630))
    assert slide_shown(shown, signatures) == 3
    assert slide_shown(Image.new("RGB", (630, 630), (128, 128, 128)), signatures) is None


def _framed_slide(seed: int):
    """An event slide as posted: the same blue frame around every poster, so two
    slides differ only inside it."""
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (1080, 1350), (10, 80, 180))
    draw = ImageDraw.Draw(image)
    draw.rectangle((150, 200, 930, 1150), fill=(240, 230, 200))
    for step in range(4):
        x = 170 + (seed * 131 + step * 197) % 560
        y = 220 + (seed * 71 + step * 239) % 700
        draw.rectangle((x, y, x + 180, y + 200), fill=(30 * step % 255, 60 * seed % 255, 40))
    return image


def _thumbnail(slide):
    """How the Edit screen's strip shows a slide: its centre square, 630 pixels a side,
    with the delete button drawn over its top right corner."""
    from PIL import ImageDraw

    shown = slide.crop((0, 135, 1080, 1215)).resize((630, 630))
    ImageDraw.Draw(shown).ellipse((540, 28, 602, 90), fill=(90, 90, 90))
    return shown


def test_slides_sharing_a_frame_are_still_told_apart():
    from services.instagram_emulator.audio import _signature, slide_shown

    slides = [_framed_slide(seed) for seed in range(1, 8)]
    signatures = [_signature(image) for image in slides]
    nearest = min(
        sum(abs(a - b) for a, b in zip(one, other, strict=True)) / len(one)
        for i, one in enumerate(signatures)
        for other in signatures[i + 1 :]
    )
    # Like uqam's party posters on 2026-12-06: nearer each other than a fixed margin
    # of 20 allowed, so the slide on screen was never recognised.
    assert nearest < 20
    assert [slide_shown(_thumbnail(image), signatures) for image in slides] == list(range(7))


def test_a_slide_of_another_carousel_matches_none():
    from PIL import Image

    from services.instagram_emulator.audio import _signature, slide_shown

    signatures = [_signature(_framed_slide(seed)) for seed in range(1, 8)]
    for seed in range(20, 27):
        assert slide_shown(_thumbnail(_framed_slide(seed)), signatures) is None
    assert slide_shown(Image.new("RGB", (630, 630), (10, 80, 180)), signatures) is None


def test_a_slide_that_could_be_two_posted_slides_matches_none():
    from services.instagram_emulator.audio import _signature, slide_shown

    slide = _framed_slide(3)
    signatures = [_signature(_framed_slide(1)), _signature(slide), _signature(slide)]
    assert slide_shown(_thumbnail(slide), signatures) is None


def test_strip_matches_must_keep_the_carousel_order():
    from services.instagram_emulator.audio import strip_in_order

    assert strip_in_order([])
    assert strip_in_order([2])
    assert strip_in_order([1, 2, 4])
    assert not strip_in_order([2, 1])
    assert not strip_in_order([3, 3])


class _Rows:
    """The one supabase query chain the plan reads a table with."""

    def __init__(self, data):
        self.data = data

    def __getattr__(self, name):
        return lambda *args: self

    def execute(self):
        return self


def _plan_of(monkeypatch, *, items: int, removed: list[int], **images: str | None):
    batch = {
        "permalink": "https://www.instagram.com/p/ABC/",
        "caption": "1. A\n\n2. B\n\nBye",
        "published_cover_url": "cover",
        "published_outro_url": "outro",
        "published_positions_url": None,
        "school_record": {"slug": "uwaterloo"},
        **images,
    }
    slides = [
        {"id": f"item-{n}", "position": n, "published_asset_url": f"event-{n}"}
        for n in range(1, items + 1)
    ]
    tables = {
        carousel_edits.INSTAGRAM_PUBLISH_BATCHES: batch,
        carousel_edits.INSTAGRAM_PUBLISH_ITEMS: slides,
    }
    sb = SimpleNamespace(table=lambda name: _Rows(tables[name]))
    monkeypatch.setattr(carousel_edits, "get_sb", lambda: sb)
    edits = [{"id": n, "item_id": f"item-{n}", "caption_entry": None} for n in removed]
    return carousel_edits._plan("b1", edits)


def test_the_positions_slide_comes_after_the_outro_and_is_no_event_slide(monkeypatch):
    plan = _plan_of(monkeypatch, items=2, removed=[1], published_positions_url="positions")
    assert plan["urls"] == ["cover", "event-1", "event-2", "outro", "positions"]
    assert plan["remove"] == [1]
    # Taking both events off would leave only the cover, the outro and the positions.
    assert plan["frames"] == 3
    assert _plan_of(monkeypatch, items=2, removed=[1])["frames"] == 2
    assert _plan_of(monkeypatch, items=2, removed=[1], published_outro_url=None)["frames"] == 1
