from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from services.claude_code import ClaudeCodeError, ClaudeLimited
from services.ingestion.instagram_fetch import FetchBlocked
from services.instagram_follow import scoring as module

PROFILE = {
    "read": "ok",
    "name": "UTMAC",
    "posts": [
        {"url": "u", "posted_at": "2026-10-20T00:00:00+00:00", "caption": "Quiz", "image": None}
    ],
}


UNREAD = {"read": "failed"}
VOUCHED = {"school": "utsg", "school_id": 2, "source": "directory", "found_via": ["SOP"]}


@pytest.fixture
def world(monkeypatch):
    saved = []
    monkeypatch.setattr(module.time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(
        module.school_service,
        "get_school",
        lambda slug: SimpleNamespace(name="University of Toronto St. George", city="Toronto"),
    )
    monkeypatch.setattr(module.candidates, "read_since", lambda moment: 0)
    monkeypatch.setattr(
        module.candidates,
        "unscored",
        lambda limit: [
            {"id": "1", "handle": "utmaclub", "school": "utsg", "school_id": 2},
            {"id": "2", "handle": "rocsaut", "school": "utsg", "school_id": 2},
        ],
    )
    monkeypatch.setattr(module, "_next_second_read", 0.0)
    monkeypatch.setattr(module.candidates, "read_in_vain", lambda before: None)
    monkeypatch.setattr(
        module.candidates, "reject_unread", lambda row: saved.append((row, "never read"))
    )
    monkeypatch.setattr(module.candidates, "save_profile", lambda *args: saved.append(args))
    monkeypatch.setattr(
        module.candidates,
        "auto_decide",
        lambda candidate_id, status: saved.append((candidate_id, status)),
    )
    monkeypatch.setattr(module.candidates, "followed_elsewhere", lambda school_id, handles: set())
    monkeypatch.setattr(module, "fetch_profile", lambda handle: PROFILE)
    return saved


def _screen_passes_all(entries):
    """A run_agent where the screen passes every account and Sonnet answers ``entries``."""
    asked = []

    def run_agent(prompt, **kwargs):
        asked.append((kwargs["job"], prompt, kwargs))
        if kwargs["job"] == "follow-screen":
            return {"scores": []}
        return {"scores": entries}

    return asked, run_agent


def test_each_account_is_stored_with_its_score(world, monkeypatch):
    asked, run_agent = _screen_passes_all(
        [{"handle": "utmaclub", "score": 80, "verdict": "approve", "reason": "Weekly quiz nights"}]
    )
    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 1}
    assert [job for job, _prompt, _kwargs in asked] == ["follow-screen", "follow-scorer"]
    _job, message, kwargs = asked[1]
    # The scorer is told the school's full name and city, never just its slug.
    assert "University of Toronto St. George in Toronto" in message
    # It is also told the schools sharing its name, abbreviation or city, whose accounts
    # it must reject (the other U of T campuses here; for UW, Washington and Wisconsin).
    assert "U of T Mississauga and U of T Scarborough, which are other campuses" in message
    assert "{{" not in message and "utmaclub" in message
    # The instructions are the system prompt, the same for every school, so they are cached.
    assert "{{" not in kwargs["system_prompt"] and "utsg" not in kwargs["system_prompt"]
    assert kwargs["tools"] == () and kwargs["model"] == module.CONTROL.model
    assert kwargs["effort"] == module.CONTROL.score_effort
    assert asked[0][2]["model"] == module.CONTROL.screen_model
    assert world[0] == (
        "1",
        PROFILE,
        {"handle": "utmaclub", "score": 80, "verdict": "approve", "reason": "Weekly quiz nights"},
    )
    # The score decides the account right away.
    assert world[1] == ("1", "approved")
    # An account the scorer skipped keeps its profile and is scored next time.
    assert world[2] == ("2", PROFILE, None)


