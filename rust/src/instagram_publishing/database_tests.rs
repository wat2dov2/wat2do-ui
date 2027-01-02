//! The carousel jobs against a real Postgres loaded with our schema, with the
//! Graph API, the slide renderer and media storage replaced by local
//! stand-ins (ported from `test_service.py`, `test_credentials.py` and
//! `test_stats.py`).
//!
//! They run only when `WAT2DO_TEST_DATABASE_URL` names that database (CI's
//! "Rust database tests" job). Every test makes its own school, so the tests
//! run in parallel without seeing each other's events or drafts.

use std::collections::BTreeMap;

use chrono::{DateTime, Duration, NaiveDate, TimeZone, Utc};
use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::drafts::{self, Outcome, Packet};
use super::fake_http::{Reply, json_reply, serve};
use super::publishing::{DraftOutcome, PrepareOutcome, Publisher};
use super::selection::DraftSelection;
use super::stickers::{self, Ask};
use super::tokens::{DueAccount, refresh_account};
use super::{Refused, stats};
use crate::api::routes::instagram_publishing::batches;
use crate::api::routes::instagram_publishing::credentials::decrypt_token;
use crate::api::routes::instagram_publishing::credentials::tests::{KEY, TOKEN};
use crate::api::test_database::database;
use crate::controlbox::INSTAGRAM_PUBLISHING;
use crate::settings::Settings;
use crate::storage::recording;

const USER_ID: &str = "17841400000000001";

/// A school of its own, so no other test's events reach its drafts.
async fn school(db: &PgPool) -> (i32, String) {
    let slug = format!("carousel-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let id = sqlx::query_scalar(
        "INSERT INTO public.schools (slug, name, timezone, primary_color, secondary_color, \
             url_with_semester_dates) \
         VALUES ($1, $1, 'America/Toronto', '#000000', '#ffffff', 'https://example.com') \
         RETURNING id",
    )
    .bind(&slug)
    .fetch_one(db)
    .await
    .unwrap();
    (id, slug)
}

/// An event added `added_hours` ago (negative is earlier), with one date
/// `starts_in` from now, already labelled by Sonnet; postable unless
/// `category` is `None`.
async fn event(
    db: &PgPool,
    school: i32,
    title: &str,
    added: Duration,
    starts_in: Duration,
    category: Option<&str>,
) -> i64 {
    let id: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, ig_handle, school_id, category, \
             source_image_url, added_at, price, labelled_at) \
         VALUES ($1, 'SLC', 'Carousel Club', 'carouselclub', $2, $3, \
             'https://example.com/poster.jpg', now() + $4, 5, now()) RETURNING id",
    )
    .bind(title)
    .bind(school)
    .bind(category)
    .bind(added)
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
         VALUES ($1, now() + $2, now() + $2 + interval '2 hours')",
    )
    .bind(id)
    .bind(starts_in)
    .execute(db)
    .await
    .unwrap();
    i64::from(id)
}

async fn batch(
    db: &PgPool,
    school: i32,
    account_key: &str,
    day: NaiveDate,
    status: &str,
    events: &[i64],
) -> Uuid {
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.instagram_publish_batches (account_key, school_id, local_date, \
             window_start, window_end, status, caption_intro, cover_body, sticker_selections) \
         VALUES ($1, $2, $3, now() - interval '30 days', now() - interval '29 days', $4, \
             'Our picks', 'Three good things', $5) RETURNING id",
    )
    .bind(account_key)
    .bind(school)
    .bind(day)
    .bind(status)
    .bind(json!(
        events
            .iter()
            .map(|id| (id.to_string(), json!(["Free Pizza", "Reg. Required"])))
            .collect::<serde_json::Map<_, _>>()
    ))
    .fetch_one(db)
    .await
    .unwrap();
    for (position, event) in events.iter().enumerate() {
        add_slide(db, id, account_key, *event, position as i32 + 1).await;
    }
    id
}

async fn add_slide(db: &PgPool, batch: Uuid, account_key: &str, event: i64, position: i32) {
    sqlx::query(
        "INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(batch)
    .bind(account_key)
    .bind(event as i32)
    .bind(position)
    .execute(db)
    .await
    .unwrap();
}

/// The school's connected account, holding a token Python encrypted under `KEY`.
async fn connect(db: &PgPool, school: i32, account_key: &str, expires_in: Duration) {
    sqlx::query(
        "INSERT INTO public.instagram_publishing_accounts (account_key, instagram_user_id, \
             instagram_username, encrypted_access_token, expires_at, last_validated_at, school_id) \
         VALUES ($1, $2, 'wat2do.test', $3, now() + $4, now(), $5)",
    )
    .bind(account_key)
    .bind(format!("{}{}", &USER_ID[..10], school % 1_000_000))
    .bind(TOKEN)
    .bind(expires_in)
    .bind(school)
    .execute(db)
    .await
    .unwrap();
}

async fn account_user_id(db: &PgPool, account_key: &str) -> String {
    sqlx::query_scalar(
        "SELECT instagram_user_id FROM public.instagram_publishing_accounts WHERE account_key = $1",
    )
    .bind(account_key)
    .fetch_one(db)
    .await
    .unwrap()
}

/// Every sticker choice a batch holds, for events with a slide or not.
async fn stored_stickers(db: &PgPool, batch_id: Uuid) -> Value {
    sqlx::query_scalar(
        "SELECT sticker_selections FROM public.instagram_publish_batches WHERE id = $1",
    )
    .bind(batch_id)
    .fetch_one(db)
    .await
    .unwrap()
}

/// A day no other test's batch uses.
fn unique_day() -> NaiveDate {
    let offset = (Uuid::new_v4().as_u128() % 200_000) as i64;
    NaiveDate::from_ymd_opt(1500, 1, 1).unwrap() + Duration::days(offset)
}

fn settings(render_url: &str) -> Settings {
    let variables = BTreeMap::from([
        ("DATABASE_URL", "postgres://unused".to_owned()),
        ("INSTAGRAM_TOKEN_ENCRYPTION_KEY", KEY.to_owned()),
        ("INSTAGRAM_SLIDE_RENDER_URL", render_url.to_owned()),
        ("INSTAGRAM_SLIDE_RENDER_SECRET", "render-secret".to_owned()),
    ]);
    Settings::from_lookup(|name| variables.get(name).cloned()).unwrap()
}

fn jpeg() -> Vec<u8> {
    let mut bytes = Vec::new();
    image::DynamicImage::ImageRgb8(image::RgbImage::new(4, 4))
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Jpeg,
        )
        .unwrap();
    bytes
}

#[tokio::test]
async fn once_campus_events_are_open_carousels_keep_to_the_clubs_and_the_unions() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let mut hosts = Vec::new();
    for kind in ["student_club", "student_gov", "campus"] {
        let host: i32 = sqlx::query_scalar(
            "INSERT INTO public.clubs (club_name, school_id, status, organizer_kind) \
             VALUES ($1 || $2, $2, 'approved', $1) RETURNING id",
        )
        .bind(kind)
        .bind(school)
        .fetch_one(&db)
        .await
        .unwrap();
        hosts.push(host);
    }
    let [club, union, campus] = hosts[..] else {
        unreachable!()
    };
    let mut events = Vec::new();
    // The last is one a club runs with the campus: the club's.
    for (title, host, cohosts) in [
        ("Board games", club, vec![]),
        ("Union fair", union, vec![]),
        ("Basketball game", campus, vec![]),
        ("Career night", campus, vec![club]),
    ] {
        let id = event(
            &db,
            school,
            title,
            -Duration::hours(1),
            Duration::days(3),
            Some("Business"),
        )
        .await;
        sqlx::query("UPDATE public.events SET club_id = $2, cohost_club_ids = $3 WHERE id = $1")
            .bind(id as i32)
            .bind(host)
            .bind(&cohosts)
            .execute(&db)
            .await
            .unwrap();
        events.push(id);
    }
    let now = Utc::now() + Duration::minutes(1);
    let window = (now - Duration::days(1), now);
    for (open, kept) in [
        (false, events.clone()),
        (true, vec![events[0], events[1], events[3]]),
    ] {
        sqlx::query("UPDATE public.schools SET campus_events_open = $2 WHERE id = $1")
            .bind(school)
            .bind(open)
            .execute(&db)
            .await
            .unwrap();
        let mut picks: Vec<i64> = drafts::draft_candidates(&db, &slug, window.0, window.1, &[])
            .await
            .unwrap()
            .into_iter()
            .map(|candidate| candidate.id)
            .collect();
        picks.sort_unstable();
        assert_eq!(picks, kept, "candidates, open: {open}");
        // Nor does the last slide list it among the other new events.
        let mut others: Vec<i64> =
            batches::recent_event_ids_at(&db, i64::from(school), "events", window.0, window.1)
                .await
                .unwrap()
                .into_iter()
                .collect();
        others.sort_unstable();
        assert_eq!(others, kept, "the last slide, open: {open}");
    }
}

