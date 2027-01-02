from datetime import datetime, timezone
from uuid import uuid4

import pytest

from schemas.club import ClubCreate
from services.instagram_follow import candidates as module


@pytest.fixture
def sb(fake_sb, patch_sb):
    patch_sb("services.instagram_follow.candidates")
    return fake_sb


def test_known_handles_cover_every_status(sb):
    sb.set_response(data=[{"handle": "utmaclub"}, {"handle": "rejected.club"}])

    assert module.known_handles(7) == {"utmaclub", "rejected.club"}
    sb.eq.assert_any_call("school_id", 7)
    assert not [call for call in sb.eq.call_args_list if call.args[0] == "status"]


def test_a_requested_account_never_replaces_an_existing_row(sb):
    module.add_candidate(7, "@UTMAClub", source="crawl", name="UTMAC", found_via=["rocsaut"])

    row = sb.upsert.call_args.args[0]
    assert row["handle"] == "utmaclub"
    assert (row["source"], row["status"], row["found_via"]) == ("crawl", "pending", ["rocsaut"])
    assert sb.upsert.call_args.kwargs == {
        "on_conflict": "school_id,handle",
        "ignore_duplicates": True,
    }


def _pending(candidate_id, handle="utmaclub"):
    return {
        "id": str(candidate_id),
        "handle": handle,
        "name": "UTMAC",
        "school_record": {"slug": "utsg"},
    }


def test_approving_creates_the_club_when_the_school_has_none(sb, monkeypatch):
    candidate_id = uuid4()
    sb.queue_responses([[_pending(candidate_id)]])
    monkeypatch.setattr(
        module.club_service, "lookup_club_by_school_and_ig", lambda school, handle: None
    )
    created = []

    def create_club(data, *, created_by, auto_approve):
        created.append((data, created_by, auto_approve))
        return type("Club", (), {"id": 55})()

    monkeypatch.setattr(module.club_service, "create_club", create_club)

    outcomes = module.decide([(candidate_id, "approved")], decided_by="admin-1")

    assert outcomes == {"approved": 1, "rejected": 0}
    [(data, created_by, auto_approve)] = created
    assert data == ClubCreate(club_name="UTMAC", ig="utmaclub", school="utsg")
    assert (created_by, auto_approve) == (None, True)
    update = sb.update.call_args.args[0]
    assert (update["status"], update["club_id"], update["decided_by"]) == (
        "approved",
        55,
        "admin-1",
    )


def test_approving_reuses_the_schools_existing_club(sb, monkeypatch):
    candidate_id = uuid4()
    sb.queue_responses([[_pending(candidate_id)]])
    monkeypatch.setattr(
        module.club_service, "lookup_club_by_school_and_ig", lambda school, handle: {"id": 9}
    )
    monkeypatch.setattr(module.club_service, "create_club", pytest.fail)

    module.decide([(candidate_id, "approved")], decided_by="admin-1")

    assert sb.update.call_args.args[0]["club_id"] == 9


def test_approving_a_row_found_for_a_club_gives_that_club_its_account(sb, monkeypatch):
    candidate_id = uuid4()
    sb.queue_responses([[{**_pending(candidate_id), "club_id": 12}]])
    monkeypatch.setattr(
        module.club_service,
        "get_club",
        lambda club_id: type("Club", (), {"id": club_id, "school": "utsg", "ig": None})(),
    )
    updated = []
    monkeypatch.setattr(
        module.club_service, "update_club", lambda club_id, data: updated.append((club_id, data))
    )
    monkeypatch.setattr(module.club_service, "lookup_club_by_school_and_ig", pytest.fail)
    monkeypatch.setattr(module.club_service, "create_club", pytest.fail)

    module.decide([(candidate_id, "approved")], decided_by=None)

    assert updated == [(12, module.ClubUpdate(ig="utmaclub"))]
    assert sb.update.call_args.args[0]["club_id"] == 12


def test_a_club_that_found_its_own_account_keeps_it(sb, monkeypatch):
    candidate_id = uuid4()
    sb.queue_responses([[{**_pending(candidate_id), "club_id": 12}]])
    monkeypatch.setattr(
        module.club_service,
        "get_club",
        lambda club_id: type("Club", (), {"id": club_id, "school": "utsg", "ig": "utmac"})(),
    )
    monkeypatch.setattr(module.club_service, "update_club", pytest.fail)

    module.decide([(candidate_id, "approved")], decided_by=None)

    assert sb.update.call_args.args[0]["club_id"] == 12