def test_the_screen_rejects_plain_misfits_and_sonnet_scores_only_the_rest(world, monkeypatch):
    asked = []
    rejected = {"handle": "rocsaut", "score": 5, "verdict": "reject", "reason": "A bakery"}

    def run_agent(prompt, **kwargs):
        asked.append((kwargs["job"], prompt))
        if kwargs["job"] == "follow-screen":
            passed = {"handle": "utmaclub", "score": 50, "verdict": "pass", "reason": "Club"}
            return {"scores": [passed, rejected]}
        return {
            "scores": [{"handle": "utmaclub", "score": 80, "verdict": "approve", "reason": "Quiz"}]
        }

    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 2}
    assert "rocsaut" in asked[0][1]
    assert "utmaclub" in asked[1][1] and "rocsaut" not in asked[1][1]
    assert ("2", PROFILE, rejected) in world and ("2", "rejected") in world
    assert ("1", "approved") in world


def test_a_screen_that_does_not_answer_leaves_every_account_to_sonnet(world, monkeypatch):
    jobs = []

    def run_agent(prompt, **kwargs):
        jobs.append(kwargs["job"])
        if kwargs["job"] == "follow-screen":
            raise ClaudeCodeError("gave no answer")
        assert "utmaclub" in prompt and "rocsaut" in prompt
        return {"scores": []}

    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 0}
    assert jobs == ["follow-screen", "follow-scorer"]


def _answer(handle, verdict, reason="r"):
    return {"handle": handle, "score": 50, "verdict": verdict, "reason": reason}


def _sonnet_answers(*rounds):
    """A run_agent where the screen passes every account and Sonnet gives each round in
    turn; a round that is an exception is raised."""
    asked = []
    left = list(rounds)

    def run_agent(prompt, **kwargs):
        if kwargs["job"] == "follow-screen":
            return {"scores": []}
        asked.append((kwargs["job"], prompt, kwargs))
        answer = left.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return {"scores": answer}

    return asked, run_agent


@pytest.mark.parametrize(
    ("second", "status"),
    [("approve", "approved"), ("review", "rejected"), ("reject", "rejected")],
)
def test_an_account_the_scorer_is_unsure_of_is_asked_about_once_more(
    world, monkeypatch, second, status
):
    first = _answer("utmaclub", "review", "No caption names the school")
    last = _answer("utmaclub", second, "Second answer")
    asked, run_agent = _sonnet_answers([first, _answer("rocsaut", "approve")], [last])
    monkeypatch.setattr(module, "run_agent", run_agent)
    reads = []
    monkeypatch.setattr(module, "fetch_profile", lambda handle: reads.append(handle) or PROFILE)

    assert module.score_pending() == {"scored": 2}
    assert [job for job, _prompt, _kwargs in asked] == ["follow-scorer", "follow-scorer-again"]
    (_job, _prompt, one), (_job, again, two) = asked
    # The same question to the same model, about the unsure account only, without a word of
    # the first answer, from the posts already read.
    assert {**one, "job": None, "workdir": None} == {**two, "job": None, "workdir": None}
    assert "utmaclub" in again and "rocsaut" not in again
    assert "No caption names the school" not in again
    assert reads == ["utmaclub", "rocsaut"]
    assert ("1", PROFILE, last) in world and ("1", status) in world
    assert ("2", "approved") in world


def test_one_unsure_answer_never_turns_an_account_down(world, monkeypatch):
    settled = _answer("rocsaut", "reject")
    for failure in (ClaudeCodeError("gave no answer"), ClaudeLimited("usage limit"), []):
        world.clear()
        asked, run_agent = _sonnet_answers([_answer("utmaclub", "review"), settled], failure)
        monkeypatch.setattr(module, "run_agent", run_agent)

        assert module.score_pending() == {"scored": 1}
        assert len(asked) == 2
        # Left without a score, it is scored by the next run; the settled one is kept.
        assert world == [("1", PROFILE, None), ("2", PROFILE, settled), ("2", "rejected")]