#[tokio::test]
async fn candidates_are_the_events_new_or_newly_within_reach_since_the_last_carousel() {
    // test_load_candidates_*
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let hour = Duration::hours(1);
    let day = Duration::days(1);
    let later = event(&db, school, "Later", -hour, day * 3, Some("Business")).await;
    let sooner = event(&db, school, "Sooner", -hour, day, Some("Business")).await;
    let uncategorized = event(&db, school, "No category", -hour, day, None).await;
    let too_soon = event(&db, school, "Too soon", -hour, hour * 2, Some("Business")).await;
    let requested = event(
        &db,
        school,
        "Requested",
        -day * 30,
        day * 4,
        Some("Arts & Culture"),
    )
    .await;
    sqlx::query("UPDATE public.events SET carousel_requested_at = now() WHERE id = $1")
        .bind(requested as i32)
        .execute(&db)
        .await
        .unwrap();
    let earlier = event(&db, school, "Earlier", -day * 10, day * 5, Some("Health")).await;
    // Judged not promotable while it was new, and put back on offer since: it
    // gets the turn it never had. One reopened before the last carousel had it.
    let [reopened, reopened_before] = [("Reopened", day * 8), ("Reopened before", day * 9)]
        .map(|(title, start)| event(&db, school, title, -day * 10, start, Some("Health")));
    let (reopened, reopened_before) = (reopened.await, reopened_before.await);
    for promotable in [false, true] {
        sqlx::query("UPDATE public.events SET promotable = $2 WHERE id = ANY($1)")
            .bind([reopened as i32, reopened_before as i32])
            .bind(promotable)
            .execute(&db)
            .await
            .unwrap();
    }
    sqlx::query(
        "UPDATE public.event_reopenings SET reopened_at = now() - interval '2 days' \
         WHERE event_id = $1",
    )
    .bind(reopened_before as i32)
    .execute(&db)
    .await
    .unwrap();
    // Announced long ahead: offered when its first date comes within reach,
    // not before, and not again for a later date of a run already under way.
    let reach = day * INSTAGRAM_PUBLISHING.maximum_lead_days as i32;
    let within_reach = event(
        &db,
        school,
        "Ski trip",
        -day * 10,
        reach - hour,
        Some("Health"),
    )
    .await;
    let out_of_reach = event(
        &db,
        school,
        "Spring ball",
        -hour,
        reach + day,
        Some("Health"),
    )
    .await;
    let under_way = event(
        &db,
        school,
        "Weekly run",
        -day * 10,
        -day * 7,
        Some("Health"),
    )
    .await;
    sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, now() + $2)")
        .bind(under_way as i32)
        .bind(reach - hour)
        .execute(&db)
        .await
        .unwrap();
    let posted = event(&db, school, "Posted", -hour, day * 2, Some("Health")).await;
    let posted_batch = batch(&db, school, &slug, unique_day(), "published", &[posted]).await;
    sqlx::query(
        "UPDATE public.instagram_publish_items SET published_at = now() WHERE batch_id = $1",
    )
    .bind(posted_batch)
    .execute(&db)
    .await
    .unwrap();

    // A club that asked to stay out of carousels (written with its "@" and capitals).
    let opted_out = event(&db, school, "Opted out", -hour, day, Some("Business")).await;
    let handle = format!("optout{}", &Uuid::new_v4().simple().to_string()[..10]);
    sqlx::query("UPDATE public.events SET ig_handle = $2 WHERE id = $1")
        .bind(opted_out as i32)
        .bind(format!(" @{}", handle.to_uppercase()))
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO public.instagram_excluded_clubs (ig_handle) VALUES ($1)")
        .bind(&handle)
        .execute(&db)
        .await
        .unwrap();

    // One the ingestion agent judged not promotable (a residence's roomie mixer),
    // even when its club asked for it.
    let unpromotable = event(&db, school, "Roomie mixer", -hour, day, Some("Business")).await;
    sqlx::query(
        "UPDATE public.events SET promotable = false, carousel_requested_at = now() WHERE id = $1",
    )
    .bind(unpromotable as i32)
    .execute(&db)
    .await
    .unwrap();

    // One the Sonnet labeler has not judged yet (null promotable), even when
    // its club asked for it.
    let unlabelled = event(&db, school, "Unlabelled", -hour, day, Some("Business")).await;
    sqlx::query(
        "UPDATE public.events SET labelled_at = NULL, carousel_requested_at = now() WHERE id = $1",
    )
    .bind(unlabelled as i32)
    .execute(&db)
    .await
    .unwrap();

    // Read from a reel, or from a carousel post of videos only; one read from
    // a carousel post with an image among its children stays.
    let reel = event(&db, school, "Reel", -hour, day, Some("Business")).await;
    let video_carousel = event(&db, school, "Video carousel", -hour, day, Some("Business")).await;
    let mixed = event(
        &db,
        school,
        "Mixed carousel",
        -hour,
        day * 6,
        Some("Business"),
    )
    .await;
    for (id, post) in [
        (reel, json!({"type": "Video", "childPosts": []})),
        (
            video_carousel,
            json!({"type": "Sidecar", "childPosts": [{"type": "Video"}, {"type": "Video"}]}),
        ),
        (
            mixed,
            json!({"type": "Sidecar", "childPosts": [{"type": "Video"}, {"type": "Image"}]}),
        ),
    ] {
        let url = format!("https://www.instagram.com/p/{}/", Uuid::new_v4().simple());
        sqlx::query("UPDATE public.events SET source_url = $2 WHERE id = $1")
            .bind(id as i32)
            .bind(&url)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO public.ingestion_items (source_url, school_id, source, status, post) \
             VALUES ($1, $2, 'instagram', 'done', $3)",
        )
        .bind(&url)
        .bind(school)
        .bind(post)
        .execute(&db)
        .await
        .unwrap();
    }
    // A poster the poster check failed stays out while it is the event's
    // poster; a verdict on an earlier poster no longer counts.
    let bare_poster = event(&db, school, "Team photo", -hour, day, Some("Business")).await;
    let new_poster = event(&db, school, "New poster", -hour, day * 7, Some("Business")).await;
    for (id, url) in [
        (bare_poster, "https://example.com/poster.jpg"),
        (new_poster, "https://example.com/old.jpg"),
    ] {
        sqlx::query(
            "INSERT INTO public.event_poster_checks (event_id, source_image_url, shows_details, reason) \
             VALUES ($1, $2, false, 'team photo, no date')",
        )
        .bind(id as i32)
        .bind(url)
        .execute(&db)
        .await
        .unwrap();
    }

    let now = Utc::now();
    let candidates = drafts::draft_candidates(&db, &slug, now - day, now, &[])
        .await
        .unwrap();
    let picked: Vec<i64> = candidates.iter().map(|event| event.id).collect();
    // Soonest first. Left out: no category, starting too soon, already
    // posted, a club that opted out, an event not promotable, one not yet
    // labelled, one read from a video, one whose poster failed its check,
    // and the earlier events, collected before this window and on offer and
    // within reach then, which never come back to fill the carousel.
    assert_eq!(
        picked,
        [
            sooner,
            later,
            requested,
            mixed,
            new_poster,
            reopened,
            within_reach
        ]
    );
    assert_eq!(
        super::source_posts::video_sourced_ids(&db, &[reel, video_carousel, mixed, sooner])
            .await
            .unwrap(),
        [reel, video_carousel].into_iter().collect()
    );
    for left_out in [
        uncategorized,
        too_soon,
        posted,
        opted_out,
        unpromotable,
        unlabelled,
        reel,
        video_carousel,
        bare_poster,
        earlier,
        reopened_before,
        out_of_reach,
        under_way,
    ] {
        assert!(!picked.contains(&left_out));
    }
    let first = &candidates[0];
    assert_eq!(first.tz, "America/Toronto");
    assert_eq!(first.price, Some(json!(5)));
    assert_eq!(first.packet_summary()["title"], "Sooner");

    // Every registered school gets a packet; this one has no draft today. Its
    // last carousel's window ended 29 days ago, so the events added 10 days ago
    // are new to it.
    let packets = drafts::list_draft_candidates(&db, now).await.unwrap();
    let packet = packets
        .iter()
        .find(|packet| packet.account_key == slug)
        .unwrap();
    assert_eq!(packet.status, drafts::NEEDS_REVIEW);
    assert!(!packet.publishing_connected);
    let open = packet.open.as_ref().unwrap();
    // The intro says the events were added since the day the last posted
    // carousel's window ended (29 days ago), in the school's time, ahead of
    // the follow line and with no count (Tony, 2026-12-04).
    assert!((open.window_start - (now - day * 29)).abs() < Duration::minutes(5));
    let since = open
        .window_start
        .with_timezone(&"America/Toronto".parse::<crate::time_zones::Tz>().unwrap())
        .format("%a, %b %-d");
    assert_eq!(
        open.caption_intro,
        format!(
            "New events added since {since}! {}",
            crate::api::routes::instagram_publishing::captions::FOLLOW_LINE_EN
        )
    );
    assert_eq!(
        open.events.iter().map(|event| event.id).collect::<Vec<_>>(),
        [
            sooner,
            later,
            requested,
            earlier,
            mixed,
            new_poster,
            reopened,
            reopened_before,
            within_reach,
            under_way
        ]
    );
}

fn selection(slug: &str, picks: Value) -> DraftSelection {
    DraftSelection::new(
        slug,
        Utc::now() - Duration::seconds(1),
        "Your next campus plans",
        "Film and conversation",
        &picks,
    )
    .unwrap()
}

