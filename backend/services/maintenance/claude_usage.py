"""Claude usage: which jobs spend the Claude logins' quota, day by day (local days).

Every headless Claude Code run (Python's ``services.claude_code``, Rust's
``rust/src/claude.rs``) appends a line of numbers to
``~/.local/state/wat2do/claude-runs/<local date>.jsonl``. This adds them up per day
and job: runs, failures, usage-limit refusals, cost and tokens, so a job that eats the
quota stands out. Read through ``maintain_wat2do.py claude-usage``; ``--json`` for
machines.
"""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any

# The numbers each line carries and each row adds up.
SUMMED = (
    "cost_usd",
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "num_turns",
    "duration_ms",
)


def read_runs(directory: Path, today: date, days: int) -> list[dict[str, Any]]:
    """Every line of the last ``days`` day files (today included), each with its
    ``day``; unreadable lines are skipped."""
    runs = []
    for offset in range(days - 1, -1, -1):
        day = today - timedelta(days=offset)
        path = directory / f"{day.isoformat()}.jsonl"
        if not path.exists():
            continue
        for text in path.read_text(encoding="utf-8").splitlines():
            try:
                line = json.loads(text)
            except ValueError:
                continue
            if isinstance(line, dict):
                runs.append({**line, "day": day.isoformat()})
    return runs


def summarize(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A row per day and job, by day and then by cost, the most expensive first."""
    rows: dict[tuple[str, str], dict[str, Any]] = defaultdict(
        lambda: {"runs": 0, "failed": 0, "limited": 0, **dict.fromkeys(SUMMED, 0)}
    )
    for run in runs:
        row = rows[(run["day"], str(run.get("job") or "unknown"))]
        row["runs"] += 1
        row["failed"] += 0 if run.get("ok") else 1
        row["limited"] += 1 if run.get("limited") else 0
        for key in SUMMED:
            value = run.get(key)
            if isinstance(value, int | float) and not isinstance(value, bool):
                row[key] += value
    summary = [
        {"day": day, "job": job, **row, "cost_usd": round(row["cost_usd"], 4)}
        for (day, job), row in rows.items()
    ]
    return sorted(summary, key=lambda row: (row["day"], -row["cost_usd"], row["job"]))


def totals(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The rows added up per job over every day, the most expensive first."""
    jobs: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"runs": 0, "failed": 0, "limited": 0, **dict.fromkeys(SUMMED, 0)}
    )
    for row in rows:
        total = jobs[row["job"]]
        for key in ("runs", "failed", "limited", *SUMMED):
            total[key] += row[key]
    summary = [
        {"job": job, **total, "cost_usd": round(total["cost_usd"], 4)}
        for job, total in jobs.items()
    ]
    return sorted(summary, key=lambda row: (-row["cost_usd"], row["job"]))


def _tokens(count: int) -> str:
    if count >= 1_000_000:
        return f"{count / 1_000_000:.1f}M"
    return f"{count / 1000:.0f}k" if count >= 10_000 else str(count)


def _line(label: str, row: dict[str, Any]) -> str:
    runs = row["runs"]
    return (
        f"{label}  {row['job'][:20]:20}  {runs:5}  {row['failed']:6}  {row['limited']:7}  "
        f"${row['cost_usd']:9.2f}  ${row['cost_usd'] / runs:7.3f}  "
        f"{_tokens(row['input_tokens']):>7}  {_tokens(row['output_tokens']):>7}  "
        f"{_tokens(row['cache_creation_input_tokens']):>7}  "
        f"{_tokens(row['cache_read_input_tokens']):>7}  {row['num_turns'] / runs:6.1f}  "
        f"{row['duration_ms'] / runs / 1000:6.0f}"
    )


def table(rows: list[dict[str, Any]], days: int) -> str:
    """The report for people: a row per day and job, then each job's totals."""
    if not rows:
        return f"No Claude runs logged in the last {days} days."
    header = (
        "job                   runs  failed  limited       cost  per run    input   "
        "output  cache+w  cache-r  turns  sec/run"
    )
    lines = [
        f"Claude runs by local day and job, last {days} days (cost is Claude Code's "
        "estimate at API prices; cache+w = cache writes, cache-r = cache reads).",
        "",
        f"day         {header}",
    ]
    lines += [_line(row["day"], row) for row in rows]
    lines += ["", f"all days    {header}"]
    lines += [_line("          ", row) for row in totals(rows)]
    return "\n".join(lines)
