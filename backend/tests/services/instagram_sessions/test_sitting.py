import fcntl
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from services.claude_code import ClaudeLimited
from services.instagram_sessions import sitting

TORONTO = ZoneInfo("America/Toronto")
MORNING = datetime(2026, 11, 22, 9, 40, tzinfo=TORONTO)
EARLY = datetime(2026, 11, 22, 9, 0, tzinfo=TORONTO)


class _Table:
    def __init__(self, rows):
        self.rows = rows

    def __getattr__(self, name):
        return lambda *args, **kwargs: self

    def execute(self):
        return SimpleNamespace(data=self.rows)


@pytest.fixture
def state(monkeypatch, tmp_path):
    """Which schools have a carousel waiting and a draft ready; sittings kept in tmp."""
    tables = {"waiting": [], "ready": [], "stories": [], "followers": {}}
    monkeypatch.setattr(sitting, "STATE_PATH", tmp_path / "sat.json")
    monkeypatch.setattr(sitting, "waiting_carousels", lambda moment: list(tables["waiting"]))
    monkeypatch.setattr(sitting, "_ready_drafts", lambda moment: set(tables["ready"]))
    monkeypatch.setattr(sitting, "_stories_due", lambda moment: set(tables["stories"]))
    monkeypatch.setattr(sitting.hand_post, "PREPARED_DIR", tmp_path / "prepared")
    monkeypatch.setattr(sitting, "_followers", lambda day: dict(tables["followers"]))
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: None)
    monkeypatch.setattr(sitting, "_posted_since", lambda school, moment: None)
    monkeypatch.setattr(sitting.hand_post, "settle", lambda school: None)
    return tables


def _post(monkeypatch, *, through_api, automatically=True):
    """How the control box says drafts go up."""
    update = {"post_through_api": through_api, "post_drafts_automatically": automatically}
    monkeypatch.setattr(sitting, "PUBLISHING", sitting.PUBLISHING.model_copy(update=update))


def test_before_the_start_time_only_carousels_posted_outside_a_sitting_are_due(state):
    state["waiting"] = ["uwo"]
    assert sitting.due(EARLY) == ["uwo"]


def test_from_the_start_time_a_school_with_a_draft_sits_once(state):
    state["ready"] = ["uwo", "carleton"]
    assert sitting.due(MORNING) == ["carleton", "uwo"]
    sitting._mark_sat("carleton", MORNING.date())
    assert sitting.due(MORNING) == ["uwo"]


def test_a_school_with_nothing_to_do_gets_no_sitting_until_it_has(state):
    # 2026-12-23: 35 of 43 sittings only read that the draft was empty.
    assert sitting.due(MORNING) == []
    state["ready"] = ["uqam"]
    assert sitting.due(MORNING) == ["uqam"]


def test_a_story_left_to_share_or_a_draft_left_claimed_still_gets_its_sitting(state):
    state["stories"] = ["ubc"]
    assert sitting.due(MORNING) == ["ubc"]
    state["stories"] = []
    path = sitting.hand_post._path("tmu")
    path.parent.mkdir(parents=True)
    path.write_text('{"batch_id": "b-tmu"}')
    assert sitting.due(MORNING) == ["tmu"]


def test_a_story_is_due_only_while_it_can_still_be_shared(monkeypatch):
    asked = []

    class Table(_Table):
        def __getattr__(self, name):
            return lambda *args, **kwargs: (asked.append((name, args)), self)[1]

    rows = [{"id": "b1", "schools": {"slug": "ubc"}}]
    monkeypatch.setattr(sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: Table(rows)))
    monkeypatch.setattr(sitting.school_service, "with_school_slug", lambda row: {"school": "ubc"})
    assert sitting._stories_due(MORNING) == {"ubc"}
    assert ("eq", ("status", "published")) in asked and ("eq", ("story_status", "pending")) in asked
    oldest = MORNING - timedelta(hours=sitting.PUBLISHING.story_max_age_hours)
    assert ("gte", ("published_at", oldest.isoformat())) in asked


