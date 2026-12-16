import json
import re
import subprocess
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from services import claude_code


def test_agent_gets_only_its_tools_and_no_secrets(monkeypatch, tmp_path):
    calls = []
    removed = []
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", removed.append)
    monkeypatch.setenv("DATA_API_KEY", "never-passed")

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(
            stderr="", returncode=0, stdout=json.dumps({"structured_output": {"ok": 1}})
        )

    monkeypatch.setattr(claude_code.subprocess, "run", run)

    answer = claude_code.run_agent(
        "prompt",
        job="follow-scorer",
        workdir=str(tmp_path),
        model="claude-haiku-5-5",
        tools=("WebSearch", "WebFetch"),
        allowed_tools=("WebSearch", "WebFetch"),
        schema={"type": "object"},
        timeout=60,
    )

    assert answer == {"ok": 1}
    command, kwargs = calls[0]
    assert command[command.index("--tools") + 1] == "WebSearch,WebFetch"
    allowed = command[command.index("--allowedTools") + 1 : command.index("--permission-mode")]
    assert allowed == ["WebSearch", "WebFetch"]
    assert command[command.index("--model") + 1] == "claude-haiku-5-5"
    assert kwargs["input"] == "prompt" and kwargs["timeout"] == 60
    assert "DATA_API_KEY" not in kwargs["env"]
    assert removed == [str(tmp_path)]


def test_a_run_with_no_tools_can_replace_claude_codes_system_prompt_and_set_its_effort(
    monkeypatch, tmp_path
):
    calls = []
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", lambda _folder: None)

    def run(command, **kwargs):
        calls.append(command)
        return SimpleNamespace(
            stderr="", returncode=0, stdout=json.dumps({"structured_output": {"ok": 1}})
        )

    monkeypatch.setattr(claude_code.subprocess, "run", run)
    agent = {
        "job": "follow-scorer",
        "workdir": str(tmp_path),
        "model": "claude-haiku-5-5",
        "tools": (),
        "allowed_tools": (),
        "schema": {"type": "object"},
        "timeout": 60,
    }

    claude_code.run_agent("accounts", system_prompt="How to judge", effort="medium", **agent)
    claude_code.run_agent("prompt", **agent)

    assert calls[0][calls[0].index("--system-prompt") + 1] == "How to judge"
    assert calls[0][calls[0].index("--effort") + 1] == "medium"
    assert calls[0][calls[0].index("--tools") + 1] == ""
    assert "--system-prompt" not in calls[1] and "--effort" not in calls[1]


@pytest.mark.parametrize(
    ("result", "message"),
    [
        (SimpleNamespace(stderr="", returncode=2, stdout=""), "exit 2"),
        (SimpleNamespace(stderr="", returncode=0, stdout="oops"), "no answer"),
        (
            SimpleNamespace(
                stderr="",
                returncode=1,
                stdout=json.dumps({"is_error": True, "api_error_status": 500, "result": "x"}),
            ),
            "exit 1",
        ),
        (subprocess.TimeoutExpired("claude", 1), "TimeoutExpired"),
    ],
)
def test_a_failed_or_empty_run_raises_and_still_cleans_up(monkeypatch, tmp_path, result, message):
    removed = []
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", removed.append)

    def run(*_args, **_kwargs):
        if isinstance(result, BaseException):
            raise result
        return result

    monkeypatch.setattr(claude_code.subprocess, "run", run)
    with pytest.raises(claude_code.ClaudeCodeError, match=message):
        claude_code.run_agent(
            "prompt",
            job="sitting",
            workdir=str(tmp_path),
            model="m",
            tools=("Read",),
            allowed_tools=("Read(./**)",),
            schema={},
            timeout=1,
        )
    assert removed == [str(tmp_path)]


