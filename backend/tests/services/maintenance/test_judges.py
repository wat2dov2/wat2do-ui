"""The watchdog's thresholds: each judge against hand-made readings."""

import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlparse

import httpx
import pytest

from core.controlbox import controlbox
from services.maintenance import coverage, judges, readings

CONTROL = controlbox.maintenance.model_copy(
    update={
        "ingestion_day_min_ratio": 0.4,
        "ingestion_silence_minutes": 120,
        "school_dark_min_baseline": 40,
        "school_dark_ratio": 0.1,
        "school_low_ratio": 0.25,
        "school_digest_hours": 26,
        "brave_heartbeat_max_seconds": 600,
        "brave_window_hours": 3,
        "brave_job_failure_ratio": 0.3,
        "brave_job_min_jobs": 5,
        "brave_error_lines_per_hour": 60,
        "following_errors_per_account_hour": 4,
        "recorder_silence_minutes": 90,
        "recorder_user_silence_hours": 14,
        "digest_silence_hours": 30,
        "account_silence_hours": 24,
        "account_silence_excluded": (),
        "dispatch_waiting_max": 20,
        "workflow_window_hours": 6,
        "workflow_failure_ratio": 0.25,
        "workflow_min_runs": 4,
        "queued_run_max_minutes": 45,
        "notification_agent_error_ratio": 0.3,
        "notification_agent_min_reports": 4,
        "runners": ("mac", "scraper"),
        "emulator_restarts_per_day": 6,
        "qemu_cpu_percent": 300,
        "disk_free_gb_yellow": 20,
        "disk_free_gb_red": 10,
        "swap_used_gb_red": 12,
        "app_serials_percent_yellow": 75,
        "app_serials_percent_red": 88,
        "keep_alive_agents": ("io.wat2do.worker",),
        "scheduled_agents": ("io.wat2do.timer",),
        "retry_log_max_minutes": 30,
        "sittings_check_hour": 13,
        "carousels_check_hour": 12,
        "posted_carousel_days": 14,
        "posted_carousel_red_hours": 48,
        "posted_carousel_snapshot_max_hours": 36,
        "trigger_debounce_hours": 2,
        "triggered_runs_per_day": 4,
    }
)
NOW = datetime(2026, 11, 26, 22, 0, tzinfo=timezone.utc)


def _ingestion(**changes):
    reading = {
        "day_now": 2000,
        "day_baseline": [2100, 1900, 2200, 1800, 2000, 2300, 2050],
        "last_item_minutes": 3,
        "wall_retry_hours": 3,
        "no_digest": [],
        "schools": {
            "uwaterloo": {"today": 60, "baseline": [62, 60, 64, 58, 61, 66, 59]},
            "yorku": {"today": 70, "baseline": [72] * 7},
            "berkeley": {"today": 0, "baseline": [6] * 7},
        },
    }
    reading.update(changes)
    return judges.ingestion(reading, CONTROL)


def test_ingestion_at_its_usual_volume_is_green():
    assert _ingestion().status == "green"


def test_a_day_under_its_ratio_of_the_usual_day_is_red():
    assert _ingestion(day_now=700).status == "red"


def test_no_item_for_too_long_is_red():
    assert _ingestion(last_item_minutes=180).status == "red"
    assert _ingestion(last_item_minutes=None).status == "red"


def test_one_school_far_under_its_own_median_is_red():
    # 2026-11-26: uwaterloo got 2 items in a day against its usual 60-96.
    check = _ingestion(
        schools={
            "uwaterloo": {"today": 2, "baseline": [60] * 7},
            "yorku": {"today": 70, "baseline": [72] * 7},
        }
    )
    assert check.status == "red"
    assert "uwaterloo 2 (median 60)" in check.summary


def test_a_school_without_a_digest_is_red_only_when_the_post_sweep_misses_it_too():
    low = {"uwaterloo": {"today": 12, "baseline": [60] * 7}}
    assert _ingestion(schools=low).status == "green"
    check = _ingestion(schools=low, no_digest=["uwaterloo"])
    assert check.status == "red"
    assert "no daily digest for 26 h" in check.summary
    covered = {"uwaterloo": {"today": 40, "baseline": [60] * 7}}
    assert _ingestion(schools=covered, no_digest=["uwaterloo"]).status == "green"


def test_a_low_school_the_agent_is_waiting_on_is_yellow_but_a_dark_one_stays_red():
    low = {"uwaterloo": {"today": 12, "baseline": [60] * 7}}
    waiting = {"uwaterloo": "exam-season drop"}
    check = _ingestion(schools=low, no_digest=["uwaterloo"], waiting=waiting)
    assert check.status == "yellow"
    assert "waiting: exam-season drop" in check.summary
    dark = {"uwaterloo": {"today": 2, "baseline": [60] * 7}}
    assert _ingestion(schools=dark, no_digest=["uwaterloo"], waiting=waiting).status == "red"


def _coverage_day(day, *, final, notified=100, within=96, refusals=0, reads_per_minute=15.0):
    return {
        "day": day,
        "final": final,
        "notified": notified,
        "sweep_first": within - 10,
        "within": within,
        "later": 1,
        "not_seen": notified - within - 1,
        "median_lag_minutes": -42.0,
        "median_notified_after_post_minutes": 300.0,
        "median_swept_after_post_minutes": 250.0,
        "swept": 400,
        "sweep_only": 300,
        "reads": 20000,
        "no_profile": 300,
        "not_rendered": 10,
        "refusals": refusals,
        "queued": 800,
        "reads_per_minute": reads_per_minute,
    }


def _post_sweep(**changes):
    reading = {
        "followed": 20500,
        "reads_hour": 420,
        "reads_day": 9800,
        "due_now": 300,
        "overdue": 900,
        "never_read": 120,
        "reads_per_minute": 7.5,
        "step": 1,
        "lanes": 4,
        "read_delay_seconds": 20.0,
        "refusals_day": 1,
        "refusals_recent": 1,
        "refusal_age_hours": 0.5,
        "wall_retry_hours": 3,
        "coverage": [_coverage_day("2026-11-28", final=True)],
        "digests_off": False,
    }
    reading.update(changes)
    return judges.post_sweep(reading, CONTROL)


def test_a_post_sweep_keeping_up_is_green():
    check = _post_sweep()
    assert check.status == "green"
    assert "420 profiles read in the last hour (7.5/min over 10 min" in check.summary
    assert "step 1: 4 lanes 20.0 s apart" in check.summary
    assert "96.0% of 100 notified posts seen within 12 h" in check.summary
    assert "median lag -42 min" in check.summary
    assert check.summary.endswith("digests on")


def test_a_post_sweep_stalled_while_handles_are_due_is_red():
    stalled = _post_sweep(reads_hour=3, due_now=5000)
    assert stalled.status == "red"
    assert "read 3 profiles in the last hour while 5000 are due" in stalled.summary
    # Nothing due: a quiet hour is not a stall.
    assert _post_sweep(reads_hour=3, due_now=10).status == "green"


def test_a_post_sweep_backlog_is_yellow_then_red():
    assert _post_sweep(overdue=CONTROL.post_sweep_backlog_yellow).status == "yellow"
    backlog = _post_sweep(overdue=CONTROL.post_sweep_backlog_red, never_read=3800)
    assert backlog.status == "red"
    assert "3800 never read" in backlog.summary
    # The pace and coverage stay in the line the agent reads.
    assert "step 1: 4 lanes" in backlog.summary
    assert "within 12 h" in backlog.summary


def test_logged_out_refusals_are_yellow_then_red():
    assert _post_sweep(refusals_day=CONTROL.post_sweep_refusals_yellow).status == "yellow"
    refused = _post_sweep(
        refusals_day=CONTROL.post_sweep_refusals_red,
        refusals_recent=CONTROL.post_sweep_refusals_yellow,
        step=0,
        lanes=2,
    )
    assert refused.status == "red"
    assert "now step 0: 2 lanes" in refused.summary
    assert _post_sweep(refusals_day=None, refusal_age_hours=None, lanes=None).status == "yellow"