def test_the_watchdog_still_sees_work_that_claudes_limit_holds_up(state):
    state["ready"] = ["uwo"]
    sitting._pause(MORNING + timedelta(minutes=30))
    assert sitting.due(MORNING) == []
    assert sitting.left_to_do(MORNING) == ["uwo"]


def test_posting_schools_go_biggest_audience_first(state):
    state["ready"] = ["carleton", "tmu", "uwaterloo"]
    state["followers"] = {"tmu": 194, "uwaterloo": 65, "carleton": 43, "utsc": 153}
    # Schools with only a story left follow, also biggest audience first.
    state["stories"] = ["ubc", "utsc"]
    assert sitting.due(MORNING) == ["tmu", "uwaterloo", "carleton", "utsc", "ubc"]


def test_follower_counts_come_from_each_accounts_newest_stats_run(monkeypatch):
    rows = [
        {"account_key": "tmu", "followers_count": 194},
        {"account_key": "utsc", "followers_count": 153},
        {"account_key": "tmu", "followers_count": 190},
    ]
    monkeypatch.setattr(sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: _Table(rows)))
    assert sitting._followers(MORNING.date()) == {"tmu": 194, "utsc": 153}


def test_drafts_posted_in_the_app_go_up_before_any_carousel_is_finished(state, monkeypatch):
    # Tony, 2027-01-01: the post itself is made in the Instagram app, one sitting at a time.
    _post(monkeypatch, through_api=False)
    state["waiting"] = ["yorku", "carleton"]
    state["ready"] = ["uwaterloo", "carleton", "tmu"]
    state["stories"] = ["utsc"]
    state["followers"] = {"tmu": 194, "uwaterloo": 65, "carleton": 43, "utsc": 153}
    assert sitting.due(MORNING) == ["tmu", "uwaterloo", "carleton", "yorku", "utsc"]
    # Before the start time no draft goes up, whatever curation has written.
    assert sitting.due(EARLY) == ["yorku", "carleton"]
    # A draft its sitting did not post is not tried again the same day.
    sitting._mark_sat("tmu", MORNING.date())
    assert sitting.due(MORNING) == ["uwaterloo", "carleton", "yorku", "utsc"]


def test_through_the_api_a_waiting_carousel_comes_before_the_drafts_left(state, monkeypatch):
    _post(monkeypatch, through_api=True)
    state["waiting"] = ["yorku"]
    state["ready"] = ["carleton"]
    assert sitting.due(MORNING) == ["yorku", "carleton"]


def test_sittings_start_after_the_morning_post_when_the_api_posts(state, monkeypatch):
    state["ready"] = ["carleton"]
    start = MORNING.replace(hour=sitting.CONTROL.start_hour, minute=sitting.CONTROL.start_minute)
    post = MORNING.replace(
        hour=sitting.PUBLISHING.publish_hour, minute=sitting.PUBLISHING.publish_minute
    )
    assert start < post
    _post(monkeypatch, through_api=False)
    assert sitting.due(start) == ["carleton"]
    _post(monkeypatch, through_api=True)
    assert sitting.due(start) == []
    assert sitting.due(post) == ["carleton"]


def test_the_morning_posts_are_finished_soonest_posted_first(state):
    # The morning post put every ready draft up; each school's sitting finishes its
    # carousel in the order they went up, before any school without one.
    state["waiting"] = ["utsc", "tmu", "uwaterloo"]
    state["stories"] = ["yorku"]
    state["followers"] = {"tmu": 194, "utsc": 153, "uwaterloo": 65, "yorku": 120}
    assert sitting.due(MORNING) == ["utsc", "tmu", "uwaterloo", "yorku"]


def test_a_waiting_carousel_gets_a_first_pass_only_while_another_waits_too(state, monkeypatch):
    monkeypatch.setattr(sitting, "_resting", lambda school, moment: school == "ubc")
    state["waiting"] = ["utsc", "tmu", "ubc"]
    assert sitting.first_pass_due("utsc", MORNING)
    # The last carousel waiting (a resting account's does not count) gets its whole sitting.
    state["waiting"] = ["tmu", "ubc"]
    assert not sitting.first_pass_due("tmu", MORNING)
    assert not sitting.first_pass_due("yorku", MORNING)


