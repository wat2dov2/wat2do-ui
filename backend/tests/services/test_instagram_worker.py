import os
import subprocess
import threading
from contextlib import contextmanager, nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from services import instagram_worker as worker
from services.instagram_emulator import device as emulator_device
from services.instagram_follow.follows import FollowVisit

DAY = datetime(2026, 10, 28, 14, 0).astimezone()
NIGHT = datetime(2026, 10, 28, 3, 0).astimezone()


class _Device:
    def __init__(self, unreachable=(), lost=(), starting=False, uptime=86400.0, challenged=()):
        self.accounts = []
        self.unreachable = set(unreachable)
        self.lost = set(lost)
        self.starting = starting
        self.uptime = uptime
        self.challenged = set(challenged)
        # Why each restart was asked for.
        self.restarts = []
        self.reclaims = 0

    def adb(self, *args):
        return "0\n"

    def wake(self):
        pass

    def reclaim_data(self):
        self.reclaims += 1
        return 5000

    def use_android_user(self, user):
        pass

    def use_account(self, user, account):
        if account in self.unreachable:
            raise worker.EmulatorError("Instagram's DM inbox could not be opened")
        if account in self.lost:
            raise worker.AccountNotSwitched("Instagram did not switch to the account")
        if account in self.challenged:
            raise worker.AccountChallenged("Instagram shows a challenge instead of the inbox")
        self.accounts.append(account)

    def restart(self, reason):
        self.restarts.append(reason)

    def system_ready(self):
        return not self.starting

    def uptime_seconds(self):
        return self.uptime


def _follow_hours(monkeypatch, start: int, end: int) -> None:
    control = worker.CONTROL.model_copy(update={"follow_start_hour": start, "follow_end_hour": end})
    monkeypatch.setattr(worker, "CONTROL", control)


@pytest.fixture
def due(monkeypatch):
    """What each step reports as due; the steps record what they did."""
    state = SimpleNamespace(
        sittings=[],
        unfollows=set(),
        follows=set(),
        reclaim=False,
        statuses=[],
        edits=[],
        done=[],
    )
    monkeypatch.setattr(worker, "exclusive", nullcontext)
    monkeypatch.setattr(worker, "_follows_rested_until", {})
    monkeypatch.setattr(worker, "_switch_rested_until", {})
    monkeypatch.setattr(worker, "_switch_failures", 0)
    monkeypatch.setattr(worker, "_switch_errors", [])
    monkeypatch.setattr(worker.sitting, "due", lambda now=None: list(state.sittings))
    monkeypatch.setattr(worker.sitting, "first_pass_due", lambda school, now=None: False)
    monkeypatch.setattr(
        worker.sitting,
        "run",
        lambda device, school, now, first_pass: state.done.append(("sitting", school)),
    )
    monkeypatch.setattr(worker, "reclaim_due", lambda: state.reclaim)
    monkeypatch.setattr(worker.carousel_edits, "due", lambda now=None: list(state.edits))
    monkeypatch.setattr(
        worker.carousel_edits,
        "run",
        lambda device, school, now=None: state.done.append(("carousel edits", school)),
    )
    monkeypatch.setattr(worker.status_pass, "due", lambda now=None: list(state.statuses))
    monkeypatch.setattr(
        worker.status_pass,
        "run",
        lambda device, school, now=None: state.done.append(("account status", school)),
    )
    monkeypatch.setattr(worker.follows, "follows_due", lambda school: school in state.follows)
    monkeypatch.setattr(worker.follows, "unfollows_due", lambda school: school in state.unfollows)

    def unfollow_due(device, school, limit, stop=None):
        state.done.append(("unfollows", school))
        return FollowVisit(followed=1, confirmed=0, blocked=False)

    monkeypatch.setattr(worker.follows, "unfollow_due", unfollow_due)

    def follow_due(device, school, limit, stop=None):
        state.done.append(("follows", school))
        return FollowVisit(followed=1, confirmed=0, blocked=False)

    monkeypatch.setattr(worker.follows, "follow_due", follow_due)
    return state


