"""The post sweep's night pass report: its window and its numbers."""

from datetime import date, datetime, timezone

from core.controlbox import controlbox
from services.maintenance import night_sweep

NIGHT = controlbox.post_sweep.night.model_copy(update={"start": "23:00", "end": "08:30"})


def test_the_night_window_is_named_by_its_morning_and_wraps_past_midnight():
    start, end = night_sweep.window(NIGHT, date(2026, 11, 30))
    assert start == datetime(2026, 11, 30, 4, 0, tzinfo=timezone.utc)
    assert end == datetime(2026, 11, 30, 13, 30, tzinfo=timezone.utc)
    # Clocks went back at 02:00 on 2026-11-01: the 23:00 start was still EDT.
    start, end = night_sweep.window(NIGHT, date(2026, 11, 1))
    assert start == datetime(2026, 11, 1, 3, 0, tzinfo=timezone.utc)
    assert end == datetime(2026, 11, 1, 13, 30, tzinfo=timezone.utc)
    # A window that does not wrap stays on its morning.
    early = NIGHT.model_copy(update={"start": "01:00", "end": "06:00"})
    assert night_sweep.window(early, date(2026, 11, 30))[0] == datetime(
        2026, 11, 30, 6, 0, tzinfo=timezone.utc
    )


def test_the_last_morning_is_the_latest_night_that_began():
    # 08:35 Toronto: the night that just ended.
    morning = datetime(2026, 11, 30, 13, 35, tzinfo=timezone.utc)
    assert night_sweep.last_morning(NIGHT, morning) == date(2026, 11, 30)
    # 23:30 Toronto: tonight's, still open.
    late = datetime(2026, 12, 1, 4, 30, tzinfo=timezone.utc)
    assert night_sweep.last_morning(NIGHT, late) == date(2026, 12, 1)
    # 22:00 Toronto: last night's.
    evening = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)
    assert night_sweep.last_morning(NIGHT, evening) == date(2026, 11, 30)


def _answer():
    return {
        "schools": [
            {
                "school": "tmu",
                "followers": 194,
                "followed": 500,
                "read": 500,
                "last_read_at": "2026-11-30T04:20:00+00:00",
                "queued": 40,
            },
            {
                "school": "upenn",
                "followers": None,
                "followed": 100,
                "read": 90,
                "last_read_at": "2026-11-30T13:29:00+00:00",
                "queued": 5,
            },
        ],
        "tally": {
            "reads": 560,
            "no_profile": 20,
            "not_rendered": 10,
            "refusals": 1,
            "queued": 44,
        },
    }


def test_the_report_gives_each_schools_coverage_and_the_nights_pace():
    start, end = night_sweep.window(NIGHT, date(2026, 11, 30))
    report = night_sweep.summarize(_answer(), start, end, end)
    assert report["morning"] == "2026-11-30"
    assert (report["followed"], report["read"], report["share"]) == (600, 590, 0.9833)
    assert report["below_target"] == ["upenn"]
    # 590 attempts over the 570-minute window.
    assert report["reads_per_minute"] == 1.0
    assert report["refusals"] == 1 and report["posts_queued"] == 44
    assert report["final"] is True
    line = night_sweep.summary(report)
    assert line.startswith("night pass 2026-11-30: 590 of 600 followed handles read (98.3%)")
    assert line.endswith("under 95%: upenn")
    text = night_sweep.table(report)
    assert "upenn" in text and "90.0%" in text and "09:29" not in text and "08:29" in text
    page = night_sweep.page(report)
    assert "<title>Night sweep 2026-11-30</title>" in page
    assert "<tr class=low><td>upenn</td>" in page
    assert "prefers-color-scheme: dark" in page


def test_a_report_before_the_window_ends_counts_minutes_so_far():
    start, end = night_sweep.window(NIGHT, date(2026, 11, 30))
    halfway = datetime(2026, 11, 30, 5, 0, tzinfo=timezone.utc)
    report = night_sweep.summarize(_answer(), start, end, halfway)
    assert report["final"] is False
    assert report["reads_per_minute"] == round(590 / 60, 1)
    assert " so far" in night_sweep.summary(report)


def test_the_report_query_names_its_window():
    start, end = night_sweep.window(NIGHT, date(2026, 11, 30))
    query = night_sweep.sql(NIGHT, start, end)
    assert "'2026-11-29T23:00:00-05:00'::timestamptz" in query
    assert "'2026-11-30T08:30:00-05:00'::timestamptz" in query
    assert "followers_count desc nulls last" in query
    # A quiet club read the night before counts: tonight is not its turn.
    assert "- interval '30 days' and r.read_at >= '2026-11-29T23:00:00-05:00'::timestamptz" in query
    assert "- interval '1 days'" in query