def test_every_draft_goes_up_before_any_school_is_finished(state, monkeypatch):
    _post(monkeypatch, through_api=False)
    state["ready"] = ["utsc", "tmu", "testu"]
    assert sitting.first_pass_due("utsc", MORNING) and sitting.first_pass_due("tmu", MORNING)
    # The last school left posts and finishes in one sitting.
    sitting._mark_sat("tmu", MORNING.date())
    assert not sitting.first_pass_due("utsc", MORNING)
    # A carousel still waiting for its song counts as a school left.
    state["waiting"] = ["ubc"]
    assert sitting.first_pass_due("utsc", MORNING)
    # Through the API the drafts are up already.
    _post(monkeypatch, through_api=True)
    assert not sitting.first_pass_due("utsc", MORNING)


def test_a_first_pass_that_posted_leaves_the_rest_for_the_later_sitting(state, monkeypatch):
    envs = []

    def run_agent(prompt, **options):
        envs.append(options["env"])
        return {"posted": True, "finished": True, "stories": "none", "claims_sent": 0}

    monkeypatch.setattr(sitting, "run_agent", run_agent)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "_posted_since", lambda school, moment: "b-new")
    sitting.run(_Device(), "ubc", MORNING, first_pass=True)
    assert sitting._left_for_later(MORNING.date()) == {"ubc": "b-new"}
    assert sitting.due(MORNING) == ["ubc"]
    sitting.run(_Device(), "ubc", MORNING)
    assert envs[1]["WAT2DO_SITTING_LEFT_FOR_LATER"] == "b-new"
    assert sitting.due(MORNING) == []


def test_a_first_pass_that_cannot_post_goes_last_and_is_given_up(state, monkeypatch):
    _post(monkeypatch, through_api=False)
    report = {"posted": False, "finished": False, "stories": "none", "problems": "no composer"}
    monkeypatch.setattr(sitting, "run_agent", lambda prompt, **options: dict(report))
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    state["ready"] = ["tmu", "utsc"]
    state["followers"] = {"tmu": 194, "utsc": 153}
    sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    # The next school's post does not wait for a second try at this one.
    assert sitting.due(MORNING) == ["utsc", "tmu"]
    for _ in range(sitting.CONTROL.sitting_attempts - 1):
        sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    assert sitting.due(MORNING) == ["utsc"]


def _claimed(school, **draft):
    """A draft an earlier sitting prepared for posting by hand and never recorded."""
    path = sitting.hand_post._path(school)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"batch_id": f"b-{school}", **draft}))


def test_a_worker_stopped_between_the_passes_still_finds_its_schools(state, monkeypatch):
    _post(monkeypatch, through_api=False)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    state["ready"] = ["tmu", "utsc", "ubc"]
    state["followers"] = {"tmu": 194, "utsc": 153, "ubc": 2}

    def stopped(prompt, **options):
        # The post is up and recorded (`ig record post`), then the whole worker is stopped.
        sitting.keep_for_later("tmu", "b-tmu", MORNING)
        raise KeyboardInterrupt

    monkeypatch.setattr(sitting, "run_agent", stopped)
    with pytest.raises(KeyboardInterrupt):
        sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    state["ready"] = ["utsc", "ubc"]
    # Started again: the posts still to make first, then the second pass of tmu.
    assert sitting.due(MORNING) == ["utsc", "ubc", "tmu"]
    assert sitting.first_pass_due("utsc", MORNING) and not sitting.first_pass_due("tmu", MORNING)
    envs = []
    monkeypatch.setattr(
        sitting, "run_agent", lambda prompt, **o: envs.append(o["env"]) or {"posted": True}
    )
    sitting.run(_Device(), "tmu", MORNING)
    assert envs[0]["WAT2DO_SITTING_LEFT_FOR_LATER"] == "b-tmu"
    assert sitting.due(MORNING) == ["utsc", "ubc"]