def test_a_run_turned_away_by_the_usage_limit_is_claude_limited(monkeypatch, tmp_path):
    removed = []
    workdir = tmp_path / "work"
    workdir.mkdir()
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", removed.append)
    # What Claude Code printed when the 5-hour limit was hit on 2026-11-07.
    printed = {
        "type": "result",
        "subtype": "success",
        "is_error": True,
        "api_error_status": 429,
        "result": "You've hit your 5-hour limit \u00b7 resets 5:10am (America/Toronto)",
    }
    monkeypatch.setattr(
        claude_code.subprocess,
        "run",
        lambda *_args, **_kwargs: SimpleNamespace(
            stderr="", returncode=1, stdout=json.dumps(printed)
        ),
    )
    with pytest.raises(claude_code.ClaudeLimited, match="resets 5:10am"):
        claude_code.run_agent(
            "prompt",
            job="sitting",
            workdir=str(workdir),
            model="m",
            tools=("Read",),
            allowed_tools=("Read(./**)",),
            schema={},
            timeout=1,
        )
    # Both logins turned it away, and each run's folder was removed.
    assert removed == [str(workdir), str(workdir)]


def test_leftover_run_folders_are_removed_but_nothing_else(monkeypatch, tmp_path):
    temp = tmp_path / "tmp"
    projects = tmp_path / "projects"
    for folder in (
        temp / "wat2do-ingestion-abc",
        temp / "other-work",
        projects / "-private-var-T-wat2do-ingestion-abc",
        projects / "-Users-me-code",
    ):
        folder.mkdir(parents=True)
    monkeypatch.setattr(claude_code.tempfile, "gettempdir", lambda: str(temp))
    monkeypatch.setattr(claude_code, "claude_projects", lambda: projects)

    claude_code.remove_leftovers("wat2do-ingestion-")

    assert [path.name for path in temp.iterdir()] == ["other-work"]
    assert [path.name for path in projects.iterdir()] == ["-Users-me-code"]


def test_a_run_folder_is_named_after_the_working_directory(monkeypatch, tmp_path):
    projects = tmp_path / "projects"
    workdir = tmp_path / "wat2do-ingestion-x_y"
    workdir.mkdir()
    name = re.sub(r"[^A-Za-z0-9]", "-", str(workdir.resolve()))
    (projects / name).mkdir(parents=True)
    monkeypatch.setattr(claude_code, "claude_projects", lambda: projects)

    claude_code.remove_run_folder(str(workdir))

    assert list(projects.iterdir()) == []


# What Claude Code printed for an ingestion run with --output-format json.
PRINTED = {
    "type": "result",
    "subtype": "success",
    "is_error": False,
    "result": "Saved the event from the caption",
    "structured_output": {"outcome": "created"},
    "total_cost_usd": 0.0421,
    "num_turns": 7,
    "duration_ms": 18250,
    "usage": {
        "input_tokens": 12,
        "output_tokens": 840,
        "cache_creation_input_tokens": 9100,
        "cache_read_input_tokens": 51000,
    },
    "modelUsage": {"claude-haiku-5-5": {"costUSD": 0.0421}},
}


def _run_lines(directory):
    return [
        json.loads(line)
        for path in sorted(directory.glob("*.jsonl"))
        for line in path.read_text().splitlines()
    ]


def test_a_run_line_keeps_the_numbers_and_never_the_words(monkeypatch, tmp_path):
    monkeypatch.setattr(claude_code.Path, "home", lambda: tmp_path)
    line = claude_code.run_line(
        "ingestion",
        "claude-haiku-5-5",
        {"CLAUDE_CONFIG_DIR": str(tmp_path / ".claude-second")},
        PRINTED,
        ok=True,
        limited=False,
        elapsed_ms=19000,
        now=datetime(2026, 11, 29, 15, 4, 5, 678000, tzinfo=timezone.utc),
    )
    assert line == {
        "at": "2026-11-29T15:04:05Z",
        "job": "ingestion",
        "model": "claude-haiku-5-5",
        "config_dir": "~/.claude-second",
        "cost_usd": 0.0421,
        "input_tokens": 12,
        "output_tokens": 840,
        "cache_creation_input_tokens": 9100,
        "cache_read_input_tokens": 51000,
        "num_turns": 7,
        "duration_ms": 18250,
        "ok": True,
    }