def test_an_unsure_answer_about_another_schools_account_is_final(world, monkeypatch):
    looked_up = []
    monkeypatch.setattr(
        module.candidates,
        "followed_elsewhere",
        lambda school_id, handles: looked_up.append((school_id, handles)) or {"rocsaut"},
    )
    asked, run_agent = _sonnet_answers(
        [_answer("utmaclub", "review"), _answer("rocsaut", "review")],
        [_answer("utmaclub", "approve")],
    )
    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 2}
    assert looked_up == [(2, ["utmaclub", "rocsaut"])]
    assert "utmaclub" in asked[1][1] and "rocsaut" not in asked[1][1]
    assert ("1", "approved") in world and ("2", "rejected") in world


def test_an_unsure_answer_without_posts_to_judge_is_final(world, monkeypatch):
    asked, run_agent = _sonnet_answers(
        [_answer("utmaclub", "review"), _answer("rocsaut", "review")]
    )
    monkeypatch.setattr(module, "run_agent", run_agent)
    monkeypatch.setattr(module, "fetch_profile", lambda handle: {"read": "no_posts", "posts": []})

    assert module.score_pending() == {"scored": 2}
    assert len(asked) == 1
    assert ("1", "rejected") in world and ("2", "rejected") in world


def test_an_unsure_answer_about_a_listed_club_that_posts_needs_no_second_question(
    world, monkeypatch
):
    monkeypatch.setattr(
        module.candidates, "unscored", lambda limit: [{"id": "1", "handle": "utmaclub", **VOUCHED}]
    )
    asked, run_agent = _sonnet_answers([_answer("utmaclub", "review")])
    monkeypatch.setattr(module, "run_agent", run_agent)
    recent = {**PROFILE["posts"][0], **_posted(3)["posts"][0]}
    monkeypatch.setattr(module, "fetch_profile", lambda handle: {**PROFILE, "posts": [recent]})

    assert module.score_pending() == {"scored": 1}
    assert len(asked) == 1 and ("1", "approved") in world


@pytest.mark.parametrize("answers", [1, 3])
def test_the_control_file_sets_how_many_unsure_answers_turn_an_account_down(
    world, monkeypatch, answers
):
    monkeypatch.setattr(
        module, "CONTROL", module.CONTROL.model_copy(update={"unsure_answers_to_reject": answers})
    )
    asked, run_agent = _sonnet_answers(*[[_answer("utmaclub", "review")]] * answers)
    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 1}
    assert len(asked) == answers and ("1", "rejected") in world


def test_an_hour_that_used_its_allowance_scores_nothing(world, monkeypatch):
    limits = []
    allowance = module.CONTROL.scores_per_hour
    monkeypatch.setattr(module.candidates, "read_since", lambda moment: allowance - 2)
    monkeypatch.setattr(module.candidates, "unscored", lambda limit: limits.append(limit) or [])
    assert module.score_pending() == {"scored": 0}
    assert limits == [2]
    monkeypatch.setattr(module.candidates, "read_since", lambda moment: allowance)
    monkeypatch.setattr(module, "run_agent", pytest.fail)
    assert module.score_pending() == {"scored": 0}
    assert limits == [2]


def test_a_scorer_that_does_not_answer_scores_nothing(world, monkeypatch):
    def run_agent(prompt, **kwargs):
        raise ClaudeCodeError("gave no answer")

    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 0}
    assert [entry[2] for entry in world] == [None, None]


def test_a_first_failed_read_leaves_the_account_waiting(world, monkeypatch):
    """FIU's travel club was turned down on one failed read."""
    monkeypatch.setattr(
        module, "fetch_profile", lambda handle: UNREAD if handle == "utmaclub" else PROFILE
    )
    asked, run_agent = _sonnet_answers([_answer("rocsaut", "approve")])
    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 1}
    # The scorer is not asked about an account nobody could see.
    assert "utmaclub" not in asked[0][1]
    assert world[0] == ("1", UNREAD, None)
    assert [entry for entry in world[1:] if entry[0] == "1"] == []
    assert ("2", "approved") in world