def test_rejecting_creates_nothing_and_decisions_on_settled_rows_are_skipped(sb, monkeypatch):
    rejected, settled = uuid4(), uuid4()
    sb.queue_responses([[_pending(rejected)]])
    monkeypatch.setattr(module.club_service, "create_club", pytest.fail)

    outcomes = module.decide([(rejected, "rejected"), (settled, "approved")], decided_by="admin-1")

    assert outcomes == {"approved": 0, "rejected": 1}
    sb.or_.assert_any_call(module._DECIDABLE)
    assert "club_id" not in sb.update.call_args.args[0]


def test_approving_an_account_found_already_followed_keeps_it_followed(sb, monkeypatch):
    # A reconcile found it on the school's Following list: it got no club until now.
    candidate_id = uuid4()
    sb.queue_responses([[{**_pending(candidate_id), "status": "followed"}]])
    monkeypatch.setattr(
        module.club_service, "lookup_club_by_school_and_ig", lambda school, handle: {"id": 9}
    )

    outcomes = module.decide([(candidate_id, "approved")], decided_by=None)

    assert outcomes == {"approved": 1, "rejected": 0}
    update = sb.update.call_args.args[0]
    assert update["club_id"] == 9
    assert "status" not in update


def test_rejecting_an_account_found_already_followed_rejects_it(sb, monkeypatch):
    # The database turns rejecting a followed row into unfollow.
    candidate_id = uuid4()
    sb.queue_responses([[{**_pending(candidate_id), "status": "followed"}]])
    monkeypatch.setattr(module.club_service, "create_club", pytest.fail)

    module.decide([(candidate_id, "rejected")], decided_by=None)

    update = sb.update.call_args.args[0]
    assert update["status"] == "rejected"
    assert "club_id" not in update


def test_only_pending_rows_and_followed_ones_never_decided_wait_for_the_scorer():
    # The score is stored before the decision, so deciding never asks for scored_at null.
    # A club's own account is decided only once its club is gone.
    assert module._DECIDABLE == (
        "status.eq.pending,and(status.eq.followed,or(source.neq.club,club_id.is.null))"
    )


def test_a_read_profile_and_its_score_are_stored(sb):
    posts = [
        {
            "url": "https://www.instagram.com/p/NEW/",
            "posted_at": "2026-10-20T00:00:00+00:00",
            "caption": "Quiz",
            "image": None,
        }
    ]

    module.save_profile(
        "c1",
        {"read": "ok", "name": "UTMAC", "followers_count": 436, "posts": posts},
        {"score": 82, "verdict": "approve", "reason": "Weekly mahjong nights"},
    )

    update = sb.update.call_args.args[0]
    assert update["last_posted_at"] == "2026-10-20T00:00:00+00:00"
    assert update["recent_posts"] == posts
    assert (update["score"], update["verdict"], update["name"]) == (82, "approve", "UTMAC")
    assert "scored_at" in update


def test_stored_posts_keep_a_short_caption(sb, monkeypatch):
    monkeypatch.setattr(
        module, "CONTROL", module.CONTROL.model_copy(update={"recent_post_caption_characters": 5})
    )
    post = {
        "url": "https://www.instagram.com/p/NEW/",
        "posted_at": "2026-10-20T00:00:00+00:00",
        "caption": "Mahjong night in the SLC",
        "image": "https://scontent.cdninstagram.com/new.jpg",
    }

    module.save_profile("c1", {"read": "ok", "posts": [post]}, None)

    [stored] = sb.update.call_args.args[0]["recent_posts"]
    assert stored == {**post, "caption": "Mahjo"}


def test_an_unanswered_score_leaves_the_account_to_score_again(sb):
    module.save_profile("c1", {"read": "failed"}, None)

    update = sb.update.call_args.args[0]
    assert update["read_status"] == "failed"
    assert update["recent_posts"] == []
    assert "scored_at" not in update