@pytest.fixture(autouse=True)
def restart_log(monkeypatch, tmp_path):
    """Keep the worker's restart log, and the emulator's, out of the real ones in the home
    folder (2026-12-09: a test run wrote two emulator restarts that never happened, which
    the watchdog counts)."""
    monkeypatch.setattr(
        emulator_device, "RESTART_LOG", tmp_path / "instagram-emulator-restarts.log"
    )
    path = tmp_path / "instagram-worker-restarts.log"
    monkeypatch.setattr(worker, "RESTART_LOG", path)
    return path


@pytest.fixture
def checkout(monkeypatch, tmp_path):
    """The worker's checkout on a known commit, with one module and one control box file
    read at start; setting ``head`` moves it on and ``failure`` makes git fail."""
    module = tmp_path / "sitting.py"
    module.write_text("STEPS = 3\n")
    control = tmp_path / "instagram_sessions.json"
    control.write_text('{"sitting_attempts": 3}\n')
    state = SimpleNamespace(head="a" * 40, failure=None, module=module, control=control)

    def run(command, **kwargs):
        assert command == ["git", "-C", str(worker._BACKEND.parent), "rev-parse", "HEAD"]
        assert kwargs["timeout"] == worker._GIT_TIMEOUT_SECONDS
        if state.failure:
            raise state.failure
        return subprocess.CompletedProcess(command, 0, stdout=f"{state.head}\n", stderr="")

    monkeypatch.setattr(worker.subprocess, "run", run)
    monkeypatch.setattr(worker, "_files_read_at_start", lambda: [str(module), str(control)])
    return state


def test_a_school_due_its_sitting_is_visited_first_and_gets_only_the_sitting(due):
    due.sittings = ["uwo"]
    due.follows = {"uwo"}
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert device.accounts == ["wat2do.uwo"]
    assert due.done == [("sitting", "uwo")]


def test_an_account_the_app_cannot_switch_to_rests_while_the_others_get_their_sittings(
    due, monkeypatch
):
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: ["utm", "uwo"])
    due.sittings = ["utm", "uwo"]
    device = _Device(unreachable={"wat2do.utm"})
    # The failed switch neither stops the worker nor gets the sitting.
    assert worker.visit_next(device, DAY)
    assert due.done == []
    assert worker.visit_next(device, DAY)
    assert due.done == [("sitting", "uwo")]
    # It is tried again once its rest is over.
    later = DAY + timedelta(seconds=worker.CONTROL.switch_rest_seconds)
    device.unreachable.clear()
    worker.visit_next(device, later)
    assert due.done[-1] == ("sitting", "utm")


def test_switches_failing_in_a_row_restart_the_emulator(due, monkeypatch):
    in_a_row = worker.CONTROL.switch_failures_before_restart
    *stuck, reachable = sorted(worker.CONTROL.android_user_by_school)[: in_a_row + 1]
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: [*stuck, reachable])
    due.sittings = [*stuck, reachable]
    device = _Device(unreachable={f"wat2do.{school}" for school in stuck})
    for _ in range(in_a_row - 1):
        worker.visit_next(device, DAY)
    assert device.restarts == []
    worker.visit_next(device, DAY)
    # The restart (which logs its reason and waits for the network) names each switch
    # that led to it.
    (reason,) = device.restarts
    assert all(f"{school} (Android user" in reason for school in stuck)
    # A switch that works starts the count over.
    worker.visit_next(device, DAY)
    assert device.accounts == [f"wat2do.{reachable}"]
    assert worker._switch_failures == 0


def test_switches_failing_while_android_starts_neither_restart_nor_rest(due, monkeypatch):
    in_a_row = worker.CONTROL.switch_failures_before_restart
    schools = sorted(worker.CONTROL.android_user_by_school)[: in_a_row + 1]
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: schools)
    monkeypatch.setattr(worker.time, "sleep", lambda seconds: None)
    due.sittings = list(schools)
    device = _Device(unreachable={f"wat2do.{school}" for school in schools}, starting=True)
    for _ in range(in_a_row + 1):
        worker.visit_next(device, DAY)
    assert device.restarts == []
    assert worker._switch_failures == 0
    assert worker._switch_rested_until == {}
    # Once Android is up, the first school gets its sitting.
    device.starting = False
    device.unreachable.clear()
    worker.visit_next(device, DAY)
    assert due.done == [("sitting", schools[0])]


