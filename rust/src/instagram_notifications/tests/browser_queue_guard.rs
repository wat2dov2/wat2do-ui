//! The account guard: refusal holds, shares, the breaker, and what it stops.

use std::sync::Arc;

use super::*;
use crate::controlbox::INSTAGRAM_ACCOUNT_GUARD as CONTROL;
use crate::host::Host;
use crate::instagram_notifications::browser_queue::{Finish, LaneRead};
use crate::instagram_notifications::test_support::{FakeHost, queue};

// Neither account has a share of its own in `account_daily_following_reads`.
const YORKU: &str = "wat2do.yorku";
const UDEM: &str = "wat2do.udem";
const HOURS: f64 = 3_600.0;

fn setup() -> (tempfile::TempDir, Arc<FakeHost>, Arc<BrowserJobQueue>) {
    let directory = tempfile::tempdir().unwrap();
    let host = FakeHost::idle();
    let queue = queue(directory.path(), &host);
    (directory, host, queue)
}

fn refused() -> Outcome {
    Outcome::Refused(FOLLOWING_INVALID_JSON.to_owned())
}

fn following(queue: &BrowserJobQueue, username: &str) {
    queue
        .enqueue_following("ubc", "wat2do.ubc", "crawl-1", username, Some("101"), None)
        .unwrap();
}

fn lane_read(queue: &BrowserJobQueue, account: &str, guard: Option<Outcome>) {
    let claimed = queue
        .claim_lightpanda(account, false, true)
        .unwrap()
        .unwrap();
    let failed = guard
        .as_ref()
        .is_some_and(|outcome| *outcome != Outcome::Read);
    let finish = if failed {
        Finish {
            result: None,
            error: Some(FOLLOWING_INVALID_JSON.to_owned()),
            requeue: false,
            refund_rate_limit: false,
        }
    } else {
        Finish::result(json!({"users": []}))
    };
    let read = LaneRead {
        account: account.to_owned(),
        held: false,
        guard,
    };
    queue.finish_lightpanda(&claimed, finish, &read).unwrap();
}

#[test]
fn only_instagrams_own_refusals_count() {
    assert_eq!(
        Outcome::of_failure(FOLLOWING_HTTP_429, false),
        Some(Outcome::Refused(FOLLOWING_HTTP_429.to_owned()))
    );
    assert_eq!(
        Outcome::of_failure(FOLLOWING_INVALID_JSON, false),
        Some(refused())
    );
    assert_eq!(
        Outcome::of_failure(FOLLOWING_LOGIN_WALL, false),
        Some(Outcome::Checkpoint(FOLLOWING_LOGIN_WALL.to_owned()))
    );
    assert!(matches!(
        Outcome::of_failure("Lightpanda did not start in time", true),
        Some(Outcome::Checkpoint(_))
    ));
    assert_eq!(
        Outcome::of_failure("Lightpanda did not start in time", false),
        None
    );
    assert_eq!(
        Outcome::of_failure("Instagram Following read failed", false),
        None
    );
}

#[test]
fn each_refusal_in_a_row_holds_longer_and_a_streak_opens_the_breaker() {
    let mut guard = Guard::default();
    let mut now = 1_000.0;
    let mut holds = Vec::new();
    for _ in 1..CONTROL.breaker_refusal_streak {
        assert!(!guard.record(&CONTROL, &refused(), now));
        holds.push((guard.held_until - now) / HOURS);
        now = guard.held_until;
    }
    assert_eq!(holds[0], CONTROL.refusal_hold_hours);
    assert_eq!(
        holds[1],
        CONTROL.refusal_hold_hours * CONTROL.refusal_backoff_factor
    );
    assert!(
        holds
            .iter()
            .all(|hours| *hours <= CONTROL.refusal_max_hold_hours)
    );
    assert!(guard.tripped().is_none());

    assert!(guard.record(&CONTROL, &refused(), now));
    assert!(guard.tripped().unwrap().contains("refusals in a row"));
    assert!(matches!(
        guard.gate((1e9, 1e9), 0.0, now + 1e7),
        Gate::Tripped(_)
    ));
}

