from types import SimpleNamespace

import pytest

from services.instagram_emulator.device import EmulatorError
from services.instagram_publishing import stories


class _Table:
    """One data API table: every call chains, `execute` answers with its rows."""

    def __init__(self, rows, calls):
        self.rows = rows
        self.calls = calls

    def __getattr__(self, name):
        def chain(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            return self

        return chain

    def execute(self):
        return SimpleNamespace(data=self.rows)


class _Device:
    def __init__(self, free=5000, refused=()):
        self.free = free
        self.refused = set(refused)
        self.resets = []

    def free_data_megabytes(self):
        return self.free

    def reset_app(self, user):
        self.resets.append(user)


@pytest.fixture
def database(monkeypatch):
    tables = {
        "instagram_publish_batches": [],
        "instagram_publish_items": [
            {"position": 1, "event": {"source_url": "https://www.instagram.com/p/AAA/?igsh=x"}},
            {"position": 2, "event": {"source_url": "https://uwo.ca/events/board-games"}},
            {"position": 3, "event": {"source_url": "https://instagram.com/reel/BBB"}},
            {"position": 4, "event": {"source_url": "https://www.instagram.com/p/AAA/"}},
            {"position": 5, "event": {"source_url": "https://www.instagram.com/p/CCC/"}},
        ],
    }
    calls = []
    monkeypatch.setattr(
        stories, "get_sb", lambda: SimpleNamespace(table=lambda name: _Table(tables[name], calls))
    )
    return SimpleNamespace(tables=tables, calls=calls)


@pytest.fixture
def shared(monkeypatch):
    posts = []

    def share(device, school, url, *, sticker):
        assert sticker.name == "featured_sticker_en.png" and sticker.is_file()
        if url in device.refused:
            raise EmulatorError("Instagram never showed Add to story")
        posts.append((school, url))

    monkeypatch.setattr(stories, "share_to_story", share)
    monkeypatch.setattr(
        stories.school_service, "get_school", lambda slug: SimpleNamespace(language="en")
    )
    return posts


def _updates(calls):
    return [args[0] for name, args, _ in calls if name == "update"]


def test_each_event_post_goes_to_the_story_once_in_slide_order(database, shared):
    assert stories.share(_Device(), "uwo", "batch-1") == stories.Story(shared=3, total=3, failed={})
    assert shared == [
        ("uwo", "https://www.instagram.com/p/AAA/"),
        ("uwo", "https://www.instagram.com/reel/BBB/"),
        ("uwo", "https://www.instagram.com/p/CCC/"),
    ]
    # Marked before the first share, so a worker stopped halfway never shares again.
    assert _updates(database.calls) == [
        {"story_status": "failed", "story_error": "Stopped while sharing"},
        {"story_status": "posted", "story_error": None},
    ]


def test_a_post_that_cannot_be_shared_is_left_out_and_the_rest_go_on(database, shared):
    device = _Device(refused={"https://www.instagram.com/reel/BBB/"})
    story = stories.share(device, "uwo", "batch-1")
    assert (story.shared, story.total) == (2, 3)
    assert [url for _, url in shared] == [
        "https://www.instagram.com/p/AAA/",
        "https://www.instagram.com/p/CCC/",
    ]
    assert device.resets == [stories.EMULATOR.android_user_by_school["uwo"]]
    # Each post left out says why, so the next failure can be traced to its step.
    assert story.failed == {
        "https://www.instagram.com/reel/BBB/": "Instagram never showed Add to story"
    }
    assert _updates(database.calls)[-1] == {
        "story_status": "posted",
        "story_error": "2 of 3 posts shared. Not shared: "
        "https://www.instagram.com/reel/BBB/ Instagram never showed Add to story",
    }


def test_nothing_shared_is_a_failed_story(database, shared):
    database.tables["instagram_publish_items"] = [
        {"position": 1, "event": {"source_url": "https://www.instagram.com/p/AAA/"}}
    ]
    story = stories.share(_Device(refused={"https://www.instagram.com/p/AAA/"}), "uwo", "batch-1")
    assert (story.shared, story.total) == (0, 1)
    assert _updates(database.calls)[-1] == {
        "story_status": "failed",
        "story_error": "0 of 1 posts shared. Not shared: "
        "https://www.instagram.com/p/AAA/ Instagram never showed Add to story",
    }


def test_low_storage_waits_without_marking_the_story(database, shared):
    with pytest.raises(EmulatorError, match="low on storage"):
        stories.share(_Device(free=10), "uwo", "batch-1")
    assert shared == []
    assert _updates(database.calls) == []


def test_the_test_account_never_shares_a_real_clubs_event(database, shared):
    # A hidden school's carousel reuses real clubs' slides (Tony, 2026-12-02).
    assert stories.hidden_school_account("batch-1") is None
    database.tables["instagram_publish_batches"] = [{"id": "batch-1", "school": {"hidden": True}}]
    assert stories.hidden_school_account("batch-1") is not None
    assert stories.original_posts("batch-1") == []
    assert stories.share(_Device(), "testu", "batch-1").shared == 0
    assert shared == []


def test_the_test_account_shares_only_its_stand_in_posts(database, shared, monkeypatch):
    # Instagram's own posts stand in for the events, so the story steps are still tested.
    stand_ins = ("https://www.instagram.com/p/AAA/", "https://www.instagram.com/p/BBB/")
    account = stories.EMULATOR.hidden_school_accounts["testu"].model_copy(
        update={"story_posts": stand_ins}
    )
    emulator = stories.EMULATOR.model_copy(update={"hidden_school_accounts": {"testu": account}})
    monkeypatch.setattr(stories, "EMULATOR", emulator)
    database.tables["instagram_publish_batches"] = [
        {"id": "batch-1", "school": {"slug": "testu", "hidden": True}}
    ]
    assert stories.hidden_school_story_posts("batch-1") == stand_ins
    assert stories.original_posts("batch-1") == list(stand_ins)
    database.tables["instagram_publish_batches"] = [
        {"id": "batch-1", "school": {"slug": "uwo", "hidden": False}}
    ]
    assert stories.hidden_school_story_posts("batch-1") is None