def test_a_school_whose_post_failed_gets_no_second_pass(state, monkeypatch, caplog):
    _post(monkeypatch, through_api=False)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "run_agent", lambda prompt, **options: {"posted": False})
    sitting.keep_for_later("ubc", "b-ubc", MORNING)
    state["ready"] = ["tmu"]
    for _ in range(sitting.CONTROL.sitting_attempts):
        assert sitting.due(MORNING) == ["tmu", "ubc"]
        sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    assert sitting.due(MORNING) == ["ubc"]
    assert "tmu gets no more sittings today" in caplog.text


def test_a_post_shared_but_never_recorded_is_settled_before_any_second_pass(state, monkeypatch):
    _post(monkeypatch, through_api=False)
    state["ready"] = ["utsc"]
    state["followers"] = {"tmu": 194, "utsc": 153}
    sitting.keep_for_later("ubc", "b-ubc", MORNING)
    _claimed("tmu", share_tapped_at="2026-11-22T14:38:00+00:00")
    assert sitting.due(MORNING) == ["tmu", "utsc", "ubc"]
    assert sitting.first_pass_due("tmu", MORNING)


def test_the_next_sitting_records_what_another_school_shared(state, monkeypatch):
    _post(monkeypatch, through_api=False)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "run_agent", lambda prompt, **options: {"posted": True})
    asked = []

    def run_instagram(school, *command):
        asked.append((school, command[0]))
        return {"status": "published", "permalink": "https://x/p/TMU/"}

    monkeypatch.setattr(sitting.hand_post, "run_instagram", run_instagram)
    _claimed("tmu", share_tapped_at="2026-11-22T14:38:00+00:00")
    _claimed("ubc")  # prepared, never shared: its own sitting looks after it
    sitting.run(_Device(), "utsc", MORNING)
    assert asked == [("tmu", "record-post")]
    assert sitting.hand_post.prepared("tmu") is None
    assert sitting._left_for_later(MORNING.date()) == {"tmu": "b-tmu"}


def test_a_first_pass_that_posts_nothing_is_not_taken_for_an_earlier_one(state, monkeypatch):
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "run_agent", lambda prompt, **options: {"posted": False})
    sitting.keep_for_later("tmu", "b-morning", MORNING)
    sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    assert sitting._state()[MORNING.date().isoformat()]["tries"] == {"tmu": 1}


def test_a_gif_is_remembered_whatever_happens_to_its_sitting(state):
    assert not sitting.gif_done("b1")
    sitting.note_gif("b1")
    assert sitting.gif_done("b1") and not sitting.gif_done("b2")


def test_schools_whose_first_pass_left_work_sit_before_the_rest(state, monkeypatch):
    def run_agent(prompt, **options):
        return {"posted": False, "finished": True, "stories": "3 of 3", "claims_sent": 0}

    monkeypatch.setattr(sitting, "run_agent", run_agent)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: ("b-ubc", 0))
    state["followers"] = {"tmu": 194, "utsc": 153, "ubc": 2}
    sitting.run(_Device(), "ubc", MORNING, first_pass=True)
    # The first pass is not the day's sitting: ubc stays due, ahead of bigger accounts
    # with only a story left.
    state["stories"] = ["tmu", "utsc"]
    assert sitting.due(MORNING) == ["ubc", "tmu", "utsc"]
    assert sitting._left_for_later(MORNING.date()) == {"ubc": "b-ubc"}
    # Among the schools a first pass left, the earliest pass comes first, whatever the size.
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: ("b-tmu", 0))
    sitting.run(_Device(), "tmu", MORNING, first_pass=True)
    assert sitting.due(MORNING) == ["ubc", "tmu", "utsc"]


def test_a_carousel_posted_after_the_days_sitting_still_gets_what_its_first_pass_left(
    state, monkeypatch
):
    # 2026-12-17: 12 carousels published from noon on, after their schools had sat, got
    # their song and story in a first pass and never their like, GIF and repost.
    report = {"posted": False, "finished": True, "stories": "3 of 3", "claims_sent": 0}
    monkeypatch.setattr(sitting, "run_agent", lambda prompt, **options: dict(report))
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    sitting._mark_sat("ubc", MORNING.date())
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: ("b-ubc", 0))
    sitting.run(_Device(), "ubc", MORNING, first_pass=True)
    assert sitting.due(MORNING) == ["ubc"]
    sitting.run(_Device(), "ubc", MORNING)
    assert sitting.due(MORNING) == []