#[tokio::test]
async fn a_default_intro_names_the_window_start_and_is_saved_as_is() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let mut ids = Vec::new();
    for (title, starts_in) in [("Film night", 1), ("Games night", 2), ("Quiz night", 3)] {
        ids.push(
            event(
                &db,
                school,
                title,
                -Duration::hours(1),
                Duration::days(starts_in),
                Some("Arts & Culture"),
            )
            .await,
        );
    }
    let now = Utc::now() - Duration::seconds(1);
    let packets = drafts::list_draft_candidates(&db, now).await.unwrap();
    let packet = packets.iter().find(|p| p.account_key == slug).unwrap();
    let intro = packet.open.as_ref().unwrap().caption_intro.clone();
    // A school with no posted carousel: its window starts
    // `fallback_window_hours` (a day) ago.
    let since = (now - Duration::hours(24))
        .with_timezone(&"America/Toronto".parse::<crate::time_zones::Tz>().unwrap())
        .format("%a, %b %-d");
    let line = format!(
        "New events added since {since}! {}",
        crate::api::routes::instagram_publishing::captions::FOLLOW_LINE_EN
    );
    assert_eq!(intro, line);
    let chosen = DraftSelection::new(
        &slug,
        now,
        &intro,
        "Tonight",
        &json!([{"event_id": ids[0], "sticker_labels": ["Movie Night", "Free Entry"]}]),
    )
    .unwrap();
    let (outcome, id) = drafts::save_review_draft(&db, &chosen).await.unwrap();
    assert_eq!(outcome, Outcome::Saved);
    let draft = batches::get_batch(&db, id).await.unwrap();
    assert_eq!(draft.row.caption_intro, line);
    assert_eq!(draft.new_event_count, 3);
    // The since line carries the follow line: it appears once, first.
    assert!(
        draft
            .row
            .caption
            .starts_with(&format!("{line}\n\n1. Film night - @carouselclub\n")),
        "{}",
        draft.row.caption
    );
}

#[tokio::test]
async fn choices_are_saved_once_a_day_and_checked_first() {
    // test_codex_saves_choices_and_reads_back_admin_draft,
    // test_codex_never_replaces_existing_daily_batch,
    // test_codex_rejects_other_school_choices_before_database_write and
    // test_unconnected_school_can_save_a_review_draft
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let film = event(
        &db,
        school,
        "Film night",
        -Duration::hours(1),
        Duration::days(1),
        Some("Arts & Culture"),
    )
    .await;
    let games = event(
        &db,
        school,
        "Games night",
        -Duration::hours(1),
        Duration::days(2),
        Some("Games & Recreation"),
    )
    .await;

    let stranger = selection(
        &slug,
        json!([{"event_id": 999_999_999, "sticker_labels": ["Free", "Games"]}]),
    );
    let refused = drafts::save_review_draft(&db, &stranger).await.unwrap_err();
    assert_eq!(
        refused.downcast_ref::<Refused>(),
        Some(&Refused(
            "Draft choices must contain distinct eligible events".into()
        ))
    );
    let future = DraftSelection {
        window_end: Utc::now() + Duration::hours(1),
        ..stranger
    };
    assert!(drafts::save_review_draft(&db, &future).await.is_err());

    let chosen = selection(
        &slug,
        json!([
            {"event_id": games, "sticker_labels": ["Free Pizza", "Board Games"]},
            {"event_id": film, "sticker_labels": ["Movie Night", "Paid Entry"]},
        ]),
    );
    let (outcome, id) = drafts::save_review_draft(&db, &chosen).await.unwrap();
    assert_eq!(outcome, Outcome::Saved);
    let draft = batches::get_batch(&db, id).await.unwrap();
    assert_eq!(draft.row.status, "ready_for_review");
    assert_eq!(draft.row.instagram_user_id, None);
    assert_eq!(draft.row.cover_body, "Film and conversation");
    assert!(draft.row.caption.starts_with(&format!(
        "{}\nYour next campus plans\n\n1. Games night - @carouselclub\n",
        crate::api::routes::instagram_publishing::captions::FOLLOW_LINE_EN
    )));
    assert_eq!(
        draft
            .items
            .iter()
            .filter_map(|item| item.row.event_id)
            .collect::<Vec<_>>(),
        [games as i32, film as i32]
    );
    let stored = stored_stickers(&db, id).await;
    assert_eq!(
        stored,
        json!({games.to_string(): ["Free Pizza", "Board Games"], film.to_string(): ["Movie Night", "Paid Entry"]})
    );

    // A later run the same day never replaces it.
    assert_eq!(
        drafts::save_review_draft(&db, &chosen).await.unwrap(),
        (Outcome::Existing, id)
    );
    let packets = drafts::list_draft_candidates(&db, Utc::now())
        .await
        .unwrap();
    let packet = packets
        .iter()
        .find(|packet| packet.account_key == slug)
        .unwrap();
    assert_eq!(
        (packet.batch_id, packet.status.as_str()),
        (Some(id), "ready_for_review")
    );
    assert!(packet.open.is_none());
}

#[tokio::test]
async fn a_school_with_nothing_new_saves_an_empty_checkpoint() {
    // test_codex_empty_pool_saves_an_empty_daily_checkpoint
    let Some(db) = database() else { return };
    let (_, slug) = school(&db).await;
    let (outcome, id) = drafts::save_review_draft(&db, &selection(&slug, json!([])))
        .await
        .unwrap();
    assert_eq!(outcome, Outcome::Empty);
    let status: String =
        sqlx::query_scalar("SELECT status FROM public.instagram_publish_batches WHERE id = $1")
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(status, "empty");
}

/// A Graph API stand-in that accepts every container and the carousel.
fn graph_reply(request: &super::fake_http::Recorded, user_id: &str) -> Reply {
    let target = request.target.as_str();
    if request.method == "POST" && target == format!("/v25.0/{user_id}/media_publish") {
        return json_reply(json!({"id": "media-1"}));
    }
    if request.method == "POST" {
        return json_reply(json!({"id": format!("container-{}", request.body.len())}));
    }
    if target.starts_with("/v25.0/media-1?") {
        return json_reply(json!({"permalink": "https://www.instagram.com/p/ABC123/"}));
    }
    json_reply(json!({"status_code": "FINISHED"}))
}