#[test]
fn a_read_ends_the_streak_only_after_a_quiet_day() {
    let mut guard = Guard::default();
    guard.record(&CONTROL, &refused(), 0.0);
    guard.record(&CONTROL, &Outcome::Read, 3.0 * HOURS);
    assert_eq!(guard.refusals, 1);
    guard.record(
        &CONTROL,
        &Outcome::Read,
        CONTROL.refusal_streak_reset_hours * HOURS,
    );
    assert_eq!(guard.refusals, 0);
}

#[test]
fn small_and_new_accounts_get_a_smaller_share() {
    let now = 400.0 * 86_400.0;
    let old = now - 365.0 * 86_400.0;
    let large = allowance(
        &CONTROL,
        YORKU,
        Some(Size {
            followers: 5_000,
            first_seen: old,
        }),
        now,
    );
    assert_eq!(
        large,
        (
            CONTROL.daily_following_reads,
            CONTROL.hourly_following_reads
        )
    );
    let small = allowance(
        &CONTROL,
        YORKU,
        Some(Size {
            followers: 21,
            first_seen: old,
        }),
        now,
    );
    let small_new = allowance(
        &CONTROL,
        YORKU,
        Some(Size {
            followers: 21,
            first_seen: now,
        }),
        now,
    );
    let unknown = allowance(&CONTROL, YORKU, None, now);
    assert!(small.0 < large.0 && small.1 < large.1);
    assert!(small_new.0 <= small.0);
    assert_eq!(unknown, small_new);
    assert!(small_new.0 >= CONTROL.minimum_daily_following_reads);
}

#[test]
fn a_refusal_holds_the_account_for_hours_across_restarts() {
    let directory = tempfile::tempdir().unwrap();
    let host = FakeHost::idle();
    let first = queue(directory.path(), &host);
    first
        .set_lightpanda_lane(&[], &[YORKU.to_owned()], 1)
        .unwrap();
    following(&first, "club.one");
    lane_read(&first, YORKU, Some(refused()));
    following(&first, "club.two");
    host.advance(1_900.0);

    // A worker started afresh reads the same hold.
    let restarted = queue(directory.path(), &host);
    restarted
        .set_lightpanda_lane(&[], &[YORKU.to_owned()], 1)
        .unwrap();
    assert!(matches!(
        restarted.following_gate(YORKU).unwrap(),
        Gate::Held(_)
    ));
    assert!(
        restarted
            .claim_lightpanda(YORKU, false, true)
            .unwrap()
            .is_none()
    );
    host.advance(CONTROL.refusal_hold_hours * HOURS);
    assert!(
        restarted
            .claim_lightpanda(YORKU, false, true)
            .unwrap()
            .is_some()
    );
}

#[test]
fn an_account_stops_reading_once_its_days_share_is_spent() {
    let (_directory, host, queue) = setup();
    queue
        .set_lightpanda_lane(&[], &[YORKU.to_owned()], 1)
        .unwrap();
    queue
        .set_account_sizes(&[(YORKU.to_owned(), 21, host.time())])
        .unwrap();
    let (daily, hourly) = allowance(
        &CONTROL,
        YORKU,
        Some(Size {
            followers: 21,
            first_seen: host.time(),
        }),
        host.time(),
    );
    for read in 0..daily as usize {
        following(&queue, &format!("club.{read}"));
        lane_read(&queue, YORKU, Some(Outcome::Read));
        host.advance(HOURS / hourly + 10.0);
    }
    following(&queue, "club.last");
    assert!(matches!(
        queue.following_gate(YORKU).unwrap(),
        Gate::Capped(_)
    ));
    assert!(
        queue
            .claim_lightpanda(YORKU, false, true)
            .unwrap()
            .is_none()
    );
    host.advance(86_400.0);
    assert!(
        queue
            .claim_lightpanda(YORKU, false, true)
            .unwrap()
            .is_some()
    );
}

