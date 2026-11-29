from datetime import datetime, timedelta, timezone

from jobs.handle_instagram_notification import DM_SETTLE_SECONDS, settle_wait

NOW = datetime(2026, 11, 28, 21, 0, tzinfo=timezone.utc)


def test_a_fresh_dm_waits_for_its_thread_to_settle() -> None:
    received = (NOW - timedelta(seconds=30)).isoformat()
    assert settle_wait("direct_v2_media_share", received, NOW) == DM_SETTLE_SECONDS - 30


def test_an_old_dm_or_another_category_does_not_wait() -> None:
    old = (NOW - timedelta(minutes=10)).isoformat()
    fresh = NOW.isoformat()
    assert settle_wait("direct_v2_text", old, NOW) == 0
    assert settle_wait("comment", fresh, NOW) == 0
    assert settle_wait("direct_v2_text", "", NOW) == 0


def test_a_clock_skewed_dm_waits_at_most_the_settle_time() -> None:
    future = (NOW + timedelta(minutes=5)).isoformat()
    assert settle_wait("direct_v2_text", future, NOW) == DM_SETTLE_SECONDS
