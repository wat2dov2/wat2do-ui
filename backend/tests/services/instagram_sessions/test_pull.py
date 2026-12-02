import contextlib
import json
import subprocess
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from core.controlbox import controlbox
from services.instagram_accounts import android_user
from services.instagram_sessions import pull

NOW = datetime(2026, 11, 28, 15, 20, tzinfo=timezone.utc)
SCHOOLS = {"berkeley": 13, "mit": 12, "tmu": 11, "udem": 11, "sfu": 11}


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    # The silence rule these tests exercise; live, silence_hours is 0 (every account).
    # The code-side thread picking these tests exercise; live, sweep_mode is on.
    monkeypatch.setattr(
        pull,
        "CONTROL",
        pull.CONTROL.model_copy(update={"silence_hours": 12, "sweep_mode": False}),
    )
    monkeypatch.setattr(pull, "STATE_DIR", tmp_path / "pull")
    monkeypatch.setattr(pull, "_STATE", tmp_path / "pull/state.json")
    monkeypatch.setattr(pull, "SITTING_LOG", tmp_path / "sittings")
    monkeypatch.setattr(pull.notification, "STATE_DIR", tmp_path / "agent")
    emulator = controlbox.instagram_emulator.model_copy(update={"android_user_by_school": SCHOOLS})
    monkeypatch.setattr(
        pull,
        "controlbox",
        SimpleNamespace(
            instagram_emulator=emulator,
            instagram_dms=controlbox.instagram_dms,
            instagram_sessions=controlbox.instagram_sessions,
            notification_recording=controlbox.notification_recording,
        ),
    )
    heard = {
        "wat2do.berkeley": NOW - timedelta(days=10),
        "wat2do.tmu": NOW - timedelta(hours=1),
        "wat2do.sfu": NOW - timedelta(days=2),
        # mit: nothing in the recorder's file at all.
    }
    monkeypatch.setattr(
        pull.notification_recording,
        "read_recorded",
        lambda: SimpleNamespace(by_account=heard),
    )
    monkeypatch.setattr(
        pull.notification,
        "school_skipped",
        lambda school: "no DMs on French schools (schools.language)" if school == "udem" else "",
    )
    monkeypatch.setattr(
        pull.logins, "breaker", lambda account: "checkpoint" if account == "wat2do.sfu" else None
    )
    monkeypatch.setattr(pull.time, "sleep", lambda _seconds: None)


@pytest.fixture
def sent(monkeypatch):
    bodies: list[dict] = []
    monkeypatch.setattr(pull, "dispatch", bodies.append)
    return bodies


class _Reads(list):
    """The schools read, and the threads ``ig latest`` opened."""

    def __init__(self):
        super().__init__()
        self.opened: list[str] = []


def _inbox(monkeypatch, threads=(), posts=(), latest=None):
    """The inbox and comments a read finds; ``latest`` answers ``ig latest`` per thread
    (by default: our message, no time shown)."""
    reads = _Reads()
    opened = reads.opened

    def move(school, name, *args):
        assert name == "latest"
        opened.append(args[0])
        return {"thread": args[0], **(latest or {}).get(args[0], {"from": "us", "at": None})}

    monkeypatch.setattr(pull, "_move", move)

    def read(school, account, since, moment):
        reads.append(school)
        return list(threads), list(posts), pull._recent(school, list(threads), since, moment)

    monkeypatch.setattr(pull, "_read", read)
    return reads


def _thread(name, *, unread=True, request=False):
    return {"name": name, "preview": "PRIVATE_TEXT", "unread": unread, "request": request}


def _write(directory, entries, day="2026-11-28"):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{day}.jsonl").write_text("".join(json.dumps(e) + "\n" for e in entries))