#[test]
fn an_open_breaker_stops_every_automated_request_until_a_person_resets_it() {
    let (_directory, host, queue) = setup();
    queue
        .set_lightpanda_lane(&[YORKU.to_owned()], &[YORKU.to_owned()], 1)
        .unwrap();
    following(&queue, "club.one");
    let claimed = queue.claim_lightpanda(YORKU, false, true).unwrap().unwrap();
    let read = LaneRead {
        account: YORKU.to_owned(),
        held: false,
        guard: Some(Outcome::Checkpoint(FOLLOWING_LOGIN_WALL.to_owned())),
    };
    let finish = Finish {
        result: None,
        error: Some(FOLLOWING_LOGIN_WALL.to_owned()),
        requeue: false,
        refund_rate_limit: false,
    };
    queue.finish_lightpanda(&claimed, finish, &read).unwrap();
    assert!(queue.guard_tripped(YORKU).unwrap().is_some());

    host.advance(30.0 * 86_400.0);
    queue
        .set_lightpanda_lane(&[YORKU.to_owned()], &[YORKU.to_owned()], 1)
        .unwrap();
    following(&queue, "club.two");
    queue.enqueue_digest("101", YORKU, "cache-sfu").unwrap();
    // No Following read, no digest in Lightpanda or Brave, no login.
    assert!(queue.claim_lightpanda(YORKU, true, true).unwrap().is_none());
    queue.set_lightpanda_lane(&[], &[], 0).unwrap();
    assert!(
        queue
            .claim_next(None, false)
            .unwrap()
            .is_none_or(|job| job.kind != "digest")
    );
    assert!(!queue.reserve_account_login(YORKU, host.time()).unwrap());
    assert!(queue.unavailable_accounts(host.time()).unwrap()[YORKU].contains("breaker open"));
    assert!(queue.status().unwrap()["account_guard"][YORKU]["tripped"].is_string());

    queue.resume_account_login(YORKU).unwrap();
    assert!(queue.guard_tripped(YORKU).unwrap().is_none());
    assert!(queue.reserve_account_login(YORKU, host.time()).unwrap());
}

#[test]
fn brave_guards_the_account_it_reads_as() {
    let (_directory, host, queue) = setup();
    following(&queue, "club.one");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    queue
        .finish(
            &claimed,
            Finish::result(
                json!({"account_username": UDEM, "username": "club.one", "hidden": true}),
            ),
        )
        .unwrap();
    assert_eq!(
        queue.guard_status(Some(UDEM)).unwrap()[UDEM]["reads_today"],
        0
    );

    following(&queue, "club.two");
    host.advance(HOURS);
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(
        queue.guard_status(Some(UDEM)).unwrap()[UDEM]["reads_today"],
        1
    );
    queue
        .finish(
            &claimed,
            Finish {
                result: None,
                error: Some(FOLLOWING_HTTP_429.to_owned()),
                requeue: false,
                refund_rate_limit: false,
            },
        )
        .unwrap();
    following(&queue, "club.three");
    host.advance(HOURS);
    assert!(matches!(queue.following_gate(UDEM).unwrap(), Gate::Held(_)));
    assert!(queue.claim_next(None, false).unwrap().is_none());
}

fn reads_today(queue: &BrowserJobQueue, account: &str) -> Value {
    queue.guard_status(Some(account)).unwrap()[account]["reads_today"].clone()
}

#[test]
fn a_brave_read_bound_to_the_account_it_was_counted_against_is_counted_once() {
    let (_directory, _host, queue) = setup();
    queue.set_setting("following_reader", json!(UDEM)).unwrap();
    following(&queue, "club.one");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(reads_today(&queue, UDEM), 1);
    assert_eq!(
        queue.bind_brave_reader(&claimed.id, UDEM).unwrap(),
        Gate::Open
    );
    assert_eq!(reads_today(&queue, UDEM), 1);
    assert_eq!(
        queue.get_setting("following_charge").unwrap(),
        Some(json!({"job": claimed.id, "account": UDEM}))
    );
}