def test_switches_failing_soon_after_a_boot_never_restart_the_emulator(due, monkeypatch):
    in_a_row = worker.CONTROL.switch_failures_before_restart
    stuck = sorted(worker.CONTROL.android_user_by_school)[: in_a_row + 1]
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: stuck)
    due.sittings = list(stuck)
    young = worker.CONTROL.restart_min_uptime_seconds - 1
    device = _Device(unreachable={f"wat2do.{school}" for school in stuck}, uptime=young)
    for _ in stuck:
        worker.visit_next(device, DAY)
    # Each account still rests, but Android has not been up long enough to call it stalled.
    assert device.restarts == []
    assert set(worker._switch_rested_until) == set(stuck)


def test_an_account_the_app_cannot_reach_never_restarts_the_emulator(due, monkeypatch):
    in_a_row = worker.CONTROL.switch_failures_before_restart
    lost = sorted(worker.CONTROL.android_user_by_school)[: in_a_row + 1]
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: lost)
    due.sittings = lost
    device = _Device(lost={f"wat2do.{school}" for school in lost})
    for _ in lost:
        worker.visit_next(device, DAY)
    # The emulator answered every step, so a restart could not help; each account rests.
    assert device.restarts == []
    assert set(worker._switch_rested_until) == set(lost)


def test_a_challenge_on_the_android_user_never_restarts_the_emulator(due, monkeypatch):
    in_a_row = worker.CONTROL.switch_failures_before_restart
    stuck = sorted(worker.CONTROL.android_user_by_school)[: in_a_row + 1]
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: stuck)
    due.sittings = list(stuck)
    device = _Device(challenged={f"wat2do.{school}" for school in stuck})
    for _ in stuck:
        worker.visit_next(device, DAY)
    # Only a person can clear Instagram's checkpoint; each account rests instead.
    assert device.restarts == []
    assert worker._switch_failures == 0
    assert set(worker._switch_rested_until) == set(stuck)


def test_a_sitting_due_elsewhere_comes_before_this_accounts_follows(due):
    due.sittings = ["ubc"]
    due.follows = {"uwo"}
    worker.visit(_Device(), "uwo", following=True, now=DAY)
    assert due.done == []


def _follows_that_report(monkeypatch, visit: FollowVisit) -> list[str]:
    """Replace the follow step with one that reports ``visit``; returns where it ran."""
    tried: list[str] = []

    def follow_due(device, school, limit, stop=None):
        tried.append(school)
        return visit

    monkeypatch.setattr(worker.follows, "follow_due", follow_due)
    return tried


def test_follows_that_get_nowhere_rest_instead_of_looping(due, monkeypatch):
    due.follows = {"sfu"}
    tried = _follows_that_report(monkeypatch, FollowVisit(followed=0, confirmed=0, blocked=False))
    device = _Device()
    assert worker.visit_next(device, DAY)
    # The next visits wait instead of trying the same follows again.
    assert not worker.visit_next(device, DAY)
    assert tried == ["sfu"]


def test_follows_whose_profiles_keep_failing_rest_even_after_some_went_through(due, monkeypatch):
    due.follows = {"sfu"}
    tried = _follows_that_report(
        monkeypatch, FollowVisit(followed=2, confirmed=0, blocked=False, failing=True)
    )
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert not worker.visit_next(device, DAY)
    assert tried == ["sfu"]
    later = DAY + timedelta(seconds=worker.FOLLOW.rest_seconds)
    assert worker.visit_next(device, later)
    assert tried == ["sfu", "sfu"]


def test_an_account_status_read_due_comes_before_follows_and_runs_once_a_visit(due, monkeypatch):
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: ["uwo", "ubc", "utm"])
    due.statuses = ["utm", "ubc"]
    due.follows = {"uwo", "ubc"}
    device = _Device()
    assert worker.visit_next(device, DAY)
    # The visit order picks the account (one Android user at a time), then its follows.
    assert device.accounts == ["wat2do.ubc"]
    assert due.done == [("account status", "ubc"), ("follows", "ubc")]