#[tokio::test]
async fn a_claimed_batch_is_drawn_from_live_events_and_posted() {
    // test_publish_batch_renders_the_slides_from_live_event_data and
    // test_publish_batch_posts_only_a_batch_the_api_claimed
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let mut ids = [
        event(
            &db,
            school,
            "Mahjong Night",
            -Duration::hours(1),
            Duration::days(2),
            Some("Games & Recreation"),
        )
        .await,
        event(
            &db,
            school,
            "Pancake Breakfast",
            -Duration::hours(1),
            Duration::days(3),
            Some("Health"),
        )
        .await,
        event(
            &db,
            school,
            "Open Mic",
            -Duration::hours(1),
            Duration::days(4),
            Some("Arts & Culture"),
        )
        .await,
    ]
    .to_vec();
    fill_to_minimum(&db, school, &mut ids).await;
    // Mahjong Night's club is claimed (it has an owner), so its slide draws the
    // website's verified check; the others' club is not.
    let owner = Uuid::new_v4();
    sqlx::query("INSERT INTO public.users (id, auth_id, email, role) VALUES ($1, $2, $3, 'user')")
        .bind(owner)
        .bind(Uuid::new_v4().to_string())
        .bind(format!("{}@example.com", owner.simple()))
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "WITH club AS (INSERT INTO public.clubs (club_name, school_id, created_by, status, submitted) \
             VALUES ($1, $2, $3, 'approved', true) RETURNING id) \
         UPDATE public.events SET club_id = (SELECT id FROM club) WHERE id = $4",
    )
    .bind(format!("Claimed club {}", owner.simple()))
    .bind(school)
    .bind(owner)
    .bind(ids[0] as i32)
    .execute(&db)
    .await
    .unwrap();
    let id = batch(&db, school, &slug, unique_day(), "ready_for_review", &ids).await;

    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph_user = user_id.clone();
    let graph = serve(move |request| graph_reply(request, &graph_user)).await;
    let settings = settings(&format!("{}/api/render-instagram-slide", site.url));
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);

    // Only a batch the API claimed is posted.
    assert_eq!(
        publisher.publish_batch(id).await.unwrap(),
        "ready_for_review"
    );
    assert!(graph.recorded().is_empty());
    batches::claim_batch(&db, KEY, id, 1).await.unwrap();
    assert_eq!(publisher.publish_batch(id).await.unwrap(), "published");

    let renders: Vec<Value> = site
        .recorded()
        .iter()
        .map(|request| request.json())
        .collect();
    let mut kinds = vec!["cover"];
    kinds.extend(vec!["event"; ids.len()]);
    kinds.push("outro");
    assert_eq!(
        renders
            .iter()
            .map(|slide| slide["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        kinds
    );
    let cover = &renders[0];
    assert_eq!(cover["school"], slug.as_str());
    assert_eq!(cover["body"], "Three good things");
    assert_eq!(cover["events"][0]["title"], "Mahjong Night");
    assert_eq!(
        cover["events"][0]["sticker_labels"],
        json!(["Free Pizza", "Reg. Required"])
    );
    assert_eq!(cover["events"][0]["tz"], "America/Toronto");
    assert!(cover["events"][0].get("occurrences").is_none());
    assert!(
        cover["events"][0]["dtstart_utc"]
            .as_str()
            .unwrap()
            .ends_with("+00:00")
    );
    assert_eq!(renders[1]["event"]["id"], ids[0]);
    assert_eq!(renders[1]["school"], slug.as_str());
    // `claimed_club!`, the website's one verified rule, read live at publish time.
    assert_eq!(renders[1]["event"]["verified"], true);
    assert_eq!(renders[2]["event"]["verified"], false);
    assert_eq!(
        site.recorded()[0].header("authorization"),
        Some("Bearer render-secret")
    );

    let requests = graph.recorded();
    assert!(
        requests
            .iter()
            .all(|request| request.header("authorization") == Some("Bearer token-value"))
    );
    let carousel = requests
        .iter()
        .find(|request| request.text().starts_with("media_type=CAROUSEL"))
        .unwrap();
    let published = batches::get_batch(&db, id).await.unwrap();
    assert!(carousel.text().ends_with(&format!(
        "&caption={}",
        &super::meta::urlencode(&[("c", &published.row.caption)])[2..]
    )));
    assert_eq!(published.row.meta_media_id.as_deref(), Some("media-1"));
    assert_eq!(
        published.row.permalink.as_deref(),
        Some("https://www.instagram.com/p/ABC123/")
    );
    assert_eq!(published.row.music_status.as_deref(), Some("pending"));
    assert!(
        published
            .row
            .published_cover_url
            .as_deref()
            .unwrap()
            .starts_with("https://media.test/event-images/")
    );
    assert!(published.row.published_outro_url.is_some());
    // Nobody recruited in its window, so it has no positions slide.
    assert_eq!(published.row.published_positions_url, None);
    assert!(
        published
            .items
            .iter()
            .all(|item| item.row.published_asset_url.is_some() && item.row.published_at.is_some())
    );

    // Nothing goes to the story through the API: the emulator worker shares
    // each event's original post there, so the batch waits for it.
    assert!(
        !requests
            .iter()
            .any(|request| request.text().contains("media_type=STORIES"))
    );
    assert_eq!(published.row.story_status.as_deref(), Some("pending"));
    assert_eq!(published.row.story_error, None);
}

#[tokio::test]
async fn a_multi_date_event_shows_the_date_its_carousel_promotes() {
    // Tony, 2026-12-08: a 12-09 carousel would have printed an event's Dec 8
    // date, its first stored one, though Dec 10 was the one it promoted.
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let snacks = event(
        &db,
        school,
        "Upcycled Snacks Open Tasting",
        -Duration::hours(1),
        -Duration::days(1),
        Some("Health"),
    )
    .await;
    for starts_in in [Duration::hours(2), Duration::days(3)] {
        sqlx::query(
            "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
             VALUES ($1, now() + $2, now() + $2 + interval '2 hours')",
        )
        .bind(snacks as i32)
        .bind(starts_in)
        .execute(&db)
        .await
        .unwrap();
    }
    let dates: Vec<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT dtstart_utc FROM public.event_dates WHERE event_id = $1 ORDER BY dtstart_utc",
    )
    .bind(snacks as i32)
    .fetch_all(&db)
    .await
    .unwrap();
    // Yesterday's date has passed and today's starts within the lead time.
    let [passed, too_soon, promoted] = dates[..] else {
        panic!("three dates")
    };
    let mut ids = vec![snacks];
    fill_to_minimum(&db, school, &mut ids).await;
    // An admin-saved draft, as a carried one would be.
    let id = batch(&db, school, &slug, unique_day(), "ready_for_review", &ids).await;

    let toronto: crate::time_zones::Tz = "America/Toronto".parse().unwrap();
    let day = |at: DateTime<Utc>| at.with_timezone(&toronto).format("%a, %b %-d").to_string();
    let draft = batches::get_batch(&db, id).await.unwrap();
    let entry = draft
        .row
        .caption
        .split("\n\n")
        .find(|entry| entry.contains("Upcycled Snacks"))
        .unwrap()
        .to_owned();
    assert!(entry.contains(&day(promoted)), "{entry}");
    assert!(
        !entry.contains(&day(passed)) && !entry.contains(&day(too_soon)),
        "{entry}"
    );

    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph = serve(move |request| graph_reply(request, &user_id)).await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);
    batches::claim_batch(&db, KEY, id, 1).await.unwrap();
    assert_eq!(publisher.publish_batch(id).await.unwrap(), "published");
    let renders: Vec<Value> = site
        .recorded()
        .iter()
        .map(|request| request.json())
        .collect();
    let start = |slide: &Value| {
        DateTime::parse_from_rfc3339(slide["dtstart_utc"].as_str().unwrap())
            .unwrap()
            .with_timezone(&Utc)
    };
    // The cover's copy of it and its own slide both print the promoted date.
    assert_eq!(renders[0]["events"][0]["id"], snacks);
    assert_eq!(start(&renders[0]["events"][0]), promoted);
    assert_eq!(renders[1]["event"]["id"], snacks);
    assert_eq!(start(&renders[1]["event"]), promoted);
    let posted = batches::get_batch(&db, id).await.unwrap();
    assert!(
        posted.row.caption.contains(&entry),
        "{}",
        posted.row.caption
    );
}

#[tokio::test]
async fn a_failed_post_is_recorded_on_the_batch() {
    // test_background_publish_records_failure
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let mut ids = [
        event(
            &db,
            school,
            "One",
            -Duration::hours(1),
            Duration::days(2),
            Some("Health"),
        )
        .await,
        event(
            &db,
            school,
            "Two",
            -Duration::hours(1),
            Duration::days(3),
            Some("Health"),
        )
        .await,
        event(
            &db,
            school,
            "Three",
            -Duration::hours(1),
            Duration::days(4),
            Some("Health"),
        )
        .await,
    ]
    .to_vec();
    fill_to_minimum(&db, school, &mut ids).await;
    let id = batch(&db, school, &slug, unique_day(), "ready_for_review", &ids).await;
    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph = serve(|_| {
        (
            400,
            "application/json",
            br#"{"error": {"message": "Invalid image"}}"#.to_vec(),
        )
    })
    .await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    batches::claim_batch(&db, KEY, id, 1).await.unwrap();
    let status = Publisher::new(&db, &settings, &storage)
        .with_graph(&graph.url)
        .publish_batch(id)
        .await
        .unwrap();
    assert_eq!(status, "failed");
    let message: Option<String> = sqlx::query_scalar(
        "SELECT error_message FROM public.instagram_publish_batches WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&db)
    .await
    .unwrap();
    // The failure names the slide Meta refused.
    let message = message.unwrap();
    assert!(message.starts_with("slide 1 of "), "{message}");
    assert!(message.contains("(https://media.test/"), "{message}");
    assert!(message.ends_with("): Invalid image"), "{message}");
}

/// Claude as the sticker call finds it, choosing the same two labels for every
/// event it is asked about.
fn karaoke<'a>(
    message: &'a str,
    _: &'a [String],
) -> BoxFuture<'a, anyhow::Result<Map<String, Value>>> {
    let message: Value = serde_json::from_str(message).unwrap();
    let chosen: Vec<Value> = message["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| {
            json!({"event_id": event["event_id"], "sticker_labels": ["Karaoke", "Dancing"]})
        })
        .collect();
    async move { Ok(Map::from_iter([("stickers".to_owned(), json!(chosen))])) }.boxed()
}

#[tokio::test]
async fn an_event_added_by_hand_is_posted_with_stickers() {
    // Tony, 2026-12-26: events added on the admin's picker went up without any.
    let Some(db) = database() else { return };
    for (ask, expected) in [
        (karaoke as Ask, ["Karaoke", "Dancing"]),
        // Claude cannot answer: the event's price says one thing, and it costs no post.
        (stickers::no_answer as Ask, ["Paid Entry", "Bring A Friend"]),
    ] {
        let (school, slug) = school(&db).await;
        connect(&db, school, &slug, Duration::days(40)).await;
        let user_id = account_user_id(&db, &slug).await;
        let mut ids = Vec::new();
        fill_to_minimum(&db, school, &mut ids).await;
        let id = batch(&db, school, &slug, unique_day(), "ready_for_review", &ids).await;
        let added = event(
            &db,
            school,
            "Karaoke Night",
            -Duration::hours(1),
            Duration::days(5),
            Some("Arts & Culture"),
        )
        .await;
        let saved = batches::update_batch(
            &db,
            id,
            batches::DraftUpdate {
                version: 1,
                caption_intro: "Our picks".into(),
                cover_body: "Karaoke and more".into(),
                event_ids: ids.iter().copied().chain([added]).collect(),
            },
        )
        .await
        .unwrap();
        assert!(!saved.sticker_selections.contains_key(&added.to_string()));

        let image = jpeg();
        let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
        let graph = serve(move |request| graph_reply(request, &user_id)).await;
        let settings = settings(&site.url);
        let (storage, _) = recording::storage("media", "https://media.test");
        let publisher = Publisher::new(&db, &settings, &storage)
            .with_graph(&graph.url)
            .with_stickers(ask);
        batches::claim_batch(&db, KEY, id, i64::from(saved.row.version))
            .await
            .unwrap();
        assert_eq!(publisher.publish_batch(id).await.unwrap(), "published");

        let mut drawn = Map::new();
        for request in site.recorded() {
            let slide = request.json();
            if slide["kind"] == "event" {
                let event = &slide["event"];
                drawn.insert(event["id"].to_string(), event["sticker_labels"].clone());
            }
        }
        // The curated slides keep the stickers they had.
        let mut stickers: Map<String, Value> = ids
            .iter()
            .map(|id| (id.to_string(), json!(["Free Pizza", "Reg. Required"])))
            .collect();
        stickers.insert(added.to_string(), json!(expected));
        assert_eq!(drawn, stickers);
        assert_eq!(stored_stickers(&db, id).await, Value::Object(stickers));
    }
}