#[test]
fn a_brave_read_counted_against_a_stale_guess_moves_to_the_account_brave_shows() {
    // 12-07: claims were counted against wat2do.ubc while Brave showed wat2do.guelph.
    let (_directory, _host, queue) = setup();
    queue.set_setting("following_reader", json!(UDEM)).unwrap();
    following(&queue, "club.one");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(
        queue.bind_brave_reader(&claimed.id, YORKU).unwrap(),
        Gate::Open
    );
    assert_eq!(reads_today(&queue, UDEM), 0);
    assert_eq!(reads_today(&queue, YORKU), 1);
    assert_eq!(
        queue.get_setting("following_reader").unwrap(),
        Some(json!(YORKU))
    );
    // Its outcome is the shown account's too.
    queue
        .finish(
            &claimed,
            Finish {
                result: None,
                error: Some(FOLLOWING_HTTP_429.to_owned()),
                requeue: false,
                refund_rate_limit: false,
            },
        )
        .unwrap();
    assert!(matches!(
        queue.following_gate(YORKU).unwrap(),
        Gate::Held(_)
    ));
    // The guess keeps no refusal; its pace is left as the claim set it.
    assert_eq!(queue.following_gate(UDEM).unwrap(), Gate::Paced);
}

#[test]
fn a_brave_read_with_no_guess_is_counted_against_the_account_brave_shows() {
    let (_directory, _host, queue) = setup();
    following(&queue, "club.one");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(
        queue.get_setting("following_charge").unwrap(),
        Some(Value::Null)
    );
    assert_eq!(
        queue.bind_brave_reader(&claimed.id, YORKU).unwrap(),
        Gate::Open
    );
    assert_eq!(reads_today(&queue, YORKU), 1);
}

#[test]
fn a_finished_digest_hands_the_waiting_reads_to_its_account() {
    // 12-22: every read waited on wat2do.mcgill, its day spent, while Brave showed others.
    let (_directory, host, queue) = setup();
    let (daily, _) = allowance(&CONTROL, UDEM, None, host.time());
    queue
        .set_setting(
            "account_guard:wat2do.udem",
            json!({"day_start": host.time() - 60.0, "day_reads": daily as u32,
                   "last_read_at": host.time() - 60.0}),
        )
        .unwrap();
    queue.set_setting("following_reader", json!(UDEM)).unwrap();
    following(&queue, "club.one");
    assert!(queue.claim_next(None, false).unwrap().is_none());

    // A digest that failed says nothing of the account Brave shows.
    queue.enqueue_digest("101", YORKU, "first").unwrap();
    let digest = queue.claim_next(None, false).unwrap().unwrap();
    queue.finish(&digest, Finish::error("unavailable")).unwrap();
    host.advance(HOURS);
    assert!(queue.claim_next(None, false).unwrap().is_none());

    queue.enqueue_digest("101", YORKU, "second").unwrap();
    let digest = queue.claim_next(None, false).unwrap().unwrap();
    queue
        .finish(&digest, Finish::result(json!({"posts": []})))
        .unwrap();
    host.advance(HOURS);
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(claimed.kind, "following");
    assert_eq!(reads_today(&queue, YORKU), 1);
    assert_eq!(reads_today(&queue, UDEM), daily as u64);
}