def test_a_first_pass_says_so_and_the_later_sitting_gets_what_it_left(state, monkeypatch):
    envs = []

    def run_agent(prompt, **options):
        envs.append(options["env"])
        return {"posted": False, "finished": True, "stories": "3 of 3", "claims_sent": 0}

    monkeypatch.setattr(sitting, "run_agent", run_agent)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: ("b-ubc", 0))
    sitting.run(_Device(), "ubc", MORNING, first_pass=True)
    sitting.run(_Device(), "ubc", MORNING)
    first, later = envs
    assert first["WAT2DO_SITTING_FIRST_PASS"] == "1"
    assert "WAT2DO_SITTING_LEFT_FOR_LATER" not in first
    assert "WAT2DO_SITTING_FIRST_PASS" not in later
    assert later["WAT2DO_SITTING_LEFT_FOR_LATER"] == "b-ubc"
    # Done once: a later retry of the song never gets the like, GIF and repost again.
    assert sitting._left_for_later(MORNING.date()) == {}
    assert sitting._sat_on(MORNING.date()) == ["ubc"]


def test_no_sitting_outside_action_hours(state):
    state["waiting"] = ["uwo"]
    assert sitting.due(MORNING.replace(hour=sitting.EMULATOR.action_end_hour)) == []


def test_only_the_last_week_of_sittings_is_kept(state):
    old = MORNING.date() - timedelta(days=8)
    sitting._mark_sat("uwo", old)
    sitting._mark_sat("ubc", MORNING.date())
    assert sitting._sat_on(old) == []
    assert sitting._sat_on(MORNING.date()) == ["ubc"]


class _Device:
    def __init__(self):
        self.released = False

    def release_screen(self):
        self.released = True


def test_a_sitting_runs_claude_with_only_the_ig_command_on_the_second_login(monkeypatch, state):
    seen = {}

    def run_agent(prompt, **options):
        seen.update(options, prompt=prompt)
        return {
            "posted": True,
            "finished": True,
            "stories": "3 of 3",
            "claims_sent": 1,
            "problems": "",
        }

    monkeypatch.setattr(sitting, "run_agent", run_agent)
    monkeypatch.setattr(
        sitting.school_service,
        "get_school",
        lambda slug: SimpleNamespace(name="Western University"),
    )
    device = _Device()
    report = sitting.run(device, "uwo", MORNING)
    assert report["claims_sent"] == 1
    assert "{{" not in seen["prompt"]
    assert device.released
    assert seen["tools"] == ("Bash", "Read")
    # The agent drives the emulator itself with raw adb (Tony, 2026-12-02).
    assert seen["allowed_tools"] == ("Bash(ig:*)", "Bash(adb:*)", "Read(./**)")
    assert seen["max_turns"] == sitting.CONTROL.sitting_max_turns
    assert seen["max_budget_usd"] == sitting.CONTROL.sitting_max_budget_usd
    env = seen["env"]
    assert env["WAT2DO_ADB_SERIAL"] == sitting.EMULATOR.serial and env["WAT2DO_ADB"]
    assert env["WAT2DO_SITTING_SCHOOL"] == "uwo"
    assert env["WAT2DO_EMULATOR_HELD"] == "1"
    assert env["PATH"].startswith(str(sitting.HERE))
    assert env["CLAUDE_CONFIG_DIR"].endswith(sitting.CONTROL.claude_config_dir.lstrip("~"))
    # No application secret reaches the sitting.
    assert not any("DATABASE" in key or "KEY" in key for key in env)
    assert "wat2do.uwo" in seen["prompt"] and "Western University" in seen["prompt"]
    assert "{{" not in seen["prompt"]
    assert sitting._sat_on(MORNING.date()) == ["uwo"]


def test_claudes_usage_limit_leaves_the_sitting_due(monkeypatch, state):
    def limited(prompt, **options):
        raise ClaudeLimited("hit Claude's usage limit")

    monkeypatch.setattr(sitting, "run_agent", limited)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    assert sitting.run(_Device(), "uwo", MORNING) is None
    assert sitting._sat_on(MORNING.date()) == []