def test_a_wall_that_ended_hours_ago_is_yellow_however_many_reads_it_refused():
    calm = CONTROL.post_sweep_refusals_calm_hours
    many = CONTROL.post_sweep_refusals_red * 2
    wall = CONTROL.post_sweep_refusals_yellow
    assert _post_sweep(refusals_day=many, refusals_recent=wall).status == "red"
    # One blank page long after the wall (12-15, 08:23) does not bring the red back.
    assert _post_sweep(refusals_day=many, refusals_recent=wall - 1).status == "yellow"
    ended = _post_sweep(refusals_day=many, refusals_recent=0, refusal_age_hours=calm)
    assert ended.status == "yellow"
    assert f"{many} refused logged-out reads in 24 h, the last {calm:.1f} h ago" in ended.summary
    # A sweep that stopped reading is still red, whatever the refusals' age.
    stalled = _post_sweep(refusals_day=many, refusals_recent=0, reads_hour=3, due_now=5000)
    assert stalled.status == "red"


def test_a_login_wall_the_agent_waits_for_is_yellow_only_while_it_stands():
    walled = {
        "reads_hour": 0,
        "due_now": 5000,
        "refusals_day": CONTROL.post_sweep_refusals_red,
        "refusals_recent": CONTROL.post_sweep_refusals_yellow,
        "refusal_age_hours": 0.2,
    }
    assert _post_sweep(**walled).status == "red"
    waiting = _post_sweep(**walled, wall_waiting="up since 20:35")
    assert waiting.status == "yellow"
    assert "while 5000 are due, waiting: up since 20:35" in waiting.summary
    # The sweep waits hours between its tries of a wall that stands.
    pausing = _post_sweep(**{**walled, "refusal_age_hours": 2.9}, wall_waiting="up since 20:35")
    assert pausing.status == "yellow"
    # No read and no refusal once its longest pause is over: the sweep itself is stuck.
    stuck = _post_sweep(**{**walled, "refusal_age_hours": 3.6}, wall_waiting="up since 20:35")
    assert stuck.status == "red"
    assert stuck.problems[0] == "post sweep read 0 profiles in the last hour while 5000 are due"
    # Reading again: the ended wall's refusals do not start the agent either.
    reading = {**walled, "reads_hour": 420, "refusal_age_hours": 3.6}
    assert _post_sweep(**reading, wall_waiting="up since 20:35").status == "yellow"


def test_the_silence_a_login_wall_causes_is_yellow_only_while_it_stands():
    walled = {"last_item_minutes": 180, "wall_waiting": "up since 20:35"}
    check = _ingestion(**walled, refusal_age_hours=0.2)
    assert check.status == "yellow"
    assert "no Instagram item for 180 min, waiting: up since 20:35" in check.summary
    assert _ingestion(**walled, refusal_age_hours=3.6).status == "red"
    assert _ingestion(last_item_minutes=180, refusal_age_hours=0.2).status == "red"
    assert _ingestion(**walled, refusal_age_hours=0.2, day_now=700).status == "red"


def test_post_sweep_readings_take_the_step_and_the_days_refusals_from_its_state(
    tmp_path, monkeypatch
):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    (tmp_path / "ingestion").mkdir()
    day_ago = NOW.timestamp() - 24 * 3600
    (tmp_path / "ingestion/post_sweep.json").write_text(
        json.dumps(
            {
                "step": 99,
                "changed_at": 0,
                "refusals": [day_ago - 60, day_ago + 60, NOW.timestamp() - 3600],
            }
        )
    )
    waits = tmp_path / "account_waits.json"
    until = (NOW + timedelta(hours=1)).isoformat()
    waits.write_text(json.dumps({"login wall": {"reason": "up since 20:35", "until": until}}))
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", waits)
    context = SimpleNamespace(now=NOW, control=CONTROL)
    monkeypatch.setattr(readings, "NIGHT_SWEEP_LOG", tmp_path / "none.jsonl")
    reading = readings.post_sweep({"post_sweep": {"reads_hour": 5}}, context)
    top = controlbox.post_sweep.steps[-1]
    assert reading == {
        "reads_hour": 5,
        "night_open": False,
        "last_night": None,
        "step": 99,
        "lanes": top.lanes,
        "read_delay_seconds": top.read_delay_seconds,
        "refusals_day": 2,
        "refusals_recent": 1,
        "refusal_age_hours": pytest.approx(1),
        "wall_waiting": "up since 20:35",
        "wall_retry_hours": controlbox.ingestion.fetch_block_longest_pause_seconds / 3600,
        "digests_off": controlbox.instagram_digest.sweep_replaces_digests,
    }


def test_sweep_coverage_totals_only_final_days():
    days = [
        _coverage_day("2026-11-29", final=True, notified=200, within=190, refusals=1),
        _coverage_day("2026-11-30", final=True, notified=100, within=97, refusals=3),
        _coverage_day("2026-12-01", final=False, notified=20, within=1),
    ]
    totals = coverage.totals(days)
    assert totals["final_days"] == 2
    assert (totals["notified"], totals["within"]) == (300, 287)
    assert totals["within_share"] == round(287 / 300, 4)
    assert (totals["refusals_per_day"], totals["max_refusals_day"]) == (2.0, 3)
    assert coverage.totals([])["within_share"] is None


def test_sweep_coverage_summary_and_table_name_the_last_final_day():
    days = [
        _coverage_day("2026-11-29", final=True, notified=200, within=190),
        _coverage_day("2026-11-30", final=False, notified=20, within=1),
    ]
    assert coverage.summary(days).startswith("sweep vs digest 2026-11-29: 95.0% of 200")
    assert "so far" in coverage.summary(days[1:])
    assert coverage.summary([]) == "sweep vs digest: no sightings yet"
    table = coverage.table(days, digests_off=True)
    assert "ON, digests skipped" in table
    assert "2026-11-30  no" in table
    assert "190 of 200 notified posts seen within 12 h (95.0%)" in table
    assert "No final day yet" in coverage.table(days[1:], digests_off=False)


def test_a_school_with_a_small_baseline_is_never_dark():
    check = _ingestion(
        schools={
            "berkeley": {"today": 0, "baseline": [6] * 7},
            "mit": {"today": 0, "baseline": [19] * 7},
        }
    )
    assert check.status == "green"


def _brave(**changes):
    reading = {
        "status": {"paused": False, "accounts_paused": {}, "accounts_missing": {}},
        "heartbeat_age_seconds": 5,
        "jobs": {"digest": {"succeeded": 20, "failed": 1}, "engagement": {"succeeded": 30}},
        "error_lines": 10,
        "log_hours": 1.0,
    }
    reading.update(changes)
    return judges.brave(reading, CONTROL)


def test_a_healthy_brave_worker_is_green():
    assert _brave().status == "green"


def test_an_account_refused_again_and_again_in_an_hour_is_red():
    quiet = judges.following_guard(
        {"refusals_last_hour": {"wat2do.mun": 1}, "tripped": {}}, CONTROL
    )
    assert quiet.status == "green"
    hammered = judges.following_guard(
        {"refusals_last_hour": {"wat2do.sfu": 4, "wat2do.mun": 3}, "tripped": {}}, CONTROL
    )
    assert hammered.status == "red"
    assert hammered.problems == ["wat2do.sfu: 4 refused Following reads in the last hour"]


def test_an_open_breaker_waits_for_a_person_as_yellow():
    check = judges.following_guard(
        {"refusals_last_hour": {}, "tripped": {"wat2do.sfu": "Instagram ended the login"}},
        CONTROL,
    )
    assert check.status == "yellow"
    assert "wat2do.sfu's breaker is open" in check.summary


def test_following_refusals_are_counted_per_account_from_the_log_and_the_guard(
    tmp_path, monkeypatch
):
    import json
    import sqlite3

    monkeypatch.setattr(readings, "BROWSER_STATE", tmp_path)
    log = tmp_path / "worker.stderr.log"
    log.write_text("")
    with sqlite3.connect(tmp_path / "jobs.sqlite3") as db:
        db.execute("create table settings (key text primary key, value text)")
        guard = {
            "refusal_times": [NOW.timestamp() - 60, NOW.timestamp() - 7200],
            "tripped_at": None,
        }
        tripped = {
            "refusal_times": [],
            "tripped_at": 1.0,
            "tripped_reason": "Instagram ended the login",
        }
        db.execute(
            "insert into settings values (?, ?)", ("account_guard:wat2do.udem", json.dumps(guard))
        )
        db.execute(
            "insert into settings values (?, ?)", ("account_guard:wat2do.sfu", json.dumps(tripped))
        )
    context = readings.Context(CONTROL, {}, NOW)
    readings.following_guard(context)  # the first pass only marks where the log ends
    line = "WARNING wat2do::lightpanda::lane: Lightpanda job {} failed for wat2do.sfu: {}\n"
    with log.open("a") as handle:
        handle.write(line.format("a1", "Instagram Following response was not valid JSON"))
        handle.write(line.format("a2", "Instagram Following read failed with HTTP 429"))
        handle.write(line.format("a3", "Lightpanda did not start in time"))
    later = readings.Context(CONTROL, context.state, NOW + timedelta(minutes=30))

    reading = readings.following_guard(later)

    assert reading == {
        "refusals_last_hour": {"wat2do.sfu": 2, "wat2do.udem": 1},
        "tripped": {"wat2do.sfu": "Instagram ended the login"},
    }
    # The brave check in the same pass reads the same new lines.
    assert later.new_log_text(log)[0].count("failed for wat2do.sfu") == 3