#[test]
fn a_brave_read_never_goes_out_as_an_account_past_its_share() {
    let (_directory, host, queue) = setup();
    let (daily, _) = allowance(&CONTROL, YORKU, None, host.time());
    // YORKU spent its day's share (in Lightpanda, say); Brave was guessed as UDEM.
    queue
        .set_setting(
            "account_guard:wat2do.yorku",
            json!({"day_start": host.time() - 60.0, "day_reads": daily as u32,
                   "last_read_at": host.time() - 60.0}),
        )
        .unwrap();
    queue.set_setting("following_reader", json!(UDEM)).unwrap();
    following(&queue, "club.one");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert!(matches!(
        queue.bind_brave_reader(&claimed.id, YORKU).unwrap(),
        Gate::Capped(_)
    ));
    // Nothing counted against either: UDEM gets its read back, YORKU stays at its cap.
    assert_eq!(reads_today(&queue, UDEM), 0);
    assert_eq!(reads_today(&queue, YORKU), daily as u64);
    assert_eq!(
        queue.get_setting("following_charge").unwrap(),
        Some(Value::Null)
    );
    // Later claims wait on the account Brave shows.
    queue
        .finish(
            &claimed,
            Finish {
                result: None,
                error: Some("Following reads wait".to_owned()),
                requeue: true,
                refund_rate_limit: true,
            },
        )
        .unwrap();
    host.advance(HOURS);
    assert!(queue.claim_next(None, false).unwrap().is_none());
    // A breaker or hold is no different.
    queue.trip_guard(YORKU, "a person").unwrap();
    assert!(matches!(
        queue.bind_brave_reader("another", YORKU).unwrap(),
        Gate::Tripped(_)
    ));
}

#[test]
fn an_account_without_a_share_never_reads() {
    // 2027-01-01: wat2do.sfu, checkpointed in November and given 0 reads a day, still
    // read one page each time its day's window had passed.
    let mut guard = Guard::default();
    assert!(matches!(guard.gate((0.0, 5.0), 0.0, 1e9), Gate::Capped(_)));
    guard.count_read(1e9);
    assert!(matches!(
        guard.gate((0.0, 5.0), 0.0, 1e9 + 3.0 * 86_400.0),
        Gate::Capped(_)
    ));
}

const UPENN: &str = "wat2do.upenn";

/// Brave shows YORKU and holds `accounts` too, whose logins it was seen with.
fn saved_in_brave(queue: &BrowserJobQueue, accounts: &[&str]) {
    let ids: serde_json::Map<String, Value> = accounts
        .iter()
        .enumerate()
        .map(|(index, account)| ((*account).to_owned(), json!(format!("10{index}"))))
        .collect();
    queue
        .set_setting("brave_account_ids", Value::Object(ids))
        .unwrap();
    queue.set_setting("following_reader", json!(YORKU)).unwrap();
}

/// Claim Brave's next read and read it as the account it was counted against, switched
/// to first; None while no account may read.
fn brave_read(queue: &BrowserJobQueue, username: &str) -> Option<String> {
    following(queue, username);
    let claimed = queue.claim_next(None, false).unwrap()?;
    let account = queue.brave_reader_for(&claimed.id).unwrap().unwrap();
    assert_eq!(
        queue.bind_brave_reader(&claimed.id, &account).unwrap(),
        Gate::Open
    );
    queue
        .finish(
            &claimed,
            Finish::result(json!({"account_username": account, "username": username})),
        )
        .unwrap();
    Some(account)
}

#[test]
fn brave_visits_its_accounts_in_turn_and_never_exceeds_a_share() {
    let (_directory, host, queue) = setup();
    let saved = [YORKU, UDEM, UPENN];
    saved_in_brave(&queue, &saved);
    let (daily, hourly) = allowance(&CONTROL, YORKU, None, host.time());
    let visit = CONTROL.brave_visit_minutes * 60.0;
    let started = host.time();
    let mut reads: Vec<(f64, String)> = Vec::new();
    while host.time() < started + 2.0 * 86_400.0 {
        if let Some(account) = brave_read(&queue, &format!("club.{}", reads.len())) {
            reads.push((host.time(), account));
        }
        host.advance(15.0);
    }
    for account in saved {
        let times: Vec<f64> = reads
            .iter()
            .filter(|(_, reader)| reader == account)
            .map(|(at, _)| *at)
            .collect();
        for (window, share) in [(HOURS, hourly), (86_400.0, daily)] {
            for from in &times {
                let inside = times
                    .iter()
                    .filter(|at| (0.0..window).contains(&(**at - from)));
                assert!(inside.count() as f64 <= share, "{account} past its share");
            }
        }
        // Three accounts are enough for each to spend its whole day's share.
        assert_eq!(times.len() as f64, 2.0 * daily, "{account}");
    }
    let switches: Vec<f64> = reads
        .windows(2)
        .filter(|pair| pair[0].1 != pair[1].1)
        .map(|pair| pair[1].0)
        .collect();
    assert!(switches.len() > 10);
    assert!(switches.windows(2).all(|pair| pair[1] - pair[0] >= visit));
}