def test_listed_clubs_are_queued_for_scoring_for_their_school_once(sb, monkeypatch):
    monkeypatch.setattr(
        module.school_service, "get_school_id", lambda slug: {"utsg": 7, "utm": 8}.get(slug)
    )
    sb.queue_responses(
        [
            [
                {"id": 1, "club_name": "UTMAC", "ig": "@UTMAClub", "school_id": 7},
                {"id": 2, "club_name": "Duplicate", "ig": "utmaclub", "school_id": 7},
                {"id": 3, "club_name": "Website", "ig": "https://instagram.com/x", "school_id": 7},
                {"id": 4, "club_name": "No account", "ig": "utmmsa", "school_id": 99},
            ],
            [{"handle": "utmaclub"}],
        ]
    )

    assert module.sync_club_targets() == 1

    [rows] = sb.upsert.call_args.args
    assert rows == [
        {
            "school_id": 7,
            "handle": "utmaclub",
            "name": "UTMAC",
            "source": "club",
            "status": "pending",
            "club_id": 1,
        }
    ]
    assert sb.upsert.call_args.kwargs == {
        "on_conflict": "school_id,handle",
        "ignore_duplicates": True,
    }
    sb.eq.assert_any_call("status", "approved")


@pytest.mark.parametrize(
    ("value", "handle"),
    [
        ("@UTMAClub", "utmaclub"),
        (" utm.mocktrials ", "utm.mocktrials"),
        ("https://instagram.com/x", None),
        ("", None),
        (None, None),
    ],
)
def test_handles_are_bare_usernames(value, handle):
    assert module.normalize_handle(value) == handle


def test_confirming_a_followed_account_keeps_the_day_it_was_followed(sb):
    module.mark_followed("1", tapped=False)

    update = sb.update.call_args.args[0]
    assert update["status"] == "followed"
    assert "followed_at" not in update


def test_a_follow_that_failed_after_its_tap_is_dated(sb):
    module.mark_follow_failed("1", "bell never showed", tapped=True)
    assert "followed_at" in sb.update.call_args.args[0]

    module.mark_follow_failed("2", "profile never loaded")
    assert "followed_at" not in sb.update.call_args.args[0]


@pytest.mark.parametrize(
    ("waiting", "status"), [("approved", "approved"), ("to_unfollow", "unfollow")]
)
def test_a_recently_failed_try_is_not_offered_again_yet(monkeypatch, waiting, status):
    from types import SimpleNamespace

    calls = []

    class _Query:
        def __getattr__(self, name):
            def chain(*args, **kwargs):
                calls.append((name, args))
                return self

            return chain

        def execute(self):
            return SimpleNamespace(data=[])

    monkeypatch.setattr(module, "get_sb", lambda: SimpleNamespace(table=lambda _name: _Query()))
    getattr(module, waiting)(7, 5)
    (filter_,) = [args[0] for name, args in calls if name == "or_"]
    assert filter_.startswith("follow_error.is.null,updated_at.lt.")
    assert ("eq", ("status", status)) in calls
    assert ("select", ("id,handle,follow_error",)) in calls


def test_the_schools_own_following_list_gives_every_account_it_follows_a_row(sb, monkeypatch):
    monkeypatch.setattr(module.school_service, "get_school_id", lambda slug: 7)
    monkeypatch.setattr(module, "known_handles", lambda school_id: {"utmaclub", "uoysbs"})
    added = []
    monkeypatch.setattr(
        module, "add_candidate", lambda school_id, handle, **kwargs: added.append((handle, kwargs))
    )

    module.record_following(
        "tmu",
        ["utmaclub", "UoYSBS", "newclub", "dipanddrink.offical", "a_member"],
        ["utmaclub", "newclub", "dipanddrink.offical"],
    )

    # Only a public account with no row is new; the school's partner is left alone.
    assert added == [("newclub", {"source": "crawl", "found_via": ["wat2do.tmu"]})]
    seen, unfollow = [call.args[0] for call in sb.update.call_args_list]
    assert set(seen) == {"seen_following_at"}
    assert unfollow["status"] == "unfollow"
    sb.in_.assert_any_call("handle", ["a_member", "newclub", "uoysbs", "utmaclub"])
    # Only a rejected row goes back to be unfollowed.
    sb.eq.assert_any_call("status", "rejected")


def test_scoring_takes_an_equal_share_of_each_schools_oldest_accounts(sb, monkeypatch):
    monkeypatch.setattr(
        module,
        "EMULATOR",
        module.EMULATOR.model_copy(update={"android_user_by_school": {"ubc": 0, "mit": 0}}),
    )
    monkeypatch.setattr(module.school_service, "get_school_id", {"ubc": 1, "mit": 2}.get)
    sb.queue_responses(
        [
            [{"id": "1", "handle": "a", "school_record": {"slug": "ubc"}}],
            [{"id": "2", "handle": "b", "school_record": {"slug": "mit"}}],
        ]
    )

    rows = module.unscored(10)

    assert [(row["handle"], row["school"]) for row in rows] == [("a", "ubc"), ("b", "mit")]
    sb.or_.assert_any_call(module._DECIDABLE)
    sb.eq.assert_any_call("school_id", 1)
    sb.eq.assert_any_call("school_id", 2)
    assert [call.args[0] for call in sb.limit.call_args_list] == [5, 5]