def test_a_paused_or_silent_brave_worker_is_red():
    assert _brave(status={"paused": "log in to Instagram in Brave"}).status == "red"
    assert _brave(heartbeat_age_seconds=900).status == "red"
    assert _brave(heartbeat_age_seconds=None).status == "red"


def test_failing_digests_are_red_and_failing_engagement_yellow():
    assert _brave(jobs={"digest": {"succeeded": 3, "failed": 4}}).status == "red"
    assert _brave(jobs={"digest": {"succeeded": 3, "cancelled": 4}}).status == "red"
    assert _brave(jobs={"engagement": {"succeeded": 3, "failed": 4}}).status == "yellow"


def test_too_few_jobs_never_judge_a_failure_rate():
    assert _brave(jobs={"digest": {"succeeded": 1, "failed": 3}}).status == "green"


def test_held_accounts_are_yellow():
    check = _brave(
        status={"paused": False, "accounts_paused": {"wat2do.sfu": "x"}, "accounts_missing": {}}
    )
    assert check.status == "yellow"
    assert "wat2do.sfu" in check.summary


def test_a_burst_of_worker_errors_is_red():
    assert _brave(error_lines=200, log_hours=1.0).status == "red"
    assert _brave(error_lines=200, log_hours=4.0).status == "green"
    assert _brave(error_lines=200, log_hours=0.0).status == "green"


def _recorder(**changes):
    reading = {
        "last_any_minutes": 2,
        "awake_silence_minutes": 2,
        "user_hours": {"0": 0.1, "10": 1.5, "11": 3.0, "12": 0.5},
        "expected_users": [0, 10, 11, 12],
        "digest_hours": 20,
        "dispatch_waiting": 0,
    }
    reading.update(changes)
    return judges.recorder(reading, CONTROL)


def test_a_recorder_hearing_every_user_is_green():
    assert _recorder().status == "green"


def test_a_silent_recorder_or_android_user_is_red():
    assert _recorder(last_any_minutes=120, awake_silence_minutes=120).status == "red"
    assert _recorder(last_any_minutes=None, awake_silence_minutes=None).status == "red"
    check = _recorder(user_hours={"0": 0.1, "10": 1.5, "11": 15.0, "12": 0.5})
    assert check.status == "red"
    assert "Android user 11" in check.summary
    assert _recorder(user_hours={"0": 0.1, "10": 1.5, "11": 3.0}).status == "red"


def test_a_quiet_android_user_the_agent_checked_waits_as_yellow():
    quiet = {"0": 0.1, "10": 1.5, "11": 15.0, "12": 0.5}
    check = _recorder(user_hours=quiet, waiting={"android user 11": "clean, quiet day"})
    assert check.status == "yellow"
    assert "Android user 11 recorded nothing for 15.0 h, waiting: clean, quiet day" in check.summary
    assert _recorder(user_hours=quiet, waiting={"android user 12": "x"}).status == "red"


def test_a_recorder_silent_only_through_the_night_is_green():
    assert _recorder(last_any_minutes=280, awake_silence_minutes=10).status == "green"


def _accounts(**changes):
    reading = {
        "accounts": {
            "wat2do.utsg": {"android_user": 12, "hours": 2.0},
            "wat2do.mit": {"android_user": 12, "hours": 23.0},
            "wat2do.yorku": {"android_user": 0, "hours": 0.2},
        },
        "waiting": {},
    }
    reading.update(changes)
    return judges.account_notifications(reading, CONTROL)


def test_every_account_heard_within_a_day_is_green():
    assert _accounts().status == "green"


def test_one_silent_account_is_red_while_its_android_user_is_not():
    accounts = {
        "wat2do.utsg": {"android_user": 12, "hours": 2.0},
        "wat2do.berkeley": {"android_user": 12, "hours": None},
        "wat2do.mit": {"android_user": 12, "hours": 37.0},
    }
    check = _accounts(accounts=accounts)
    assert check.status == "red"
    assert "wat2do.berkeley (Android user 12) recorded nothing in the recorder's log" in (
        check.problems
    )
    assert "wat2do.mit (Android user 12) recorded nothing for 37 h" in check.problems
    assert not any("utsg" in problem for problem in check.problems)


def test_a_silent_account_waiting_on_tony_is_only_yellow():
    accounts = {"wat2do.sfu": {"android_user": 11, "hours": 60.0}}
    check = _accounts(accounts=accounts, waiting={"wat2do.sfu": "Instagram challenge"})
    assert check.status == "yellow"
    assert "waiting: Instagram challenge" in check.summary


