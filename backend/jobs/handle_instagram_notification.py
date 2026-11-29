#!/usr/bin/env python3
"""Handle one Instagram notification with the notification agent.

``run`` reads the "Handle notification" workflow's dispatch (category, school account,
sender, time) as JSON on stdin and hands it to ``services/instagram_sessions/notification.py``
on the emulator. It prints only the case and the moves made, since the workflow's log is
public; the full report stays in ``~/.local/state/wat2do/notification-agent/``.

``dry-run <threads.jsonl>`` runs the same prompt over recorded inbox reads (one JSON line
per school: ``{"school", "threads": [{"name", "request", "messages", ...}]}``), one run per
thread with messages, with moves that only say what they would do. It appends each
thread's decision to ``--out`` (a local, owner-only file: it holds the replies), going on
from where an earlier run stopped, and prints the case counts.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.launch_agents import CLAUDE_CODE_PATH  # noqa: E402
from services.claude_code import ClaudeCodeError  # noqa: E402
from services.instagram_sessions import notification  # noqa: E402

# Tony 2026-11-28: people often send a post and then a message about it a moment later
# (or the other way round), so a DM is read only once its thread has had this long to
# settle, and the agent sees both together.
DM_SETTLE_SECONDS = 120


def settle_wait(category: str, received_at: str, now: datetime) -> float:
    """Seconds to wait before reading a DM received at ``received_at`` (0 for others)."""
    if not category.startswith("direct_v2"):
        return 0.0
    try:
        received = datetime.fromisoformat(received_at)
    except ValueError:
        return 0.0
    if received.tzinfo is None:
        received = received.replace(tzinfo=timezone.utc)
    return max(0.0, min(DM_SETTLE_SECONDS, DM_SETTLE_SECONDS - (now - received).total_seconds()))


def run() -> int:
    try:
        event = notification.Notification.parse(json.loads(sys.stdin.read() or "null"))
    except (ValueError, notification.NotificationError) as exc:
        print(f"Skipped: {exc}")
        return 0
    wait = settle_wait(event.category, event.received_at, datetime.now(timezone.utc))
    if wait:
        print(f"Waiting {wait:.0f} s for the thread to settle")
        time.sleep(wait)
    try:
        outcome = notification.handle(event)
    except ClaudeCodeError as exc:
        # Never the session's own words: they may quote a message.
        print(f"The agent did not finish ({type(exc).__name__}); the run is tried again later")
        return 1
    print(json.dumps(outcome))
    return 0


def dry_run(threads: Path, out: Path, schools: set[str]) -> int:
    """Each thread's decision is appended to ``out`` as soon as it is made, so a run that
    stops goes on from where it was; threads already decided there are skipped."""
    decided = set()
    if out.exists():
        for line in out.read_text().splitlines():
            decision = json.loads(line)
            decided.add((decision["school"], decision["thread"]))
    descriptor = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(descriptor, "a") as handle:
        for line in threads.read_text().splitlines():
            record = json.loads(line)
            if schools and record["school"] not in schools:
                continue
            inbox = [
                {key: thread.get(key) for key in ("name", "preview", "age_days", "unread")}
                | {"request": thread.get("request"), "ours_last": thread.get("ours_last")}
                for thread in record["threads"]
            ]
            for thread in record["threads"]:
                if not thread.get("messages") or (record["school"], thread["name"]) in decided:
                    continue
                event = notification.Notification(
                    category="direct_v2_pending" if thread.get("request") else "direct_v2_text",
                    account=f"wat2do.{record['school']}",
                    sender=thread["name"],
                    received_at="",
                )
                recording = {
                    "thread": thread["name"],
                    "messages": thread["messages"],
                    "inbox": inbox,
                }
                try:
                    report = notification.dry_run(event, recording)
                except ClaudeCodeError as exc:
                    report = {"case": "error", "problems": str(exc)}
                handle.write(
                    json.dumps({"school": record["school"], "thread": thread["name"], **report})
                    + "\n"
                )
                handle.flush()
                print(record["school"], thread["name"], report.get("case"), flush=True)
    cases = Counter(json.loads(line).get("case") for line in out.read_text().splitlines())
    print(json.dumps(cases))
    return 0


def main() -> int:
    logging.basicConfig(level=logging.WARNING)
    # The runner's PATH may lack Claude Code and the Android tools.
    os.environ["PATH"] = f"{CLAUDE_CODE_PATH}{os.pathsep}{os.environ.get('PATH', '')}"
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="Handle the dispatch on stdin")
    rehearse = commands.add_parser("dry-run", help="Run the prompt over recorded threads")
    rehearse.add_argument("threads", type=Path)
    rehearse.add_argument("--out", type=Path, required=True)
    rehearse.add_argument("--school", action="append", default=[])
    args = parser.parse_args()
    if args.command == "run":
        return run()
    return dry_run(args.threads, args.out, set(args.school))


if __name__ == "__main__":
    raise SystemExit(main())