#[tokio::test]
async fn every_event_the_picker_offers_gets_stickers_before_an_admin_adds_it() {
    let Some(db) = database() else { return };
    let day = unique_day();
    // Added within the window `batch` gives a draft.
    let offered = async |school: i32, title: &str| {
        event(
            &db,
            school,
            title,
            -Duration::hours(24 * 29 + 12),
            Duration::days(5),
            Some("Arts & Culture"),
        )
        .await
    };
    let chosen = json!(["Karaoke", "Dancing"]);

    let (school_id, slug) = school(&db).await;
    let picked = offered(school_id, "Curated Night").await;
    let ready = batch(&db, school_id, &slug, day, "ready_for_review", &[picked]).await;
    let added = offered(school_id, "Open Mic").await;
    let decided = offered(school_id, "Board Games").await;
    let emptied = offered(school_id, "Late Show").await;
    sqlx::query(
        "UPDATE public.instagram_publish_batches SET sticker_selections = sticker_selections || $2 \
         WHERE id = $1",
    )
    .bind(ready)
    .bind(json!({decided.to_string(): ["Games", "Prizes"], emptied.to_string(): []}))
    .execute(&db)
    .await
    .unwrap();
    // A draft curation left empty, or whose post failed, can be given slides too.
    let mut others = Vec::new();
    for status in ["empty", "failed"] {
        let (school_id, slug) = school(&db).await;
        let event = offered(school_id, "Open Mic").await;
        others.push((event, batch(&db, school_id, &slug, day, status, &[]).await));
    }

    // While Claude cannot answer nothing is stored, and the next run tries again.
    stickers::fill_drafts(&db, stickers::no_answer, during(day))
        .await
        .unwrap();
    assert_eq!(stored_stickers(&db, others[0].1).await, json!({}));
    stickers::fill_drafts(&db, karaoke, during(day))
        .await
        .unwrap();
    assert_eq!(
        stored_stickers(&db, ready).await,
        json!({
            picked.to_string(): ["Free Pizza", "Reg. Required"],
            decided.to_string(): ["Games", "Prizes"],
            added.to_string(): chosen,
            emptied.to_string(): chosen,
        })
    );
    for (event, id) in others {
        assert_eq!(
            stored_stickers(&db, id).await,
            json!({event.to_string(): chosen})
        );
    }

    // The preview has them as soon as the event is saved, and the choices of
    // events without a slide stay for when they are added.
    let save = async |version: i64, event_ids: Vec<i64>| {
        batches::update_batch(
            &db,
            ready,
            batches::DraftUpdate {
                version,
                caption_intro: "Our picks".into(),
                cover_body: "Open mic and more".into(),
                event_ids,
            },
        )
        .await
        .unwrap()
    };
    let saved = save(1, vec![picked, added]).await;
    assert_eq!(json!(saved.sticker_selections[&added.to_string()]), chosen);
    let saved = save(2, vec![decided]).await;
    assert_eq!(
        saved.sticker_selections[&decided.to_string()],
        ["Games", "Prizes"]
    );
    let stored = stored_stickers(&db, ready).await;
    assert_eq!(stored[added.to_string()], chosen);
}

/// A recruiting post `code` by a new club of `kind`: its roles, added
/// `added_ago`, close `closes_in` days from today in Toronto (never, if `None`).
async fn recruiting_post(
    db: &PgPool,
    school: i32,
    code: &str,
    kind: &str,
    added_ago: Duration,
    closes_in: Option<i64>,
    roles: &[&str],
) {
    let club: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, status, organizer_kind, ig, categories) \
         VALUES ($1, $2, 'approved', $3, $1, '[\"Business\"]') RETURNING id",
    )
    .bind(format!("{code}{school}"))
    .bind(school)
    .bind(kind)
    .fetch_one(db)
    .await
    .unwrap();
    let toronto: crate::time_zones::Tz = "America/Toronto".parse().unwrap();
    let deadline = closes_in
        .map(|days| Utc::now().with_timezone(&toronto).date_naive() + Duration::days(days));
    for role in roles {
        sqlx::query(
            "INSERT INTO public.positions (club_id, school_id, title, description, position_type, \
                 requirements, source_url, source_image_url, ingestion_source, is_active, \
                 deadline_date, added_at) \
             VALUES ($1, $2, $3, 'Join us', 'executive', '[]', $4, \
                 'https://example.com/roles.jpg', 'instagram_scraper', true, $5, now() - $6)",
        )
        .bind(club)
        .bind(school)
        .bind(role)
        .bind(format!("https://www.instagram.com/p/{code}{school}/"))
        .bind(deadline)
        .bind(added_ago)
        .execute(db)
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn a_full_carousel_ends_with_its_windows_positions_and_a_retry_uploads_every_slide_again() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let mut ids = Vec::new();
    for number in 1..=INSTAGRAM_PUBLISHING.maximum_event_slides {
        let title = format!("Event {number}");
        let starts_in = Duration::days(2);
        let added = -Duration::hours(1);
        ids.push(event(&db, school, &title, added, starts_in, Some("Health")).await);
    }
    // The batch's window is the day between 30 and 29 days ago.
    let inside = Duration::hours(29 * 24 + 12);
    let club = "student_club";
    let roles: &[&str] = &["Treasurer", "Webmaster"];
    recruiting_post(&db, school, "undated", club, inside, None, roles).await;
    recruiting_post(&db, school, "tomorrow", club, inside, Some(1), roles).await;
    recruiting_post(&db, school, "today", club, inside, Some(0), roles).await;
    recruiting_post(&db, school, "union", "student_gov", inside, None, roles).await;
    recruiting_post(&db, school, "before", club, Duration::days(31), None, roles).await;
    recruiting_post(&db, school, "after", club, Duration::days(28), None, roles).await;
    let id = batch(&db, school, &slug, unique_day(), "ready_for_review", &ids).await;

    let draft = batches::get_batch(&db, id).await.unwrap();
    let handles: Vec<&str> = draft
        .position_posts
        .iter()
        .filter_map(|post| post.ig_handle.as_deref())
        .collect();
    let handle = |code: &str| format!("{code}{school}");
    assert_eq!(handles, [handle("tomorrow"), handle("undated")]);
    assert_eq!(draft.position_posts[0].roles, ["Treasurer", "Webmaster"]);
    // The cover counts events only.
    assert_eq!(
        draft.new_event_count,
        (ids.len() + draft.other_events.len()) as i64
    );

    // Meta numbers every container. It turns the first try down over the
    // account, which is not offered a second carousel, and an admin retries.
    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let containers = std::sync::atomic::AtomicUsize::new(0);
    let refused = std::sync::atomic::AtomicBool::new(false);
    let graph = serve(move |request| {
        use std::sync::atomic::Ordering::SeqCst;
        let publishes = request.target.ends_with("/media_publish");
        if request.method != "POST" || publishes {
            return graph_reply(request, &user_id);
        }
        if request.text().starts_with("media_type=CAROUSEL") && !refused.swap(true, SeqCst) {
            let error = br#"{"error": {"message": "Suspected spam", "code": 4}}"#;
            return (400, "application/json", error.to_vec());
        }
        json_reply(json!({"id": format!("c{}", containers.fetch_add(1, SeqCst))}))
    })
    .await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);
    let mut version = 1;
    for status in ["failed", "published"] {
        batches::claim_batch(&db, KEY, id, version).await.unwrap();
        assert_eq!(publisher.publish_batch(id).await.unwrap(), status);
        version = i64::from(batches::get_batch(&db, id).await.unwrap().row.version);
    }

    let images = ids.len() + 3;
    assert_eq!(images, 11);
    let renders: Vec<Value> = site
        .recorded()
        .iter()
        .map(|request| request.json())
        .collect();
    assert_eq!(renders.len(), 2 * images);
    assert_eq!(renders[images - 2]["kind"], "outro");
    let last = &renders[images - 1];
    assert_eq!(last["kind"], "positions");
    assert_eq!(last["school"], slug.as_str());
    assert_eq!(last["posts"][0]["ig_handle"], handle("tomorrow").as_str());

    let sent: Vec<String> = graph
        .recorded()
        .iter()
        .map(|request| request.text())
        .collect();
    let uploads: Vec<&String> = sent
        .iter()
        .filter(|body| body.starts_with("image_url="))
        .collect();
    let distinct: std::collections::HashSet<&&String> = uploads.iter().collect();
    // A child already in a container cannot be used again: a retry makes its own.
    assert_eq!((uploads.len(), distinct.len()), (2 * images, 2 * images));
    let carousels: Vec<Vec<&str>> = sent
        .iter()
        .filter_map(|body| body.strip_prefix("media_type=CAROUSEL&children="))
        .map(|rest| rest.split('&').next().unwrap().split("%2C").collect())
        .collect();
    assert_eq!([carousels[0].len(), carousels[1].len()], [images, images]);
    assert!(carousels[1].iter().all(|id| !carousels[0].contains(id)));

    // The two closing slides are kept apart, and what was posted is history.
    let posted = batches::get_batch(&db, id).await.unwrap();
    let uploaded = |url: &Option<String>| {
        let url = super::meta::urlencode(&[("image_url", url.as_deref().unwrap())]);
        uploads.iter().position(|body| body.starts_with(&url))
    };
    assert_eq!(uploaded(&posted.row.published_cover_url), Some(images));
    assert_eq!(
        uploaded(&posted.row.published_outro_url),
        Some(2 * images - 2)
    );
    assert_eq!(
        uploaded(&posted.row.published_positions_url),
        Some(2 * images - 1)
    );
    assert!(posted.position_posts.is_empty());
}