def test_only_silent_accounts_the_agent_would_handle_are_read(monkeypatch, sent):
    reads = _inbox(monkeypatch)
    lines = {line["school"]: line for line in pull.run(now=NOW)}
    assert reads == ["berkeley", "mit"]
    assert lines["tmu"]["why"] == "heard lately"
    assert lines["udem"]["why"].startswith("no DMs on French schools")
    assert lines["sfu"]["why"] == "its account-guard breaker is open"
    assert lines["mit"]["silent_hours"] is None and lines["mit"]["outcome"] == "read"
    assert lines["berkeley"]["silent_hours"] == 240.0


def test_asking_for_a_school_reads_it_even_when_heard_lately(monkeypatch, sent):
    reads = _inbox(monkeypatch)
    pull.run(schools=["tmu", "udem"], now=NOW)
    assert reads == ["tmu"]


def test_unread_threads_and_requests_go_to_the_agent_once(monkeypatch, sent, tmp_path):
    threads = [
        _thread("Berkeley Chess Club"),
        _thread("newclub_ucb", request=True),
        _thread("Old Friend", unread=False),
        _thread("Handled Club"),
        _thread("Replied Club"),
    ]
    _write(
        tmp_path / "agent",
        [
            {
                "school": "berkeley",
                "category": "direct_v2_text",
                "sender": "Handled Club",
                "ended": (NOW - timedelta(hours=1)).isoformat(),
            }
        ],
    )
    _write(
        tmp_path / "sittings",
        [
            {
                "school": "berkeley",
                "move": "read",
                "thread": "Replied Club",
                "ok": True,
                "ended": (NOW - timedelta(minutes=30)).isoformat(),
            }
        ],
    )
    _inbox(monkeypatch, threads)
    lines = {line["school"]: line for line in pull.run(schools=["berkeley"], now=NOW)}

    assert [body["client_payload"] for body in sent] == [
        {
            "category": "direct_v2_text",
            "account": "wat2do.berkeley",
            "sender": "Berkeley Chess Club",
            "received_at": "2026-11-28T15:20:00+00:00",
        },
        {
            "category": "direct_v2_pending",
            "account": "wat2do.berkeley",
            "sender": "newclub_ucb",
            "received_at": "2026-11-28T15:20:00+00:00",
        },
    ]
    assert all(body["event_type"] == "instagram_interaction" for body in sent)
    line = lines["berkeley"]
    assert (line["threads"], line["unread"], line["requests"]) == (5, 4, 1)
    assert (line["dispatched"], line["already_handled"]) == (2, 2)

    # Still unread an hour later: their runs are on their way, so nothing goes again.
    sent.clear()
    pull.run(schools=["berkeley"], now=NOW + timedelta(hours=2))
    assert sent == []

    # Handled since, and unread again once the repeat window passed: a new message.
    later = NOW + timedelta(hours=6)
    _inbox(
        monkeypatch,
        [_thread("Berkeley Chess Club"), *[{**thread, "unread": False} for thread in threads[1:]]],
    )
    _write(
        tmp_path / "agent",
        [
            {
                "school": "berkeley",
                "category": "direct_v2_text",
                "sender": "Berkeley Chess Club",
                "ended": (NOW + timedelta(hours=1)).isoformat(),
            }
        ],
    )
    pull.run(schools=["berkeley"], now=later)
    assert [body["client_payload"]["sender"] for body in sent] == ["Berkeley Chess Club"]


def test_a_seen_request_nobody_answered_goes_to_the_agent_once(monkeypatch, sent, tmp_path):
    days = controlbox.instagram_dms.max_thread_age_days
    seen = {"unread": False, "request": True}
    threads = [
        {**_thread("wids_ucb"), **seen, "age_days": 4},
        {**_thread("Handled Request"), **seen, "age_days": 3},
        {**_thread("old_request"), **seen, "age_days": days + 1},
        {**_thread("no_age_request"), **seen},
        {**_thread("Read Thread", unread=False), "age_days": 5},
    ]
    _write(
        tmp_path / "agent",
        [
            {
                "school": "berkeley",
                "category": "direct_v2_pending",
                "sender": "Handled Request",
                "ended": (NOW - timedelta(days=3)).isoformat(),
            }
        ],
    )
    _inbox(monkeypatch, threads)
    pull.run(schools=["berkeley"], now=NOW)
    assert [(b["client_payload"]["category"], b["client_payload"]["sender"]) for b in sent] == [
        ("direct_v2_pending", "wids_ucb")
    ]

    # Still waiting a day later (the agent left it unaccepted): never sent again.
    sent.clear()
    pull.run(schools=["berkeley"], now=NOW + timedelta(days=1))
    assert sent == []


