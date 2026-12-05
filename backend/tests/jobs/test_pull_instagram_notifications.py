import sys

from core.controlbox import controlbox
from jobs import pull_instagram_notifications as job


def test_launch_agent_reads_at_9_and_21():
    payload = job.launch_agent_payload()
    assert payload["Label"] == "io.wat2do.notification-pull"
    assert payload["ProgramArguments"][-1] == "run"
    assert [entry["Hour"] for entry in payload["StartCalendarInterval"]] == [9, 21]
    assert {entry["Minute"] for entry in payload["StartCalendarInterval"]} == {0}
    # It drives the emulator: a Background job and its children are starved.
    assert payload["ProcessType"] == "Standard"
    # gh, which sends the dispatches, lives in Homebrew's bin.
    assert "/opt/homebrew/bin" in payload["EnvironmentVariables"]["PATH"].split(":")


def test_the_watchdog_checks_the_launch_agent():
    assert job.LAUNCH_AGENT_LABEL in controlbox.maintenance.scheduled_agents


def test_run_prints_one_line_per_account(monkeypatch, capsys):
    asked = []

    def run(*, schools, lookback_hours=None):
        asked.append(schools)
        return [{"school": "mit", "outcome": "read", "dispatched": 1}]

    monkeypatch.setattr(job.pull, "run", run)
    monkeypatch.setattr(sys, "argv", ["job", "run", "--school", "mit"])
    assert job.main() == 0
    assert asked == [["mit"]]
    assert '"dispatched": 1' in capsys.readouterr().out


def test_install_schedule_installs_the_launch_agent(monkeypatch, tmp_path, capsys):
    installed = []
    monkeypatch.setattr(job.pull, "STATE_DIR", tmp_path / "pull")
    monkeypatch.setattr(
        job,
        "install_launch_agent",
        lambda path, payload, **_kwargs: installed.append((path.name, payload["Label"])),
    )
    monkeypatch.setattr(sys, "argv", ["job", "install-schedule"])
    assert job.main() == 0
    assert installed == [("io.wat2do.notification-pull.plist", "io.wat2do.notification-pull")]


def test_a_scheduled_run_waits_for_carousels_awaiting_their_sitting(monkeypatch):
    due = [["utsg", "wlu"], ["wlu"], []]
    slept = []
    ran = []
    monkeypatch.setattr(job.sitting, "waiting_carousels", lambda moment: due.pop(0))
    monkeypatch.setattr(job.time, "sleep", slept.append)
    monkeypatch.setattr(job.pull, "run", lambda **kwargs: ran.append(len(due)) or [])
    monkeypatch.setattr(sys, "argv", ["job", "run"])
    assert job.main() == 0
    assert slept == [job.SITTINGS_POLL_SECONDS] * 2
    # The pull ran only once no sitting was due.
    assert ran == [0]


def test_a_run_for_named_schools_does_not_wait(monkeypatch):
    monkeypatch.setattr(job.sitting, "waiting_carousels", lambda moment: ["utsg"])
    monkeypatch.setattr(job.time, "sleep", lambda seconds: (_ for _ in ()).throw(AssertionError))
    monkeypatch.setattr(job.pull, "run", lambda **kwargs: [])
    monkeypatch.setattr(sys, "argv", ["job", "run", "--school", "mit"])
    assert job.main() == 0


def test_the_wait_ends_after_its_limit(monkeypatch):
    start = job.datetime(2026, 12, 4, 16, tzinfo=job.timezone.utc)
    clock = [start]

    class Clock(job.datetime):
        @classmethod
        def now(cls, tz=None):
            return clock[0]

    def sleep(seconds):
        clock[0] += job.timedelta(seconds=seconds)

    monkeypatch.setattr(job, "datetime", Clock)
    monkeypatch.setattr(job.sitting, "waiting_carousels", lambda moment: ["utsg"])
    monkeypatch.setattr(job.time, "sleep", sleep)
    job._wait_for_sittings()
    assert clock[0] - start == job.SITTINGS_WAIT
