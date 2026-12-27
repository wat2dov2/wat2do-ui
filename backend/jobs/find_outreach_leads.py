#!/usr/bin/env python3
"""Find unclaimed clubs' emails for the admin Outreach page.

``sweep`` reads the pages of clubs not seen yet, sends Claude after the emails
still missing and pitches the leads due; ``pitch`` only pitches, for a backfill;
``install-schedule`` runs the sweep daily, on the control box's interval, through a
macOS LaunchAgent that keeps no logs.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.controlbox import controlbox  # noqa: E402
from core.launch_agents import CLAUDE_CODE_PATH, install_launch_agent  # noqa: E402

logging.basicConfig(level=logging.INFO)

LAUNCH_AGENT_LABEL = "io.wat2do.outreach"


def launch_agent_payload() -> dict:
    return {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "sweep"],
        "WorkingDirectory": str(BACKEND_DIRECTORY),
        "EnvironmentVariables": {"PATH": CLAUDE_CODE_PATH},
        "StartInterval": controlbox.outreach.sweep_interval_hours * 3600,
        # Never Background: beside a night of builds 136 of 150 Claude searches hit their time
        # limit (2026-12-26), and none had in the five days before.
        "ProcessType": "Interactive",
        "Nice": 10,
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("sweep", help="Find new clubs' emails and store them")
    pitch_command = commands.add_parser("pitch", help="Judge and pitch the leads due now")
    pitch_command.add_argument(
        "--school", action="append", help="A school slug (default: the control box's)"
    )
    pitch_command.add_argument("--limit", type=int, help="Most leads to pitch")
    commands.add_parser("install-schedule", help="Run sweep on a schedule via a LaunchAgent")
    args = parser.parse_args()
    if args.command == "install-schedule":
        install_launch_agent(
            Path.home() / "Library/LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist",
            launch_agent_payload(),
            timeout=controlbox.outreach.launch_agent_timeout_seconds,
            poll_interval_seconds=1,
        )
        print(f"Installed {LAUNCH_AGENT_LABEL}")
        return 0
    if args.command == "pitch":
        from services.outreach.pitch import write_pitches

        result = write_pitches(args.school, args.limit)
    else:
        from services.outreach.finder import sweep

        result = sweep()
    print(json.dumps(result, sort_keys=True))
    return 1 if result.get("research_failed") or result["pitch_failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
