import json
from datetime import date

from services.maintenance import claude_usage


def _write(directory, day, *lines):
    directory.mkdir(exist_ok=True)
    with (directory / f"{day}.jsonl").open("a") as file:
        for line in lines:
            file.write((line if isinstance(line, str) else json.dumps(line)) + "\n")


def _run(job, cost, *, ok=True, limited=False, turns=5, input_tokens=10):
    line = {
        "job": job,
        "cost_usd": cost,
        "input_tokens": input_tokens,
        "output_tokens": 500,
        "cache_creation_input_tokens": 2000,
        "cache_read_input_tokens": 40000,
        "num_turns": turns,
        "duration_ms": 20000,
        "ok": ok,
    }
    if limited:
        line["limited"] = True
    return line


def test_runs_add_up_by_day_and_job_most_expensive_first(tmp_path):
    runs = tmp_path / "claude-runs"
    _write(runs, "2026-11-20", _run("ingestion", 9.0))  # outside the window
    _write(
        runs,
        "2026-11-28",
        _run("ingestion", 0.04),
        _run("ingestion", 0.06, turns=9),
        _run("follow-scorer", 0.5),
        "not json",
    )
    _write(
        runs,
        "2026-11-29",
        _run("ingestion", 0.05),
        _run("ingestion", None, ok=False, limited=True, turns=None, input_tokens=None),
    )

    rows = claude_usage.summarize(claude_usage.read_runs(runs, date(2026, 11, 29), 2))

    assert [(row["day"], row["job"], row["runs"], row["cost_usd"]) for row in rows] == [
        ("2026-11-28", "follow-scorer", 1, 0.5),
        ("2026-11-28", "ingestion", 2, 0.1),
        ("2026-11-29", "ingestion", 2, 0.05),
    ]
    ingestion = rows[1]
    assert ingestion["num_turns"] == 14 and ingestion["cache_read_input_tokens"] == 80000
    assert rows[2]["failed"] == 1 and rows[2]["limited"] == 1 and rows[2]["input_tokens"] == 10
    totals = claude_usage.totals(rows)
    assert [(row["job"], row["runs"], row["cost_usd"]) for row in totals] == [
        ("follow-scorer", 1, 0.5),
        ("ingestion", 4, 0.15),
    ]


def test_the_table_shows_rows_and_totals(tmp_path):
    runs = tmp_path / "claude-runs"
    _write(runs, "2026-11-29", _run("ingestion", 0.04), _run("ingestion", 0.06))
    rows = claude_usage.summarize(claude_usage.read_runs(runs, date(2026, 11, 29), 7))

    text = claude_usage.table(rows, 7)

    assert "2026-11-29  ingestion" in text
    assert "$     0.10  $  0.050" in text
    assert text.splitlines()[-1].strip().startswith("ingestion")
    assert claude_usage.table([], 7) == "No Claude runs logged in the last 7 days."
