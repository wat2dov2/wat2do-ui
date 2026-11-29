import json
import random
from datetime import date, datetime, timedelta, timezone

import pytest

from services.instagram_sessions import warmup

NOW = datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(warmup, "STATE_DIR", tmp_path / "warmup")
    monkeypatch.setattr(warmup, "_STATE", tmp_path / "warmup/state.json")
    control = warmup.CONTROL.model_copy(
        update={
            "enabled": True,
            "start_date": date(2026, 11, 28),
            "end_date": date(2026, 12, 3),
            "baseline_days": 2,
            "test_schools": ["berkeley", "mit"],
            "control_schools": ["uwo"],
            "start_hour": 11,
            "end_hour": 20,
        }
    )
    monkeypatch.setattr(warmup, "CONTROL", control)


def test_plan_puts_every_school_inside_the_window() -> None:
    planned = warmup.plan(date(2026, 11, 29), ["berkeley", "mit"], random.Random(1))
    assert set(planned) == {"berkeley", "mit"}
    for at in planned.values():
        local = datetime.fromisoformat(at).astimezone(warmup.TORONTO)
        assert local.date() == date(2026, 11, 29)
        assert 11 <= local.hour < 20


def test_due_schools_are_those_past_their_time_and_not_done() -> None:
    day = {
        "planned": {
            "berkeley": (NOW - timedelta(minutes=5)).isoformat(),
            "mit": (NOW - timedelta(hours=1)).isoformat(),
            "brocku": (NOW + timedelta(hours=1)).isoformat(),
            "carleton": (NOW - timedelta(hours=2)).isoformat(),
        },
        "done": {"carleton": "warmed"},
    }
    assert warmup.due_schools(day, NOW) == ["mit", "berkeley"]


def test_active_only_while_enabled_and_inside_the_dates(monkeypatch) -> None:
    assert warmup.active(date(2026, 11, 28))
    assert warmup.active(date(2026, 12, 3))
    assert not warmup.active(date(2026, 12, 4))
    monkeypatch.setattr(warmup, "CONTROL", warmup.CONTROL.model_copy(update={"enabled": False}))
    assert not warmup.active(date(2026, 11, 29))


def test_run_does_nothing_after_the_end_date(monkeypatch) -> None:
    monkeypatch.setattr(warmup, "warm", lambda *_: pytest.fail("warmed after the end"))
    assert warmup.run(now=datetime(2026, 12, 4, 18, tzinfo=timezone.utc)) == []


def test_run_warms_each_due_school_once_and_stops_at_a_challenge(monkeypatch) -> None:
    warmed: list[str] = []

    def warm(school, _rng):
        warmed.append(school)
        return {"school": school, "outcome": "challenge" if school == "berkeley" else "warmed"}

    monkeypatch.setattr(warmup, "warm", warm)
    # Both planned a minute before NOW.
    monkeypatch.setattr(
        warmup,
        "plan",
        lambda _today, schools, _rng: {
            s: (NOW - timedelta(minutes=1)).isoformat() for s in schools
        },
    )
    lines = warmup.run(now=NOW, rng=random.Random(2))
    assert [line["school"] for line in lines] == ["berkeley"]
    # A second run the same day picks up mit, never berkeley again.
    lines = warmup.run(now=NOW + timedelta(minutes=10), rng=random.Random(2))
    assert [line["school"] for line in lines] == ["mit"]
    assert warmed == ["berkeley", "mit"]
    assert warmup.run(now=NOW + timedelta(minutes=20)) == []


def test_warm_leaves_an_account_with_an_open_breaker_alone(monkeypatch) -> None:
    monkeypatch.setattr(warmup.logins, "login_blocked", lambda _a: "its breaker is open")
    monkeypatch.setattr(warmup, "_session", lambda *_: pytest.fail("touched the emulator"))
    line = warmup.warm("berkeley", random.Random(0))
    assert line == {"school": "berkeley", "outcome": "skipped", "why": "its breaker is open"}


def test_warm_reports_a_challenge(monkeypatch) -> None:
    monkeypatch.setattr(warmup.logins, "login_blocked", lambda _a: None)
    monkeypatch.setattr(warmup, "newest_posts", lambda *_: [])

    def challenged(*_args):
        raise warmup.Challenged("Try Again Later")

    monkeypatch.setattr(warmup, "_session", challenged)
    line = warmup.warm("berkeley", random.Random(0))
    assert line["outcome"] == "challenge"
    assert line["shown"] == "Try Again Later"


def test_compare_counts_pushes_before_and_during(tmp_path) -> None:
    def row(account, category, at):
        return json.dumps({"account": account, "category": category, "posted_at": at})

    lines = [
        row("wat2do.berkeley", "post", "2026-11-27T12:00:00-05:00"),
        row("wat2do.berkeley", "subscription_daily_digest", "2026-11-28T19:00:00-05:00"),
        row("wat2do.mit", "post_like", "2026-11-28T19:00:00-05:00"),
        row("wat2do.uwo", "post", "2026-11-26T12:00:00-05:00"),
        row("wat2do.uwo", "post", "2026-11-26T13:00:00-05:00"),
        row("wat2do.uwo", "post", "2026-11-25T13:00:00-05:00"),
    ]
    (tmp_path / "notifications.jsonl").write_text("\n".join(lines) + "\n")
    now = datetime(2026, 11, 29, 0, 0, tzinfo=warmup.TORONTO)
    result = warmup.compare(now, tmp_path)
    assert result["during_days"] == 1.0
    assert result["schools"]["berkeley"] == {"before": 0.5, "during": 1.0}
    assert result["schools"]["mit"] == {"before": 0.0, "during": 0.0}
    # The 11-25 post is before the two-day baseline.
    assert result["schools"]["uwo"] == {"before": 1.0, "during": 0.0}
    assert result["test"] == {"before": 0.25, "during": 0.5}
    assert "berkeley 0.5->1.0" in warmup.comparison_line(result)