def test_a_followed_partner_is_never_sent_to_the_scorer(sb, monkeypatch):
    monkeypatch.setattr(
        module,
        "EMULATOR",
        module.EMULATOR.model_copy(update={"android_user_by_school": {"tmu": 0}}),
    )
    monkeypatch.setattr(module.school_service, "get_school_id", {"tmu": 3}.get)
    monkeypatch.setattr(module, "_partners", lambda school: {"partner.bar"})
    sb.queue_responses(
        [
            [
                {
                    "id": "1",
                    "handle": "partner.bar",
                    "status": "followed",
                    "school_record": {"slug": "tmu"},
                },
                {
                    "id": "2",
                    "handle": "found.club",
                    "status": "followed",
                    "school_record": {"slug": "tmu"},
                },
                {
                    "id": "3",
                    "handle": "partner.bar2",
                    "status": "pending",
                    "school_record": {"slug": "tmu"},
                },
            ]
        ]
    )

    assert [row["handle"] for row in module.unscored(10)] == ["found.club", "partner.bar2"]


def test_an_account_another_school_follows_or_will_follow_is_found(sb):
    sb.set_response(data=[{"handle": "tba_live"}])

    assert module.followed_elsewhere(6, ["tba_live", "utmaclub"]) == {"tba_live"}
    sb.neq.assert_called_once_with("school_id", 6)
    assert [call.args for call in sb.in_.call_args_list] == [
        ("handle", ["tba_live", "utmaclub"]),
        ("status", ["approved", "followed"]),
    ]


@pytest.fixture
def two_schools(monkeypatch):
    monkeypatch.setattr(
        module,
        "EMULATOR",
        module.EMULATOR.model_copy(update={"android_user_by_school": {"tmu": 0, "fiu": 10}}),
    )
    monkeypatch.setattr(
        module.school_service, "get_school_id", lambda slug: {"tmu": 1, "fiu": 2}[slug]
    )


def test_an_account_read_in_vain_is_due_its_second_read(sb, monkeypatch, two_schools):
    monkeypatch.setattr(module, "_partners", lambda school: {"partner.bar"})
    partner = {"handle": "partner.bar", "status": "followed", "school_record": {"slug": "tmu"}}
    club = {"handle": "fiutravelclub", "status": "pending", "school_record": {"slug": "fiu"}}
    sb.queue_responses([[partner, club], []])
    before = datetime(2027, 1, 1, tzinfo=timezone.utc)

    row = module.read_in_vain(before)
    assert (row["handle"], row["school"]) == ("fiutravelclub", "fiu")
    sb.or_.assert_called_once_with(module._DECIDABLE)
    sb.in_.assert_called_once_with("school_id", [1, 2])
    sb.is_.assert_called_once_with("scored_at", "null")
    sb.eq.assert_called_once_with("read_status", "failed")
    sb.lt.assert_called_once_with("updated_at", before.isoformat())
    sb.order.assert_called_once_with("updated_at", desc=True)
    assert module.read_in_vain(before) is None


def test_an_account_read_in_vain_is_not_read_again_with_the_new_ones(sb, two_schools):
    module.unscored(10)
    sb.or_.assert_any_call("read_status.is.null,read_status.neq.failed")


def test_an_account_never_read_is_turned_down_with_that_reason_and_no_score(sb):
    sb.queue_responses([[], [_pending("c1")], []])

    module.reject_unread("c1")
    reason, decision = (call.args[0] for call in sb.update.call_args_list)
    assert reason == {"reason": module.NEVER_READ}
    assert decision["status"] == "rejected" and decision["decided_by"] is None
    assert "scored_at" not in decision


def test_reads_that_failed_count_toward_the_hour(sb):
    sb.set_response(data=[], count=7)
    moment = datetime(2027, 1, 2, 9, tzinfo=timezone.utc)

    assert module.read_since(moment) == 7
    sb.or_.assert_called_once_with(
        'scored_at.gt."2027-01-02T09:00:00+00:00",and(scored_at.is.null,'
        'read_status.eq.failed,updated_at.gt."2027-01-02T09:00:00+00:00")'
    )