def test_a_waiting_carousel_is_retried_only_after_the_retry_gap(monkeypatch):
    moment = datetime(2026, 11, 22, 15, tzinfo=timezone.utc)
    just_tried = (moment - timedelta(minutes=1)).isoformat()
    waited = (moment - timedelta(minutes=sitting.PUBLISHING.music_retry_minutes)).isoformat()
    rows = [
        {
            "music_attempts": 1,
            "updated_at": just_tried,
            "published_at": just_tried,
            "school_record": {"slug": "uwo"},
        },
        {
            "music_attempts": 1,
            "updated_at": waited,
            "published_at": waited,
            "school_record": {"slug": "ubc"},
        },
        {
            "music_attempts": 0,
            "updated_at": just_tried,
            "published_at": just_tried,
            "school_record": {"slug": "sfu"},
        },
    ]
    monkeypatch.setattr(sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: _Table(rows)))
    assert sitting.waiting_carousels(moment) == ["ubc", "sfu"]


def test_claudes_usage_limit_pauses_every_sitting(monkeypatch, state):
    def limited(prompt, **options):
        raise ClaudeLimited("hit Claude's usage limit")

    monkeypatch.setattr(sitting, "run_agent", limited)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    state["ready"] = ["uwo"]
    assert sitting.due(MORNING)
    sitting.run(_Device(), "uwo", MORNING)
    assert sitting.due(MORNING) == []
    later = MORNING + timedelta(minutes=sitting.CONTROL.limit_pause_minutes)
    assert sitting.due(later)[0] == "uwo"


def test_a_sitting_that_breaks_off_is_tried_again_then_given_up(monkeypatch, state):
    def broken(prompt, **options):
        raise sitting.ClaudeCodeError("failed (exit 1)")

    monkeypatch.setattr(sitting, "run_agent", broken)
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    state["ready"] = ["uwo"]
    for attempt in range(1, sitting.CONTROL.sitting_attempts + 1):
        assert "uwo" in sitting.due(MORNING)
        report = sitting.run(_Device(), "uwo", MORNING)
        assert "did not finish" in report["problems"]
    assert "uwo" not in sitting.due(MORNING)


@pytest.fixture
def song_tries(monkeypatch):
    """The school's carousel waiting for its song, as each read finds it; records kept."""
    reads: list = []
    recorded: list = []
    monkeypatch.setattr(sitting, "_song_waiting", lambda school: reads.pop(0))
    monkeypatch.setattr(
        sitting.music,
        "record",
        lambda batch_id, status, attempts, **kw: recorded.append((batch_id, status, attempts, kw)),
    )
    return SimpleNamespace(reads=reads, recorded=recorded)


def test_a_sitting_that_recorded_no_song_still_counts_a_try(song_tries):
    song_tries.reads.append(("b1", 1))
    sitting._count_unrecorded_song("uwo", ("b1", 1))
    assert song_tries.recorded == [
        ("b1", "pending", 2, {"error": "The sitting ended without recording a song"})
    ]


def test_a_carousel_posted_in_the_sitting_without_a_song_counts_its_first_try(song_tries):
    song_tries.reads.append(("new", 0))
    sitting._count_unrecorded_song("uwo", None)
    assert [(batch, attempts) for batch, _, attempts, _ in song_tries.recorded] == [("new", 1)]


def test_the_last_unrecorded_try_gives_the_song_up(song_tries):
    last = sitting.PUBLISHING.music_attempts - 1
    song_tries.reads.append(("b1", last))
    sitting._count_unrecorded_song("uwo", ("b1", last))
    assert song_tries.recorded[0][1] == "failed"


def test_a_recorded_song_try_or_a_set_song_is_left_alone(song_tries):
    song_tries.reads.extend([("b1", 2), None])
    sitting._count_unrecorded_song("uwo", ("b1", 1))
    sitting._count_unrecorded_song("uwo", ("b1", 1))
    assert song_tries.recorded == []