def test_account_readings_skip_excluded_and_expired_waits(tmp_path, monkeypatch):
    import json

    log = tmp_path / "notification-log"
    log.mkdir()
    lines = [
        {"recorded_at": (NOW - timedelta(hours=30)).isoformat(), "account": "wat2do.mit"},
        {"recorded_at": (NOW - timedelta(hours=1)).isoformat(), "account": "wat2do.utsg"},
    ]
    # The newest lines sit in a rotated file: the current one was just started.
    (log / "notifications.jsonl.1").write_text(
        "".join(json.dumps(line) + "\n" for line in lines), encoding="utf-8"
    )
    (log / "notifications.jsonl").write_text("", encoding="utf-8")
    waits = tmp_path / "account_waits.json"
    waits.write_text(
        json.dumps(
            {
                "wat2do.mit": {"reason": "old", "until": (NOW - timedelta(hours=1)).isoformat()},
                "wat2do.sfu": {
                    "reason": "challenge",
                    "until": (NOW + timedelta(hours=5)).isoformat(),
                },
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(readings, "NOTIFICATION_LOG", log)
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", waits)
    emulator = controlbox.instagram_emulator.model_copy(
        update={"android_user_by_school": {"mit": 12, "utsg": 12, "sfu": 11, "upenn": 11}}
    )
    monkeypatch.setattr(readings, "controlbox", SimpleNamespace(instagram_emulator=emulator))
    control = CONTROL.model_copy(update={"account_silence_excluded": ("wat2do.upenn",)})

    reading = readings.account_notifications(readings.Context(control, {}, NOW))

    assert reading["accounts"]["wat2do.mit"] == {"android_user": 12, "hours": 30.0}
    assert reading["accounts"]["wat2do.utsg"]["hours"] == 1.0
    assert reading["accounts"]["wat2do.sfu"]["hours"] is None
    assert "wat2do.upenn" not in reading["accounts"]
    assert reading["waiting"] == {"wat2do.sfu": "challenge"}


def test_night_silence_does_not_count():
    def at(day: int, hour: int, minute: int = 0) -> datetime:
        return datetime(2026, 11, day, hour, minute, tzinfo=readings.TORONTO)

    # 22:53 to 03:41: only the 67 minutes before midnight count.
    assert readings.awake_minutes(at(26, 22, 53), at(27, 3, 41), 8) == 67
    # 02:06 to 09:41: only the 101 minutes after 8:00 count.
    assert readings.awake_minutes(at(14, 2, 6), at(14, 9, 41), 8) == 101
    # A two-day outage loses each night's 8 hours.
    assert readings.awake_minutes(at(17, 12), at(19, 12), 8) == (48 - 16) * 60
    # Daytime silence counts in full.
    assert readings.awake_minutes(at(21, 13, 28), at(21, 15), 8) == 92
    # The fall-back night is 9 elapsed hours, all of them quiet.
    assert readings.awake_minutes(at(1, 0), at(1, 8), 8) == 0
    # A night from 23:00: 22:05 to 00:31 counts only the 55 minutes before 23:00.
    assert readings.awake_minutes(at(11, 22, 5), at(12, 0, 31), 8, 23) == 55
    # Silence that starts inside the evening's quiet counts from 8:00.
    assert readings.awake_minutes(at(11, 23, 30), at(12, 9), 8, 23) == 60
    # Two days lose two 9-hour nights.
    assert readings.awake_minutes(at(17, 12), at(19, 12), 8, 23) == (48 - 18) * 60


def test_no_digest_for_too_long_is_red():
    assert _recorder(digest_hours=31).status == "red"
    assert _recorder(digest_hours=None).status == "red"


def test_waiting_dispatches_are_yellow_then_red():
    assert _recorder(dispatch_waiting=3).status == "yellow"
    assert _recorder(dispatch_waiting=25).status == "red"


def _run(status="completed", conclusion="success", minutes_ago=10):
    return {"status": status, "conclusion": conclusion, "minutes_ago": minutes_ago}


def test_handle_notification_failures_over_the_ratio_are_red():
    healthy = [_run() for _ in range(9)] + [_run(conclusion="failure")]
    assert judges.workflow({"runs": healthy}, CONTROL).status == "green"
    failing = [_run() for _ in range(6)] + [_run(conclusion="failure") for _ in range(4)]
    assert judges.workflow({"runs": failing}, CONTROL).status == "red"


def test_cancelled_and_old_runs_do_not_count():
    runs = (
        [_run(conclusion="cancelled") for _ in range(5)]
        + [_run(conclusion="failure", minutes_ago=600) for _ in range(5)]
        + [_run()]
    )
    assert judges.workflow({"runs": runs}, CONTROL).status == "green"


def test_a_run_stuck_in_the_queue_is_red():
    assert (
        judges.workflow(
            {"runs": [_run(status="queued", conclusion=None, minutes_ago=60)]}, CONTROL
        ).status
        == "red"
    )
    assert (
        judges.workflow(
            {"runs": [_run(status="queued", conclusion=None, minutes_ago=5)]}, CONTROL
        ).status
        == "green"
    )


def test_a_long_queue_that_moves_is_yellow():
    queued = [_run(status="queued", conclusion=None, minutes_ago=120) for _ in range(20)]
    ended = {**_run(minutes_ago=150), "updated_minutes_ago": 20, "agent": True}
    assert judges.workflow({"runs": [*queued, ended]}, CONTROL).status == "yellow"
    # A post run on GitHub's own runners says nothing about the emulator's queue.
    post = {**ended, "agent": False}
    assert judges.workflow({"runs": [*queued, post]}, CONTROL).status == "red"
    stale = {**ended, "updated_minutes_ago": 200}
    assert judges.workflow({"runs": [*queued, stale]}, CONTROL).status == "red"


def test_a_queue_yielding_to_the_sittings_is_yellow():
    queued = [_run(status="queued", conclusion=None, minutes_ago=120) for _ in range(20)]
    check = judges.workflow({"runs": queued, "sweeps_yield_for": ["berkeley"]}, CONTROL)
    assert check.status == "yellow"
    assert "berkeley" in check.summary
    assert judges.workflow({"runs": queued, "sweeps_yield_for": []}, CONTROL).status == "red"


def test_notification_agent_errors_over_the_ratio_are_red():
    assert judges.notification_agent({"reports": 10, "errors": 2}, CONTROL).status == "green"
    assert judges.notification_agent({"reports": 10, "errors": 4}, CONTROL).status == "red"
    assert judges.notification_agent({"reports": 3, "errors": 3}, CONTROL).status == "green"


def test_notification_agent_readings_count_a_dispatch_by_its_newest_run(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    (tmp_path / "notification-agent").mkdir()

    def row(minutes_ago, case, received="2026-11-26T20:00:00+00:00", sender="a"):
        return json.dumps(
            {
                "school": "ottawa",
                "category": "direct_v2_text",
                "sender": sender,
                "received_at": received,
                "ended": (NOW - timedelta(minutes=minutes_ago)).isoformat(),
                "report": {"case": case},
            }
        )

    rows = [
        # Hit a usage limit twice, then a rerun handled it: not an error.
        row(90, "error"),
        row(60, "error"),
        row(30, "F"),
        # Another sender's dispatch still failing on its newest run.
        row(80, "F", sender="b"),
        row(20, "error", sender="b"),
        # Outside the window.
        row(8 * 60, "error", sender="c"),
    ]
    local = NOW.astimezone(readings.TORONTO)
    (tmp_path / f"notification-agent/{local.date().isoformat()}.jsonl").write_text(
        "\n".join(rows) + "\n"
    )
    context = SimpleNamespace(now=NOW, local=local, control=CONTROL)
    assert readings.notification_agent(context) == {"reports": 2, "errors": 1}


def test_an_offline_or_missing_runner_is_red():
    assert judges.runners({"mac": "online", "scraper": "online"}, CONTROL).status == "green"
    assert judges.runners({"mac": "online", "scraper": "offline"}, CONTROL).status == "red"
    assert judges.runners({"mac": "online"}, CONTROL).status == "red"


def _emulator(**changes):
    reading = {
        "adb_state": "device",
        "missing_logins": [],
        "qemu_cpu_percent": 80.0,
        "restarts_24h": 0,
    }
    reading.update(changes)
    return judges.emulator(reading, CONTROL)


def test_emulator_checks():
    assert _emulator().status == "green"
    assert _emulator(adb_state="offline").status == "red"
    check = _emulator(missing_logins=["wat2do.mcgill"])
    assert check.status == "red"
    assert "wat2do.mcgill" in check.summary
    waiting = _emulator(waiting_logins={"wat2do.sfu": "checkpoint, Tony must clear it"})
    assert waiting.status == "yellow"
    assert "wat2do.sfu" in waiting.summary
    assert _emulator(restarts_24h=2).status == "yellow"
    assert _emulator(restarts_24h=7).status == "red"
    assert _emulator(qemu_cpu_percent=520.0).status == "yellow"
    assert _emulator(qemu_cpu_percent=None).status == "green"


def test_disk_and_swap_thresholds():
    assert judges.host({"disk_free_gb": 40, "swap_used_gb": 6}, CONTROL).status == "green"
    assert judges.host({"disk_free_gb": 15, "swap_used_gb": 6}, CONTROL).status == "yellow"
    assert judges.host({"disk_free_gb": 8, "swap_used_gb": 6}, CONTROL).status == "red"
    assert judges.host({"disk_free_gb": 40, "swap_used_gb": 13}, CONTROL).status == "red"


def test_app_serials_ask_for_a_restart_before_they_run_out():
    def check(used, stopped=False):
        return judges.app_serials({"used_percent": used, "system_events_stopped": stopped}, CONTROL)

    assert check(56.2).status == "green"
    assert check(75.0).status == "yellow"
    assert check(88.0).status == "red"
    assert check(None).status == "yellow"
    # After they run out the number starts over, so only the stopped app shows it.
    assert check(24.0, stopped=True).status == "red"
    assert not any(check(used).triggers for used in (56.2, 75.0, 88.0, None))


def test_app_serials_reads_the_newest_check_in(monkeypatch):
    outputs = {
        "/usr/bin/log": "x CHECKIN:0x0-0x7fffffff 1 (null)\nx CHECKIN:0x0-0x80000000 2 (null)\n",
        "ps": "Ss   /usr/libexec/logd\nT    /System/Library/CoreServices/System Events.app"
        "/Contents/MacOS/System Events\n",
    }
    context = readings.Context(CONTROL, {}, NOW)
    monkeypatch.setattr(context, "run", lambda command, **_: outputs[command[0]])
    assert readings.app_serials(context) == {"used_percent": 50.0, "system_events_stopped": True}
    outputs.update({"/usr/bin/log": "", "ps": "S    /Applications/System Events\n"})
    assert readings.app_serials(context) == {"used_percent": None, "system_events_stopped": False}


def _agents(worker=None, timer=None, retry_minutes=5, blocked=None):
    return judges.launch_agents(
        {
            "agents": {
                "io.wat2do.worker": worker or {"loaded": True, "pid": 10, "last_exit": None},
                "io.wat2do.timer": timer or {"loaded": True, "pid": None, "last_exit": 0},
            },
            "retry_log_minutes": retry_minutes,
            "retry_blocked": blocked,
        },
        CONTROL,
    )


def test_launch_agents():
    assert _agents().status == "green"
    assert _agents(worker={"loaded": True, "pid": None, "last_exit": -15}).status == "red"
    assert _agents(worker={"loaded": False, "pid": None, "last_exit": None}).status == "red"
    assert _agents(timer={"loaded": False, "pid": None, "last_exit": None}).status == "red"
    assert _agents(timer={"loaded": True, "pid": None, "last_exit": 1}).status == "yellow"
    assert _agents(retry_minutes=45).status == "red"
    assert _agents(blocked="the Instagram browser worker is paused").status == "red"


def _sittings(**changes):
    reading = {"hour": 14, "sat": [], "due": ["tmu"], "failed_moves": 0, "resting": {}}
    return judges.sittings({**reading, **changes}, CONTROL)


def test_sittings_are_judged_only_after_their_hour():
    assert _sittings(hour=10).status == "green"
    assert _sittings().status == "red"
    assert _sittings(sat=["tmu"], due=[], failed_moves=3).status == "yellow"


def test_a_day_with_no_carousel_to_post_or_finish_needs_no_sitting():
    # 2026-12-21: every school's draft was empty, so no school had anything to do.
    assert _sittings(due=[]).status == "green"


def _carousels(**changes):
    reading = {
        "hour": 15,
        "statuses": {"published": 20, "empty": 3},
        "to_post": [],
        "failures": [],
        "music_failed": 0,
        "story_failed": 0,
    }
    reading.update(changes)
    return judges.carousels(reading, CONTROL)


def test_carousels():
    assert _carousels().status == "green"
    nothing_posted = {"statuses": {"ready_for_review": 20}, "to_post": ["tmu", "utsg"]}
    assert _carousels(**nothing_posted).status == "red"
    assert _carousels(**nothing_posted, hour=10).status == "green"
    # Posted one school after the other, the rest are only counted.
    waiting_their_turn = _carousels(to_post=["tmu", "utsg"])
    assert waiting_their_turn.status == "green"
    assert "2 drafts still to post" in waiting_their_turn.summary
    by_hand = _carousels(posted_by_hand=True, statuses={"ready_for_review": 20})
    assert by_hand.status == "yellow"
    assert "posting is by hand; 20 drafts wait in review" in by_hand.summary
    failed = _carousels(
        failures=[{"school": "brocku", "error": "Server error 500 rendering a slide"}]
    )
    assert failed.status == "red"
    assert "brocku" in failed.summary
    assert _carousels(music_failed=1).status == "yellow"


def test_a_draft_that_missed_its_turn_is_a_problem_and_a_thin_one_is_not():
    # Tony, 2027-01-01: drafts post themselves again, from two featured events on.
    missed = _carousels(failures=[{"school": "tmu", "error": None}])
    assert missed.status == "red"
    assert "tmu carousel was ready but not posted" in missed.summary
    left = [{"school": "tmu", "error": None, "reason": "Tony looks at the composer"}]
    assert _carousels(waiting=left).status == "yellow"
    # Only drafts with fewer than two events: nothing to post, so nothing missing.
    assert _carousels(statuses={"ready_for_review": 8, "empty": 30}).status == "green"


def test_a_carousel_failing_on_its_token_is_left_to_the_token_check():
    token = {
        "school": "mcgill",
        "error": "Error validating access token: The session has been invalidated",
    }
    assert _carousels(failures=[token]).status == "green"


def test_a_failed_carousel_waiting_on_tony_is_yellow():
    waiting = _carousels(
        waiting=[{"school": "utsg", "error": "Only photo or video", "reason": "Tony retries"}]
    )
    assert waiting.status == "yellow"
    assert "utsg carousel failed: Only photo or video, waiting: Tony retries" in waiting.summary


def test_a_failed_carousel_in_account_waits_moves_to_waiting(tmp_path, monkeypatch):
    import json

    waits = tmp_path / "account_waits.json"
    waits.write_text(
        json.dumps(
            {
                "utsg carousel": {
                    "reason": "Tony retries",
                    "until": (NOW + timedelta(hours=5)).isoformat(),
                },
                "wlu carousel": {"reason": "old", "until": (NOW - timedelta(hours=1)).isoformat()},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", waits)
    monkeypatch.setattr(readings, "_ready_drafts", lambda context: (["tmu"], ["ubc"]))
    # Shared in the app and never found on Instagram: no longer a ready draft, so without
    # this nobody would hear of it. ubc's sitting still has its turn.
    sat = {"sat": ["uqam", "mcgill"]}
    monkeypatch.setattr(readings, "_sitting_day", lambda context: sat)
    claims = {"uqam": {"share_tapped_at": "x"}, "mcgill": {}, "ubc": {"share_tapped_at": "x"}}
    # Claimed for longer than a sitting takes: sfu's sitting was killed before it wrote down
    # its claim, so no sitting knows of it; mcgill's could not be handed back.
    claimed = ["sfu", "mcgill", "uqam", "ubc"]
    monkeypatch.setattr(readings.hand_post, "prepared", claims.get)
    utsg = {"school": "utsg", "error": "Only photo or video"}
    wlu = {"school": "wlu", "error": "Only photo or video"}
    rows = {
        "batch_statuses": {"failed": 2},
        "batch_failures": [utsg, wlu],
        "batches_claimed": claimed,
        "music_failed": 0,
        "story_failed": 0,
    }

    reading = readings.carousels(rows, readings.Context(CONTROL, {}, NOW))

    assert reading["failures"] == [
        wlu,
        {"school": "tmu", "error": None},
        {"school": "mcgill", "error": readings.STUCK},
        {"school": "uqam", "error": readings.NEVER_FOUND},
        {"school": "sfu", "error": readings.STUCK},
    ]
    assert reading["waiting"] == [{**utsg, "reason": "Tony retries"}]
    assert reading["to_post"] == ["ubc"]


def _drafts_read(monkeypatch, tmp_path, at, *, through_api, sat=(), by_hand=False, late=()):
    """What the watchdog reads of tmu, utsg and ubc's ready drafts at ``at``; utsg rests, and
    the ``late`` ones have had too few events in time since noon."""
    import json

    asked = []

    def postable(moment, drafted_before=None):
        asked.append((moment, drafted_before))
        return {"tmu", "utsg", "ubc"} - (set(late) if moment.hour >= 12 else set())

    local = at.astimezone(readings.TORONTO)
    (tmp_path / "instagram-sittings").mkdir(exist_ok=True)
    (tmp_path / "instagram-sittings/sat.json").write_text(
        json.dumps({local.date().isoformat(): {"sat": list(sat)}}), encoding="utf-8"
    )
    monkeypatch.setattr(readings, "STATE", tmp_path)
    monkeypatch.setattr(readings.notification, "resting", lambda now: {"utsg": {}})
    monkeypatch.setattr(readings.sitting, "postable_drafts", postable)
    publishing = controlbox.instagram_publishing.model_copy(
        update={"post_through_api": through_api, "post_drafts_automatically": not by_hand}
    )
    control = controlbox.model_copy(update={"instagram_publishing": publishing})
    monkeypatch.setattr(readings, "controlbox", control)
    return readings._ready_drafts(readings.Context(CONTROL, {}, at)), asked


def test_in_the_app_a_draft_missed_its_turn_once_its_school_sat(monkeypatch, tmp_path):
    noon = datetime(2027, 1, 2, 12, 30, tzinfo=readings.TORONTO)
    read, asked = _drafts_read(monkeypatch, tmp_path, noon, through_api=False, sat=["tmu"])
    assert read == (["tmu"], ["ubc"])
    opening = datetime(2027, 1, 2, 9, 30, tzinfo=readings.TORONTO)
    assert asked == [(noon, None), (opening, None)]
    # Once the emulator's hours are over no sitting is left to post it.
    night = noon.replace(hour=readings.controlbox.instagram_emulator.action_end_hour)
    read, _ = _drafts_read(monkeypatch, tmp_path, night, through_api=False)
    assert read == (["tmu", "ubc"], [])


def test_a_draft_whose_events_came_too_close_before_its_turn_missed_it(monkeypatch, tmp_path):
    # Ready at 9:30, but the schools before it took until its second event was too soon.
    noon = datetime(2027, 1, 2, 12, 30, tzinfo=readings.TORONTO)
    read, _ = _drafts_read(monkeypatch, tmp_path, noon, through_api=False, late=["ubc"])
    assert read == (["ubc"], ["tmu"])
    night = noon.replace(hour=readings.controlbox.instagram_emulator.action_end_hour)
    read, _ = _drafts_read(monkeypatch, tmp_path, night, through_api=False, late=["ubc"])
    assert read == (["tmu", "ubc"], [])


def test_through_the_api_a_draft_missed_its_turn_at_the_check_hour(monkeypatch, tmp_path):
    noon = datetime(2027, 1, 2, 12, 30, tzinfo=readings.TORONTO)
    read, asked = _drafts_read(monkeypatch, tmp_path, noon, through_api=True)
    assert read == (["tmu", "ubc"], [])
    # Judged on what the morning post could put up, and on the drafts it found.
    morning = datetime(2027, 1, 2, 9, 35, tzinfo=readings.TORONTO)
    assert asked == [(morning, morning)]
    read, _ = _drafts_read(monkeypatch, tmp_path, noon.replace(hour=10), through_api=True)
    assert read == ([], ["tmu", "ubc"])


def test_drafts_that_wait_for_a_person_never_miss_a_turn(monkeypatch, tmp_path):
    noon = datetime(2027, 1, 2, 12, 30, tzinfo=readings.TORONTO)
    read, asked = _drafts_read(monkeypatch, tmp_path, noon, through_api=True, by_hand=True)
    assert (read, asked) == (([], []), [])


def _unlisted(school="brocku", date="2026-12-04", **changes):
    row = {
        "school": school,
        "date": date,
        "permalink": f"https://www.instagram.com/p/{school}{date[-2:]}/",
        "hours": 100.0,
        "snapshot_hours": 5.0,
        "after_snapshot": False,
        "beyond_list": False,
        "waiting": None,
    }
    row.update(changes)
    return row


def _posted(*unlisted, listed=250):
    return judges.posted_carousels({"listed": listed, "unlisted": list(unlisted)}, CONTROL)


def test_every_posted_carousel_still_on_instagram_is_green():
    check = _posted()
    assert check.status == "green"
    assert check.summary == "250 carousels posted in the last 14 days are on Instagram"


def test_a_posted_carousel_gone_from_instagram_is_yellow_then_red():
    # 2026-12-08: wat2do.brocku's 12-04 carousel was deleted about a day after it went up.
    gone = _posted(_unlisted())
    assert gone.status == "red"
    assert gone.summary == (
        "brocku 2026-12-04 carousel is no longer on Instagram: "
        "https://www.instagram.com/p/brocku04/"
    )
    assert gone.triggers
    fresh = _posted(_unlisted(school="mun", date="2026-12-07", hours=26.0))
    assert fresh.status == "yellow"
    assert "mun 2026-12-07 carousel is no longer on Instagram" in fresh.summary
    both = _posted(_unlisted(), _unlisted(school="mun", date="2026-12-07", hours=26.0))
    assert both.status == "red"
    assert len(both.problems) == 2


def test_a_carousel_posted_since_its_accounts_last_read_waits_for_the_next_one():
    assert _posted(_unlisted(hours=3.0, after_snapshot=True)).status == "green"


def test_an_account_with_a_stale_or_no_post_list_is_named_but_not_missing():
    check = _posted(
        _unlisted(school="upenn", date="2026-12-02", snapshot_hours=150.4, after_snapshot=True),
        _unlisted(school="upenn", date="2026-12-01", snapshot_hours=150.4),
        _unlisted(school="mcgill", snapshot_hours=None, after_snapshot=True),
    )
    assert check.status == "green"
    assert check.problems == []
    assert check.summary == (
        "250 carousels posted in the last 14 days are on Instagram; "
        "can't verify mcgill (never read), upenn (posts last read 150 h ago)"
    )


def test_a_carousel_older_than_its_accounts_newest_posts_cannot_be_checked():
    check = _posted(_unlisted(beyond_list=True), _unlisted(school="mun", date="2026-12-01"))
    assert check.status == "red"
    assert check.problems == [
        "mun 2026-12-01 carousel is no longer on Instagram: https://www.instagram.com/p/mun01/"
    ]
    assert check.summary.endswith("; can't verify brocku 2026-12-04 (older than its newest posts)")


def test_a_gone_carousel_waiting_on_tony_is_yellow():
    check = _posted(_unlisted(waiting="deleted on purpose"))
    assert check.status == "yellow"
    assert check.summary == (
        "brocku 2026-12-04 carousel is no longer on Instagram: "
        "https://www.instagram.com/p/brocku04/, waiting: deleted on purpose"
    )


def test_posted_carousel_readings_take_waits_by_school_and_date(tmp_path, monkeypatch):
    import json

    waits = tmp_path / "account_waits.json"
    waits.write_text(
        json.dumps(
            {
                "mun carousel 2026-11-25": {
                    "reason": "French carousel deleted on purpose",
                    "until": (NOW + timedelta(hours=5)).isoformat(),
                },
                "sfu carousel 2026-11-28": {
                    "reason": "old",
                    "until": (NOW - timedelta(hours=1)).isoformat(),
                },
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", waits)
    mun = {key: value for key, value in _unlisted("mun", "2026-11-25").items() if key != "waiting"}
    sfu = {key: value for key, value in _unlisted("sfu", "2026-11-28").items() if key != "waiting"}
    rows = {"posted_carousels": {"listed": 12, "unlisted": [mun, sfu]}}

    reading = readings.posted_carousels(rows, readings.Context(CONTROL, {}, NOW))

    assert reading == {
        "listed": 12,
        "unlisted": [
            {**mun, "waiting": "French carousel deleted on purpose"},
            {**sfu, "waiting": None},
        ],
    }


def _discord(**changes):
    reading = {"servers": 3, "without_club": [], "minutes": 4.0, **changes}
    return judges.discord(reading, CONTROL)


def test_discord():
    assert _discord().status == "green"
    unknown = _discord(without_club=["Chess Club", "Film Club"])
    assert unknown.status == "red"
    assert "Chess Club, Film Club" in unknown.summary
    assert _discord(minutes=None).status == "red"
    assert _discord(minutes=CONTROL.discord_silence_minutes + 1).status == "red"
    # Before any server has a club there is nothing to read for one.
    assert _discord(servers=0, minutes=None).status == "green"


def _site_files(answer, monkeypatch):
    """The check against a site whose files answer `answer(request, content_type)`."""

    def respond(request):
        return answer(request, CONTROL.site_files[str(request.url)])

    monkeypatch.setattr(httpx, "HTTPTransport", lambda **_: httpx.MockTransport(respond))
    return judges.site_files(readings.site_files(readings.Context(CONTROL, {}, NOW)), CONTROL)


def test_site_files(monkeypatch):
    def served(_request, content_type):
        return httpx.Response(200, headers={"content-type": f"{content_type}; charset=utf-8"})

    def without_pictures(request, content_type):
        """The site on 2027-01-01, with no CloudFront rule for its pictures."""
        if request.url.path.startswith(("/images/", "/icons/")):
            return httpx.Response(404, headers={"content-type": "text/html; charset=utf-8"})
        return served(request, content_type)

    def page(_request, _content_type):
        return httpx.Response(200, headers={"content-type": "text/html; charset=utf-8"})

    def silent(request, _content_type):
        raise httpx.ConnectTimeout("no answer", request=request)

    assert _site_files(served, monkeypatch).status == "green"
    gone = _site_files(without_pictures, monkeypatch)
    assert gone.status == "red"
    assert len(gone.problems) == 2
    assert all("answered 404" in problem for problem in gone.problems)
    wrong_type = _site_files(page, monkeypatch)
    assert wrong_type.status == "red"
    assert "answered text/html, not image/png" in wrong_type.summary
    unanswered = _site_files(silent, monkeypatch)
    assert unanswered.status == "red"
    assert "gave no answer" in unanswered.summary


def test_site_files_are_a_picture_an_icon_and_the_manifest_of_this_repository():
    paths = [urlparse(url).path for url in CONTROL.site_files]
    assert any(path.startswith("/images/") for path in paths)
    assert any(path.startswith("/icons/") for path in paths)
    assert "/manifest.json" in paths
    public = Path(__file__).resolve().parents[4] / "frontend/public"
    for path in paths:
        assert (public / path.lstrip("/")).is_file(), path


def _follows(**changes):
    reading = {
        "unsynced": [],
        "unsynced_count": 0,
        "gone": [],
        "gone_count": 0,
        "claimed_not_followed": [],
        "unfollow_count": 0,
        "backlog_count": 0,
        "logos_missing": [],
        "logos_missing_count": 0,
        "logos_read_day": 0,
    }
    reading.update(changes)
    return judges.follows(reading, CONTROL)


def test_only_schools_with_an_account_on_the_emulator_count_as_unsynced(monkeypatch):
    # 2027-01-01: a crawl filed 6 clubs under 4 schools without an account, and the watchdog
    # called their 695 other clubs missing from a follow queue the club sync never fills.
    asked = []
    monkeypatch.setattr(readings, "_query", lambda sql, _context: asked.append(sql) or {})
    readings.database(readings.Context(CONTROL, {}, NOW))
    assert "select distinct school_id from instagram_follow_candidates" not in asked[0]
    schools = "school_id in (select id from schools where slug in ("
    listed = [part.split("))")[0] for part in asked[0].split(schools)[1:]]
    assert len(listed) == 2
    for slugs in listed:
        assert set(slugs.replace("'", "").split(", ")) == set(
            controlbox.instagram_emulator.android_user_by_school
        )


def test_follows():
    assert _follows().status == "green"
    unsynced = _follows(unsynced=["carleton @afghanstudents_carleton"], unsynced_count=1)
    assert unsynced.status == "red"
    assert "afghanstudents_carleton" in unsynced.summary
    assert _follows(claimed_not_followed=["uwo @club (rejected)"]).status == "red"
    assert _follows(gone=["columbia @columbiaubadminton"], gone_count=236).status == "yellow"
    assert _follows(unfollow_count=14).status == "yellow"
    assert _follows(backlog_count=3).status == "yellow"
    assert _follows(followed_without_club=2).status == "red"
    few = CONTROL.club_logo_missing_max
    assert _follows(logos_missing=["uwo @club"], logos_missing_count=few).status == "green"
    logos = _follows(logos_missing=["uwo @club"], logos_missing_count=few + 1)
    assert logos.status == "red"
    assert "uwo @club" in logos.summary
    in_turn = _follows(
        logos_missing=["uwo @club"], logos_missing_count=few + 1, logos_read_day=few + 1
    )
    assert in_turn.status == "yellow"
    assert "waiting their turn" in in_turn.summary
    waiting = _follows(claimed_waiting={"uwo @club (rejected)": "club blocked wat2do.uwo"})
    assert waiting.status == "yellow"
    assert "club blocked wat2do.uwo" in waiting.summary


def test_a_claimed_club_in_account_waits_is_waiting_not_red(tmp_path, monkeypatch):
    import json

    waits = tmp_path / "account_waits.json"
    waits.write_text(
        json.dumps(
            {
                "uwo @club": {"reason": "blocked", "until": (NOW + timedelta(hours=5)).isoformat()},
                "uwo @old": {"reason": "old", "until": (NOW - timedelta(hours=1)).isoformat()},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", waits)
    rows = {"follows": {"claimed_not_followed": ["uwo @club (rejected)", "uwo @old (unfollow)"]}}

    reading = readings.follows(rows, readings.Context(CONTROL, {}, NOW))

    assert reading["claimed_not_followed"] == ["uwo @old (unfollow)"]
    assert reading["claimed_waiting"] == {"uwo @club (rejected)": "blocked"}


def test_a_club_the_logo_lane_read_after_it_was_added_is_not_a_missing_logo(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    monkeypatch.setattr(readings, "ACCOUNT_WAITS", tmp_path / "account_waits.json")
    (tmp_path / "ingestion").mkdir()
    (tmp_path / "ingestion/club_logos.json").write_text(
        json.dumps(
            {
                "avatar": 200.0,
                "stale": 50.0,
                "today": NOW.timestamp() - 23 * 3600,
                "yesterday": NOW.timestamp() - 25 * 3600,
            }
        ),
        encoding="utf-8",
    )
    clubs = [
        {"club": "uwo @avatar", "handle": "avatar", "created": 100.0},
        {"club": "uwo @stale", "handle": "stale", "created": 100.0},
        {"club": "uwo @unread", "handle": "unread", "created": None},
    ]
    rows = {"follows": {"logo_less_clubs": clubs}}

    reading = readings.follows(rows, readings.Context(CONTROL, {}, NOW))

    assert reading["logos_missing"] == ["uwo @stale", "uwo @unread"]
    assert reading["logos_missing_count"] == 2
    assert reading["logos_read_day"] == 1
    assert "logo_less_clubs" not in reading


def test_token_problems_are_red_but_never_start_the_agent():
    check = judges.graph_tokens(
        {
            "token_problems": [{"account": "mcgill", "problem": "token invalid"}],
            "stale_snapshots": [],
        },
        CONTROL,
    )
    assert check.status == "red"
    assert not check.triggers
    assert judges.due_triggers([check], {}, 0, NOW, CONTROL) == []


def _status(
    school, status="clear", hours=3.0, warnings=(), headline="Your profile meets all our guidelines"
):
    return {
        "school": school,
        "status": status,
        "headline": headline,
        "warnings": list(warnings),
        "hours": hours,
    }


def test_every_account_read_clear_today_is_green():
    check = judges.account_status(
        {"latest": [_status("tmu"), _status("uwaterloo")], "accounts": ["tmu", "uwaterloo"]},
        CONTROL.model_copy(update={"account_status_max_age_hours": 36}),
    )
    assert check.status == "green"
    assert check.summary == "2 accounts clear"


def test_a_restricted_account_is_red_but_never_starts_the_agent():
    check = judges.account_status(
        {
            "latest": [
                _status("tmu"),
                _status(
                    "mcgill",
                    "restricted",
                    warnings=["Features"],
                    headline="Some features are limited",
                ),
            ],
            "accounts": ["mcgill", "tmu"],
        },
        CONTROL.model_copy(update={"account_status_max_age_hours": 36}),
    )
    assert check.status == "red"
    assert check.problems == ["wat2do.mcgill is restricted (Features): Some features are limited"]
    assert not check.triggers
    assert judges.due_triggers([check], {}, 0, NOW, CONTROL) == []


def test_an_unclear_old_or_missing_read_is_yellow():
    check = judges.account_status(
        {
            "latest": [_status("tmu", "unknown"), _status("yorku", hours=40)],
            "accounts": ["queensu", "tmu", "yorku"],
        },
        CONTROL.model_copy(update={"account_status_max_age_hours": 36}),
    )
    assert check.status == "yellow"
    assert check.problems == [
        "wat2do.tmu's Account Status could not be read clearly: "
        "Your profile meets all our guidelines",
        "2 accounts' Account Status not read in 36 h: queensu, yorku",
    ]


def test_claude_logins():
    assert judges.claude_logins({"main": "ok", "second": "ok"}, CONTROL).status == "green"
    check = judges.claude_logins({"main": "limited (resets 5am)", "second": "ok"}, CONTROL)
    assert check.status == "yellow"
    assert "main" in check.summary
    both = judges.claude_logins({"main": "limited (resets 5am)", "second": "logged out"}, CONTROL)
    assert both.status == "red"
    assert "main" in both.summary and "second" in both.summary


def test_an_expired_claude_login_reads_as_logged_out():
    printed = {
        "is_error": True,
        "result": "Failed to authenticate: this login reached its time limit and cannot be renewed.",
    }
    result = subprocess.CompletedProcess([], 1, "", "")
    assert readings._probe_answer(printed, result) == "logged out"


def test_worst_and_unreadable():
    checks = [judges.verdict("a", []), judges.unreadable("b", "TimeoutExpired")]
    assert judges.worst(checks) == "yellow"
    assert judges.worst([*checks, judges.verdict("c", ["down"])]) == "red"
    assert judges.worst([]) == "green"


def test_a_red_check_starts_the_agent_at_most_once_per_debounce_window():
    red = judges.verdict("brave", ["worker paused"])
    green = judges.verdict("host", [])
    assert judges.due_triggers([red, green], {}, 0, NOW, CONTROL) == ["brave"]
    recent = {"brave": (NOW - timedelta(minutes=90)).isoformat()}
    assert judges.due_triggers([red], recent, 1, NOW, CONTROL) == []
    old = {"brave": (NOW - timedelta(hours=2)).isoformat()}
    assert judges.due_triggers([red], old, 1, NOW, CONTROL) == ["brave"]


def test_no_early_run_once_the_days_extra_runs_are_spent():
    red = judges.verdict("brave", ["worker paused"])
    assert judges.due_triggers([red], {}, 4, NOW, CONTROL) == []


def test_post_sweep_state_from_before_the_step_ramp_reads_as_none(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    (tmp_path / "ingestion").mkdir()
    (tmp_path / "ingestion/post_sweep.json").write_text(
        json.dumps({"lanes": 2, "changed_at": 0, "refusals": []})
    )
    reading = readings.post_sweep({"post_sweep": {}}, SimpleNamespace(now=NOW, control=CONTROL))
    assert (reading["step"], reading["lanes"], reading["refusals_day"]) == (None, None, None)


def test_inside_the_night_window_the_post_sweep_reads_the_nights_step_and_last_night(
    tmp_path, monkeypatch
):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    monkeypatch.setattr(readings, "NIGHT_SWEEP_LOG", tmp_path / "night-sweep.jsonl")
    (tmp_path / "ingestion").mkdir()
    night = {"started_at": 0, "ends_at": 1, "step": 3, "changed_at": 0}
    (tmp_path / "ingestion/post_sweep.json").write_text(
        json.dumps({"step": 1, "changed_at": 0, "refusals": [], "night": night})
    )
    report = {
        "morning": "2026-11-30",
        "final": True,
        "followed": 100,
        "read": 99,
        "share": 0.99,
        "refusals": 0,
        "reads_per_minute": 41.5,
        "posts_queued": 30,
        "below_target": ["upenn"],
    }
    (tmp_path / "night-sweep.jsonl").write_text(json.dumps(report) + "\n")
    reading = readings.post_sweep({"post_sweep": {}}, SimpleNamespace(now=NOW, control=CONTROL))
    nightly = controlbox.post_sweep.night.steps[3]
    assert reading["night_open"] is True
    assert (reading["lanes"], reading["read_delay_seconds"]) == (
        nightly.lanes,
        nightly.read_delay_seconds,
    )
    assert reading["last_night"].startswith("night pass 2026-11-30: 99 of 100")
    check = _post_sweep(night_open=True, last_night=reading["last_night"])
    assert "night step 1" in check.summary
    assert "under 95%: upenn" in check.summary


def _title_svgs(age: float | None = 2, *waiting: float, limited: str | None = None) -> judges.Check:
    reading = {
        "age_minutes": age,
        "limited": limited,
        "waiting": [
            {"id": index, "school": "utsc", "title": "Smash", "minutes": minutes, "problem": None}
            for index, minutes in enumerate(waiting)
        ],
    }
    return judges.title_svgs(reading, CONTROL)


def test_featured_events_drawn_or_just_featured_are_green():
    assert _title_svgs().status == "green"
    assert _title_svgs(2, CONTROL.title_svg_yellow_minutes - 1).status == "green"


def test_a_featured_event_without_a_drawing_is_yellow_then_red():
    assert _title_svgs(2, CONTROL.title_svg_yellow_minutes + 1).status == "yellow"
    late = _title_svgs(2, CONTROL.title_svg_red_minutes + 1, limited="weekly limit")
    assert late.status == "red"
    assert "weekly limit" in late.summary
    many = [CONTROL.title_svg_yellow_minutes + 1] * (CONTROL.title_svg_red_count + 1)
    assert _title_svgs(2, *many).status == "red"


def test_a_title_worker_with_no_or_an_old_status_is_red():
    assert _title_svgs(None).status == "red"
    assert _title_svgs(CONTROL.title_svg_status_max_minutes + 1).status == "red"


def test_title_svg_readings_come_from_the_workers_status_file(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    (tmp_path / "ingestion").mkdir()
    context = SimpleNamespace(now=NOW)
    assert readings.title_svgs(context) == {"age_minutes": None, "limited": None, "waiting": []}
    ten_ago = (NOW - timedelta(minutes=10)).isoformat().replace("+00:00", ".123456789Z")
    (tmp_path / "ingestion/title_svgs.json").write_text(
        json.dumps(
            {
                "checked_at": ten_ago,
                "limited": None,
                "waiting": [
                    {"id": 7, "school": "utsc", "title": "Smash", "since": ten_ago, "problem": "x"}
                ],
            }
        )
    )
    reading = readings.title_svgs(context)
    assert round(reading["age_minutes"]) == 10
    assert reading["waiting"] == [
        {
            "id": 7,
            "school": "utsc",
            "title": "Smash",
            "minutes": reading["age_minutes"],
            "problem": "x",
        }
    ]


def _source_checks(age: float = 20, **changes) -> judges.Check:
    def kind(**numbers):
        return {
            "last_asked_at": "2026-11-26T10:00:00Z",
            "asked": 300,
            "unclear": 5,
            "waiting": 4,
            "held": 0,
            "gone": 12,
            "gone_today": 1,
            "due": 40,
            "overdue": 0,
            "hold": None,
            **numbers,
        }

    status = {
        "hide_gone": True,
        "kinds": {name: kind(**changes.pop(name, {})) for name in ("post", "account", "page")},
        "broken_hosts": [],
        "refused_hosts": [],
        "gone_accounts": [],
        **changes,
    }
    return judges.source_checks({"enabled": True, "age_minutes": age, "status": status}, CONTROL)


def test_source_checks_that_keep_up_are_green_and_name_the_clubs_without_an_account():
    club = {"club": "Ski Club", "school": "sfu", "handle": "sfu.ski", "note": None}
    renamed = {**club, "handle": "sfu.polyglots", "note": "renamed to @sfu.languages"}
    check = _source_checks(gone_accounts=[renamed, *[club] * 12])
    assert check.status == "green"
    assert "posts: 300 asked in 24 h, 4 missing once, 12 gone (1 today)" in check.summary
    assert "@sfu.polyglots (Ski Club, sfu, renamed to @sfu.languages)" in check.summary
    assert "and 3 more" in check.summary


def test_source_checks_that_stopped_or_fell_behind_are_not_green():
    nothing = {"enabled": True, "age_minutes": None, "status": None}
    assert judges.source_checks(nothing, CONTROL).status == "red"
    off = {**nothing, "enabled": False}
    assert judges.source_checks(off, CONTROL).status == "yellow"
    assert _source_checks(CONTROL.source_checks_status_max_minutes + 1).status == "red"
    assert _source_checks(post={"asked": 0}).status == "red"
    assert _source_checks(page={"asked": 0}).status == "red"
    assert _source_checks(post={"asked": 0, "due": 0}).status == "green"
    just_started = {"asked": 0, "last_asked_at": None}
    assert _source_checks(post=just_started).status == "yellow"
    late = {"overdue": CONTROL.source_checks_overdue_yellow}
    assert _source_checks(page=late).status == "yellow"
    assert _source_checks(post={"overdue": CONTROL.source_checks_overdue_red}).status == "red"


def test_source_checks_that_see_too_much_gone_hide_nothing_and_say_so():
    held = _source_checks(post={"held": 90, "hold": "too many missing"})
    assert held.status == "red"
    assert "90 posts look gone, too many at once" in held.summary
    assert _source_checks(page={"held": 2, "hold": "too few answers"}).status == "yellow"
    assert _source_checks(page={"held": 0, "hold": "too few answers"}).status == "green"
    assert _source_checks(post={"unclear": 200}).status == "red"
    host = {"host": "kennesaw.campuslabs.com", "live": 1, "missing": 9}
    moved = _source_checks(broken_hosts=[host])
    assert moved.status == "yellow"
    assert "kennesaw.campuslabs.com (9 of 10)" in moved.summary
    off = _source_checks(hide_gone=False, post={"held": 7})
    assert off.status == "yellow"
    assert "7 sources gone twice are still shown" in off.summary


def test_a_site_that_refused_the_source_checks_is_named_the_day_it_did():
    refused = {"host": "clubs.example.edu", "why": "HTTP 403", "today": True}
    earlier = {**refused, "host": "old.example.edu", "today": False}
    check = _source_checks(refused_hosts=[refused, earlier])
    assert check.status == "yellow"
    assert "hosts_not_asked: clubs.example.edu (HTTP 403)" in check.summary
    assert "old.example.edu" not in check.summary
    assert _source_checks(refused_hosts=[earlier]).status == "green"


def test_source_check_readings_come_from_the_processors_status_file(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(readings, "STATE", tmp_path)
    (tmp_path / "ingestion").mkdir()
    context = SimpleNamespace(now=NOW)
    assert readings.source_checks(context) == {
        "enabled": True,
        "age_minutes": None,
        "status": None,
    }
    status = {"checked_at": (NOW - timedelta(minutes=10)).isoformat().replace("+00:00", "Z")}
    (tmp_path / "ingestion/source_checks.json").write_text(json.dumps(status))
    reading = readings.source_checks(context)
    assert round(reading["age_minutes"]) == 10
    assert reading["status"] == status


def test_a_resting_account_shows_as_yellow_sittings():
    check = judges.sittings(
        {
            "hour": 14,
            "sat": ["tmu"],
            "due": [],
            "failed_moves": 0,
            "resting": {"ubc": {"until": "2026-12-06T21:43:14+00:00", "shown": "Try Again Later"}},
        },
        CONTROL,
    )
    assert check.status == "yellow"
    assert "wat2do.ubc rests until 2026-12-06T21:43:14+00:00" in " ".join(check.problems)
