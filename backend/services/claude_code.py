"""Run Claude Code headless as a scoped local agent and read its structured answer.

Every agent the Mac runs goes through ``run_agent``: a prompt on stdin, only the
named tools, no MCP servers or saved session, and a JSON schema the answer must
match. The agent's folder under ``~/.claude/projects`` is removed after each run.

Every run appends one line of numbers (job, model, login, cost, tokens, turns, duration,
outcome; never the prompt or answer) to ``~/.local/state/wat2do/claude-runs/<local
date>.jsonl`` through ``record_run``, the log the Rust runs (``rust/src/claude.rs``)
share and ``maintain_wat2do.py claude-usage`` adds up.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from core.constants.claude import CLAUDE_RUNS_DIRECTORY, CLAUDE_RUNS_KEEP_DAYS

log = logging.getLogger(__name__)

RUNS_DIR = Path.home() / CLAUDE_RUNS_DIRECTORY


class ClaudeCodeError(RuntimeError):
    """Claude Code did not run, or finished without a structured answer.

    ``detail`` holds what Claude Code itself said (its last words and the end of its
    stderr). It is kept out of the message, since it may quote what the agent read;
    a caller keeps it only where such words may be stored.
    """

    def __init__(self, message: str, detail: str = "") -> None:
        super().__init__(message)
        self.detail = detail


class ClaudeLimited(ClaudeCodeError):
    """Claude turned the run away (HTTP 429) because the account's usage limit is reached.

    Every run fails this way until the limit resets, whatever it was given, so callers
    keep the work for a later try instead of reading the failure as an answer.
    """


def run_agent(
    prompt: str,
    *,
    job: str,
    workdir: str,
    model: str,
    tools: Sequence[str],
    allowed_tools: Sequence[str],
    schema: dict[str, Any],
    timeout: float,
    env: dict[str, str] | None = None,
    max_turns: int | None = None,
    max_budget_usd: float | None = None,
) -> dict[str, Any]:
    """Run one agent in ``workdir`` and return its answer, which matches ``schema``.

    ``job`` names the agent in the run log, such as "follow-scorer". ``tools`` are the
    only tools Claude Code loads and ``allowed_tools`` the permission rules it may use
    them under. ``env`` defaults to ``claude_environment()``, so an agent sees no
    application secret unless its caller passes one deliberately.
    """
    executable = shutil.which("claude")
    if executable is None:
        raise ClaudeCodeError("Claude Code is not installed")
    environment = default_login(claude_environment() if env is None else env)
    started = time.monotonic()
    printed: dict[str, Any] = {}
    try:
        try:
            result = subprocess.run(
                [
                    executable,
                    "-p",
                    "--model",
                    model,
                    "--tools",
                    ",".join(tools),
                    "--allowedTools",
                    *allowed_tools,
                    "--permission-mode",
                    "dontAsk",
                    "--strict-mcp-config",
                    *(() if job in KEPT_JOBS else ("--no-session-persistence",)),
                    "--output-format",
                    "json",
                    "--json-schema",
                    json.dumps(schema),
                    *(("--max-turns", str(max_turns)) if max_turns else ()),
                    *(("--max-budget-usd", str(max_budget_usd)) if max_budget_usd else ()),
                ],
                input=prompt,
                cwd=workdir,
                env=environment,
                capture_output=True,
                text=True,
                timeout=timeout,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ClaudeCodeError(f"failed ({type(exc).__name__})") from None
        finally:
            if job in KEPT_JOBS:
                keep_run(job, workdir, environment)
            remove_run_folder(workdir)
        printed = printed_result(result.stdout)
        answer = _answer(printed, result)
    except ClaudeCodeError as error:
        record_run(
            job,
            model,
            environment,
            printed,
            ok=False,
            limited=isinstance(error, ClaudeLimited),
            started=started,
        )
        raise
    record_run(job, model, environment, printed, ok=True, started=started)
    return answer


def printed_result(stdout: str) -> dict[str, Any]:
    """What Claude Code printed with ``--output-format json``, even for a failed run;
    empty when it printed nothing readable."""
    try:
        printed = json.loads(stdout)
    except ValueError:
        return {}
    return printed if isinstance(printed, dict) else {}


def _answer(printed: dict[str, Any], result: subprocess.CompletedProcess[str]) -> dict[str, Any]:
    if printed.get("api_error_status") == 429:
        raise ClaudeLimited(f"hit Claude's usage limit ({printed.get('result') or ''})")
    detail = f"{printed.get('subtype') or ''} {printed.get('result') or ''} {result.stderr[-1000:]}"
    if result.returncode:
        raise ClaudeCodeError(f"failed (exit {result.returncode})", detail.strip())
    answer = printed.get("structured_output")
    if not isinstance(answer, dict):
        raise ClaudeCodeError("gave no answer", detail.strip())
    return answer


def run_line(
    job: str,
    model: str,
    env: Mapping[str, str],
    printed: Mapping[str, Any],
    *,
    ok: bool,
    limited: bool,
    elapsed_ms: int,
    now: datetime,
) -> dict[str, Any]:
    """The run log's line for one run: only numbers and names, never what the agent read
    or said. Claude Code's own duration when it printed one, otherwise the wall time."""
    usage = printed.get("usage")
    usage = usage if isinstance(usage, dict) else {}
    config_dir = env.get("CLAUDE_CONFIG_DIR")
    home = str(Path.home())
    if config_dir is None:
        config_dir = "default"
    elif config_dir.startswith(home):
        config_dir = "~" + config_dir[len(home) :]
    line: dict[str, Any] = {
        "at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "job": job,
        "model": model,
        "config_dir": config_dir,
        "cost_usd": printed.get("total_cost_usd"),
        "input_tokens": usage.get("input_tokens"),
        "output_tokens": usage.get("output_tokens"),
        "cache_creation_input_tokens": usage.get("cache_creation_input_tokens"),
        "cache_read_input_tokens": usage.get("cache_read_input_tokens"),
        "num_turns": printed.get("num_turns"),
        "duration_ms": printed.get("duration_ms") or elapsed_ms,
        "ok": ok,
    }
    if limited:
        line["limited"] = True
    denied = denied_shapes(printed)
    if denied:
        line["denied"] = denied
    return line