def test_a_run_that_printed_nothing_logs_its_wall_time_and_the_default_login():
    line = claude_code.run_line(
        "sitting",
        "claude-sonnet-5",
        {},
        {},
        ok=False,
        limited=True,
        elapsed_ms=600000,
        now=datetime(2026, 11, 29, tzinfo=timezone.utc),
    )
    assert line["config_dir"] == "default"
    assert line["duration_ms"] == 600000
    assert line["cost_usd"] is None and line["input_tokens"] is None
    assert line["ok"] is False and line["limited"] is True


def test_a_run_line_names_denied_tool_calls_without_their_text():
    printed = {
        "permission_denials": [
            {"tool_name": "Bash", "tool_input": {"command": "adb shell input text 'hi%sthere'"}},
            {"tool_name": "Bash", "tool_input": {"command": "python3 -c 'print(1)'"}},
            {"tool_name": "Read", "tool_input": {"file_path": "/tmp/screen.png"}},
        ]
    }
    line = claude_code.run_line(
        "notification-sweep",
        "claude-sonnet-5",
        {},
        printed,
        ok=True,
        limited=False,
        elapsed_ms=1000,
        now=datetime(2026, 12, 2, tzinfo=timezone.utc),
    )
    assert line["denied"] == ["Bash adb", "Bash python3", "Read"]
    assert "hi" not in json.dumps(line)


def test_runs_append_to_the_day_file_and_a_new_day_prunes_old_ones(tmp_path):
    directory = tmp_path / "claude-runs"
    claude_code.append_run(directory, date(2026, 10, 1), {"job": "old"})
    claude_code.append_run(directory, date(2026, 10, 30), {"job": "kept"})
    (directory / "notes.txt").write_text("not a day file")
    claude_code.append_run(directory, date(2026, 11, 29), {"job": "ingestion", "ok": True})
    claude_code.append_run(directory, date(2026, 11, 29), {"job": "directory", "ok": False})

    assert sorted(path.name for path in directory.iterdir()) == [
        "2026-10-30.jsonl",
        "2026-11-29.jsonl",
        "notes.txt",
    ]
    assert [
        json.loads(line) for line in (directory / "2026-11-29.jsonl").read_text().splitlines()
    ] == [{"job": "ingestion", "ok": True}, {"job": "directory", "ok": False}]


def test_a_run_log_that_cannot_be_written_never_breaks_the_run(monkeypatch, tmp_path):
    blocked = tmp_path / "file"
    blocked.write_text("")
    monkeypatch.setattr(claude_code, "RUNS_DIR", blocked / "claude-runs")
    claude_code.record_run("ingestion", "m", {}, PRINTED, ok=True, started=0.0)