def test_the_log_keeps_counts_never_names_or_text(monkeypatch, sent, tmp_path):
    _inbox(monkeypatch, [_thread("Berkeley Chess Club")])
    pull.run(schools=["berkeley"], now=NOW)
    logged = (tmp_path / "pull/2026-11-28.jsonl").read_text()
    assert "Chess" not in logged and "PRIVATE_TEXT" not in logged
    assert json.loads(logged)["dispatched"] == 1
    assert (tmp_path / "pull/state.json").stat().st_mode & 0o077 == 0


def test_new_comments_go_to_the_agent_once_per_author(monkeypatch, sent, tmp_path):
    post = "https://www.instagram.com/p/ABC/"
    comments = [
        {"author": "fan_one", "liked": False, "pinned": False},
        {"author": "wat2do.berkeley", "liked": False, "pinned": False},
        {"author": "liked_already", "liked": True, "pinned": False},
        {"author": "handled_fan", "liked": False, "pinned": False},
    ]
    other = "https://www.instagram.com/p/DEF/"
    posts = [
        {"post": post, "comments": comments},
        {"post": other, "comments": [{"author": "fan_one", "liked": False, "pinned": False}]},
    ]
    _write(
        tmp_path / "agent",
        [
            {
                "school": "berkeley",
                "category": "comment",
                "sender": "handled_fan",
                "ended": (NOW - timedelta(days=3)).isoformat(),
            }
        ],
        day="2026-11-25",
    )
    _inbox(monkeypatch, posts=posts)
    pull.run(schools=["berkeley"], now=NOW)
    assert [(b["client_payload"]["category"], b["client_payload"]["sender"]) for b in sent] == [
        ("comment", "fan_one")
    ]
    sent.clear()
    pull.run(schools=["berkeley"], now=NOW + timedelta(days=2))
    assert sent == []


def test_dispatches_past_the_cap_wait_for_the_next_run(monkeypatch, sent):
    monkeypatch.setattr(
        pull, "CONTROL", pull.CONTROL.model_copy(update={"dispatches_per_account": 1})
    )
    _inbox(monkeypatch, [_thread("One"), _thread("Two")])
    [line] = pull.run(schools=["berkeley"], now=NOW)
    assert (line["dispatched"], line["left_for_next_run"]) == (1, 1)
    sent.clear()
    pull.run(schools=["berkeley"], now=NOW + timedelta(hours=2))
    assert [body["client_payload"]["sender"] for body in sent] == ["Two"]


def test_a_failed_dispatch_is_tried_again_next_run(monkeypatch):
    attempts: list[str] = []

    def refuse(body):
        attempts.append(body["client_payload"]["sender"])
        raise pull.DispatchError("HTTP 502")

    monkeypatch.setattr(pull, "dispatch", refuse)
    _inbox(monkeypatch, [_thread("One"), _thread("Two")])
    [line] = pull.run(schools=["berkeley"], now=NOW)
    assert (line["dispatched"], line["dispatch_failed"]) == (0, 2)
    pull.run(schools=["berkeley"], now=NOW + timedelta(minutes=5))
    assert attempts == ["One", "One"]


def test_a_challenge_stops_the_run(monkeypatch, sent):
    def challenged(school, account, since, moment):
        raise pull.Challenged(school)

    monkeypatch.setattr(pull, "_read", challenged)
    lines = {line["school"]: line for line in pull.run(now=NOW)}
    assert lines["berkeley"]["outcome"] == "challenge"
    assert lines["mit"] == {
        "school": "mit",
        "silent_hours": None,
        "outcome": "skipped",
        "why": "the run stopped at a challenge",
    }
    assert sent == []