@pytest.mark.parametrize(
    ("profile", "done"),
    [
        (UNREAD, [("3", UNREAD, None), ("3", "never read")]),
        (PROFILE, [("3", PROFILE, _answer("travel", "approve")), ("3", "approved")]),
    ],
)
def test_the_second_read_settles_the_account(world, monkeypatch, profile, done):
    waiting = {"id": "3", "handle": "travel", "school": "fiu", "read_status": "failed"}
    monkeypatch.setattr(module.candidates, "unscored", lambda limit: [])
    monkeypatch.setattr(module.candidates, "read_in_vain", lambda before: waiting)
    monkeypatch.setattr(module, "fetch_profile", lambda handle: profile)
    _asked, run_agent = _sonnet_answers([_answer("travel", "approve")])
    monkeypatch.setattr(module, "run_agent", run_agent)

    module.score_pending()
    assert world == done


def test_second_reads_wait_a_day_and_are_spread_over_it(world, monkeypatch):
    clock, before, limits = [1_000_000.0], [], []
    waiting = {"id": "3", "handle": "travel", "school": "fiu", "read_status": "failed"}
    monkeypatch.setattr(module.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(
        module.candidates, "read_in_vain", lambda moment: before.append(moment) or waiting
    )
    monkeypatch.setattr(module.candidates, "unscored", lambda limit: limits.append(limit) or [])
    monkeypatch.setattr(module, "fetch_profile", lambda handle: UNREAD)
    gap = 86400 / module.CONTROL.second_reads_per_day
    for later, reads in ((0, 1), (gap - 1, 1), (gap, 2)):
        clock[0] = 1_000_000.0 + later
        module.score_pending(limit=10)
        assert world.count(("3", "never read")) == reads
    waited = datetime.now(timezone.utc) - before[0]
    assert abs(waited - timedelta(hours=module.CONTROL.failed_read_wait_hours)) < timedelta(
        minutes=1
    )
    # A second read takes its place in the run's reads, it is not one more.
    assert limits == [9, 10, 9]


@pytest.mark.parametrize(
    ("read_status", "verdict", "done"),
    [
        # A club somebody vouches for is approved unread, as the phone finds out the rest.
        (None, "review", [("1", UNREAD, _answer("utmaclub", "review")), ("1", "approved")]),
        # Turned down for its name alone, it gets its second read too.
        (None, "reject", [("1", UNREAD, None)]),
        ("failed", "reject", [("1", UNREAD, None), ("1", "never read")]),
        # No answer from the scorer never turns it down.
        ("failed", None, [("1", UNREAD, None)]),
    ],
)
def test_a_listed_club_nobody_could_read(world, monkeypatch, read_status, verdict, done):
    row = {"id": "1", "handle": "utmaclub", "read_status": read_status, **VOUCHED}
    monkeypatch.setattr(module.candidates, "unscored", lambda limit: [row])
    monkeypatch.setattr(module, "fetch_profile", lambda handle: UNREAD)
    _asked, run_agent = _sonnet_answers([_answer("utmaclub", verdict)] if verdict else [])
    monkeypatch.setattr(module, "run_agent", run_agent)

    module.score_pending()
    assert world == done


def test_throttling_stops_the_run(world, monkeypatch):
    def fetch_profile(handle):
        raise FetchBlocked("Instagram answered HTTP 429")

    monkeypatch.setattr(module, "fetch_profile", fetch_profile)
    monkeypatch.setattr(module, "run_agent", pytest.fail)

    assert module.score_pending() == {"scored": 0, "stopped": 1}
    assert world == []


def test_claudes_usage_limit_stops_the_run_and_leaves_accounts_unscored(world, monkeypatch):
    def run_agent(prompt, **kwargs):
        raise ClaudeLimited("hit Claude's usage limit")

    monkeypatch.setattr(module, "run_agent", run_agent)

    assert module.score_pending() == {"scored": 0, "stopped": 1}
    assert world == []


def _posted(days_ago):
    when = datetime.now(timezone.utc) - timedelta(days=days_ago)
    return {"read": "ok", "posts": [{"posted_at": when.isoformat()}]}


@pytest.mark.parametrize(
    ("verdict", "profile", "handle", "expected"),
    [
        ("approve", _posted(400), "anything", "approved"),
        # An account the scorer stays unsure of is rejected, however recently it posted;
        # naming the school is no proof (uoyfencing names York).
        ("review", _posted(3), "anything", "rejected"),
        ("review", _posted(200), "anything", "rejected"),
        ("reject", _posted(5), "anything", "rejected"),
        ("review", {"read": "failed"}, "laurieritalianclub", "rejected"),
        ("review", {"read": "failed"}, "someband", "rejected"),
        ("reject", {"read": "failed"}, "laurierconfessions", "rejected"),
        ("review", {"read": "no_posts"}, "laurierchess", "rejected"),
    ],
)
def test_each_score_decides_the_account(verdict, profile, handle, expected):
    score = {"verdict": verdict, "score": 50, "reason": "r"}
    assert module.decision({"handle": handle}, profile, score) == expected


def test_an_account_the_school_directory_or_a_club_vouches_for_is_approved_on_review():
    listed = {"handle": "someband", "source": "directory", "found_via": ["Laurier Clubs"]}
    ours = {"handle": "someband", "source": "club", "found_via": [], "club_id": 7}
    club_gone = {**ours, "club_id": None}
    crawled = {"handle": "someband", "source": "crawl", "found_via": ["laurierchess"]}
    review = {"verdict": "review", "score": 45, "reason": "r"}
    assert module.decision(listed, {"read": "failed"}, review) == "approved"
    assert module.decision(ours, {"read": "failed"}, review) == "approved"
    days = module.CONTROL.listed_club_post_days
    for vouched in (listed, ours):
        assert module.decision(vouched, _posted(days), review) == "approved"
        assert module.decision(vouched, _posted(days + 1), review) == "rejected"
        assert module.decision(vouched, {"read": "no_posts", "posts": []}, review) == "rejected"
    assert module.decision(crawled, _posted(3), review) == "rejected"
    assert module.decision(club_gone, _posted(3), review) == "rejected"
    assert module.decision(crawled, {"read": "failed"}, review) == "rejected"
    assert module.decision(club_gone, {"read": "failed"}, review) == "rejected"
    reject = {**review, "verdict": "reject"}
    assert module.decision(listed, {"read": "failed"}, reject) == "rejected"
    assert module.decision(listed, _posted(3), reject) == "rejected"


def test_the_scorer_sees_each_posts_day_and_caption_only():
    row = {"handle": "x", "source": "crawl", "found_via": [], "profile": PROFILE}
    assert module._packet(row)["posts"] == [{"posted_on": "2026-10-20", "caption": "Quiz"}]


def test_the_scorer_sees_which_accounts_follow_a_crawled_account():
    row = {"handle": "x", "source": "crawl", "found_via": ["ubco_a", "ubco_b"], "profile": PROFILE}
    assert module._packet(row)["followed_by"] == ["ubco_a", "ubco_b"]
    listed = {**row, "source": "directory", "found_via": ["SSMU Clubs"]}
    assert module._packet(listed)["followed_by"] == []


def test_the_scorer_sees_which_directory_lists_an_account():
    row = {"handle": "x", "source": "directory", "found_via": ["SSMU Clubs"], "profile": PROFILE}
    assert module._packet(row)["directory"] == "SSMU Clubs"
    crawled = {**row, "source": "crawl", "found_via": ["ssmuaeum"]}
    assert module._packet(crawled)["directory"] is None