def test_every_run_is_logged_with_its_outcome(monkeypatch, tmp_path, claude_runs_directory):
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", lambda _workdir: None)
    limited = {**PRINTED, "is_error": True, "api_error_status": 429, "result": "limit"}
    outputs = iter(
        [
            SimpleNamespace(stderr="", returncode=0, stdout=json.dumps(PRINTED)),
            SimpleNamespace(stderr="", returncode=1, stdout=json.dumps(limited)),
            subprocess.TimeoutExpired("claude", 1),
        ]
    )

    def run(*_args, **_kwargs):
        output = next(outputs)
        if isinstance(output, BaseException):
            raise output
        return output

    monkeypatch.setattr(claude_code.subprocess, "run", run)
    agent = {
        "workdir": str(tmp_path),
        "model": "claude-haiku-5-5",
        "tools": ("Read",),
        "allowed_tools": ("Read(./**)",),
        "schema": {},
        "timeout": 1,
        # A login outside CLAUDE_LOGINS never fails over, so each run is one line.
        "env": {"PATH": "/usr/bin", "CLAUDE_CONFIG_DIR": str(tmp_path / "other-login")},
    }
    assert claude_code.run_agent("prompt", job="follow-scorer", **agent) == {"outcome": "created"}
    with pytest.raises(claude_code.ClaudeLimited):
        claude_code.run_agent("prompt", job="follow-scorer", **agent)
    with pytest.raises(claude_code.ClaudeCodeError):
        claude_code.run_agent("prompt", job="gif-pick", **agent)

    lines = _run_lines(claude_runs_directory)
    assert [(line["job"], line["ok"], line.get("limited")) for line in lines] == [
        ("follow-scorer", True, None),
        ("follow-scorer", False, True),
        ("gif-pick", False, None),
    ]
    assert lines[0]["cost_usd"] == 0.0421 and lines[0]["num_turns"] == 7
    assert lines[2]["cost_usd"] is None and lines[2]["duration_ms"] >= 0
    assert "prompt" not in json.dumps(lines) and "caption" not in json.dumps(lines)


def test_naming_the_default_login_folder_runs_on_the_default_login(monkeypatch, tmp_path):
    # Claude Code answers "Not logged in" for an explicit ~/.claude, so it is dropped.
    monkeypatch.setenv("HOME", str(tmp_path))
    second = {"PATH": "/bin", "CLAUDE_CONFIG_DIR": "~/.claude-second"}
    assert claude_code.default_login(second) == second
    for named in ("~/.claude", str(tmp_path / ".claude"), f"{tmp_path / '.claude'}/"):
        assert claude_code.default_login({"PATH": "/bin", "CLAUDE_CONFIG_DIR": named}) == {
            "PATH": "/bin"
        }


LIMITED = {
    "type": "result",
    "subtype": "success",
    "is_error": True,
    "api_error_status": 429,
    "result": "You've hit your 5-hour limit · resets 5:10am (America/Toronto)",
}
# What Claude Code 2.1.333 printed on 2026-12-05 for a login with no credentials.
LOGGED_OUT = {
    "type": "result",
    "subtype": "success",
    "is_error": True,
    "api_error_status": None,
    "result": "Not logged in · Please run /login",
}
# What it printed on 2026-12-16 for a login whose time ran out.
EXPIRED = {
    **LOGGED_OUT,
    "result": "Failed to authenticate: this login reached its time limit and cannot be renewed. "
    "Run `claude auth login` to sign in again",
}
NOW = datetime(2026, 11, 7, 9, 29, 45, tzinfo=timezone.utc)