def test_a_draft_left_prepared_is_settled_and_said_in_the_report(monkeypatch, state):
    monkeypatch.setattr(sitting.hand_post, "settle", lambda school: "released the prepared draft")
    monkeypatch.setattr(
        sitting,
        "run_agent",
        lambda prompt, **options: {
            "posted": False,
            "finished": False,
            "stories": "",
            "claims_sent": 0,
            "problems": "The composer never opened.",
        },
    )
    monkeypatch.setattr(sitting.school_service, "get_school", lambda slug: None)
    report = sitting.run(_Device(), "uwo", MORNING)
    assert report["problems"] == "The composer never opened. Code released the prepared draft."


def test_sweeps_wait_only_for_fresh_carousels_a_sitting_would_take_now(monkeypatch, tmp_path):
    monkeypatch.setattr(sitting, "STATE_PATH", tmp_path / "sat.json")
    moment = datetime(2026, 12, 5, 10, 30, tzinfo=TORONTO)
    fresh = (moment - timedelta(minutes=55)).isoformat()
    stale = (moment - timedelta(minutes=sitting.CONTROL.sweep_yield_minutes + 1)).isoformat()
    on_emulator = next(s for s in sitting.EMULATOR.android_user_by_school if s != "uwo")

    def row(school, published_at):
        return {
            "music_attempts": 0,
            "updated_at": published_at,
            "published_at": published_at,
            "school_record": {"slug": school},
        }

    rows = [row(on_emulator, fresh), row("testu", fresh), row("uwo", stale)]
    ready = set()
    monkeypatch.setattr(sitting, "_ready_drafts", lambda moment: set(ready))
    monkeypatch.setattr(sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: _Table(rows)))
    # The hidden test school has no sitting of the worker's; a carousel older than the
    # yield window holds no sweep back, though its sitting is still due.
    assert sitting.sweeps_wait_for(moment) == [on_emulator]
    assert "uwo" in sitting.waiting_carousels(moment)
    # A draft still to post in the app holds them too, until its school has sat.
    ready.update({"tmu", "testu"})
    assert sitting.sweeps_wait_for(moment) == ["tmu", on_emulator]
    assert "tmu" not in sitting.sweeps_wait_for(moment.replace(hour=9, minute=5))
    sitting._mark_sat("tmu", moment.date())
    assert sitting.sweeps_wait_for(moment) == [on_emulator]
    # Outside the emulator's hours, or while Claude's limit pauses the sittings, none run.
    night = moment.replace(hour=sitting.EMULATOR.action_end_hour)
    assert sitting.sweeps_wait_for(night) == []
    sitting._save({"paused_until": (moment + timedelta(minutes=5)).isoformat()}, moment.date())
    assert sitting.sweeps_wait_for(moment) == []


def test_an_account_resting_after_a_challenge_gets_no_sitting(state):
    """2026-12-05: sittings kept reopening five accounts' posts behind "Try Again Later"."""
    from services.instagram_sessions import notification

    state["waiting"] = ["uwo", "ubc"]
    notification.pause("uwo", "Try Again Later", now=MORNING.astimezone(timezone.utc))
    due = sitting.due(MORNING)
    assert due[0] == "ubc" and "uwo" not in due
    # Once the rest is over, its carousel comes first again.
    after = MORNING + timedelta(hours=notification.DMS.challenge_pause_hours, minutes=1)
    assert sitting.due(after)[0] == "uwo"


def test_a_sitting_stopped_by_a_challenge_keeps_one_song_try_for_after_the_rest(song_tries):
    from services.instagram_sessions import notification

    notification.pause("uwo", "Try Again Later")
    song_tries.reads.append(("b1", 1))
    sitting._count_unrecorded_song("uwo", ("b1", 1))
    (recorded,) = song_tries.recorded
    assert recorded[:3] == ("b1", "pending", sitting.PUBLISHING.music_attempts - 1)
    assert recorded[3]["error"].startswith("Rested: ")