def test_no_account_status_read_while_a_sitting_is_due(due):
    due.sittings = ["uwo"]
    due.statuses = ["uwo", "ubc"]
    assert worker.visit_next(_Device(), DAY)
    assert due.done == [("sitting", "uwo")]


def test_a_sitting_due_elsewhere_stops_an_account_status_visit(due):
    due.statuses = ["ubc"]
    device = _Device()
    due.sittings = ["uwo"]
    worker.visit(device, "ubc", following=True, now=DAY)
    assert due.done == []


def test_while_a_sitting_is_due_no_other_work_is_looked_up(due, monkeypatch):
    due.sittings = ["uwo"]
    due.follows = {"ubc"}
    looked_up = []
    monkeypatch.setattr(worker.follows, "follows_due", lambda school: looked_up.append(school))
    monkeypatch.setattr(worker.follows, "unfollows_due", lambda school: looked_up.append(school))
    visited = []
    monkeypatch.setattr(worker, "visit", lambda device, school, **_: visited.append(school))
    assert worker.visit_next(_Device(), DAY)
    assert visited == ["uwo"]
    assert looked_up == []


def test_a_visit_that_fails_outright_never_stops_the_worker(monkeypatch, checkout):
    class Stop(Exception):
        pass

    def visit_next(device):
        raise worker.EmulatorError("adb get-state did not complete")

    waits = []

    def sleep(seconds):
        waits.append(seconds)
        raise Stop

    crawls = []
    started = threading.Event()

    def crawl(on_found):
        crawls.append(on_found)
        started.set()
        # The real crawl never returns.
        threading.Event().wait()

    monkeypatch.setattr(worker.crawl, "run_forever", crawl)
    monkeypatch.setattr(worker, "EmulatorDevice", object)
    monkeypatch.setattr(worker.candidates, "sync_club_targets", lambda: None)
    monkeypatch.setattr(worker, "visit_next", visit_next)
    monkeypatch.setattr(worker.time, "sleep", sleep)
    with pytest.raises(Stop):
        worker.run_forever()
    # The emulator may be restarting; the worker waits a little and goes on.
    assert waits == [worker.CONTROL.idle_seconds]
    # The follow crawl runs beside it, scoring what it finds in the background.
    assert started.wait(5)
    assert crawls == [worker._score_in_background]


def test_a_crawl_thread_that_stops_is_logged_and_started_again(monkeypatch, caplog):
    class Stop(BaseException):
        pass

    runs = []

    def run_forever(on_found):
        runs.append(on_found)
        if len(runs) == 1:
            raise RuntimeError("scoring could not start")
        raise Stop

    rests = []
    monkeypatch.setattr(worker.crawl, "run_forever", run_forever)
    monkeypatch.setattr(worker.time, "sleep", rests.append)
    with pytest.raises(Stop):
        worker._crawl_forever()
    assert runs == [worker._score_in_background] * 2
    assert rests == [worker.FOLLOW.rest_seconds]
    assert "starting it again" in caplog.text


def test_the_code_check_covers_every_module_and_control_box_file_read_at_start():
    files = worker._files_read_at_start()
    backend = Path(worker.__file__).resolve().parents[1]
    assert str(backend / "services" / "instagram_sessions" / "sitting.py") in files
    assert str(backend / "services" / "instagram_emulator" / "device.py") in files
    assert str(backend / "controlbox" / "instagram_emulator.json") in files
    # Only the checkout's own files, never the interpreter's standard library.
    assert os.__file__ not in files
    assert all(file.startswith(f"{backend}{os.sep}") for file in files)


def test_the_code_is_unchanged_while_the_checkout_stays_put(checkout):
    code = worker._StartedCode()
    assert code.head == "a" * 40
    assert code.change() is None
    assert code.change() is None


def test_a_new_commit_is_a_change(checkout):
    code = worker._StartedCode()
    checkout.head = "b" * 40
    assert code.change() == f"{'a' * 12}->{'b' * 12}"