def _fake_claude(monkeypatch, tmp_path, printed_by_login):
    """Mock Claude Code: each run prints the next answer for the login it ran on
    ("~/.claude" when CLAUDE_CONFIG_DIR is unset). Returns the logins run, in order."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(claude_code.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(claude_code.shutil, "which", lambda _name: "/usr/local/bin/claude")
    monkeypatch.setattr(claude_code, "remove_run_folder", lambda _workdir: None)
    monkeypatch.setattr(claude_code, "_now", lambda: NOW)
    answers = {login: iter(printed) for login, printed in printed_by_login.items()}
    ran = []

    def run(_command, **kwargs):
        config_dir = kwargs["env"].get("CLAUDE_CONFIG_DIR")
        login = "~/.claude" if config_dir is None else "~" + config_dir[len(str(tmp_path)) :]
        ran.append(login)
        printed = next(answers[login])
        return SimpleNamespace(
            stderr="", returncode=1 if printed.get("is_error") else 0, stdout=json.dumps(printed)
        )

    monkeypatch.setattr(claude_code.subprocess, "run", run)
    return ran


def _agent(tmp_path, env):
    return {
        "job": "follow-scorer",
        "workdir": str(tmp_path),
        "model": "claude-haiku-5-5",
        "tools": ("Read",),
        "allowed_tools": ("Read(./**)",),
        "schema": {},
        "timeout": 1,
        "env": env,
    }


def test_a_limited_login_hands_the_run_to_the_other_and_is_held_until_its_reset(
    monkeypatch, tmp_path, claude_runs_directory
):
    ran = _fake_claude(
        monkeypatch, tmp_path, {"~/.claude": [LIMITED], "~/.claude-second": [PRINTED, PRINTED]}
    )
    agent = _agent(tmp_path, {"PATH": "/usr/bin"})

    assert claude_code.run_agent("prompt", **agent) == {"outcome": "created"}
    assert ran == ["~/.claude", "~/.claude-second"]
    assert json.loads(claude_code.LOGINS_FILE.read_text()) == {
        "~/.claude": {"until": "2026-11-07T10:11:00Z", "why": "limited"}
    }
    # The next run goes straight to the healthy login.
    assert claude_code.run_agent("prompt", **agent) == {"outcome": "created"}
    assert ran == ["~/.claude", "~/.claude-second", "~/.claude-second"]
    lines = _run_lines(claude_runs_directory)
    assert [(line["config_dir"], line["ok"], line.get("limited")) for line in lines] == [
        ("default", False, True),
        ("~/.claude-second", True, None),
        ("~/.claude-second", True, None),
    ]


def test_the_second_login_fails_over_to_the_default_login(monkeypatch, tmp_path):
    ran = _fake_claude(
        monkeypatch, tmp_path, {"~/.claude-second": [LIMITED], "~/.claude": [PRINTED]}
    )
    env = {"PATH": "/usr/bin", "CLAUDE_CONFIG_DIR": str(tmp_path / ".claude-second")}

    assert claude_code.run_agent("prompt", **_agent(tmp_path, env)) == {"outcome": "created"}
    assert ran == ["~/.claude-second", "~/.claude"]
    assert list(json.loads(claude_code.LOGINS_FILE.read_text())) == ["~/.claude-second"]


def test_both_logins_limited_raises_the_limit_that_lifts_first(monkeypatch, tmp_path):
    later = {**LIMITED, "result": "You've hit your weekly limit · resets Nov 14, 9am (UTC)"}
    ran = _fake_claude(
        monkeypatch, tmp_path, {"~/.claude": [later], "~/.claude-second": [LIMITED, LIMITED]}
    )
    agent = _agent(tmp_path, {"PATH": "/usr/bin"})

    with pytest.raises(claude_code.ClaudeLimited) as limited:
        claude_code.run_agent("prompt", **agent)
    assert ran == ["~/.claude", "~/.claude-second"]
    assert limited.value.resets_at == datetime(2026, 11, 7, 10, 11, tzinfo=timezone.utc)
    assert json.loads(claude_code.LOGINS_FILE.read_text()) == {
        "~/.claude": {"until": "2026-11-14T09:01:00Z", "why": "limited"},
        "~/.claude-second": {"until": "2026-11-07T10:11:00Z", "why": "limited"},
    }
    # Both held: one run, on the login whose limit lifts first, still fails as limited.
    monkeypatch.setattr(
        claude_code, "_now", lambda: datetime(2026, 11, 7, 9, 40, tzinfo=timezone.utc)
    )
    ran.clear()
    with pytest.raises(claude_code.ClaudeLimited):
        claude_code.run_agent("prompt", **agent)
    assert ran == ["~/.claude-second"]


def test_an_expired_login_hands_the_run_to_the_other(monkeypatch, tmp_path):
    answered = {"structured_output": {"ok": True}}
    ran = _fake_claude(
        monkeypatch, tmp_path, {"~/.claude": [EXPIRED], "~/.claude-second": [answered]}
    )

    assert claude_code.run_agent("prompt", **_agent(tmp_path, {"PATH": "/usr/bin"})) == {"ok": True}
    assert ran == ["~/.claude", "~/.claude-second"]
    assert json.loads(claude_code.LOGINS_FILE.read_text())["~/.claude"]["why"] == "logged out"


def test_a_logged_out_other_login_keeps_the_limit(monkeypatch, tmp_path):
    ran = _fake_claude(
        monkeypatch, tmp_path, {"~/.claude": [LIMITED], "~/.claude-second": [LOGGED_OUT]}
    )

    with pytest.raises(claude_code.ClaudeLimited):
        claude_code.run_agent("prompt", **_agent(tmp_path, {"PATH": "/usr/bin"}))
    assert ran == ["~/.claude", "~/.claude-second"]
    assert json.loads(claude_code.LOGINS_FILE.read_text())["~/.claude-second"] == {
        "until": "2026-11-07T10:29:45Z",
        "why": "logged out",
    }


def test_a_success_on_a_held_login_releases_it(tmp_path):
    path = tmp_path / "claude-logins.json"
    error = claude_code.ClaudeLimited("limit", resets_at=NOW + timedelta(hours=1))
    claude_code.hold_login(path, "~/.claude", error, NOW)
    claude_code.hold_login(path, "~/.claude-second", claude_code.ClaudeLoggedOut("out"), NOW)
    claude_code.release_login(path, "~/.claude")
    assert list(claude_code.read_holds(path, NOW)) == ["~/.claude-second"]
    # Holds that are over, and unreadable files, hold nothing.
    assert claude_code.read_holds(path, NOW + timedelta(hours=2)) == {}
    path.write_text("not json")
    assert claude_code.read_holds(path, NOW) == {}


def test_login_order_prefers_the_configured_login_and_skips_held_ones():
    soon, late = NOW + timedelta(minutes=5), NOW + timedelta(days=2)
    assert claude_code.login_order("~/.claude", {}, NOW) == ["~/.claude", "~/.claude-second"]
    assert claude_code.login_order("~/.claude-second", {}, NOW) == [
        "~/.claude-second",
        "~/.claude",
    ]
    assert claude_code.login_order("~/.claude", {"~/.claude": soon}, NOW) == ["~/.claude-second"]
    held = {"~/.claude": late, "~/.claude-second": soon}
    assert claude_code.login_order("~/.claude", held, NOW) == ["~/.claude-second"]


def test_reset_times_are_read_in_their_own_time_zone():
    # The same cases as reset_time in rust/src/claude.rs.
    for message, now, reset in [
        ("resets 5:10am (America/Toronto)", "2026-11-07T09:29:45Z", "2026-11-07T10:11:00Z"),
        ("resets 3pm (America/Toronto)", "2026-11-07T15:00:00Z", "2026-11-07T20:01:00Z"),
        ("resets 2am (America/Toronto)", "2026-11-07T04:00:00Z", "2026-11-07T07:01:00Z"),
        ("resets 5:10am (America/Toronto)", "2026-11-07T10:10:30Z", "2026-11-07T10:11:00Z"),
        ("resets Nov 14, 9am (America/Toronto)", "2026-11-07T09:00:00Z", "2026-11-14T14:01:00Z"),
        ("resets Jan 2, 2027, 5:30am (UTC)", "2026-12-30T00:00:00Z", "2027-01-02T05:31:00Z"),
    ]:
        assert claude_code.reset_time(message, datetime.fromisoformat(now)) == (
            datetime.fromisoformat(reset)
        ), message
    for message in [
        "You've hit your limit",
        "resets soon (America/Toronto)",
        "resets 5:10am (Mars/Olympus_Mons)",
        "resets 13pm (America/Toronto)",
        "resets Foo 3, 5am (America/Toronto)",
    ]:
        assert (
            claude_code.reset_time(message, datetime.fromisoformat("2026-11-07T09:00:00Z")) is None
        )
