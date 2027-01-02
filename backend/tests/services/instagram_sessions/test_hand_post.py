import json
from types import SimpleNamespace

import pytest

from services.instagram_emulator.device import Node
from services.instagram_sessions import hand_post, test_account

PREPARED = {
    "status": "prepared",
    "batch_id": "b1",
    "caption": "Fresh events 👀\n\n1. Popup - @popupspec\n   🗓 Fri\n\n#upenn",
    "slides": ["https://media.test/cover.jpg", "https://media.test/e1.jpg"],
    "asset_urls": [[7, "https://media.test/e1.jpg"]],
    "prepared_at": "2026-12-02T14:40:00Z",
}


@pytest.fixture
def instagram(monkeypatch, tmp_path):
    """wat2do-instagram's answers by command, the commands run, and no waiting."""
    state = SimpleNamespace(answers={}, ran=[])

    def run(school, *args):
        state.ran.append(args)
        answer = state.answers[args[0]]
        return answer.pop(0) if isinstance(answer, list) else answer

    monkeypatch.setattr(hand_post, "run_instagram", run)
    monkeypatch.setattr(hand_post, "PREPARED_DIR", tmp_path / "prepared")
    monkeypatch.setattr(hand_post.time, "sleep", lambda seconds: None)
    return state


class _Response:
    def __init__(self, url):
        self.body = url.encode()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self):
        return self.body


def test_prepare_puts_the_slides_in_the_gallery_cover_first_and_keeps_the_draft(
    instagram, monkeypatch, tmp_path
):
    instagram.answers["prepare-draft"] = dict(PREPARED)
    asked = []

    def urlopen(request, timeout):
        asked.append(request.get_header("User-agent"))
        return _Response(request.full_url)

    monkeypatch.setattr(hand_post.urllib.request, "urlopen", urlopen)
    put = []
    device = SimpleNamespace(
        put_photo=lambda user, path: put.append((user, path.name)),
        remove_photos=lambda user, prefix: put.append((user, f"no {prefix}")),
    )
    answer = hand_post.prepare(device, 3, "upenn", tmp_path)
    # The cover last, so it is the gallery's newest and the composer's number 1, and never
    # another school's slides behind it.
    assert put == [(3, "no wat2do-slide-"), (3, "wat2do-slide-02.jpg"), (3, "wat2do-slide-01.jpg")]
    assert (tmp_path / "wat2do-slide-01.jpg").read_bytes() == b"https://media.test/cover.jpg"
    assert answer["slides"] == ["wat2do-slide-01.jpg", "wat2do-slide-02.jpg"]
    # media.wat2do.io refuses urllib's own User-Agent with 403.
    assert all(agent and "Python-urllib" not in agent for agent in asked)
    assert answer["caption_first_line"] == "Fresh events 👀"
    assert hand_post.prepared("upenn")["batch_id"] == "b1"
    # Prepared again before Share (the composer closed), the same slides go back and no
    # second draft is claimed.
    assert hand_post.prepare(device, 3, "upenn", tmp_path)["batch_id"] == "b1"
    assert [args[0] for args in instagram.ran] == ["prepare-draft"] and len(put) == 6
    # Once Share was tapped the post may be up: nothing prepares it a second time.
    hand_post.sharing(_composer(), "upenn")
    with pytest.raises(hand_post.HandPostError, match="Share"):
        hand_post.prepare(device, 3, "upenn", tmp_path)


def test_a_draft_that_cannot_be_prepared_says_why_and_keeps_nothing(instagram, tmp_path):
    instagram.answers["prepare-draft"] = {"status": "too_few_events", "batch_id": "b1"}
    device = SimpleNamespace(put_photo=None)
    assert hand_post.prepare(device, 3, "upenn", tmp_path)["status"] == "too_few_events"
    assert hand_post.prepared("upenn") is None


def test_a_slide_that_cannot_be_downloaded_hands_the_draft_back(instagram, monkeypatch, tmp_path):
    instagram.answers["prepare-draft"] = dict(PREPARED)
    instagram.answers["release-draft"] = {"batch_id": "b1", "released": True}

    def refused(request, timeout):
        raise hand_post.urllib.error.HTTPError(request.full_url, 403, "Forbidden", {}, None)

    monkeypatch.setattr(hand_post.urllib.request, "urlopen", refused)
    device = SimpleNamespace(
        put_photo=lambda user, path: None, remove_photos=lambda user, prefix: None
    )
    with pytest.raises(hand_post.urllib.error.HTTPError):
        hand_post.prepare(device, 3, "upenn", tmp_path)
    assert ("release-draft", "b1") in instagram.ran
    assert hand_post.prepared("upenn") is None