def test_sweeps_never_wait_for_a_resting_account(monkeypatch, tmp_path):
    from services.instagram_sessions import notification

    monkeypatch.setattr(sitting, "STATE_PATH", tmp_path / "sat.json")
    moment = datetime(2026, 12, 5, 10, 30, tzinfo=TORONTO)
    fresh = (moment - timedelta(minutes=5)).isoformat()
    row = {
        "music_attempts": 0,
        "updated_at": fresh,
        "published_at": fresh,
        "school_record": {"slug": "uwo"},
    }
    monkeypatch.setattr(
        sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: _Table([row]))
    )
    # Its next draft waits with it.
    monkeypatch.setattr(sitting, "_ready_drafts", lambda moment: {"uwo"})
    assert sitting.sweeps_wait_for(moment) == ["uwo"]
    notification.pause("uwo", "Try Again Later", now=moment.astimezone(timezone.utc))
    assert sitting.sweeps_wait_for(moment) == []


def test_a_draft_waiting_for_a_person_brings_no_sitting(monkeypatch):
    # While the switch is off a person looks through the events and posts the carousels.
    reads = []
    monkeypatch.setattr(sitting, "get_sb", lambda: reads.append("read"))
    _post(monkeypatch, through_api=False, automatically=False)
    assert sitting._ready_drafts(MORNING) == set()
    assert reads == []


def test_no_draft_is_ready_while_a_curation_run_still_writes(monkeypatch, tmp_path):
    # Its drafts are not all saved and audited, and `ig prepare` would wait for it.
    _post(monkeypatch, through_api=False)
    monkeypatch.setattr(sitting.tempfile, "gettempdir", lambda: str(tmp_path))
    monkeypatch.setattr(sitting, "postable_drafts", lambda at: {"tmu"})
    assert sitting._ready_drafts(MORNING) == {"tmu"}
    with (tmp_path / sitting.CAROUSEL_LOCK).open("a") as curating:
        fcntl.flock(curating, fcntl.LOCK_EX)
        assert sitting._ready_drafts(MORNING) == set()
    assert sitting._ready_drafts(MORNING) == {"tmu"}


def test_a_draft_can_be_posted_from_two_events_still_in_time_on(monkeypatch):
    asked = []

    class Table(_Table):
        def __getattr__(self, name):
            return lambda *args, **kwargs: (asked.append((name, args)), self)[1]

    def draft(school, *events, hour=9):
        return {
            "account_key": school,
            "created_at": MORNING.replace(hour=hour, minute=3).isoformat(),
            "instagram_publish_items": [{"event_id": event} for event in events],
        }

    tables = {
        "instagram_publish_batches": [
            draft("tmu", 1, 2, 3),
            # Event 4 has no date left that is far enough away; an event can be deleted too.
            draft("utsg", 1, 4),
            draft("ubc", 5, None),
            draft("ocadu", 5),
            draft("fiu", 1, 2),
            draft("sfu", 1, 2, hour=11),
        ],
        # One row a date: an event with two dates still counts once.
        "event_dates": [{"event_id": event} for event in (1, 1, 2, 3, 5, 5)],
        # fiu has no connected account.
        "instagram_publishing_accounts": [
            {"account_key": school} for school in ("tmu", "utsg", "ubc", "ocadu", "sfu", "mit")
        ],
    }
    monkeypatch.setattr(
        sitting, "get_sb", lambda: SimpleNamespace(table=lambda name: Table(tables[name]))
    )
    assert sitting.PUBLISHING.minimum_event_slides == 2
    assert sitting.postable_drafts(MORNING) == {"tmu", "sfu"}
    earliest = MORNING + timedelta(hours=sitting.PUBLISHING.minimum_lead_hours)
    assert ("gte", ("dtstart_utc", earliest.astimezone(timezone.utc).isoformat())) in asked
    assert ("in_", ("event_id", [1, 2, 3, 4, 5])) in asked
    assert ("eq", ("requires_reauthorization", False)) in asked
    assert ("eq", ("local_date", "2026-11-22")) in asked
    # The morning post never saw the draft of the 11:00 curation run.
    assert sitting.postable_drafts(MORNING, drafted_before=MORNING) == {"tmu"}
    tables["instagram_publish_batches"] = []
    assert sitting.postable_drafts(MORNING) == set()