#[tokio::test]
async fn a_positions_slide_that_cannot_be_drawn_leaves_the_carousel_without_it() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let mut ids = Vec::new();
    fill_to_minimum(&db, school, &mut ids).await;
    let inside = Duration::hours(29 * 24 + 12);
    recruiting_post(
        &db,
        school,
        "drama",
        "student_club",
        inside,
        None,
        &["Actor"],
    )
    .await;
    let day = unique_day();
    let id = batch(&db, school, &slug, day, "ready_for_review", &ids).await;
    let image = jpeg();
    // A website from before the slide refuses its kind.
    let site = serve(move |request| match request.json()["kind"].as_str() {
        Some("positions") => (400, "application/json", b"{}".to_vec()),
        _ => (200, "image/jpeg", image.clone()),
    })
    .await;
    let graph = serve(move |request| graph_reply(request, &user_id)).await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);
    let outcome = publisher.publish_draft(&slug, during(day)).await.unwrap();
    let line = outcome.to_json();
    assert_eq!(line["status"], "published");
    // The morning post's log says why.
    assert!(line["positions_left_out"].is_string(), "{line}");
    let posted = batches::get_batch(&db, id).await.unwrap().row;
    assert!(posted.published_outro_url.is_some());
    assert_eq!(posted.published_positions_url, None);
}

/// A moment on `day` in Toronto, when its drafts are today's.
fn during(day: NaiveDate) -> DateTime<Utc> {
    Utc.from_local_datetime(&day.and_hms_opt(16, 0, 0).unwrap())
        .unwrap()
}

/// Adds plain events to `ids` until a draft has the carousel's minimum of slides.
async fn fill_to_minimum(db: &PgPool, school: i32, ids: &mut Vec<i64>) {
    while ids.len() < INSTAGRAM_PUBLISHING.minimum_event_slides {
        let title = format!("Filler {}", ids.len() + 1);
        ids.push(
            event(
                db,
                school,
                &title,
                -Duration::hours(1),
                Duration::days(5),
                Some("Health"),
            )
            .await,
        );
    }
}

async fn batch_status(db: &PgPool, batch_id: Uuid) -> String {
    sqlx::query_scalar("SELECT status FROM public.instagram_publish_batches WHERE id = $1")
        .bind(batch_id)
        .fetch_one(db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_thin_or_unclaimable_school_draft_stays_in_review() {
    // test_a_carousel_under_three_events_is_never_published
    let Some(db) = database() else { return };
    let day = unique_day();
    let settings = settings("");
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage);

    let (thin_school, thin) = school(&db).await;
    assert_eq!(
        publisher.publish_draft(&thin, during(day)).await.unwrap(),
        DraftOutcome::NoDraft
    );
    // Tony, 2027-01-01: "only post whenever there are at least two featured
    // events", through the API or by hand in the app.
    let thin_draft = batch(&db, thin_school, &thin, day, "ready_for_review", &[]).await;
    for slides in 0..2 {
        assert_eq!(
            publisher.publish_draft(&thin, during(day)).await.unwrap(),
            DraftOutcome::TooFewEvents {
                batch_id: thin_draft
            },
            "{slides} slides"
        );
        let prepared = publisher.prepare_draft(&thin, during(day)).await.unwrap();
        assert_eq!(
            prepared.to_json(),
            json!({"status": "too_few_events", "batch_id": thin_draft}),
            "{slides} slides"
        );
        if slides == 0 {
            let only = event(
                &db,
                thin_school,
                "The only pick",
                -Duration::hours(1),
                Duration::days(2),
                Some("Health"),
            )
            .await;
            add_slide(&db, thin_draft, &thin, only, 1).await;
        }
    }

    // An account that needs reauthorization cannot be claimed.
    let (locked_school, locked) = school(&db).await;
    connect(&db, locked_school, &locked, Duration::days(30)).await;
    sqlx::query("UPDATE public.instagram_publishing_accounts SET requires_reauthorization = true WHERE account_key = $1")
        .bind(&locked)
        .execute(&db)
        .await
        .unwrap();
    let mut ids = Vec::new();
    for title in ["A", "B", "C"] {
        ids.push(
            event(
                &db,
                locked_school,
                title,
                -Duration::hours(1),
                Duration::days(2),
                Some("Health"),
            )
            .await,
        );
    }
    fill_to_minimum(&db, locked_school, &mut ids).await;
    let locked_draft = batch(&db, locked_school, &locked, day, "ready_for_review", &ids).await;
    assert_eq!(
        publisher.publish_draft(&locked, during(day)).await.unwrap(),
        DraftOutcome::Skipped {
            error: "Instagram account requires reauthorization".into()
        }
    );

    for draft in [thin_draft, locked_draft] {
        assert_eq!(batch_status(&db, draft).await, "ready_for_review");
    }
}

#[tokio::test]
async fn a_school_draft_is_posted_on_its_own_day_once() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let mut ids = Vec::new();
    for title in ["Mahjong Night", "Pancake Breakfast", "Open Mic"] {
        ids.push(
            event(
                &db,
                school,
                title,
                -Duration::hours(1),
                Duration::days(2),
                Some("Health"),
            )
            .await,
        );
    }
    fill_to_minimum(&db, school, &mut ids).await;
    let day = unique_day();
    let draft = batch(&db, school, &slug, day, "ready_for_review", &ids).await;
    let tomorrows = batch(
        &db,
        school,
        &slug,
        day + Duration::days(1),
        "ready_for_review",
        &ids,
    )
    .await;

    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph = serve(move |request| graph_reply(request, &user_id)).await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);

    assert_eq!(
        publisher.publish_draft(&slug, during(day)).await.unwrap(),
        DraftOutcome::Posted {
            status: "published".into(),
            batch_id: draft,
            permalink: Some("https://www.instagram.com/p/ABC123/".into()),
            positions_left_out: None,
        }
    );
    // Posted, it is no draft anymore: a second run posts nothing, and
    // tomorrow's draft waits for its own day.
    assert_eq!(
        publisher.publish_draft(&slug, during(day)).await.unwrap(),
        DraftOutcome::NoDraft
    );
    assert_eq!(
        graph
            .recorded()
            .iter()
            .filter(|request| request.target.ends_with("/media_publish"))
            .count(),
        1
    );
    assert_eq!(batch_status(&db, tomorrows).await, "ready_for_review");
}

async fn due(db: &PgPool, account_key: &str) -> DueAccount {
    sqlx::query_as(
        "SELECT account_key, instagram_user_id, encrypted_access_token \
         FROM public.instagram_publishing_accounts WHERE account_key = $1",
    )
    .bind(account_key)
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn tokens_are_refreshed_or_their_account_marked() {
    // test_refresh_replaces_token_and_expiry_after_revalidating_identity and
    // test_refresh_failure_marks_only_that_account_for_reauthorization
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(2)).await;
    let user_id = account_user_id(&db, &slug).await;
    let identity = user_id.clone();
    let graph = serve(move |request| {
        if request.target.starts_with("/refresh_access_token") {
            json_reply(json!({"access_token": "refreshed-token", "expires_in": 5_184_000}))
        } else {
            json_reply(json!({"id": identity, "username": "renamed.handle"}))
        }
    })
    .await;
    let now = Utc::now();
    assert!(
        refresh_account(&db, KEY, &graph.url, &due(&db, &slug).await, now)
            .await
            .unwrap()
    );
    let (token, expires_at, username): (String, DateTime<Utc>, String) = sqlx::query_as(
        "SELECT encrypted_access_token, expires_at, instagram_username \
         FROM public.instagram_publishing_accounts WHERE account_key = $1",
    )
    .bind(&slug)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(decrypt_token(KEY, &token).unwrap(), "refreshed-token");
    assert_eq!(username, "renamed.handle");
    assert!(
        (expires_at - (now + Duration::seconds(5_184_000)))
            .num_seconds()
            .abs()
            < 1
    );
    // The refresh request carried the token Python had stored.
    assert!(
        graph.recorded()[0]
            .target
            .ends_with("access_token=token-value")
    );

    let revoked = serve(|_| {
        (
            400,
            "application/json",
            br#"{"error": {"message": "revoked refreshed-token"}}"#.to_vec(),
        )
    })
    .await;
    assert!(
        !refresh_account(&db, KEY, &revoked.url, &due(&db, &slug).await, now)
            .await
            .unwrap()
    );
    let (marked, error): (bool, Option<String>) = sqlx::query_as(
        "SELECT requires_reauthorization, refresh_error \
         FROM public.instagram_publishing_accounts WHERE account_key = $1",
    )
    .bind(&slug)
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(marked);
    assert_eq!(error.as_deref(), Some("revoked [REDACTED]"));
}

#[tokio::test]
async fn stats_record_the_day_and_replace_the_newest_posts() {
    // test_snapshot_records_the_day_and_replaces_the_newest_posts and
    // test_snapshot_refuses_a_token_for_another_account
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let user_id = account_user_id(&db, &slug).await;
    let media_id = |n: u32| format!("{school}{n}");
    let posts = json!([
        {"id": media_id(1), "media_type": "CAROUSEL_ALBUM", "media_url": "https://cdn.example/1.jpg",
         "permalink": "https://www.instagram.com/p/A/", "timestamp": "2026-10-23T13:59:50+0000", "like_count": 41},
        {"id": media_id(2), "media_type": "VIDEO", "media_url": "https://cdn.example/2.mp4",
         "thumbnail_url": "https://cdn.example/2.jpg", "permalink": "https://www.instagram.com/reel/B/",
         "timestamp": "2026-10-22T13:59:50+0000"},
    ]);
    let profile_id = user_id.clone();
    let listed = posts.clone();
    let graph = serve(move |request| {
        if request.target.starts_with("/v25.0/me/media") {
            json_reply(json!({"data": listed}))
        } else {
            json_reply(
                json!({"id": profile_id, "username": "wat2do.test", "followers_count": 1200,
                       "biography": "Official Wat2Do chapter @test", "website": "https://test.wat2do.io/"}),
            )
        }
    })
    .await;
    let now = Utc::now();
    stats::snapshot_account(&db, KEY, &graph.url, &slug, now)
        .await
        .unwrap();
    let (followers, biography, website): (i32, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT followers_count, biography, website FROM public.instagram_account_snapshots \
         WHERE account_key = $1 AND captured_on = $2",
    )
    .bind(&slug)
    .bind(drafts::local_date(now))
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(followers, 1200);
    assert_eq!(biography.as_deref(), Some("Official Wat2Do chapter @test"));
    assert_eq!(website.as_deref(), Some("https://test.wat2do.io/"));
    let images: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT media_id, image_url FROM public.instagram_account_media \
         WHERE account_key = $1 ORDER BY posted_at DESC",
    )
    .bind(&slug)
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(
        images,
        [
            (media_id(1), Some("https://cdn.example/1.jpg".to_owned())),
            (media_id(2), Some("https://cdn.example/2.jpg".to_owned())),
        ]
    );

    // A token for another account is refused before anything is written.
    let other = serve(|_| json_reply(json!({"id": "9999", "username": "someone"}))).await;
    let refused = stats::snapshot_account(&db, KEY, &other.url, &slug, now).await;
    assert_eq!(
        refused.unwrap_err().to_string(),
        "Instagram profile identity does not match the stored account"
    );
}