def test_a_module_edited_in_place_is_a_change(checkout):
    code = worker._StartedCode()
    stat = checkout.module.stat()
    os.utime(checkout.module, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
    assert code.change() == str(checkout.module)


def test_a_control_box_value_edited_in_place_is_a_change(checkout):
    code = worker._StartedCode()
    checkout.control.write_text('{"sitting_attempts": 10}\n')
    assert code.change() == str(checkout.control)


def test_a_module_gone_is_a_change(checkout):
    code = worker._StartedCode()
    checkout.module.unlink()
    assert code.change() == f"{checkout.module} (gone)"


@pytest.mark.parametrize(
    "failure",
    [
        FileNotFoundError(2, "No such file or directory", "git"),
        subprocess.TimeoutExpired(["git"], worker._GIT_TIMEOUT_SECONDS),
        subprocess.CalledProcessError(128, ["git"], stderr="fatal: not a git repository"),
    ],
)
def test_a_git_call_that_fails_never_counts_as_a_change(checkout, caplog, failure):
    code = worker._StartedCode()
    checkout.failure = failure
    assert code.change() is None
    assert "Could not read the checkout's commit" in caplog.text


def test_a_start_that_could_not_read_the_commit_compares_with_the_first_one_read(checkout):
    checkout.failure = FileNotFoundError(2, "No such file or directory", "git")
    code = worker._StartedCode()
    assert code.head is None
    checkout.failure = None
    assert code.change() is None
    checkout.head = "b" * 40
    assert code.change() == f"{'a' * 12}->{'b' * 12}"


def test_a_file_that_cannot_be_checked_never_counts_as_a_change(checkout, monkeypatch, caplog):
    code = worker._StartedCode()

    def stamp(path):
        raise PermissionError(13, "Permission denied", path)

    monkeypatch.setattr(worker, "_stamp", stamp)
    assert code.change() is None
    assert "Could not check" in caplog.text


def test_new_code_stops_the_worker_between_visits_never_during_one(
    due, checkout, monkeypatch, restart_log
):
    class Stop(BaseException):
        pass

    events = []

    @contextmanager
    def exclusive():
        events.append("lock")
        yield
        events.append("unlock")

    def run(device, school, now, first_pass):
        if ("sitting", school) in events:
            raise Stop  # a second visit, on the old code
        events.append(("sitting", school))
        # The checkout moves on while the sitting is under way.
        checkout.head = "b" * 40

    change = worker._StartedCode.change

    def checked(code):
        events.append("check")
        return change(code)

    def sleep(seconds):
        raise Stop

    due.sittings = ["uwo"]
    monkeypatch.setattr(worker, "exclusive", exclusive)
    monkeypatch.setattr(worker.sitting, "run", run)
    monkeypatch.setattr(worker._StartedCode, "change", checked)
    monkeypatch.setattr(worker, "_crawl_forever", lambda: None)
    monkeypatch.setattr(worker, "EmulatorDevice", _Device)
    monkeypatch.setattr(worker.candidates, "sync_club_targets", lambda: None)
    monkeypatch.setattr(worker.time, "sleep", sleep)
    # It returns, so the job exits 0 for launchd to start a fresh process.
    worker.run_forever()
    # The sitting ends on the code it started with: the code is checked only before and
    # after it, outside the emulator's lock, and no visit follows on the old code.
    assert events == ["check", "lock", ("sitting", "uwo"), "unlock", "check"]
    started, exited = restart_log.read_text().splitlines()
    assert started.endswith(f" pid {os.getpid()} started on {'a' * 12}")
    assert exited.endswith(
        f" pid {os.getpid()} code changed: {'a' * 12}->{'b' * 12}, exiting for a fresh start"
    )
    # Each line starts with the local time, offset included.
    assert datetime.fromisoformat(started.split(" ", 1)[0]).tzinfo is not None


def test_a_worker_whose_git_fails_keeps_visiting(checkout, monkeypatch, restart_log):
    class Stop(BaseException):
        pass

    checkout.failure = subprocess.TimeoutExpired(["git"], worker._GIT_TIMEOUT_SECONDS)
    visits = []

    def visit_next(device):
        visits.append(device)
        if len(visits) == 3:
            raise Stop
        return True

    monkeypatch.setattr(worker, "_crawl_forever", lambda: None)
    monkeypatch.setattr(worker, "EmulatorDevice", object)
    monkeypatch.setattr(worker.candidates, "sync_club_targets", lambda: None)
    monkeypatch.setattr(worker, "visit_next", visit_next)
    with pytest.raises(Stop):
        worker.run_forever()
    assert len(visits) == 3
    assert restart_log.read_text().endswith(f"pid {os.getpid()} started on an unknown commit\n")


def test_a_code_check_that_fails_never_stops_the_worker(checkout, monkeypatch, caplog):
    class Stop(BaseException):
        pass

    def change(code):
        raise RuntimeError("the code check broke")

    visits = []

    def visit_next(device):
        visits.append(device)
        raise Stop

    monkeypatch.setattr(worker._StartedCode, "change", change)
    monkeypatch.setattr(worker, "_crawl_forever", lambda: None)
    monkeypatch.setattr(worker, "EmulatorDevice", object)
    monkeypatch.setattr(worker.candidates, "sync_club_targets", lambda: None)
    monkeypatch.setattr(worker, "visit_next", visit_next)
    with pytest.raises(Stop):
        worker.run_forever()
    assert len(visits) == 1
    assert "Emulator worker step failed: code check" in caplog.text


def test_follows_stop_for_a_sitting_that_becomes_due_mid_visit(due, monkeypatch):
    due.follows = {"uwo"}

    def follow_due(device, school, limit, stop=None):
        # An admin posts a carousel while this account is following.
        due.sittings = ["ubc"]
        assert stop()
        return FollowVisit(followed=0, confirmed=0, blocked=False)

    monkeypatch.setattr(worker.follows, "follow_due", follow_due)
    worker.visit(_Device(), "uwo", following=True, now=DAY)
    # The visit ends there, and the account does not rest for having stopped.
    assert "uwo" not in worker._follows_rested_until
    assert worker.visit_next(_Device(), DAY)
    assert due.done[-1] == ("sitting", "ubc")


def test_the_daily_reclaim_waits_for_no_account_to_have_work(due):
    due.reclaim = True
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert (device.reclaims, device.accounts) == (1, [])
    # Once it has run, visits go on without it.
    due.reclaim = False
    due.sittings = ["uwo"]
    assert worker.visit_next(device, DAY)
    assert (device.reclaims, due.done) == (1, [("sitting", "uwo")])


def test_follows_stop_for_the_daily_reclaim(due, monkeypatch):
    due.unfollows = {"uwo"}
    due.follows = {"uwo"}

    def unfollow_due(device, school, limit, stop=None):
        due.done.append(("unfollows", school))
        due.reclaim = True
        assert stop()
        return FollowVisit(followed=0, confirmed=0, blocked=False)

    monkeypatch.setattr(worker.follows, "unfollow_due", unfollow_due)
    worker.visit(_Device(), "uwo", following=True, now=DAY)
    assert due.done == [("unfollows", "uwo")]


def test_a_sitting_whose_account_cannot_be_reached_holds_up_no_other_work(due, monkeypatch):
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: ["utm", "uwo"])
    due.sittings = ["utm"]
    due.follows = {"uwo"}
    device = _Device(unreachable={"wat2do.utm"})
    assert worker.visit_next(device, DAY)
    # While utm rests, uwo's follows go ahead instead of waiting on utm's sitting.
    assert worker.visit_next(device, DAY)
    assert due.done == [("follows", "uwo")]


