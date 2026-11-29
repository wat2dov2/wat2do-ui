#!/usr/bin/env python3
"""The notification warm-up experiment: use the test school accounts gently once a day
on the emulator, and compare their post and digest pushes with the control schools'.

``run`` warms each test account whose random time today (``controlbox/notification_warmup.json``
``start_hour`` to ``end_hour``) has come and that was not warmed yet today; ``--school``
warms only those schools, now (``services/instagram_sessions/warmup.py``). It prints one
line per account and logs the same to ``~/.local/state/wat2do/notification-warmup/<date>.jsonl``.
``compare`` prints each group's post and digest pushes a day, before and during the
experiment (``--json`` for the numbers). ``install-schedule`` runs ``run`` every
``check_every_minutes`` through a LaunchAgent; after ``end_date``, or with ``enabled``
false, ``run`` does nothing.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.launch_agents import CLAUDE_CODE_PATH, install_launch_agent  # noqa: E402
from services.instagram_sessions import warmup  # noqa: E402

LAUNCH_AGENT_LABEL = "io.wat2do.notification-warmup"
CONTROL = warmup.CONTROL


def launch_agent_payload() -> dict:
    return {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "run"],
        "WorkingDirectory": str(BACKEND_DIRECTORY),
        # launchd's bare PATH has no adb.
        "EnvironmentVariables": {"PATH": CLAUDE_CODE_PATH},
        "StartInterval": CONTROL.check_every_minutes * 60,
        # Standard, not Background: it drives the emulator, which a Background job starves.
        "ProcessType": "Standard",
        "StandardOutPath": str(warmup.STATE_DIR / "warmup.stdout.log"),
        "StandardErrorPath": str(warmup.STATE_DIR / "warmup.stderr.log"),
    }


def main() -> int:
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    once = commands.add_parser("run", help="Warm the accounts whose time today has come")
    once.add_argument("--school", action="append", default=[], help="Warm only this school, now")
    shown = commands.add_parser("compare", help="Pushes a day, test against control")
    shown.add_argument("--json", action="store_true", help="Print the numbers as JSON")
    commands.add_parser("install-schedule", help="Run it on its schedule via a LaunchAgent")
    args = parser.parse_args()
    if args.command == "install-schedule":
        warmup.STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        install_launch_agent(
            Path.home() / "Library/LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist",
            launch_agent_payload(),
            timeout=CONTROL.launch_agent_timeout_seconds,
            poll_interval_seconds=1,
        )
        print(f"Installed {LAUNCH_AGENT_LABEL}")
        return 0
    if args.command == "compare":
        result = warmup.compare()
        print(json.dumps(result) if args.json else warmup.comparison_line(result))
        return 0
    for line in warmup.run(schools=args.school):
        print(json.dumps(line), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