/// Resting schools, by slug.
struct RestingSchools(Vec<String>);

impl super::morning::Rests for RestingSchools {
    fn rest(&self, school: &str, _: &str, _: DateTime<Utc>) -> Option<String> {
        self.0
            .iter()
            .any(|resting| resting == school)
            .then(|| "a checkpoint".to_owned())
    }
}

#[tokio::test]
async fn the_morning_post_puts_up_every_ready_draft_once() {
    let Some(db) = database() else { return };
    let day = unique_day();
    let mut schools = Vec::new();
    for _ in 0..4 {
        let (school, slug) = school(&db).await;
        connect(&db, school, &slug, Duration::days(30)).await;
        let mut ids = Vec::new();
        fill_to_minimum(&db, school, &mut ids).await;
        schools.push((school, slug, ids));
    }
    // A thin draft, a resting account and a hidden school are left out.
    let [ready, thin, resting, hidden] = &schools[..] else {
        unreachable!()
    };
    let ready_draft = batch(&db, ready.0, &ready.1, day, "ready_for_review", &ready.2).await;
    let thin_draft = batch(&db, thin.0, &thin.1, day, "ready_for_review", &[]).await;
    let resting_draft = batch(
        &db,
        resting.0,
        &resting.1,
        day,
        "ready_for_review",
        &resting.2,
    )
    .await;
    let hidden_draft = batch(&db, hidden.0, &hidden.1, day, "ready_for_review", &hidden.2).await;
    sqlx::query("UPDATE public.schools SET hidden = true WHERE id = $1")
        .bind(hidden.0)
        .execute(&db)
        .await
        .unwrap();

    let user_id = account_user_id(&db, &ready.1).await;
    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph = serve(move |request| {
        if request.target.contains("/content_publishing_limit") {
            return json_reply(
                json!({"data": [{"quota_usage": 1, "config": {"quota_total": 50}}]}),
            );
        }
        graph_reply(request, &user_id)
    })
    .await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);
    let rests = RestingSchools(vec![resting.1.clone()]);
    let log = std::env::temp_dir().join(format!("publish-all-{}.jsonl", Uuid::new_v4()));

    let drafts = super::morning::ready_drafts(&db, during(day))
        .await
        .unwrap();
    let listed: Vec<Uuid> = drafts.iter().map(|draft| draft.batch_id).collect();
    assert!(!listed.contains(&hidden_draft));
    assert_eq!(listed.len(), 3);
    // The plan posts nothing.
    let plan =
        super::morning::publish_all(&publisher, drafts.clone(), &rests, during(day), true, &log)
            .await;
    let verdict = |lines: &[Value], batch: Uuid| {
        lines
            .iter()
            .find(|line| line["batch_id"] == json!(batch))
            .unwrap()
            .clone()
    };
    assert_eq!(verdict(&plan, ready_draft)["plan"], "post");
    assert_eq!(verdict(&plan, thin_draft)["plan"], "skip");
    assert_eq!(
        verdict(&plan, resting_draft)["reason"],
        "the account rests: a checkpoint"
    );
    assert_eq!(batch_status(&db, ready_draft).await, "ready_for_review");

    let lines =
        super::morning::publish_all(&publisher, drafts, &rests, during(day), false, &log).await;
    assert_eq!(
        verdict(&lines, ready_draft)["outcome"]["status"],
        "published"
    );
    assert_eq!(batch_status(&db, ready_draft).await, "published");
    for draft in [thin_draft, resting_draft, hidden_draft] {
        assert_eq!(batch_status(&db, draft).await, "ready_for_review");
    }
    assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 3);
    // Posted, it is no draft anymore: the next run finds nothing of it to post.
    let again = super::morning::ready_drafts(&db, during(day))
        .await
        .unwrap();
    assert!(again.iter().all(|draft| draft.batch_id != ready_draft));
    assert_eq!(
        graph
            .recorded()
            .iter()
            .filter(|request| request.target.ends_with("/media_publish"))
            .count(),
        1
    );
    let _ = std::fs::remove_file(log);
}

/// One morning's curation of the school at `at`, as the job runs it, with the
/// agent picking `picks`: the packet it was shown and the draft saved.
async fn curate_with(db: &PgPool, slug: &str, at: DateTime<Utc>, picks: &[i64]) -> (Packet, Uuid) {
    let packet = drafts::list_draft_candidates(db, at)
        .await
        .unwrap()
        .into_iter()
        .find(|packet| packet.account_key == slug)
        .unwrap();
    let answer = json!({
        "picks": picks
            .iter()
            .map(|id| json!({"event_id": id, "sticker_labels": ["Free Pizza", "Games"]}))
            .collect::<Vec<_>>(),
        "cover_body": "Karaoke, a blizzard battle and more",
        "caption_intro": "",
        "notes": "",
    });
    let selection =
        super::curation::selection_from_answer(&packet, None, answer.as_object().unwrap()).unwrap();
    let (outcome, batch_id) = drafts::save_review_draft(db, &selection).await.unwrap();
    assert_eq!(outcome, Outcome::Saved);
    (packet, batch_id)
}

fn carried_ids(packet: &Packet) -> Vec<i64> {
    let open = packet.open.as_ref().unwrap();
    open.carried.iter().map(|pick| pick.event.id).collect()
}

async fn slide_ids(db: &PgPool, batch_id: Uuid) -> Vec<i64> {
    batches::get_batch(db, batch_id)
        .await
        .unwrap()
        .items
        .iter()
        .filter_map(|item| item.row.event_id.map(i64::from))
        .collect()
}

