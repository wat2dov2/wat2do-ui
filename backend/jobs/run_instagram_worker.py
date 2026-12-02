#!/usr/bin/env python3
"""Drive the Instagram app on the emulator: one account at a time, everything it needs.

``run`` keeps visiting school accounts: each school's daily Claude sitting (its
carousel, everything after the post, and its DM drafts) and follows
(``services/instagram_worker.py``), and runs the follow crawl, which reads Following
lists through the Brave worker, in its own thread. ``install-schedule`` keeps ``run``
alive through a macOS LaunchAgent that keeps no logs; each sitting's moves log their
own steps (``services/instagram_sessions``). ``run`` exits with code 0 between visits
once its checkout's code has changed, and the LaunchAgent starts it again on the new
code.
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.launch_agents import CLAUDE_CODE_PATH, install_launch_agent  # noqa: E402
from services import instagram_worker  # noqa: E402
from services.instagram_emulator.device import CONTROL  # noqa: E402

logging.basicConfig(level=logging.INFO)

LAUNCH_AGENT_LABEL = "io.wat2do.instagram.worker"


def launch_agent_payload() -> dict:
    return {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "run"],
        "WorkingDirectory": str(BACKEND_DIRECTORY),
        "EnvironmentVariables": {"PATH": CLAUDE_CODE_PATH},
        # Unconditional, so a clean exit starts a fresh process too: run exits 0 once its
        # checkout's code has changed, and {"SuccessfulExit": False} would leave it stopped.
        "KeepAlive": True,
        # Standard, not Background: launchd runs a Background agent and its children (qemu, adb) at the lowest
        # CPU priority, beside Spotlight's indexers, and on 2026-11-23 a busy Mac starved Android until it rebooted.
        "ProcessType": "Standard",
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="Keep visiting school accounts")
    commands.add_parser("install-schedule", help="Keep run alive through a LaunchAgent")
    args = parser.parse_args()
    if args.command == "install-schedule":
        install_launch_agent(
            Path.home() / "Library/LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist",
            launch_agent_payload(),
            timeout=CONTROL.launch_agent_timeout_seconds,
            poll_interval_seconds=1,
        )
        print(f"Installed {LAUNCH_AGENT_LABEL}")
        return 0
    instagram_worker.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
