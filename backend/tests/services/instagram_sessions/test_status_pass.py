from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from services.instagram_emulator.device import EmulatorError
from services.instagram_sessions import status_pass

EVENING = datetime(2026, 12, 4, 19, 30, tzinfo=status_pass.TORONTO)


@pytest.fixture
def accounts(monkeypatch):
    """Three school accounts; which were read since a time, which rest, what was logged."""
    state = SimpleNamespace(read=set(), since=[], paused={}, logged=[], paused_now=[])
    emulator = status_pass.EMULATOR.model_copy(
        update={"android_user_by_school": {"uwo": 0, "ubc": 11, "tmu": 10}}
    )
    control = status_pass.CONTROL.model_copy(
        update={"account_status_start_hour": 18, "account_status_retry_minutes": 60}
    )
    monkeypatch.setattr(status_pass, "EMULATOR", emulator)
    monkeypatch.setattr(status_pass, "CONTROL", control)
    monkeypatch.setattr(status_pass, "_failed_at", {})

    def read_since(moment):
        state.since.append(moment)
        return set(state.read)

    monkeypatch.setattr(status_pass, "_read_since", read_since)
    monkeypatch.setattr(
        status_pass.notification,
        "paused_until",
        lambda school, now=None: state.paused.get(school),
    )
    monkeypatch.setattr(
        status_pass.notification, "pause", lambda school, shown: state.paused_now.append(school)
    )
    monkeypatch.setattr(status_pass.moves, "log_move", state.logged.append)
    monkeypatch.setattr(
        status_pass.school_service, "get_school", lambda slug: SimpleNamespace(id=7)
    )
    monkeypatch.setattr(status_pass, "android_user", lambda slug: 11)
    return state


class _Device:
    def __init__(self, challenge=None):
        self.released = 0
        self.shown = challenge

    def release_screen(self):
        self.released += 1

    def challenge(self):
        return self.shown


def test_every_account_not_read_since_the_evening_opened_is_due(accounts):
    accounts.read = {"ubc"}
    assert status_pass.due(EVENING) == ["uwo", "tmu"]
    # A read this morning (a sitting's, before 2026-12-04) does not count for tonight.
    assert accounts.since == [EVENING.replace(hour=18, minute=0)]


@pytest.mark.parametrize("hour", [9, 14, 17, 23, 2])
def test_nothing_is_due_outside_the_evening_window(accounts, hour):
    assert status_pass.due(EVENING.replace(hour=hour)) == []
    assert accounts.since == []


def test_an_account_resting_after_a_challenge_is_left_alone(accounts):
    accounts.paused = {"tmu": "2026-12-05T10:00:00+00:00"}
    assert status_pass.due(EVENING) == ["uwo", "ubc"]


def test_a_read_stores_the_status_and_logs_it_like_the_move(accounts, monkeypatch):
    stored = []

    def store(device, slug, user, school_id):
        stored.append((slug, user, school_id))
        return {"status": "clear", "headline": "Your account meets all our guidelines"}

    monkeypatch.setattr(status_pass.moves, "store_account_status", store)
    device = _Device()
    assert status_pass.run(device, "ubc", EVENING)["status"] == "clear"
    assert stored == [("ubc", 11, 7)]
    # The read starts its own fresh screen reader for each screen.
    assert device.released == 1
    (entry,) = accounts.logged
    assert entry["school"] == "ubc" and entry["move"] == "account-status"
    assert entry["by"] == "status pass" and entry["ok"] is True
    assert entry["result"]["status"] == "clear"
    assert entry["started"] <= entry["ended"]


def test_a_failed_read_waits_before_its_next_try(accounts, monkeypatch):
    def store(device, slug, user, school_id):
        raise EmulatorError("Account Status never opened")

    monkeypatch.setattr(status_pass.moves, "store_account_status", store)
    assert "error" in status_pass.run(_Device(), "uwo", EVENING)
    assert accounts.logged[0]["ok"] is False
    assert "never opened" in accounts.logged[0]["error"]
    assert status_pass.due(EVENING + timedelta(minutes=30)) == ["ubc", "tmu"]
    assert status_pass.due(EVENING + timedelta(minutes=60)) == ["uwo", "ubc", "tmu"]


def test_a_challenge_after_the_read_rests_the_account(accounts, monkeypatch):
    monkeypatch.setattr(
        status_pass.moves, "store_account_status", lambda *args: {"status": "clear"}
    )
    status_pass.run(_Device(challenge="Confirm you're human"), "tmu", EVENING)
    assert accounts.paused_now == ["tmu"]