#[tokio::test]
async fn picks_accumulate_across_days_until_the_carousel_posts() {
    // Tony, 2026-12-08: "featured events should accumulate, and the moment it
    // hits 3 it gets published to a carousel and posted and essentially resets".
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let now = Utc::now() - Duration::seconds(1);
    let today = drafts::local_date(now);
    // The account last posted a month ago, so this week's events are all new to it.
    batch(
        &db,
        school,
        &slug,
        today - Duration::days(60),
        "published",
        &[],
    )
    .await;
    let day = Duration::days(1);
    let add = async |title: &str, starts_in: Duration| {
        event(
            &db,
            school,
            title,
            -day * 3,
            starts_in,
            Some("Games & Recreation"),
        )
        .await
    };
    let blizzard = add("Blizzard Battle", day * 3).await;
    let expiring = add("Starts within the lead time today", Duration::hours(2)).await;
    let removed = add("Removed by an admin", day * 4).await;
    let elsewhere = add("Posted in another carousel", day * 5).await;
    let karaoke = add("Karaoke Night", day * 6).await;
    let pancakes = add("Pancake Breakfast", day * 2).await;

    // Two days ago the agent picked two events: a draft too thin to post.
    let (first, monday) = curate_with(&db, &slug, now - day * 2, &[blizzard, expiring]).await;
    assert!(carried_ids(&first).is_empty());
    assert_eq!(slide_ids(&db, monday).await, [blizzard, expiring]);

    // Yesterday they were carried without being judged again (the packet's
    // events leave them out), and the agent added two more.
    let (second, tuesday) = curate_with(&db, &slug, now - day, &[removed, elsewhere]).await;
    assert_eq!(carried_ids(&second), [blizzard, expiring]);
    let judged: Vec<i64> = second
        .open
        .as_ref()
        .unwrap()
        .events
        .iter()
        .map(|e| e.id)
        .collect();
    assert!(!judged.contains(&blizzard) && !judged.contains(&expiring));
    assert_eq!(
        slide_ids(&db, tuesday).await,
        [blizzard, expiring, removed, elsewhere]
    );
    let stickers = stored_stickers(&db, tuesday).await;
    assert_eq!(
        stickers[blizzard.to_string()],
        json!(["Free Pizza", "Games"])
    );
    // An admin takes one slide off yesterday's draft, and another carousel
    // posts another of its events.
    let draft = batches::get_batch(&db, tuesday).await.unwrap();
    batches::update_batch(
        &db,
        tuesday,
        batches::DraftUpdate {
            version: i64::from(draft.row.version),
            caption_intro: draft.row.caption_intro.clone(),
            cover_body: draft.row.cover_body.clone(),
            event_ids: vec![blizzard, expiring, elsewhere],
        },
    )
    .await
    .unwrap();
    let other = batch(
        &db,
        school,
        &slug,
        today - Duration::days(50),
        "published",
        &[elsewhere],
    )
    .await;
    sqlx::query(
        "UPDATE public.instagram_publish_items SET published_at = now() WHERE batch_id = $1",
    )
    .bind(other)
    .execute(&db)
    .await
    .unwrap();

    // Today only the blizzard battle carries: the admin's removal is final, an
    // event now starting within the lead time and a posted one are dropped.
    // With the agent's two new picks the carousel reaches 3.
    let (third, wednesday) = curate_with(&db, &slug, now, &[karaoke, pancakes]).await;
    assert_eq!(carried_ids(&third), [blizzard]);
    assert_eq!(
        slide_ids(&db, wednesday).await,
        [blizzard, karaoke, pancakes]
    );

    // The morning post puts it up like any ready draft.
    let user_id = account_user_id(&db, &slug).await;
    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let graph = serve(move |request| {
        if request.target.contains("/content_publishing_limit") {
            return json_reply(
                json!({"data": [{"quota_usage": 1, "config": {"quota_total": 50}}]}),
            );
        }
        graph_reply(request, &user_id)
    })
    .await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_graph(&graph.url);
    let log = std::env::temp_dir().join(format!("publish-all-{}.jsonl", Uuid::new_v4()));
    let ours: Vec<_> = super::morning::ready_drafts(&db, now)
        .await
        .unwrap()
        .into_iter()
        .filter(|draft| draft.batch_id == wednesday)
        .collect();
    assert_eq!(ours.len(), 1);
    let lines = super::morning::publish_all(
        &publisher,
        ours,
        &RestingSchools(Vec::new()),
        now,
        false,
        &log,
    )
    .await;
    assert_eq!(lines[0]["outcome"]["status"], "published");
    assert_eq!(batch_status(&db, wednesday).await, "published");
    let _ = std::fs::remove_file(log);

    // Posted, the pool starts afresh: tomorrow carries nothing.
    assert!(
        drafts::carried_picks(&db, &slug, today + Duration::days(1))
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn a_lone_pick_waits_for_a_second_and_late_ones_leave_the_draft_at_posting() {
    // Tony, 2027-01-01: "only post whenever there are at least two featured events".
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    connect(&db, school, &slug, Duration::days(30)).await;
    let now = Utc::now() - Duration::seconds(1);
    let day = Duration::days(1);
    let long_ago = drafts::local_date(now) - day * 60;
    batch(&db, school, &slug, long_ago, "published", &[]).await;
    let add = async |title: &str, starts_in: Duration| {
        let games = Some("Games & Recreation");
        event(&db, school, title, -day * 3, starts_in, games).await
    };
    let blizzard = add("Blizzard Battle", day * 3).await;
    let karaoke = add("Karaoke Night", day * 6).await;
    let soon = add("Starts within the lead time", Duration::hours(2)).await;
    let over = add("Ended this morning", -Duration::hours(5)).await;

    let image = jpeg();
    let site = serve(move |_| (200, "image/jpeg", image.clone())).await;
    let settings = settings(&site.url);
    let (storage, _) = recording::storage("media", "https://media.test");
    let publisher = Publisher::new(&db, &settings, &storage).with_stickers(stickers::no_answer);

    // Yesterday's only pick is not posted, and is in today's draft by itself.
    let (_, yesterday) = curate_with(&db, &slug, now - day, &[blizzard]).await;
    let waits = publisher.prepare_draft(&slug, now - day).await.unwrap();
    assert_eq!(waits.to_json()["status"], "too_few_events");
    assert_eq!(batch_status(&db, yesterday).await, "ready_for_review");
    let (packet, today) = curate_with(&db, &slug, now, &[]).await;
    assert_eq!(carried_ids(&packet), [blizzard]);
    assert_eq!(slide_ids(&db, today).await, [blizzard]);

    // A second pick too close to post leaves the draft as it is, cover line
    // and all, for its picks to carry over again.
    add_slide(&db, today, &slug, soon, 2).await;
    let before = batches::get_batch(&db, today).await.unwrap().row;
    assert_eq!(
        publisher.publish_draft(&slug, now).await.unwrap(),
        DraftOutcome::TooFewEvents { batch_id: today }
    );
    let after = batches::get_batch(&db, today).await.unwrap().row;
    assert_eq!(
        (after.version, after.status, after.cover_body),
        (before.version, before.status, before.cover_body)
    );
    assert_eq!(slide_ids(&db, today).await, [blizzard, soon]);

    // With two events still in time it is claimed, without the late ones and
    // without the cover's line, which may name one of them.
    add_slide(&db, today, &slug, over, 3).await;
    add_slide(&db, today, &slug, karaoke, 4).await;
    let PrepareOutcome::Prepared(prepared) = publisher.prepare_draft(&slug, now).await.unwrap()
    else {
        panic!("not prepared")
    };
    let drawn: Vec<i64> = prepared.asset_urls.iter().map(|(id, _)| *id).collect();
    assert_eq!(drawn, [blizzard, karaoke]);
    assert!(prepared.caption.contains("Blizzard Battle"));
    assert!(!prepared.caption.contains("Starts within the lead time"));
    let claimed = batches::get_batch(&db, today).await.unwrap().row;
    assert_eq!(
        (claimed.status.as_str(), claimed.cover_body.as_str()),
        ("publishing", "")
    );
    assert_eq!(slide_ids(&db, today).await, [blizzard, karaoke]);

    // Never posted by hand, it goes back to review.
    assert!(publisher.release(today).await.unwrap());
    assert_eq!(batch_status(&db, today).await, "ready_for_review");
}

/// Of `events`, the ones the events feed marks featured, in order.
async fn featured(db: &PgPool, events: &[i64]) -> Vec<i64> {
    let hydrated: Value = sqlx::query_scalar(&format!(
        "{} SELECT events FROM events_json",
        crate::api::events::store::with_hydration(
            "page AS (SELECT p.id, p.ord FROM unnest($1::int8[]) WITH ORDINALITY AS p(id, ord))"
        )
    ))
    .bind(events)
    .fetch_one(db)
    .await
    .unwrap();
    hydrated
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["featured"] == true)
        .map(|event| event["id"].as_i64().unwrap())
        .collect()
}

#[tokio::test]
async fn a_curated_draft_features_its_events_without_waiting_for_instagram() {
    // Tony, 2026-12-08: "we shouldnt wait until we publish to instagram to choose
    // featured events". A thin draft the morning post skips, and a draft whose post
    // failed, feature their events; a slide taken off a draft does not.
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let new = |title: &'static str| {
        let db = db.clone();
        async move {
            event(
                &db,
                school,
                title,
                -Duration::hours(1),
                Duration::days(1),
                Some("Arts & Culture"),
            )
            .await
        }
    };
    let kept = new("Film night").await;
    let removed = new("Games night").await;
    let failed = new("Poetry night").await;
    let generating = new("Jazz night").await;
    let stale = new("Trivia night").await;
    let posted_late = new("Dance night").await;
    let never_picked = new("Quiz night").await;

    // Today's draft has two slides and stays in review until a post claims it.
    let (outcome, draft) = drafts::save_review_draft(
        &db,
        &selection(
            &slug,
            json!([
                {"event_id": kept, "sticker_labels": ["Movie Night", "Free"]},
                {"event_id": removed, "sticker_labels": ["Board Games", "Free"]},
            ]),
        ),
    )
    .await
    .unwrap();
    assert_eq!(outcome, Outcome::Saved);
    assert_eq!(
        featured(&db, &[kept, removed, never_picked]).await,
        [kept, removed]
    );

    // An admin takes a slide off the draft: its event is no longer featured.
    let current = batches::get_batch(&db, draft).await.unwrap();
    batches::update_batch(
        &db,
        draft,
        batches::DraftUpdate {
            version: i64::from(current.row.version),
            caption_intro: current.row.caption_intro.clone(),
            cover_body: current.row.cover_body.clone(),
            event_ids: vec![kept],
        },
    )
    .await
    .unwrap();
    assert_eq!(batch_status(&db, draft).await, "ready_for_review");

    // A draft whose post failed features its events; one still generating does not yet.
    batch(&db, school, &slug, unique_day(), "failed", &[failed]).await;
    batch(
        &db,
        school,
        &slug,
        unique_day(),
        "generating",
        &[generating],
    )
    .await;
    // A week counts from the first draft that picked the event, posted or not (Tony,
    // 2026-12-12): a pick carried into today's draft, or posted a day ago from a draft
    // curated eight days ago, is no longer featured.
    let carried = new("Karaoke night").await;
    let old = batch(
        &db,
        school,
        &slug,
        unique_day(),
        "ready_for_review",
        &[stale],
    )
    .await;
    let late = batch(
        &db,
        school,
        &slug,
        unique_day(),
        "published",
        &[posted_late],
    )
    .await;
    // The carried pick: first curated eight days ago (below), still in today's draft.
    let carried_first = batch(
        &db,
        school,
        &slug,
        unique_day(),
        "ready_for_review",
        &[carried],
    )
    .await;
    batch(
        &db,
        school,
        &slug,
        unique_day(),
        "ready_for_review",
        &[carried],
    )
    .await;
    sqlx::query(
        "UPDATE public.instagram_publish_batches SET created_at = now() - interval '8 days', \
             published_at = CASE WHEN id = $2 THEN now() - interval '1 day' END \
         WHERE id = ANY(ARRAY[$1, $2, $3])",
    )
    .bind(old)
    .bind(late)
    .bind(carried_first)
    .execute(&db)
    .await
    .unwrap();

    assert_eq!(
        featured(
            &db,
            &[
                kept,
                removed,
                failed,
                generating,
                stale,
                posted_late,
                carried,
                never_picked
            ]
        )
        .await,
        [kept, failed]
    );
}