def test_follows_wait_while_another_school_is_due_its_sitting(due):
    due.sittings = ["ubc"]
    due.follows = {"uwo"}
    worker.visit(_Device(), "uwo", following=True, now=DAY)
    assert due.done == []
    due.sittings = []
    worker.visit(_Device(), "uwo", following=True, now=DAY)
    assert due.done == [("follows", "uwo")]


def test_one_failing_step_does_not_stop_the_rest_of_the_visit(due, monkeypatch):
    due.unfollows = {"uwo"}
    due.follows = {"uwo"}

    def broken(device, school, limit, stop=None):
        raise RuntimeError("profile would not open")

    monkeypatch.setattr(worker.follows, "unfollow_due", broken)
    worker.visit_next(_Device(), DAY)
    assert due.done == [("follows", "uwo")]


def test_unfollows_come_before_follows_in_the_same_visit(due):
    due.unfollows = {"uwo"}
    due.follows = {"uwo"}
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert device.accounts == ["wat2do.uwo"]
    assert due.done == [("unfollows", "uwo"), ("follows", "uwo")]


def test_an_account_with_only_unfollows_is_visited(due):
    due.unfollows = {"sfu"}
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert due.done == [("unfollows", "sfu")]


def test_follows_keep_their_own_hours(due, monkeypatch):
    _follow_hours(monkeypatch, 0, 24)
    due.follows = {"uwo"}
    device = _Device()
    assert worker.visit_next(device, NIGHT)
    assert due.done == [("follows", "uwo")]