def test_a_failed_read_moves_on_to_the_next_account(monkeypatch, sent):
    calls: list[str] = []

    def flaky(school, account, since, moment):
        calls.append(school)
        if school == "berkeley":
            raise pull.EmulatorError("Instagram did not switch to the account")
        return [_thread("Club")], [], []

    monkeypatch.setattr(pull, "_read", flaky)
    lines = {line["school"]: line for line in pull.run(now=NOW)}
    assert calls == ["berkeley", "mit"]
    assert lines["berkeley"]["outcome"] == "failed"
    assert lines["berkeley"]["why"] == "EmulatorError"
    assert len(sent) == 1


def test_a_move_runs_under_this_process_hold_and_its_error_fails_the_read(monkeypatch):
    calls: list[dict] = []

    def fake_run(command, **kwargs):
        calls.append({"command": command, "env": kwargs["env"]})
        move = command[-1]
        if move == "comments":
            return subprocess.CompletedProcess(command, 1, '{"error": "no post"}\n', "")
        return subprocess.CompletedProcess(command, 0, '{"threads": []}\n', "")

    monkeypatch.setattr(pull.subprocess, "run", fake_run)
    assert pull._move("mit", "inbox") == {"threads": []}
    assert calls[0]["command"][-3:] == ["-m", "services.instagram_sessions.moves", "inbox"]
    assert calls[0]["env"]["WAT2DO_SITTING_SCHOOL"] == "mit"
    assert calls[0]["env"]["WAT2DO_EMULATOR_HELD"] == "1"
    with pytest.raises(pull.MoveFailed):
        pull._move("mit", "comments")


class _Device:
    def __init__(self):
        self.resets = []

    def wake(self):
        pass

    def use_android_user(self, user):
        pass

    def use_account(self, user, account):
        pass

    def release_screen(self):
        pass

    def challenge(self):
        return None

    def reset_app(self, user):
        self.resets.append(user)


def test_an_inbox_that_fails_once_is_read_again_from_a_fresh_app(monkeypatch, sent):
    # 2026-11-29: the Requests tab opened nothing for utm, utsg and uwaterloo in a row,
    # then tmu, and their DMs waited four hours for the next run.
    devices = []
    moves = []

    def device():
        devices.append(_Device())
        return devices[-1]

    def move(school, name, *args):
        moves.append(name)
        if moves == ["inbox"]:
            raise pull.MoveFailed("ig inbox failed (exit 1)")
        return {"threads": [_thread("TMU Chess Club")]} if name == "inbox" else {"posts": []}

    monkeypatch.setattr(pull, "EmulatorDevice", device)
    monkeypatch.setattr(pull, "exclusive", contextlib.nullcontext)
    monkeypatch.setattr(pull.notification, "waiting_for_emulator", contextlib.nullcontext)
    monkeypatch.setattr(pull, "_move", move)
    [line] = pull.run(schools=["tmu"], now=NOW)
    assert moves == ["inbox", "inbox", "comments"]
    assert devices[0].resets == [android_user("tmu")]
    assert line["outcome"] == "read"
    assert [body["client_payload"]["sender"] for body in sent] == ["TMU Chess Club"]


def test_comments_that_cannot_be_read_never_hide_the_dms(monkeypatch, sent):
    def move(school, name, *args):
        if name == "comments":
            raise pull.MoveFailed("ig comments failed (exit 1)")
        return {"threads": [_thread("Berkeley Chess Club")]}

    monkeypatch.setattr(pull, "EmulatorDevice", _Device)
    monkeypatch.setattr(pull, "exclusive", contextlib.nullcontext)
    monkeypatch.setattr(pull.notification, "waiting_for_emulator", contextlib.nullcontext)
    monkeypatch.setattr(pull, "_move", move)
    [line] = pull.run(schools=["berkeley"], now=NOW)
    assert line["outcome"] == "read" and line["comments"] is None
    assert [body["client_payload"]["sender"] for body in sent] == ["Berkeley Chess Club"]