def denied_shapes(printed: Mapping[str, Any]) -> list[str]:
    """The tool calls ``dontAsk`` refused, each as its tool and, for Bash, the command's
    first word ("Bash python3", "Read"): enough to see which shape an agent tripped on,
    never the rest of a command, which can hold the text it was typing."""
    denials = printed.get("permission_denials")
    shapes = []
    for denial in denials if isinstance(denials, list) else ():
        if not isinstance(denial, dict):
            continue
        tool = str(denial.get("tool_name") or "?")
        tool_input = denial.get("tool_input")
        command = tool_input.get("command") if isinstance(tool_input, dict) else None
        words = command.split(maxsplit=1) if isinstance(command, str) else []
        shapes.append(f"{tool} {words[0][:40]}" if words else tool)
    return shapes


def record_run(
    job: str,
    model: str,
    env: Mapping[str, str],
    printed: Mapping[str, Any],
    *,
    ok: bool,
    started: float,
    limited: bool = False,
) -> None:
    """Append one run's line to today's file in ``RUNS_DIR``; never fails the run."""
    try:
        line = run_line(
            job,
            model,
            env,
            printed,
            ok=ok,
            limited=limited,
            elapsed_ms=round((time.monotonic() - started) * 1000),
            now=datetime.now(timezone.utc),
        )
        append_run(RUNS_DIR, date.today(), line)
    except Exception as exc:  # noqa: BLE001 - the log must never break a run
        log.warning("Could not write the Claude run log (%s)", type(exc).__name__)