def _keep(school="upenn"):
    hand_post.PREPARED_DIR.mkdir(parents=True)
    (hand_post.PREPARED_DIR / f"{school}.json").write_text(json.dumps(PREPARED))


def test_the_caption_goes_a_line_at_a_time_with_its_blank_lines():
    assert hand_post.caption_chunks(PREPARED["caption"]) == [
        "Fresh events 👀\n\n",
        "1. Popup - @popupspec\n",
        "   🗓 Fri\n\n",
        "#upenn",
    ]
    assert "".join(hand_post.caption_chunks(PREPARED["caption"])) == PREPARED["caption"]


def test_type_caption_types_the_prepared_caption(instagram):
    _keep()
    typed, keys = [], []
    shown = ["Add a caption…"]
    box = (0, 0, 9, 9)

    def screen():
        ok = [Node("OK", "", box, "next_button_textview")] if "opened" in keys else []
        return [Node(shown[0], "", box, "caption_input_text_view"), *ok]

    def type_unicode(user, chunks, pause):
        typed.append((user, chunks))
        shown[0] = "".join(chunks)

    device = SimpleNamespace(
        type_unicode=type_unicode,
        screen=screen,
        tap_found=lambda look: look(screen()) and keys.append("opened"),
        watch=lambda look: look(screen()),
        adb=lambda *args: keys.append(args[2]),
    )
    answer = hand_post.type_caption(device, 3, "upenn")
    assert answer["typed_lines"] == 4 and answer["field_matches"]
    # The space at the end closes Instagram's hashtag suggestions.
    chunks = hand_post.caption_chunks(PREPARED["caption"])
    assert typed == [(3, [*chunks[:-1], chunks[-1] + " "])]
    # Typed only once the field is open (the first line was lost on 2027-01-01).
    assert keys == ["opened"]
    # Typed again, it clears the field first, and a word Instagram's keyboard or its
    # suggestions changed is seen before Share.
    device.type_unicode = lambda user, chunks, pause: shown.__setitem__(
        0, "".join(chunks).replace("@popupspec", "@popupspecial")
    )
    answer = hand_post.type_caption(device, 3, "upenn")
    assert not answer["field_matches"]
    assert "@popupspecial" in answer["first_difference"]["field"]
    assert keys == ["opened", "keycombination", "keyevent"]


def _composer(*, width=487, caption=PREPARED["caption"] + " ", share="share_footer_button"):
    """The composer's last screen, as read on the phone 2027-01-01 (slides 487 x 609)."""
    nodes = [
        Node("", "", (42, 307, 42 + width, 916), "photo_media_preview_image_view"),
        Node(caption, "", (42, 990, 1038, 1116), "caption_input_text_view"),
        Node("", "Share", (42, 2158, 1038, 2274), share),
    ]
    return SimpleNamespace(fling_up=lambda: None, screen=lambda: nodes)


@pytest.mark.parametrize(
    ("composer", "why"),
    [
        (_composer(width=609), "not shown whole"),
        (_composer(caption="Fresh events"), "word for word"),
        (_composer(share="other"), "Share button"),
    ],
)
def test_nothing_is_shared_cropped_or_with_another_caption(instagram, composer, why):
    _keep()
    with pytest.raises(hand_post.HandPostError, match=why):
        hand_post.sharing(composer, "upenn")
    assert "share_tapped_at" not in hand_post.prepared("upenn")


def test_a_draft_whose_share_was_tapped_is_never_handed_back_unseen(instagram):
    _keep()
    hand_post.sharing(_composer(), "upenn")
    instagram.answers["record-post"] = {"status": "error", "error": "lists no carousel yet"}
    instagram.answers["release-draft"] = {"released": True, "batch_id": "b1"}
    # Instagram can list a post minutes late: a draft in review would be posted again.
    assert "kept the draft claimed" in hand_post.settle("upenn")
    with pytest.raises(hand_post.HandPostError, match="Share"):
        hand_post.release("upenn")
    with pytest.raises(hand_post.HandPostError, match="Share"):
        hand_post.sharing(_composer(), "upenn")
    assert ("release-draft", "b1") not in instagram.ran
    assert hand_post.prepared("upenn")["share_tapped_at"]
    assert hand_post.release("upenn", not_posted="newest post is 2 days old")["released"]
    assert hand_post.prepared("upenn") is None


