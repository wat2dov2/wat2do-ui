"""The caption a carousel keeps once a removed club's slides come off it."""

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