def test_read_threads_with_their_recent_message_go_to_the_agent(monkeypatch, sent, tmp_path):
    # 2026-11-30: Tony reads DMs on his phone, so a message nobody answered shows as read.
    hour = 1 / 24
    threads = [
        _thread("Unread Club"),
        {**_thread("Read On Phone", unread=False), "age_days": 1 * hour},
        {**_thread("We Answered", unread=False), "age_days": 1 * hour, "ours_last": True},
        {**_thread("Active Club", unread=False), "age_days": None},
        {**_thread("Agent Looked", unread=False), "age_days": 2 * hour},
        {**_thread("Quiet Club", unread=False), "age_days": None},
        {**_thread("Old Club", unread=False), "age_days": 2},
        {**_thread("Older Club", unread=False), "age_days": None},
    ]
    _write(
        tmp_path / "agent",
        [
            {
                "school": "berkeley",
                "category": "direct_v2_text",
                "sender": "Agent Looked",
                "report": {"case": "J"},
                "ended": (NOW - timedelta(hours=1)).isoformat(),
            }
        ],
    )
    latest = {
        "Active Club": {"from": "them", "at": (NOW - timedelta(hours=3)).isoformat()},
        "Quiet Club": {"from": "us", "at": (NOW - timedelta(hours=2)).isoformat()},
    }
    reads = _inbox(monkeypatch, threads, latest=latest)
    [line] = pull.run(schools=["berkeley"], now=NOW)

    assert [body["client_payload"]["sender"] for body in sent] == [
        "Unread Club",
        "Read On Phone",
        "Active Club",
    ]
    # The walk stopped at the first row older than the window (24 hours).
    assert reads.opened == ["Active Club", "Quiet Club"]
    assert (line["recent"], line["dispatched"]) == (3, 3)

    # The next run looks back as far again: what it sent is not sent again.
    sent.clear()
    later = [{**thread, "age_days": (thread.get("age_days") or 0) + 4 * hour} for thread in threads]
    _inbox(monkeypatch, later[1:], latest=latest)
    pull.run(schools=["berkeley"], now=NOW + timedelta(hours=4))
    assert "Read On Phone" not in [body["client_payload"]["sender"] for body in sent]


def test_the_window_always_reaches_back_the_lookback_hours():
    assert pull._window_start(NOW) == NOW - timedelta(hours=pull.CONTROL.recent_lookback_hours)


def test_threads_are_opened_at_most_the_cap_and_a_failed_open_is_skipped(monkeypatch, sent):
    monkeypatch.setattr(
        pull, "CONTROL", pull.CONTROL.model_copy(update={"recent_opens_per_account": 2})
    )
    threads = [{**_thread(name, unread=False), "age_days": None} for name in "ABC"]
    calls: list[str] = []

    def move(school, name, *args):
        calls.append(args[0])
        if args[0] == "A":
            raise pull.MoveFailed("ig latest failed (exit 1)")
        return {"from": "them", "at": None}

    monkeypatch.setattr(pull, "_move", move)
    found = pull._recent("berkeley", threads, NOW - timedelta(hours=4), NOW)
    assert calls == ["A", "B"]
    assert [(t["name"], t["at"]) for t in found] == [("B", NOW - timedelta(hours=4))]


def test_the_pulls_own_look_at_a_thread_is_not_handling_it(tmp_path):
    _write(
        tmp_path / "sittings",
        [
            {
                "school": "berkeley",
                "move": "latest",
                "thread": "Club",
                "ok": True,
                "ended": NOW.isoformat(),
            }
        ],
    )
    assert pull._handled("berkeley", NOW)["threads"] == {}


