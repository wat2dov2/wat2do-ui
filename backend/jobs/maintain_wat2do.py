#!/usr/bin/env python3
"""Keep the Mac's wat2do jobs healthy without a person in the loop.

``watchdog`` checks hard numbers (ingestion volume, the Brave worker, the recorder,
the Handle notification runs, runners, the emulator, disk, LaunchAgents, today's
carousels, Graph tokens, both Claude logins), appends them to
``~/.local/state/wat2do/maintenance/watchdog.jsonl`` and starts the maintenance agent
at once when one is red. ``agent`` runs the maintenance agent (Claude Code on the
second login, prompt ``maintenance/prompt.md`` in the local prompts folder), which
fixes what it can and writes ``~/Desktop/wat2do-reports/health-<date>.html``;
``--dry-run`` only looks. ``install-schedule`` runs the watchdog hourly and the agent
every day at ``controlbox/maintenance.json`` ``agent_hour``. ``sweep-coverage`` shows,
day by day, how many of the posts Instagram's notifications brought the logged-out post
sweep had found (``services/maintenance/coverage.py``); ``--json`` for the dashboard.
``sweep-night-report`` reports the post sweep's night pass the morning after: per school,
followed handles read since the window began, refusals, reads per minute, posts queued
(``services/maintenance/night_sweep.py``); it writes
``~/Desktop/wat2do-reports/night-sweep-<morning>.html`` and a line in
``~/.local/state/wat2do/ingestion/night-sweep.jsonl``, every morning at 08:35 from
``install-schedule``. ``claude-usage`` adds up the Claude run log (``~/.local/state/wat2do/claude-runs``) by
day and job: runs, failures, usage-limit refusals, cost and tokens
(``services/maintenance/claude_usage.py``).
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import date, datetime, timezone
from pathlib import Path

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.controlbox import controlbox  # noqa: E402
from core.launch_agents import CLAUDE_CODE_PATH, install_launch_agent  # noqa: E402
from services import claude_code  # noqa: E402
from services.maintenance import (  # noqa: E402
    claude_usage,
    coverage,
    night_sweep,
    readings,
    watchdog,
)

logging.basicConfig(level=logging.WARNING, stream=sys.stderr)

CONTROL = controlbox.maintenance
LOG_DIRECTORY = watchdog.STATE_DIR


def launch_agent_payloads() -> list[dict]:
    base = {
        "WorkingDirectory": str(BACKEND_DIRECTORY),
        "EnvironmentVariables": {"PATH": CLAUDE_CODE_PATH},
    }
    return [
        {
            **base,
            "Label": watchdog.WATCHDOG_LABEL,
            "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "watchdog"],
            "StartInterval": CONTROL.watchdog_interval_minutes * 60,
            "RunAtLoad": True,
            # A busy Mac is what it must report: as a Background job one check took over 35
            # minutes there (2026-12-24).
            "ProcessType": "Standard",
            "Nice": 10,
            "StandardOutPath": str(LOG_DIRECTORY / "watchdog.stdout.log"),
            "StandardErrorPath": str(LOG_DIRECTORY / "watchdog.stderr.log"),
        },
        {
            **base,
            "Label": watchdog.AGENT_LABEL,
            "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "agent"],
            "StartCalendarInterval": {"Hour": CONTROL.agent_hour, "Minute": CONTROL.agent_minute},
            # Its builds and emulator work must not be starved the way Background jobs are.
            "ProcessType": "Standard",
            "StandardOutPath": str(LOG_DIRECTORY / "agent.stdout.log"),
            "StandardErrorPath": str(LOG_DIRECTORY / "agent.stderr.log"),
        },
        {
            **base,
            "Label": night_sweep.LABEL,
            # The runtime venv's Python may write to ~/Desktop under launchd.
            "ProgramArguments": [
                sys.executable,
                str(Path(__file__).resolve()),
                "sweep-night-report",
            ],
            "StartCalendarInterval": {
                "Hour": night_sweep.REPORT_TIME.hour,
                "Minute": night_sweep.REPORT_TIME.minute,
            },
            "ProcessType": "Background",
            "StandardOutPath": str(LOG_DIRECTORY / "night-sweep.stdout.log"),
            "StandardErrorPath": str(LOG_DIRECTORY / "night-sweep.stderr.log"),
        },
    ]


def night_report(morning: date | None) -> dict:
    """Last night's (or `morning`'s) night pass, written to its HTML page and JSON log."""
    night = controlbox.post_sweep.night
    if night is None:
        raise SystemExit("controlbox/post_sweep.json has no night pass")
    now = datetime.now(timezone.utc)
    morning = morning or night_sweep.last_morning(night, now)
    start, end = night_sweep.window(night, morning)
    context = readings.Context(CONTROL, {}, now)
    answer = readings.night_sweep_answer(context, night, start, end)
    report = night_sweep.summarize(answer, start, end, now)
    reports = Path.home() / "Desktop/wat2do-reports"
    reports.mkdir(parents=True, exist_ok=True)
    (reports / f"night-sweep-{report['morning']}.html").write_text(
        night_sweep.page(report), encoding="utf-8"
    )
    log = readings.NIGHT_SWEEP_LOG
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(report) + "\n")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    watch = commands.add_parser("watchdog", help="Check everything once; start the agent on red")
    watch.add_argument("--no-trigger", action="store_true", help="Only check and log")
    agent = commands.add_parser("agent", help="Run the maintenance agent once")
    agent.add_argument("--dry-run", action="store_true", help="Look and report, change nothing")
    commands.add_parser(
        "install-schedule",
        help="Install the hourly watchdog, the daily agent and the night sweep report",
    )
    sweep = commands.add_parser("sweep-coverage", help="The post sweep against digests, by day")
    sweep.add_argument("--days", type=int, default=8, help="Days back, today included")
    sweep.add_argument("--json", action="store_true", help="Machine-readable, for the dashboard")
    night = commands.add_parser(
        "sweep-night-report", help="The post sweep's night pass, per school, the morning after"
    )
    night.add_argument(
        "--date", type=date.fromisoformat, help="The morning the night ended (default: last)"
    )
    night.add_argument("--json", action="store_true", help="Machine-readable")
    usage = commands.add_parser("claude-usage", help="Claude runs, cost and tokens by day and job")
    usage.add_argument("--days", type=int, default=7, help="Days back, today included")
    usage.add_argument("--json", action="store_true", help="Machine-readable")
    args = parser.parse_args()
    if args.command == "claude-usage":
        days = max(1, args.days)
        rows = claude_usage.summarize(
            claude_usage.read_runs(claude_code.RUNS_DIR, date.today(), days)
        )
        if args.json:
            print(json.dumps({"days": rows, "jobs": claude_usage.totals(rows)}))
        else:
            print(claude_usage.table(rows, days))
        return 0
    if args.command == "sweep-night-report":
        report = night_report(args.date)
        print(json.dumps(report) if args.json else night_sweep.table(report))
        return 0
    if args.command == "sweep-coverage":
        context = readings.Context(CONTROL, {}, datetime.now(timezone.utc))
        days = readings.sweep_coverage(context, max(1, args.days))
        digests_off = controlbox.instagram_digest.sweep_replaces_digests
        if args.json:
            report = {"days": days, "totals": coverage.totals(days), "digests_off": digests_off}
            print(json.dumps(report))
        else:
            print(coverage.table(days, digests_off=digests_off))
        return 0
    if args.command == "install-schedule":
        LOG_DIRECTORY.mkdir(parents=True, exist_ok=True)
        for payload in launch_agent_payloads():
            install_launch_agent(
                Path.home() / "Library/LaunchAgents" / f"{payload['Label']}.plist",
                payload,
                timeout=CONTROL.launch_agent_timeout_seconds,
                poll_interval_seconds=1,
            )
            print(f"Installed {payload['Label']}")
        return 0
    if args.command == "watchdog":
        record = watchdog.check(trigger=not args.no_trigger)
        print(
            json.dumps(
                {
                    "at": record["at"],
                    "status": record["status"],
                    "triggered": record.get("triggered", []),
                }
            )
        )
        return 0
    from services.maintenance import agent as maintenance_agent

    entry = maintenance_agent.run(dry_run=args.dry_run)
    print(
        json.dumps({key: entry.get(key) for key in ("status", "summary", "report_path", "skipped")})
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