def test_record_waits_for_the_api_to_list_the_post_then_forgets_the_draft(instagram):
    _keep()
    instagram.answers["record-post"] = [
        {"status": "error", "error": "Instagram's API lists no carousel posted since ..."},
        {"status": "published", "permalink": "https://www.instagram.com/p/NEW/"},
    ]
    assert hand_post.record("upenn")["permalink"] == "https://www.instagram.com/p/NEW/"
    assert len(instagram.ran) == 2 and hand_post.prepared("upenn") is None


def test_record_passes_the_link_and_stops_at_any_other_refusal(instagram):
    _keep()
    instagram.answers["record-post"] = [{"status": "error", "error": "This carousel is published"}]
    with pytest.raises(hand_post.HandPostError, match="is published"):
        hand_post.record("upenn", "https://www.instagram.com/p/NEW/")
    assert instagram.ran[0][2:] == ("--permalink", "https://www.instagram.com/p/NEW/")
    assert hand_post.prepared("upenn") is not None


def test_settle_records_a_post_the_sitting_left_unrecorded(instagram):
    _keep()
    instagram.answers["record-post"] = {"status": "published", "permalink": "P"}
    assert "recorded" in hand_post.settle("upenn")
    assert hand_post.settle("upenn") is None


def test_settle_hands_a_draft_never_posted_back_to_review(instagram):
    _keep()
    instagram.answers["record-post"] = {"status": "error", "error": "lists no carousel yet"}
    instagram.answers["release-draft"] = {"released": True, "batch_id": "b1"}
    assert "released" in hand_post.settle("upenn")
    assert instagram.ran[-1] == ("release-draft", "b1")
    assert hand_post.prepared("upenn") is None


def test_a_hidden_test_school_uses_the_stand_ins_not_the_graph_api(monkeypatch):
    ran = []
    monkeypatch.setattr(test_account, "is_test_school", lambda school: True)
    monkeypatch.setattr(test_account, "run", lambda *args: ran.append(args) or {})
    monkeypatch.setattr(hand_post.subprocess, "run", None)
    hand_post.run_instagram("testu", "prepare-draft", "testu")
    assert ran == [("prepare-draft", "testu")]


def test_the_test_account_posts_an_api_post_through_the_composer(monkeypatch):
    """While sittings post through `ig post` (`post_through_api`), the test account's
    stand-in posts too (from code, through the app's composer)."""
    monkeypatch.setattr(test_account, "_publish", lambda school: {"status": "published"})
    assert test_account.run("publish-draft", "testu") == {"status": "published"}
    assert "no Instagram API" in test_account.run("refresh-tokens", "testu")["error"]


def test_the_test_draft_ends_with_the_outro_and_then_the_positions_slide(monkeypatch):
    batch = {
        "id": "b1",
        "caption": "Hi",
        "published_cover_url": "cover",
        "published_outro_url": "outro",
        "published_positions_url": "positions",
    }
    items = [{"event_id": 7, "position": 1, "published_asset_url": "event-7"}]

    class Rows:
        def __init__(self, data):
            self.data = data

        def __getattr__(self, name):
            return lambda *args: self

    tables = {
        test_account.INSTAGRAM_PUBLISH_BATCHES: [batch],
        test_account.INSTAGRAM_PUBLISH_ITEMS: items,
    }
    sb = SimpleNamespace(table=lambda name: Rows(tables[name]))
    monkeypatch.setattr(test_account, "get_sb", lambda: sb)
    assert test_account._ready_draft("testu")[2] == ["cover", "event-7", "outro", "positions"]
    batch["published_positions_url"] = None
    assert test_account._ready_draft("testu")[2] == ["cover", "event-7", "outro"]