def test_background_scoring_keeps_going_until_nothing_is_left_or_it_stops(monkeypatch):
    for results in (
        [{"scored": 25}, {"scored": 3}, {"scored": 0}],
        [{"scored": 25}, {"scored": 2, "stopped": 1}],
    ):
        runs = iter(results)
        calls = []

        def score_pending():
            calls.append(True)
            return next(runs)

        monkeypatch.setattr(worker.scoring, "look_again", lambda: {"looked": 0})
        monkeypatch.setattr(worker.scoring, "score_pending", score_pending)
        threads = []
        monkeypatch.setattr(
            worker.threading,
            "Thread",
            lambda target, **_: threads.append(target) or SimpleNamespace(start=target),
        )
        worker._score_in_background()
        assert len(calls) == len(results)
        assert worker._scoring.acquire(blocking=False)
        worker._scoring.release()


def test_each_scoring_run_starts_with_a_look_at_a_quiet_club_and_ends_if_it_is_refused(
    monkeypatch,
):
    monkeypatch.setattr(
        worker.threading, "Thread", lambda target, **_: SimpleNamespace(start=target)
    )
    for look, steps in (
        ({"looked": 1, "awake": 1}, ["look", "score"]),
        ({"looked": 0, "stopped": 1}, ["look"]),
    ):
        taken = []
        monkeypatch.setattr(
            worker.scoring,
            "look_again",
            lambda look=look, taken=taken: taken.append("look") or look,
        )
        monkeypatch.setattr(
            worker.scoring,
            "score_pending",
            lambda taken=taken: taken.append("score") or {"scored": 0},
        )
        worker._score_in_background()
        assert taken == steps
        assert worker._scoring.acquire(blocking=False)
        worker._scoring.release()


def test_an_account_resting_after_try_again_later_gets_no_visit(due, monkeypatch):
    """Its follows, account status read and any other step wait until the rest is over."""
    monkeypatch.setattr(worker, "_visit_order", lambda current_user: ["uwo", "ubc"])
    due.follows = {"uwo", "ubc"}
    due.statuses = ["uwo"]
    worker.notification.pause("uwo", "Try Again Later", now=DAY.astimezone(timezone.utc))
    device = _Device()
    assert worker.visit_next(device, DAY)
    assert device.accounts == ["wat2do.ubc"]
    assert due.done == [("follows", "ubc")]
    # Even a visit already chosen for it does nothing.
    worker.visit(device, "uwo", following=True, now=DAY)
    assert device.accounts == ["wat2do.ubc"]


def test_carousel_edits_wait_for_every_sitting_then_go_before_account_status(due):
    device = _Device()
    due.sittings = ["uwaterloo"]
    due.edits = ["uqam"]
    due.statuses = ["uqam"]

    assert worker.visit_next(device, now=DAY)
    assert due.done == [("sitting", "uwaterloo")]

    due.sittings = []
    due.done.clear()
    assert worker.visit_next(device, now=DAY)
    assert due.done == [("carousel edits", "uqam"), ("account status", "uqam")]