def test_a_sweep_dispatches_one_inbox_sweep_per_account_and_reads_nothing(monkeypatch, sent):
    monkeypatch.setattr(pull, "CONTROL", pull.CONTROL.model_copy(update={"sweep_mode": True}))

    def refuse(*_args, **_kwargs):
        raise AssertionError("the sweep must not touch the emulator")

    monkeypatch.setattr(pull, "_read", refuse)
    lines = pull.run(schools=["berkeley"], now=NOW)
    [line] = [line for line in lines if line["school"] == "berkeley"]
    assert (line["outcome"], line["dispatched"]) == ("sweep", 1)
    [body] = sent
    assert body["client_payload"]["category"] == "inbox_sweep"
    assert body["client_payload"]["sender"] == ""


def test_a_backlog_window_is_taken_once_by_the_next_full_run(monkeypatch, sent, tmp_path):
    monkeypatch.setattr(pull, "CONTROL", pull.CONTROL.model_copy(update={"sweep_mode": True}))
    pull.STATE_DIR.mkdir(parents=True, exist_ok=True)
    (pull.STATE_DIR / "backlog_once").write_text("336")
    pull.run(now=NOW)
    assert {body["client_payload"]["sender"] for body in sent} == {"336"}
    assert not (pull.STATE_DIR / "backlog_once").exists()
    for school in ("berkeley", "mit", "tmu"):
        _swept(school, NOW)
    sent.clear()
    pull.run(now=NOW + timedelta(hours=4))
    assert {body["client_payload"]["sender"] for body in sent} == {""}


def _swept(school, dispatched):
    """The agent's report for the school's sweep dispatched at ``dispatched``."""
    folder = pull.notification.STATE_DIR
    folder.mkdir(parents=True, exist_ok=True)
    entry = {
        "school": school,
        "category": "inbox_sweep",
        "sender": "",
        "received_at": dispatched.isoformat(timespec="seconds"),
        "report": {"case": "sweep"},
        "ended": (dispatched + timedelta(minutes=20)).isoformat(),
    }
    with (folder / f"{dispatched.date().isoformat()}.jsonl").open("a") as handle:
        handle.write(json.dumps(entry) + "\n")


def test_a_sweep_still_queued_gets_no_second_one_until_it_runs(monkeypatch, sent):
    monkeypatch.setattr(
        pull, "CONTROL", pull.CONTROL.model_copy(update={"sweep_mode": True, "silence_hours": 0})
    )
    pull.run(now=NOW)
    assert len(sent) == 3  # berkeley, mit, tmu (udem French, sfu behind its breaker)
    _swept("berkeley", NOW)
    sent.clear()
    lines = pull.run(now=NOW + timedelta(hours=4))
    # Berkeley's sweep ran, but it gets no second one while mit's and tmu's still wait
    # (Tony, 2026-12-01: some accounts were swept three times while seven never were).
    assert sent == []
    waiting = {line["school"]: line["why"] for line in lines if line["outcome"] == "skipped"}
    assert waiting["mit"] == waiting["tmu"] == "its last sweep has not run yet"
    assert waiting["berkeley"] == "waits for the pending sweeps"
    _swept("mit", NOW)
    _swept("tmu", NOW)
    sent.clear()
    pull.run(now=NOW + timedelta(hours=5))
    assert {body["client_payload"]["account"] for body in sent} == {
        "wat2do.berkeley",
        "wat2do.mit",
        "wat2do.tmu",
    }
    for school in ("berkeley", "mit", "tmu"):
        _swept(school, NOW + timedelta(hours=5))
    # A run that never reported (cancelled, crashed) stops holding its account back
    # after pending_hours.
    sent.clear()
    pull.run(now=NOW + timedelta(hours=pull.CONTROL.pending_hours, minutes=1))
    assert {body["client_payload"]["account"] for body in sent} >= {"wat2do.mit", "wat2do.tmu"}
    # Asking for one school sweeps it whatever is queued.
    sent.clear()
    pull.run(schools=["mit"], now=NOW + timedelta(hours=pull.CONTROL.pending_hours, minutes=2))
    assert [body["client_payload"]["account"] for body in sent] == ["wat2do.mit"]