def test_the_test_account_prepares_a_draft_from_two_events_on(monkeypatch):
    # As `wat2do-instagram prepare-draft` answers for a real school.
    items = [{"event_id": 7, "published_asset_url": "event-7"}]
    batch = {"id": "b1", "caption": "Hi"}
    drafts = [None, (batch, items, ["cover", "event-7", "outro"])]
    kept = []
    monkeypatch.setattr(test_account, "_ready_draft", lambda school: drafts.pop(0))
    monkeypatch.setattr(test_account, "_set", lambda batch_id, **values: kept.append(values))
    # Reads the profile on the real phone otherwise (2027-01-01: a test run did).
    monkeypatch.setattr(test_account, "_steady_post_count", lambda device, user, account: 72)
    monkeypatch.setattr(test_account, "EmulatorDevice", lambda: SimpleNamespace(back=lambda: None))
    assert test_account.run("prepare-draft", "testu") == {"status": "none"}
    assert test_account.run("prepare-draft", "testu") == {
        "status": "too_few_events",
        "batch_id": "b1",
    }
    assert kept == []
    two = [*items, {"event_id": 8, "published_asset_url": "event-8"}]
    drafts.append((batch, two, ["cover", "event-7", "event-8", "outro"]))
    prepared = test_account.run("prepare-draft", "testu")
    assert prepared["status"] == "prepared"
    assert prepared["asset_urls"] == [[7, "event-7"], [8, "event-8"]]
    assert kept == [{"status": "publishing"}]


def _thumb(selected: str, x: int, y: int) -> Node:
    return Node(
        "",
        f"{selected} Photo thumbnail",
        (x - 130, y - 130, x + 130, y + 130),
        "gallery_grid_item_thumbnail",
    )


def test_the_composer_gallery_reads_newest_first_row_by_row():
    nodes = [
        _thumb("Unselected", 674, 1897),
        _thumb("Selected", 405, 1628),
        _thumb("Unselected", 136, 1898),
        _thumb("Unselected", 944, 1629),
        _thumb("Unselected", 674, 1628),
        Node("Next", "", (950, 180, 1050, 220), "next_button_textview"),
    ]
    order = [(n.bounds[0] + 130, n.bounds[1] + 130) for n in test_account._thumbnails(nodes)]
    assert order == [(405, 1628), (674, 1628), (944, 1629), (136, 1898), (674, 1897)]


def test_the_profile_post_count_is_read():
    assert test_account._posts([Node("1,204posts", "", (0, 0, 1, 1))]) == 1204
    assert test_account._posts([Node("Edit profile", "", (0, 0, 1, 1))]) is None


@pytest.fixture
def profile(monkeypatch):
    """The test account's profile: the counts and logged-out grids its reads find, in order."""
    state = SimpleNamespace(counts=[], grids=[])
    monkeypatch.setattr(test_account.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(test_account, "_post_count", lambda *args: state.counts.pop(0))
    monkeypatch.setattr(
        test_account, "_grid_posts", lambda account: state.grids.pop(0) if state.grids else []
    )
    return state


def test_the_count_before_a_test_post_is_read_until_it_is_steady(profile):
    profile.counts = [69, 70, 70]
    assert test_account._steady_post_count(None, 12, "test") == 70


def test_one_higher_count_is_not_yet_a_new_test_post(profile):
    profile.counts = [71, 70, 71, 71]
    link = test_account._wait_for_post(None, 12, "test", 70, [])
    assert link == "https://www.instagram.com/test/"
    assert profile.counts == []


def test_a_new_test_post_is_found_in_the_grid(profile):
    profile.grids = [["NEW", "OLD"]]
    link = test_account._wait_for_post(None, 12, "test", 70, ["OLD"])
    assert link == "https://www.instagram.com/p/NEW/"


def test_a_grid_that_did_not_render_before_makes_no_old_post_new(profile):
    profile.counts = [71, 71]
    profile.grids = [["OLD"]] * 20
    link = test_account._wait_for_post(None, 12, "test", 70, [])
    assert link == "https://www.instagram.com/test/"


def test_the_test_post_mentions_no_club():
    """Tony, 2026-12-02: no real club is ever tagged or mentioned from the test account."""
    caption = "1. Coffee House - @pennfriars\n(@uw.club) mail team@wat2do.io"
    assert test_account.without_mentions(caption) == (
        "1. Coffee House - pennfriars\n(uw.club) mail team@wat2do.io"
    )