#[test]
fn a_switch_that_failed_waits_out_the_visit_and_gives_the_turn_to_the_next() {
    let (_directory, host, queue) = setup();
    saved_in_brave(&queue, &[UDEM, UPENN]);
    assert_eq!(brave_read(&queue, "club.one").as_deref(), Some(YORKU));
    let visit = CONTROL.brave_visit_minutes * 60.0;
    host.advance(visit);
    following(&queue, "club.two");
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(
        queue.brave_reader_for(&claimed.id).unwrap().as_deref(),
        Some(UDEM)
    );
    let unsent = Finish {
        result: None,
        error: Some("Following reads wait: Brave did not switch".to_owned()),
        requeue: true,
        refund_rate_limit: true,
    };
    queue.finish(&claimed, unsent).unwrap();
    host.advance(visit - 60.0);
    assert!(queue.claim_next(None, false).unwrap().is_none());
    host.advance(60.0);
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(
        queue.brave_reader_for(&claimed.id).unwrap().as_deref(),
        Some(UPENN)
    );
}

#[test]
fn brave_stays_with_the_account_it_shows_after_a_refusal_or_a_logout() {
    let (_directory, host, queue) = setup();
    saved_in_brave(&queue, &[YORKU, UDEM, UPENN]);
    assert_eq!(brave_read(&queue, "club.one").as_deref(), Some(YORKU));
    let visit = CONTROL.brave_visit_minutes * 60.0;
    host.advance(visit);

    // A refusal as one account never sends the reads on to the next one.
    queue
        .set_setting(
            "account_guard:wat2do.udem",
            json!({"held_until": host.time() + 600.0, "refusals": 1}),
        )
        .unwrap();
    assert_eq!(brave_read(&queue, "club.two"), None);
    host.advance(600.0);
    // Nor does Brave switch within a day of a logout; the account it shows reads on.
    queue
        .set_setting("login_recovery_attempts", json!([host.time()]))
        .unwrap();
    assert!(queue.claim_next(None, false).unwrap().is_none());
    host.advance(HOURS);
    let claimed = queue.claim_next(None, false).unwrap().unwrap();
    assert_eq!(reads_today(&queue, YORKU), 2);
    assert_eq!(queue.brave_reader_for(&claimed.id).unwrap(), None);
    queue
        .finish(&claimed, Finish::result(json!({"account_username": YORKU})))
        .unwrap();
    host.advance(86_400.0 - HOURS);
    following(&queue, "club.three");
    queue
        .claim_next(None, false)
        .unwrap()
        .expect("YORKU starts another visit");
    assert_eq!(reads_today(&queue, UDEM), 0);
}

#[test]
fn brave_never_visits_an_excluded_account() {
    let (_directory, host, queue) = setup();
    saved_in_brave(&queue, &[YORKU, UDEM]);
    queue
        .set_setting("excluded_accounts", json!([UDEM]))
        .unwrap();
    assert_eq!(brave_read(&queue, "club.one").as_deref(), Some(YORKU));
    host.advance(CONTROL.brave_visit_minutes * 60.0);
    assert_eq!(brave_read(&queue, "club.two"), None);
}

#[test]
fn a_waiting_read_names_no_refusal() {
    let tripped = Gate::Tripped(FOLLOWING_LOGIN_WALL.to_owned()).describe();
    for described in [tripped, Gate::Held(1.0).describe(), Gate::Paced.describe()] {
        assert_eq!(Outcome::of_failure(&described, false), None);
    }
}