def append_run(directory: Path, today: date, line: Mapping[str, Any]) -> None:
    """Append ``line`` to ``<directory>/<today>.jsonl``; the first line of a day also
    deletes the day files older than ``CLAUDE_RUNS_KEEP_DAYS``."""
    path = directory / f"{today.isoformat()}.jsonl"
    new_day = not path.exists()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open("a") as file:
        file.write(json.dumps(line) + "\n")
    if new_day:
        oldest = today - timedelta(days=CLAUDE_RUNS_KEEP_DAYS)
        for old in directory.glob("*.jsonl"):
            try:
                day = date.fromisoformat(old.stem)
            except ValueError:
                continue
            if day < oldest:
                old.unlink(missing_ok=True)


def claude_environment() -> dict[str, str]:
    """Only what Claude Code itself needs; no application secrets. An agent started
    inside a Claude sitting keeps the sitting's login (``CLAUDE_CONFIG_DIR``)."""
    inherited = ("PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "CLAUDE_CONFIG_DIR")
    return {name: os.environ[name] for name in inherited if name in os.environ}


# Emulator agents whose whole run is kept on this Mac (Tony, 2026-12-02: "you need full
# visibility into what they see"): the Claude transcript (every command and its output)
# and the run folder (every screenshot), under KEPT_RUNS/<date>/<job>-<time>, for
# KEPT_DAYS days. Local only; transcripts hold DM text, so they never leave the Mac.
KEPT_JOBS = frozenset({"sitting", "notification-sweep", "notification-agent"})
KEPT_RUNS = Path.home() / ".local/state/wat2do/agent-runs"
KEPT_DAYS = 3


def keep_run(job: str, workdir: str, env: Mapping[str, str]) -> None:
    """Copy the run's folder and its Claude transcript to KEPT_RUNS; never raises."""
    try:
        stamp = datetime.now().strftime("%H%M%S")
        day = KEPT_RUNS / datetime.now().date().isoformat()
        target = day / f"{job}-{stamp}-{Path(workdir).name}"
        shutil.copytree(workdir, target, dirs_exist_ok=True)
        config = Path(env.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
        name = re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(workdir))
        for transcript in (config / "projects" / name).glob("*.jsonl"):
            shutil.copy2(transcript, target / f"transcript-{transcript.name}")
        shutil.rmtree(config / "projects" / name, ignore_errors=True)
        cutoff = time.time() - KEPT_DAYS * 86400
        for old in KEPT_RUNS.glob("*"):
            if old.is_dir() and old.stat().st_mtime < cutoff:
                shutil.rmtree(old, ignore_errors=True)
    except OSError:
        log.warning("Could not keep the %s run's transcript", job, exc_info=True)


def default_login(env: dict[str, str]) -> dict[str, str]:
    """The environment with ``CLAUDE_CONFIG_DIR`` dropped when it names ~/.claude.

    Claude Code keeps the default login's credentials under a name only an UNSET config
    dir finds; naming ~/.claude explicitly answers "Not logged in" (2026-12-02). So a
    control box pointing a job at ~/.claude means "the default login"."""
    configured = env.get("CLAUDE_CONFIG_DIR")
    if configured and os.path.realpath(os.path.expanduser(configured)) == os.path.realpath(
        Path.home() / ".claude"
    ):
        return {key: value for key, value in env.items() if key != "CLAUDE_CONFIG_DIR"}
    return env


def claude_projects() -> Path:
    return Path.home() / ".claude/projects"


def remove_run_folder(workdir: str) -> None:
    """Delete the folder Claude Code keeps for a run, named after its working directory."""
    name = re.sub(r"[^A-Za-z0-9]", "-", os.path.realpath(workdir))
    shutil.rmtree(claude_projects() / name, ignore_errors=True)


def remove_leftovers(prefix: str) -> None:
    """Delete working and Claude Code folders that interrupted runs never cleaned up."""
    leftovers = [
        *Path(tempfile.gettempdir()).glob(f"{prefix}*"),
        *claude_projects().glob(f"*{re.sub(r'[^A-Za-z0-9]', '-', prefix)}*"),
    ]
    for folder in leftovers:
        shutil.rmtree(folder, ignore_errors=True)
