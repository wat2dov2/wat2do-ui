import json
from types import SimpleNamespace

import pytest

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
    device = SimpleNamespace(put_photo=lambda user, path: put.append((user, path.name)))
    answer = hand_post.prepare(device, 3, "upenn", tmp_path)
    assert put == [(3, "wat2do-slide-01.jpg"), (3, "wat2do-slide-02.jpg")]
    assert (tmp_path / "wat2do-slide-01.jpg").read_bytes() == b"https://media.test/cover.jpg"
    assert answer["slides"] == ["wat2do-slide-01.jpg", "wat2do-slide-02.jpg"]
    # media.wat2do.io refuses urllib's own User-Agent with 403.
    assert all(agent and "Python-urllib" not in agent for agent in asked)
    assert answer["caption_first_line"] == "Fresh events 👀"
    assert hand_post.prepared("upenn")["batch_id"] == "b1"
    # A second prepare would claim nothing new: the first must be posted or released.
    with pytest.raises(hand_post.HandPostError, match="already prepared"):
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
    device = SimpleNamespace(put_photo=lambda user, path: None)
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
    typed = []
    device = SimpleNamespace(type_unicode=lambda user, chunks, pause: typed.append((user, chunks)))
    assert hand_post.type_caption(device, 3, "upenn")["typed_lines"] == 4
    assert typed == [(3, hand_post.caption_chunks(PREPARED["caption"]))]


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


def test_the_test_account_refuses_an_api_post():
    assert "posts by hand" in test_account.run("publish-draft", "testu")["error"]
