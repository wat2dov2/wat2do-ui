//! The ingestion agent's database side against a real Postgres loaded with our
//! schema.
//!
//! They run only when `WAT2DO_TEST_DATABASE_URL` names that database (CI's
//! "Rust database tests" job). Every test makes its own school and sources, so
//! the tests run in parallel without seeing each other's rows.

use chrono::{DateTime, NaiveDateTime, TimeDelta, TimeZone, Utc};
use serde_json::json;
use sqlx::PgPool;
use tokio::time::Instant;
use uuid::Uuid;

use super::agent::{ingest, link_registered_hosts, removed_from_school};
use super::campus::{
    CampusEvent, Host, Outcome, drop_doubles, give_picture, list, organizations, seen, unpictured,
};
use super::career_labels::{self, Newer};
use super::club_directories::queue;
use super::directories::{Reads, Source, list_sources, mark_read};
use super::fetch::GridPost;
use super::items::Item;
use super::labels::{Labels, Pick, read_events, save};
use super::post_sweep::{Read, due_handles, night_plan_in, record, remember_sightings};
use super::presort::{Batches, Verdict, settle};
use super::team_photos::give;
use super::title_svgs::{Checked, featured_to_draw};
use crate::api::test_database::{self, database};
use crate::controlbox::{Players, TeamPhotos};
use crate::schools;
use crate::time_zones::Tz;

/// A school of its own, so no other test's listings meet this one's.
pub(super) async fn school(db: &PgPool) -> (i32, String) {
    let slug = format!("ingestion-{}", &Uuid::new_v4().simple().to_string()[..12]);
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

/// An Instagram post's queue row, as its processor holds it.
fn instagram_item(source_url: &str, school: &str, post: Option<serde_json::Value>) -> Item {
    Item {
        source_url: source_url.to_owned(),
        school: school.to_owned(),
        source: "instagram".into(),
        post,
        directory_source_id: None,
        attempts: 1,
        carousel_requested: false,
        club_id: None,
        club_ig: None,
    }
}

/// An Instagram post's address nobody else uses.
fn instagram_post() -> String {
    format!(
        "https://www.instagram.com/p/{}/",
        &Uuid::new_v4().simple().to_string()[..11]
    )
}

/// An event listed from `source_url` whose poster is `poster`.
async fn listed(db: &PgPool, school: i32, source_url: &str, poster: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, ig_handle, school_id, source_url, \
             source_image_url, price) \
         VALUES ('Games Night', 'SLC', 'Games Club', 'gamesclub', $1, $2, $3, 0) RETURNING id",
    )
    .bind(school)
    .bind(source_url)
    .bind(poster)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn poster(db: &PgPool, event: i32) -> Option<String> {
    sqlx::query_scalar("SELECT source_image_url FROM public.events WHERE id = $1")
        .bind(event)
        .fetch_one(db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_retry_settles_the_posters_its_cut_short_run_left() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let (source, elsewhere) = (instagram_post(), instagram_post());
    let token = &Uuid::new_v4().simple().to_string()[..12];
    let left = listed(&db, school, &source, &format!("pending:{token}/image-0")).await;
    let other_token = &Uuid::new_v4().simple().to_string()[..12];
    let other_poster = format!("pending:{other_token}/image-0");
    let other = listed(&db, school, &elsewhere, &other_poster).await;

    // The retry finds the source listed. This source has no images to
    // download, so the poster is cleared rather than left broken.
    let post = json!({"url": source});
    assert!(
        ingest(&db, &instagram_item(&source, &slug, Some(post)), None)
            .await
            .unwrap()
            .changed
    );

    assert_eq!(poster(&db, left).await, None);
    assert_eq!(poster(&db, other).await, Some(other_poster));
}

/// The agent converts every school time with `local_to_utc` and reads it back
/// with `utc_to_local`; both must agree with the tz database Rust bundles,
/// whatever tz database this Postgres was built with.
#[tokio::test]
async fn school_times_in_postgres_follow_the_bundled_tz_database() {
    let Some(db) = database() else { return };
    let mut zones: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT timezone::text FROM public.schools")
            .fetch_all(&db)
            .await
            .unwrap();
    zones.extend(["America/Vancouver", "America/Edmonton", "America/Winnipeg"].map(String::from));
    // Every six hours through three winters, so each transition and each
    // missing fall-back is crossed.
    let start: DateTime<Utc> = "2025-10-01T00:00:00Z".parse().unwrap();
    let instants: Vec<DateTime<Utc>> = (0..4 * 365 * 3)
        .map(|step| start + TimeDelta::hours(6 * step))
        .collect();
    for name in zones {
        let zone: Tz = name.parse().unwrap();
        let walls: Vec<NaiveDateTime> = sqlx::query_scalar(
            "SELECT public.utc_to_local(instant, $2) FROM unnest($1::timestamptz[]) AS instant",
        )
        .bind(&instants)
        .bind(&name)
        .fetch_all(&db)
        .await
        .unwrap();
        let expected: Vec<NaiveDateTime> = instants
            .iter()
            .map(|instant| instant.with_timezone(&zone).naive_local())
            .collect();
        assert_eq!(walls, expected, "utc_to_local in {name}");

        // Wall times that exist exactly once read back to their instant.
        let unambiguous: Vec<NaiveDateTime> = expected
            .into_iter()
            .filter(|wall| zone.from_local_datetime(wall).single().is_some())
            .collect();
        let back: Vec<DateTime<Utc>> = sqlx::query_scalar(
            "SELECT public.local_to_utc(wall, $2) FROM unnest($1::timestamp[]) AS wall",
        )
        .bind(&unambiguous)
        .bind(&name)
        .fetch_all(&db)
        .await
        .unwrap();
        let expected: Vec<DateTime<Utc>> = unambiguous
            .iter()
            .map(|wall| zone.from_local_datetime(wall).unwrap().with_timezone(&Utc))
            .collect();
        assert_eq!(back, expected, "local_to_utc in {name}");
    }
}

/// A club of the school with no Instagram account, on its directory page.
async fn club_without_account(db: &PgPool, school: i32, name: &str, page: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, club_page, school_id, status) \
         VALUES ($1, $2, $3, 'approved') RETURNING id",
    )
    .bind(name)
    .bind(page)
    .bind(school)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn candidate(
    db: &PgPool,
    school: i32,
    handle: &str,
) -> Option<(String, Vec<String>, String, Option<i32>)> {
    sqlx::query_as(
        "SELECT source, found_via, status, club_id FROM public.instagram_follow_candidates \
         WHERE school_id = $1 AND handle = $2",
    )
    .bind(school)
    .bind(handle)
    .fetch_optional(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_directory_club_is_queued_once_and_linked_to_its_club() {
    let Some(db) = database() else { return };
    let (school, _) = school(&db).await;
    let page = "https://clubs.example.edu/clubs/7";
    let chess = club_without_account(&db, school, "Chess Club", page).await;
    let go =
        club_without_account(&db, school, "Go Club", "https://clubs.example.edu/clubs/8").await;

    // Found on the club's page: linked to the club that page belongs to.
    assert!(
        queue(
            &db,
            school,
            "uwchess",
            Some("Chess Club"),
            "Clubs",
            Some(page)
        )
        .await
        .unwrap()
    );
    assert_eq!(
        candidate(&db, school, "uwchess").await,
        Some((
            "directory".into(),
            vec!["Clubs".into()],
            "pending".into(),
            Some(chess)
        ))
    );
    // Shown in the listing: linked by the club's name.
    assert!(
        queue(&db, school, "uwgo", Some(" go club "), "Clubs", None)
            .await
            .unwrap()
    );
    assert_eq!(candidate(&db, school, "uwgo").await.unwrap().3, Some(go));
    // A page and a name that point at two different clubs link neither.
    let chess_page = Some(page);
    assert!(
        queue(&db, school, "uwgo2", Some("Go Club"), "Clubs", chess_page)
            .await
            .unwrap()
    );
    assert_eq!(candidate(&db, school, "uwgo2").await.unwrap().3, None);
    // No club to link: still queued.
    assert!(
        queue(&db, school, "uwbridge", None, "Clubs", None)
            .await
            .unwrap()
    );
    assert_eq!(candidate(&db, school, "uwbridge").await.unwrap().3, None);

    // A rejected account is never offered again.
    sqlx::query(
        "UPDATE public.instagram_follow_candidates SET status = 'rejected' \
         WHERE school_id = $1 AND handle = 'uwbridge'",
    )
    .bind(school)
    .execute(&db)
    .await
    .unwrap();
    assert!(
        !queue(&db, school, "uwbridge", None, "Clubs", None)
            .await
            .unwrap()
    );
    assert_eq!(
        candidate(&db, school, "uwbridge").await.unwrap().2,
        "rejected"
    );

    // An account one of the school's clubs already names is left to the club sync.
    sqlx::query(
        "INSERT INTO public.clubs (club_name, ig, school_id, status) \
         VALUES ('Poker Club', '@UWPoker', $1, 'approved')",
    )
    .bind(school)
    .execute(&db)
    .await
    .unwrap();
    assert!(
        !queue(&db, school, "uwpoker", None, "Clubs", None)
            .await
            .unwrap()
    );
    assert_eq!(candidate(&db, school, "uwpoker").await, None);
}

#[tokio::test]
async fn featured_events_to_come_are_drawn_until_a_drawing_spells_their_title_and_renders_cleanly()
{
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let event = |starts_in: TimeDelta, title_svg: Option<&'static str>| {
        let db = db.clone();
        async move {
            let id = listed(
                &db,
                school,
                &instagram_post(),
                "https://example.com/poster.jpg",
            )
            .await;
            sqlx::query("UPDATE public.events SET title_svg = $2 WHERE id = $1")
                .bind(id)
                .bind(title_svg)
                .execute(&db)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
                 VALUES ($1, now() + $2, now() + $2 + interval '2 hours')",
            )
            .bind(id)
            .bind(starts_in)
            .execute(&db)
            .await
            .unwrap();
            id
        }
    };
    let day = TimeDelta::days(1);
    let spelled = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 90"><text x="200" y="66" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="bold" font-size="56" fill="#ffd400" textLength="330" lengthAdjust="spacingAndGlyphs">GAMES NIGHT</text></svg>"##;
    let misspelled = r#"<svg viewBox="0 0 400 80"><text>WEEK AHEAD</text></svg>"#;
    // Spelled, but with no font size it would set flat across the card.
    let flat = r#"<svg viewBox="0 0 400 80"><text x="200" y="60" text-anchor="middle" textLength="360">GAMES NIGHT</text></svg>"#;
    let undrawn = event(day * 2, None).await;
    let unshapely = event(day * 3, Some(flat)).await;
    let wrong = event(day, Some(misspelled)).await;
    let drawn = event(day, Some(spelled)).await;
    let over = event(-day, None).await;
    // On the carousel being posted but not posted yet: featured all the same.
    let unposted = event(day, None).await;
    // Featured whatever its date; an event that is not featured is never drawn.
    let far = event(day * 40, None).await;
    let far_featured = event(day * 40, None).await;
    // A club that asked to stay out of carousels is not featured, even for a slide posted before.
    let opted_out = event(day * 2, None).await;
    let handle = format!("optout{}", &Uuid::new_v4().simple().to_string()[..10]);
    sqlx::query("UPDATE public.events SET ig_handle = $2 WHERE id = $1")
        .bind(opted_out)
        .bind(format!("@{handle}"))
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO public.instagram_excluded_clubs (ig_handle) VALUES ($1)")
        .bind(&handle)
        .execute(&db)
        .await
        .unwrap();
    // An event the ingestion agent judged not promotable is not featured, even posted.
    let unpromotable = event(day * 2, None).await;
    sqlx::query("UPDATE public.events SET promotable = false WHERE id = $1")
        .bind(unpromotable)
        .execute(&db)
        .await
        .unwrap();
    // On with no end time, by the site's rule (`still_on_at`): started an hour ago.
    let started = listed(
        &db,
        school,
        &instagram_post(),
        "https://example.com/poster.jpg",
    )
    .await;
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, now() - interval '1 hour')",
    )
    .bind(started)
    .execute(&db)
    .await
    .unwrap();
    // A claimed club's events are featured without a carousel, and drawn.
    let claimed = event(day * 4, None).await;
    let owner = Uuid::new_v4();
    sqlx::query("INSERT INTO public.users (id, email, auth_id) VALUES ($1, $2, $3)")
        .bind(owner)
        .bind(format!("owner-{}@example.com", owner.simple()))
        .bind(owner.to_string())
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "WITH club AS (INSERT INTO public.clubs (club_name, school_id, created_by) \
             VALUES ($2, $3, $4) RETURNING id) \
         UPDATE public.events SET club_id = (SELECT id FROM club) WHERE id = $1",
    )
    .bind(claimed)
    .bind(format!("Claimed {}", owner.simple()))
    .bind(school)
    .bind(owner)
    .execute(&db)
    .await
    .unwrap();
    let carousel: Uuid = sqlx::query_scalar(
        "INSERT INTO public.instagram_publish_batches (account_key, school_id, local_date, \
             window_start, window_end, status, caption_intro, cover_body) \
         VALUES ($1, $2, current_date, now() - interval '2 days', now() - interval '1 day', \
             'publishing', 'Our picks', 'Good things') RETURNING id",
    )
    .bind(&slug)
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    for (position, event) in [
        undrawn,
        wrong,
        drawn,
        over,
        started,
        unshapely,
        opted_out,
        unpromotable,
        far_featured,
    ]
    .into_iter()
    .enumerate()
    {
        sqlx::query(
            "INSERT INTO public.instagram_publish_items \
                 (batch_id, account_key, event_id, position, published_at) \
             VALUES ($1, $2, $3, $4, now())",
        )
        .bind(carousel)
        .bind(&slug)
        .bind(event)
        .bind(position as i32 + 1)
        .execute(&db)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position) \
         VALUES ($1, $2, $3, 10)",
    )
    .bind(carousel)
    .bind(&slug)
    .bind(unposted)
    .execute(&db)
    .await
    .unwrap();

    let ours = [
        undrawn,
        wrong,
        drawn,
        over,
        unposted,
        unshapely,
        opted_out,
        unpromotable,
        far,
        far_featured,
        claimed,
        started,
    ]
    .map(i64::from);
    let due: Vec<(i64, bool)> = featured_to_draw(&db, &mut Checked::default())
        .await
        .unwrap()
        .into_iter()
        .filter(|(event, _)| ours.contains(&event.id))
        .map(|(event, drawing)| (event.id, drawing.is_some()))
        .collect();
    // Featured events only (picked for a carousel, posted yet or not, or a claimed club's),
    // soonest first, each with whether
    // it has a drawing a new one replaces. The opted-out club's event and the unpromotable
    // one are not featured, so they are not drawn.
    let i = i64::from;
    assert_eq!(
        due,
        [
            (i(started), false),
            (i(wrong), true),
            (i(unposted), false),
            (i(undrawn), false),
            (i(unshapely), true),
            (i(claimed), false),
            (i(far_featured), false),
        ]
    );

    // One definition: the events the feed marks featured and still lists are exactly the
    // ones drawn already and the ones the worker draws.
    let hydrated: serde_json::Value = sqlx::query_scalar(&format!(
        "{} SELECT events FROM events_json",
        crate::api::events::store::with_hydration(
            "page AS (SELECT p.id, p.ord FROM unnest($1::int8[]) WITH ORDINALITY AS p(id, ord))"
        )
    ))
    .bind(ours.to_vec())
    .fetch_one(&db)
    .await
    .unwrap();
    let mut featured: Vec<i64> = hydrated
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["featured"] == true && event["id"] != over)
        .map(|event| event["id"].as_i64().unwrap())
        .collect();
    featured.sort_unstable();
    let mut drawn_or_due: Vec<i64> = due.iter().map(|(id, _)| *id).chain([i(drawn)]).collect();
    drawn_or_due.sort_unstable();
    assert_eq!(featured, drawn_or_due);
}

#[tokio::test]
async fn the_events_that_top_up_a_short_featured_row_are_drawn_after_the_featured_ones() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let event = |club: &'static str, starts_in: TimeDelta, dates: i32| {
        let db = db.clone();
        async move {
            let id = listed(
                &db,
                school,
                &instagram_post(),
                "https://example.com/poster.jpg",
            )
            .await;
            sqlx::query("UPDATE public.events SET club = $2 WHERE id = $1")
                .bind(id)
                .bind(club)
                .execute(&db)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
                 SELECT $1, now() + $2 + make_interval(days => 7 * week), \
                     now() + $2 + make_interval(days => 7 * week) + interval '2 hours' \
                 FROM generate_series(0, $3 - 1) AS week",
            )
            .bind(id)
            .bind(starts_in)
            .bind(dates)
            .execute(&db)
            .await
            .unwrap();
            id
        }
    };
    let day = TimeDelta::days(1);
    // One featured event (on a carousel), so the row has seven free places.
    let featured = event("Featured Club", day * 3, 1).await;
    let plain = event("Plain Club", day, 1).await;
    let employer = event("Career Club", day * 2, 1).await;
    sqlx::query("UPDATE public.events SET employers_on_campus = true WHERE id = $1")
        .bind(employer)
        .execute(&db)
        .await
        .unwrap();
    // A club tops the row up once, with its best event.
    let same_club = event("Plain Club", day * 4, 1).await;
    // Not within the row's window, a weekly series, or judged not promotable.
    let late = event("Late Club", day * 30, 1).await;
    let weekly = event("Weekly Club", day, 4).await;
    let unpromotable = event("Niche Club", day, 1).await;
    sqlx::query("UPDATE public.events SET promotable = false WHERE id = $1")
        .bind(unpromotable)
        .execute(&db)
        .await
        .unwrap();
    // Drawn already, with a drawing that spells its title: nothing to do.
    let drawn = event("Drawn Club", day * 2, 1).await;
    sqlx::query("UPDATE public.events SET title_svg = $2 WHERE id = $1")
        .bind(drawn)
        .bind(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 90"><text x="200" y="66" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="bold" font-size="56" fill="#ffd400" textLength="330" lengthAdjust="spacingAndGlyphs">GAMES NIGHT</text></svg>"##)
        .execute(&db)
        .await
        .unwrap();
    let carousel: Uuid = sqlx::query_scalar(
        "INSERT INTO public.instagram_publish_batches (account_key, school_id, local_date, \
             window_start, window_end, status, caption_intro, cover_body) \
         VALUES ($1, $2, current_date, now() - interval '2 days', now() - interval '1 day', \
             'publishing', 'Our picks', 'Good things') RETURNING id",
    )
    .bind(&slug)
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.instagram_publish_items \
             (batch_id, account_key, event_id, position, published_at) \
         VALUES ($1, $2, $3, 1, now())",
    )
    .bind(carousel)
    .bind(&slug)
    .bind(featured)
    .execute(&db)
    .await
    .unwrap();

    let ours = [
        featured,
        plain,
        employer,
        same_club,
        late,
        weekly,
        unpromotable,
        drawn,
    ]
    .map(i64::from);
    let due: Vec<(i64, bool)> = featured_to_draw(&db, &mut Checked::default())
        .await
        .unwrap()
        .into_iter()
        .filter(|(event, _)| ours.contains(&event.id))
        .map(|(event, _)| (event.id, event.fill))
        .collect();
    // The featured event first, then the events that top its row up, soonest first.
    let i = i64::from;
    assert_eq!(
        due,
        [(i(featured), false), (i(plain), true), (i(employer), true)]
    );
}

async fn follow(db: &PgPool, school: i32, handle: &str, status: &str, days_ago: i64) {
    sqlx::query(
        "INSERT INTO public.instagram_follow_candidates (school_id, handle, source, status, followed_at) \
         VALUES ($1, $2, 'crawl', $3, now() - make_interval(days => $4::int))",
    )
    .bind(school)
    .bind(handle)
    .bind(status)
    .bind(i32::try_from(days_ago).unwrap())
    .execute(db)
    .await
    .unwrap();
}

#[tokio::test]
async fn the_post_sweep_reads_every_followed_handle_never_read_first_then_the_most_overdue() {
    let Some(db) = database() else { return };
    let (first, first_slug) = school(&db).await;
    let (second, second_slug) = school(&db).await;
    let (third, third_slug) = school(&db).await;
    let (hidden, _) = school(&db).await;
    sqlx::query("UPDATE public.schools SET hidden = true WHERE id = $1")
        .bind(hidden)
        .execute(&db)
        .await
        .unwrap();
    let tag = &Uuid::new_v4().simple().to_string()[..10];
    let handle = |name: &str| format!("{name}{tag}");
    // Two never read at the first school, two at the second.
    follow(&db, first, &handle("older"), "followed", 9).await;
    follow(&db, first, &handle("newer"), "followed", 1).await;
    follow(&db, second, &handle("solo"), "followed", 5).await;
    // Followed by both schools: read once, for the school that followed it first.
    follow(&db, second, &handle("shared"), "followed", 30).await;
    follow(&db, first, &handle("shared"), "followed", 2).await;
    // Not listed: only pending, only a hidden school's, or a club that asked to be left
    // out. One kept out of carousels by our own rule (Hillel) is still read.
    follow(&db, first, &handle("pending"), "pending", 0).await;
    follow(&db, hidden, &handle("hidden"), "followed", 0).await;
    follow(&db, first, &handle("asked"), "followed", 0).await;
    follow(&db, third, &handle("ruled"), "followed", 20).await;
    for (name, asked) in [("asked", true), ("ruled", false)] {
        sqlx::query(
            "INSERT INTO public.instagram_excluded_clubs (ig_handle, asked_by_club) VALUES ($1, $2)",
        )
        .bind(handle(name))
        .bind(asked)
        .execute(&db)
        .await
        .unwrap();
    }
    // Read before: one overdue a day, one overdue an hour, one not due yet; and a third
    // school whose clubs were all read before, two overdue.
    for (school_id, name, overdue_hours) in [
        (second, "hour", 1),
        (second, "day", 24),
        (second, "later", -5),
        (third, "stale", 48),
        (third, "lapsed", 2),
    ] {
        follow(&db, school_id, &handle(name), "followed", 40).await;
        sqlx::query(
            "INSERT INTO public.instagram_post_sweep (handle, read_at, due_at, outcome) \
             VALUES ($1, now() - interval '2 days', now() - make_interval(hours => $2), 'read')",
        )
        .bind(handle(name))
        .bind(overdue_hours)
        .execute(&db)
        .await
        .unwrap();
    }

    let mine: Vec<_> = due_handles(&db)
        .await
        .unwrap()
        .into_iter()
        .filter(|due| due.handle.ends_with(tag))
        .collect();
    let order: Vec<(&str, &str)> = mine
        .iter()
        .map(|due| (due.handle.trim_end_matches(tag), due.school.as_str()))
        .collect();
    assert_eq!(order.len(), 9, "{order:?}");
    let turns = |slug: &str| -> Vec<&str> {
        order
            .iter()
            .filter(|(_, school)| *school == slug)
            .map(|(name, _)| *name)
            .collect()
    };
    // Within a school: never read first, newest follow first, then the most overdue.
    assert_eq!(turns(&first_slug), ["newer", "older"]);
    assert_eq!(turns(&second_slug), ["solo", "shared", "day", "hour"]);
    assert_eq!(turns(&third_slug), ["ruled", "stale", "lapsed"]);
    // The schools share the reads in proportion to what each has due: a school whose
    // clubs were all read before is not held behind another's never-read handles.
    let at = |name: &str| order.iter().position(|(n, _)| *n == name).unwrap();
    assert_eq!(order[0], ("solo", second_slug.as_str()));
    assert!(at("stale") < at("older"), "{order:?}");
    assert!(at("day") < at("older"), "{order:?}");

    // A read is stored and the handle is not due again until its next read.
    let newest: DateTime<Utc> = Utc::now() - TimeDelta::days(1);
    let solo = mine
        .iter()
        .find(|due| due.handle == handle("solo"))
        .unwrap();
    let read = Read::Profile {
        newest_post_at: Some(newest),
        queued: 0,
    };
    record(&db, solo, &read).await.unwrap();
    let (newest_post_at, outcome, due_in_hours): (Option<DateTime<Utc>>, String, f64) =
        sqlx::query_as(
            "SELECT newest_post_at, outcome, extract(epoch FROM due_at - now())::float8 / 3600 \
         FROM public.instagram_post_sweep WHERE handle = $1",
        )
        .bind(&solo.handle)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(outcome, "read");
    assert_eq!(
        newest_post_at.map(|at| at.timestamp()),
        Some(newest.timestamp())
    );
    let every = crate::controlbox::post_sweep().schedule[0].read_every_hours as f64;
    assert!(
        (every - 1.0..=every).contains(&due_in_hours),
        "{due_in_hours}"
    );
    // The read is counted in this hour's tally.
    let reads: i32 = sqlx::query_scalar(
        "SELECT reads FROM public.instagram_post_sweep_hours WHERE hour = date_trunc('hour', now())",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(reads >= 1);
    let listed: Vec<String> = due_handles(&db)
        .await
        .unwrap()
        .into_iter()
        .map(|due| due.handle)
        .collect();
    assert!(!listed.contains(&solo.handle));
}

#[tokio::test]
async fn an_account_several_schools_follow_is_read_for_one_that_lists_it_as_a_club() {
    let Some(db) = database() else { return };
    let (first, _) = school(&db).await;
    let (own, own_slug) = school(&db).await;
    let handle = format!("away{}", &Uuid::new_v4().simple().to_string()[..10]);
    follow(&db, first, &handle, "followed", 30).await;
    follow(&db, own, &handle, "followed", 2).await;
    // The first to follow it took it for one of its clubs, whose account is another one.
    let corrected = sqlx::query(
        "UPDATE public.clubs SET ig = $3 WHERE school_id = $1 AND public.club_handle_key(ig) = $2",
    )
    .bind(first)
    .bind(&handle)
    .bind(format!("other{handle}"))
    .execute(&db)
    .await
    .unwrap();
    assert_eq!(corrected.rows_affected(), 1);

    let day = due_handles(&db).await.unwrap();
    let day: Vec<_> = day.iter().filter(|due| due.handle == handle).collect();
    assert_eq!(day.len(), 1);
    assert_eq!(day[0].school, own_slug);
    let night = night_plan_in(&db, Utc::now(), true, false, None)
        .await
        .unwrap();
    let night: Vec<_> = night.iter().filter(|due| due.handle == handle).collect();
    assert_eq!(night.len(), 1);
    assert_eq!(night[0].school, own_slug);
}

#[tokio::test]
async fn a_school_that_follows_nobody_yet_has_its_listed_clubs_read() {
    let Some(db) = database() else { return };
    let (new, new_slug) = school(&db).await;
    let (running, running_slug) = school(&db).await;
    let tag = &Uuid::new_v4().simple().to_string()[..10];
    let handle = |name: &str| format!("{name}{tag}");
    follow(&db, running, &handle("followed"), "followed", 3).await;
    // Only a listed club that has an account and did not ask to be left out; of a school that
    // follows somebody already, only the campus's own.
    for (school_id, ig, status, kind) in [
        (new, format!("@Club{tag}"), "approved", "student_club"),
        (new, handle("union"), "approved", "student_gov"),
        (new, handle("office"), "approved", "campus"),
        (new, handle("waiting"), "pending", "student_club"),
        (new, handle("asked"), "approved", "student_club"),
        (new, " ".into(), "approved", "student_club"),
        (running, handle("unfollowed"), "approved", "student_club"),
        (running, handle("faculty"), "approved", "campus"),
    ] {
        sqlx::query(
            "INSERT INTO public.clubs (club_name, ig, school_id, status, organizer_kind) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(format!("Club {}", Uuid::new_v4().simple()))
        .bind(ig)
        .bind(school_id)
        .bind(status)
        .bind(kind)
        .execute(&db)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO public.instagram_excluded_clubs (ig_handle, asked_by_club) VALUES ($1, true)",
    )
    .bind(handle("asked"))
    .execute(&db)
    .await
    .unwrap();

    let expected = [
        (handle("club"), new_slug.clone()),
        (handle("faculty"), running_slug.clone()),
        (handle("followed"), running_slug.clone()),
        (handle("office"), new_slug.clone()),
        (handle("union"), new_slug.clone()),
    ];
    let mine = |rows: Vec<(String, String)>| {
        let mut mine: Vec<_> = rows
            .into_iter()
            .filter(|(handle, _)| handle.ends_with(tag))
            .collect();
        mine.sort();
        mine
    };
    let day = due_handles(&db).await.unwrap();
    assert_eq!(
        mine(
            day.into_iter()
                .map(|due| (due.handle, due.school))
                .collect()
        ),
        expected
    );
    let night = night_plan_in(&db, Utc::now(), true, false, None)
        .await
        .unwrap();
    assert_eq!(
        mine(
            night
                .into_iter()
                .map(|due| (due.handle, due.school))
                .collect()
        ),
        expected
    );

    // From its account's first follow on, only the accounts it follows are read, and the campus's
    // own, each once whether followed or not.
    follow(&db, new, &handle("first"), "followed", 0).await;
    follow(&db, running, &handle("faculty"), "followed", 3).await;
    let day = due_handles(&db).await.unwrap();
    assert_eq!(
        mine(
            day.into_iter()
                .map(|due| (due.handle, due.school))
                .collect()
        ),
        [
            (handle("faculty"), running_slug.clone()),
            (handle("first"), new_slug.clone()),
            (handle("followed"), running_slug),
            (handle("office"), new_slug)
        ]
    );
}

#[tokio::test]
async fn the_sweep_remembers_when_it_first_saw_each_post() {
    let Some(db) = database() else { return };
    let tag = &Uuid::new_v4().simple().to_string()[..10];
    let posted = Utc::now() - TimeDelta::hours(5);
    let post = |code: &str, posted_at| GridPost {
        url: format!("https://www.instagram.com/p/{code}{tag}/"),
        posted_at,
        caption: String::new(),
    };
    let (first, reel) = (post("A", Some(posted)), post("R", None));
    remember_sightings(&db, "club", &[&first, &reel])
        .await
        .unwrap();
    let seen = |code: String| {
        let db = db.clone();
        async move {
            sqlx::query_as::<_, (String, Option<DateTime<Utc>>, DateTime<Utc>)>(
                "SELECT handle, posted_at, seen_at FROM public.instagram_post_sweep_sightings \
                 WHERE shortcode = $1",
            )
            .bind(code)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    let (handle, posted_at, seen_at) = seen(format!("A{tag}")).await;
    assert_eq!(handle, "club");
    assert_eq!(posted_at.map(|at| at.timestamp()), Some(posted.timestamp()));
    assert_eq!(seen(format!("R{tag}")).await.1, None);
    // Seen again by a later read (or another handle): the first sighting stays.
    remember_sightings(&db, "other", &[&first]).await.unwrap();
    let again = seen(format!("A{tag}")).await;
    assert_eq!((again.0.as_str(), again.2), ("club", seen_at));
}

#[tokio::test]
async fn a_presorted_batch_ends_skipped_posts_as_not_event_and_readies_the_rest() {
    let Some(db) = database() else { return };
    let (school, slug) = school(&db).await;
    let mut batches = Batches::default();
    let urls = [instagram_post(), instagram_post()];
    for url in &urls {
        sqlx::query(
            "INSERT INTO public.ingestion_items (source_url, school_id, source, attempts, \
                 claimed_until) \
             VALUES ($1, $2, 'instagram', 1, now() + interval '15 minutes')",
        )
        .bind(url)
        .bind(school)
        .execute(&db)
        .await
        .unwrap();
        batches.add(
            instagram_item(url, &slug, None),
            json!({"url": url, "caption": "Thanks for coming!"}),
            Instant::now(),
        );
    }
    let batch = batches.take_all();
    settle(&db, &batch, &[Verdict::Skip, Verdict::Keep])
        .await
        .unwrap();
    for (url, expected, reason) in [
        (&urls[0], "not_event", Some("Skipped by the caption check")),
        (&urls[1], "ready", None),
    ] {
        let (status, note, caption, attempts, claimed): (
            String,
            Option<String>,
            Option<String>,
            i16,
            bool,
        ) = sqlx::query_as(
            "SELECT status, result_note, post->>'caption', attempts, \
             claimed_until IS NOT NULL FROM public.ingestion_items WHERE source_url = $1",
        )
        .bind(url)
        .fetch_one(&db)
        .await
        .unwrap();
        // Either way the post is kept, as it is for a post whose agent found nothing.
        assert_eq!(
            (
                status.as_str(),
                note.as_deref(),
                caption.as_deref(),
                attempts,
                claimed
            ),
            (expected, reason, Some("Thanks for coming!"), 0, false)
        );
    }
}

/// A wat2do account for `school` with `followers` in its latest snapshot (and `earlier`
/// the day before).
async fn audience(db: &PgPool, school: i32, slug: &str, followers: i32, earlier: i32) {
    let user_id = (Uuid::new_v4().as_u128() % 1_000_000_000_000).to_string();
    sqlx::query(
        "INSERT INTO public.instagram_publishing_accounts (account_key, instagram_user_id, \
           instagram_username, encrypted_access_token, expires_at, last_validated_at, school_id) \
         VALUES ($1, $2, $1, 'x', now() + interval '30 days', now(), $3)",
    )
    .bind(slug)
    .bind(&user_id)
    .bind(school)
    .execute(db)
    .await
    .unwrap();
    for (days_ago, count) in [(0, followers), (1, earlier)] {
        sqlx::query(
            "INSERT INTO public.instagram_account_snapshots (account_key, captured_on, username, \
               followers_count, follows_count, media_count) \
             VALUES ($1, current_date - $2::int, $1, $3, 0, 0)",
        )
        .bind(slug)
        .bind(days_ago)
        .bind(count)
        .execute(db)
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn the_night_pass_reads_school_by_school_biggest_audience_first_then_by_tier() {
    let Some(db) = database() else { return };
    let (small, small_slug) = school(&db).await;
    let (big, big_slug) = school(&db).await;
    let (unknown, unknown_slug) = school(&db).await;
    // The latest snapshot counts: the small school had more followers the day before.
    audience(&db, small, &small_slug, 50, 999).await;
    audience(&db, big, &big_slug, 200, 10).await;
    let tag = &Uuid::new_v4().simple().to_string()[..10];
    let handle = |name: &str| format!("{name}{tag}");
    // (school, name, newest post days ago, read hours ago, due in hours, outcome)
    let rows = [
        (small, "recent", Some(2), Some(30), 10, "read"),
        (small, "dormant", Some(200), Some(30), 100, "read"),
        // Quiet for over 30 days and read last night: their turn is tomorrow, even past
        // the day's own due time. One that did not render is retried.
        (small, "turn", Some(200), Some(20), 100, "read"),
        (small, "overdue", Some(40), Some(20), -1, "read"),
        (small, "retry", Some(200), Some(20), -1, "not_rendered"),
        (small, "tonight", Some(1), Some(0), 12, "read"),
        (small, "failed", Some(1), Some(72), 2, "not_rendered"),
        (small, "gone", None, Some(48), 100, "no_profile"),
        (big, "month", Some(20), Some(72), 5, "read"),
        (big, "week", Some(1), Some(120), 5, "read"),
        (big, "older", Some(3), Some(24), 5, "read"),
    ];
    for (school_id, name, newest, read, due, outcome) in rows {
        follow(&db, school_id, &handle(name), "followed", 40).await;
        sqlx::query(
            "INSERT INTO public.instagram_post_sweep (handle, read_at, newest_post_at, due_at, outcome) \
             VALUES ($1, now() - make_interval(hours => $2) - interval '1 minute', \
               now() - make_interval(days => $3), now() + make_interval(hours => $4), $5)",
        )
        .bind(handle(name))
        .bind(read)
        .bind(newest)
        .bind(due)
        .bind(outcome)
        .execute(&db)
        .await
        .unwrap();
    }
    // Never read: unknown tier. The shared handle goes with the bigger school but is
    // queued for the one that followed it first.
    follow(&db, small, &handle("new"), "followed", 3).await;
    follow(&db, small, &handle("shared"), "followed", 30).await;
    follow(&db, big, &handle("shared"), "followed", 2).await;
    follow(&db, unknown, &handle("lone"), "followed", 3).await;

    let since = Utc::now() - TimeDelta::minutes(30);
    let mine: Vec<_> = night_plan_in(&db, since, true, false, None)
        .await
        .unwrap()
        .into_iter()
        .filter(|due| due.handle.ends_with(tag))
        .collect();
    let order: Vec<&str> = mine
        .iter()
        .map(|due| due.handle.trim_end_matches(tag))
        .collect();
    // Read tonight, or waiting to retry a page that did not render: not due. With the
    // one 7-day schedule tier, never-read clubs (tier 2) come before older posters (3).
    assert_eq!(
        order,
        [
            "week", "older", "shared", "month", "recent", "new", "gone", "dormant", "retry", "lone"
        ]
    );
    let shared = mine
        .iter()
        .find(|due| due.handle == handle("shared"))
        .unwrap();
    assert_eq!(shared.school, small_slug);
    assert_eq!(shared.audience_school, big_slug);
    assert_eq!(shared.audience, Some(200));
    let lone = mine
        .iter()
        .find(|due| due.handle == handle("lone"))
        .unwrap();
    assert_eq!(
        (lone.audience_school.as_str(), lone.audience),
        (unknown_slug.as_str(), None)
    );
    let tiers: Vec<i32> = mine.iter().map(|due| due.tier).collect();
    assert_eq!(tiers, [1, 1, 2, 3, 1, 2, 3, 3, 3, 2]);

    // In the evening the recent posters go first once more, whatever the night's order,
    // unless they were read since it began.
    let evening = |hours_ago| {
        let db = db.clone();
        async move {
            night_plan_in(
                &db,
                since,
                false,
                true,
                Some(Utc::now() - TimeDelta::hours(hours_ago)),
            )
            .await
            .unwrap()
            .into_iter()
            .filter(|due| due.handle.ends_with(tag))
            .map(|due| due.handle.trim_end_matches(tag).to_string())
            .collect::<Vec<_>>()
        }
    };
    assert_eq!(evening(1).await[..3], ["week", "recent", "older"]);
    let later = evening(28).await;
    assert_eq!(later[..2], ["week", "recent"]);
    assert_eq!(later.last().unwrap(), "older");
}

#[tokio::test]
async fn the_labeler_labels_listed_events_to_come_until_the_agent_writes_them_again() {
    let Some(db) = database() else { return };
    let (school, _) = school(&db).await;
    // Listed by ingestion and to come; submitted; already over; ingestion's but cancelled.
    let mut events = Vec::new();
    for (source, starts_in, cancelled) in [
        ("instagram_scraper", "2 days", false),
        ("instagram_scraper", "1 day", false),
        ("submission", "1 day", false),
        ("directory", "-3 days", false),
        ("instagram_scraper", "1 day", true),
    ] {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO public.events (title, location, club, school_id, source_url, price, \
                 ingestion_source, cancelled, category, competition, food) \
             VALUES ('Games Night', 'SLC', 'Games Club', $1, $2, 0, $3, $4, 'Business', true, \
                 '[\"Pizza\"]') RETURNING id",
        )
        .bind(school)
        .bind(instagram_post())
        .bind(source)
        .bind(cancelled)
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
             VALUES ($1, now() + $2::interval, now() + $2::interval + interval '2 hours')",
        )
        .bind(id)
        .bind(starts_in)
        .execute(&db)
        .await
        .unwrap();
        events.push(id);
    }
    let due = |except: Vec<i32>| {
        let db = db.clone();
        let events = events.clone();
        async move {
            read_events(&db, Pick::Due { except: &except }, 10_000)
                .await
                .unwrap()
                .into_iter()
                .filter(|event| events.contains(&event.id))
                .collect::<Vec<_>>()
        }
    };
    let waiting = due(vec![]).await;
    // Soonest first, and only ingestion's listings to come.
    assert_eq!(
        waiting.iter().map(|event| event.id).collect::<Vec<_>>(),
        [events[1], events[0]]
    );
    assert!(
        due(vec![events[1]])
            .await
            .iter()
            .all(|event| event.id != events[1])
    );

    let labels = Labels {
        category: Some("Games & Recreation".into()),
        competition: Some(false),
        employers_on_campus: Some(false),
        free_food_on_campus: Some(true),
        sports_game: None,
        campus_season_ids: Some(vec![]),
        promotable: Some(true),
        food: json!(["Pizza"]),
        map_location: Some("Student Life Centre, University of Waterloo".into()),
    };
    // The agent changed the text after it was read, so the labels wait for the next pass.
    sqlx::query("UPDATE public.events SET title = 'Board Games Night' WHERE id = $1")
        .bind(events[0])
        .execute(&db)
        .await
        .unwrap();
    assert!(!save(&db, &waiting[1], &labels).await.unwrap());
    assert!(save(&db, &waiting[0], &labels).await.unwrap());
    let (category, competition, map_location, labelled): (String, bool, String, bool) =
        sqlx::query_as(
            "SELECT category, competition, map_location, labelled_at IS NOT NULL \
             FROM public.events WHERE id = $1",
        )
        .bind(events[1])
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(
        (
            category.as_str(),
            competition,
            map_location.as_str(),
            labelled
        ),
        (
            "Games & Recreation",
            false,
            "Student Life Centre, University of Waterloo",
            true
        )
    );
    assert_eq!(
        due(vec![])
            .await
            .iter()
            .map(|event| event.id)
            .collect::<Vec<_>>(),
        [events[0]]
    );

    // An owner's write keeps the labels; the agent writing the event again clears them.
    let labelled_at = |id: i32| {
        let db = db.clone();
        async move {
            sqlx::query_scalar::<_, bool>(
                "SELECT labelled_at IS NOT NULL FROM public.events WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    sqlx::query("UPDATE public.events SET map_location = 'Student Life Centre' WHERE id = $1")
        .bind(events[1])
        .execute(&db)
        .await
        .unwrap();
    assert!(labelled_at(events[1]).await);
    let mut transaction = db.begin().await.unwrap();
    // The test schema comes from a baseline without privileges, so the agent gets
    // its production grants here; the rollback below takes them away.
    for statement in [
        "GRANT SELECT, INSERT, UPDATE, DELETE ON public.events, public.event_dates \
         TO wat2do_ingest_agent",
        "SET LOCAL ROLE wat2do_ingest_agent",
    ] {
        sqlx::query(statement)
            .execute(&mut *transaction)
            .await
            .unwrap();
    }
    sqlx::query("UPDATE public.events SET category = 'Business' WHERE id = $1")
        .bind(events[1])
        .execute(&mut *transaction)
        .await
        .unwrap();
    sqlx::query("RESET ROLE")
        .execute(&mut *transaction)
        .await
        .unwrap();
    let unlabelled: bool =
        sqlx::query_scalar("SELECT labelled_at IS NULL FROM public.events WHERE id = $1")
            .bind(events[1])
            .fetch_one(&mut *transaction)
            .await
            .unwrap();
    transaction.rollback().await.unwrap();
    assert!(unlabelled);
}

/// A follow row for `handle` at `school`, in `status`, and the club it ends up with.
async fn follow_row(
    db: &PgPool,
    school: i32,
    handle: &str,
    name: Option<&str>,
    status: &str,
) -> Option<i32> {
    sqlx::query_scalar(
        "INSERT INTO public.instagram_follow_candidates (school_id, handle, name, source, status) \
         VALUES ($1, $2, $3, 'import', $4) RETURNING club_id",
    )
    .bind(school)
    .bind(handle)
    .bind(name)
    .bind(status)
    .fetch_one(db)
    .await
    .unwrap()
}

/// Sets the school's follow row for `handle` to `status`; the club it ends up with.
async fn set_follow_status(db: &PgPool, school: i32, handle: &str, status: &str) -> Option<i32> {
    sqlx::query_scalar(
        "UPDATE public.instagram_follow_candidates SET status = $3 \
         WHERE school_id = $1 AND handle = $2 RETURNING club_id",
    )
    .bind(school)
    .bind(handle)
    .bind(status)
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn only_an_approved_account_gets_its_club_when_followed() {
    let Some(db) = database() else { return };
    let (school, _) = school(&db).await;
    // Approved, not followed yet: no club made here (approving makes it).
    assert_eq!(
        follow_row(&db, school, "waiting.club", None, "approved").await,
        None
    );
    // Following an approved row (the emulator's follow step) with no club makes a new
    // approved club, "@handle" until its profile is read.
    let made = set_follow_status(&db, school, "waiting.club", "followed")
        .await
        .unwrap();
    let (name, ig, status): (String, String, String) =
        sqlx::query_as("SELECT club_name, ig, status FROM public.clubs WHERE id = $1")
            .bind(made)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(
        (name.as_str(), ig.as_str(), status.as_str()),
        ("@waiting.club", "waiting.club", "approved")
    );
    // The school's club with the handle, however it is written, is the one linked.
    let existing: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, ig, school_id) VALUES ('Old Club', '@Old.Club', $1) RETURNING id",
    )
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    follow_row(&db, school, "old.club", Some("Old"), "approved").await;
    assert_eq!(
        set_follow_status(&db, school, "old.club", "followed").await,
        Some(existing)
    );
    // A row found already followed (a reconcile or import) waits for the scorer with no
    // club, inserted that way or set to followed from another status.
    assert_eq!(
        follow_row(&db, school, "found.followed", None, "followed").await,
        None
    );
    follow_row(&db, school, "was.rejected", None, "rejected").await;
    assert_eq!(
        set_follow_status(&db, school, "was.rejected", "followed").await,
        None
    );
    let clubs: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.clubs WHERE school_id = $1 AND ig IN ('found.followed', 'was.rejected')",
    )
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(clubs, 0);
}

#[tokio::test]
async fn events_left_without_a_club_get_their_hosts_registered_club() {
    let Some(db) = database() else { return };
    let (school, _) = school(&db).await;
    let source = instagram_post();
    let event = listed(&db, school, &source, "https://example.com/poster.jpg").await;
    let club: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, ig, school_id) VALUES ('Games Club', '@GamesClub', $1) RETURNING id",
    )
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    link_registered_hosts(&db, &source).await.unwrap();
    let linked: Option<i32> = sqlx::query_scalar("SELECT club_id FROM public.events WHERE id = $1")
        .bind(event)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(linked, Some(club));
}

#[tokio::test]
async fn nothing_is_listed_from_an_account_an_admin_removed_from_the_school() {
    let Some(db) = database() else { return };
    let (elsewhere, _) = school(&db).await;
    let (school, slug) = school(&db).await;
    sqlx::query(
        "INSERT INTO public.instagram_follow_candidates (school_id, handle, source, status, removed_at) \
         VALUES ($1, 'asme.mistake', 'crawl', 'rejected', now())",
    )
    .bind(school)
    .execute(&db)
    .await
    .unwrap();
    assert!(
        removed_from_school(&db, "@ASME.Mistake", school)
            .await
            .unwrap()
    );
    // Only at the school that removed it, and only the account removed.
    assert!(
        !removed_from_school(&db, "asme.mistake", elsewhere)
            .await
            .unwrap()
    );
    assert!(
        !removed_from_school(&db, "another.club", school)
            .await
            .unwrap()
    );

    // A queued post it owns (a collaborator's included) ends as no event, with no agent run.
    let source = instagram_post();
    let post = json!({
        "url": source,
        "ownerUsername": "asme.mistake",
        "coauthors": [{"username": "uw.club"}],
        "caption": "Join us for our general meeting!",
    });
    assert!(
        !ingest(&db, &instagram_item(&source, &slug, Some(post)), None)
            .await
            .unwrap()
            .changed
    );
    let listed: i64 = sqlx::query_scalar("SELECT count(*) FROM public.events WHERE school_id = $1")
        .bind(school)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(listed, 0);
}

/// A campus office of `school`, told to the accounts trying campus events out only.
async fn office(db: &PgPool, school: i32, name: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, organizer_kind, status) \
         VALUES ($1, $2, 'campus', 'preview') RETURNING id",
    )
    .bind(name)
    .bind(school)
    .fetch_one(db)
    .await
    .unwrap()
}

fn campus_event(url: &str, title: &str, office: i32, starts: DateTime<Utc>) -> CampusEvent {
    CampusEvent {
        url: url.to_owned(),
        title: title.to_owned(),
        host: Some(Host {
            name: "Student Life Office".to_owned(),
            organization_id: Some(office),
        }),
        location: "Great Hall".to_owned(),
        description: "Games and food.".to_owned(),
        dates: vec![(starts, None), (starts + TimeDelta::days(1), None)],
        price: Some(0.0),
        registration: false,
    }
}

async fn date_rows(db: &PgPool, url: &str) -> Vec<(Uuid, DateTime<Utc>)> {
    sqlx::query_as(
        "SELECT d.id, d.dtstart_utc FROM public.event_dates d \
         JOIN public.all_events e ON e.id = d.event_id WHERE e.source_url = $1 \
         ORDER BY d.dtstart_utc",
    )
    .bind(url)
    .fetch_all(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_campus_event_is_a_preview_until_its_school_opens() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let school = schools::by_slug(&db, &slug).await.unwrap().unwrap();
    let office = office(&db, school_id, "Student Life Office").await;
    let hosts = organizations(&db, school_id).await.unwrap();
    assert_eq!(
        hosts.iter().map(|host| host.id).collect::<Vec<_>>(),
        [office]
    );

    let source = Source::default();
    let starts = Utc.with_ymd_and_hms(2099, 1, 9, 0, 30, 0).unwrap();
    let url = format!("https://campus.example.edu/{slug}/fair");
    let mut fair = campus_event(&url, "Winter Fair", office, starts);
    let listed = |event: CampusEvent| {
        let (db, school, source) = (db.clone(), school.clone(), source.clone());
        async move { list(&db, &school, &source, &event, &[]).await.unwrap() }
    };
    assert_eq!(listed(fair.clone()).await, Outcome::Listed);
    assert_eq!(listed(fair.clone()).await, Outcome::Unchanged);
    let seen = |table: &'static str| {
        let (db, url) = (db.clone(), url.clone());
        async move {
            sqlx::query_scalar::<_, i64>(&format!(
                "SELECT count(*) FROM public.{table} WHERE source_url = $1"
            ))
            .bind(url)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    assert_eq!((seen("all_events").await, seen("events").await), (1, 0));
    // It is labelled while it is a preview, so it is ready when the school opens.
    let id: i32 = sqlx::query_scalar("SELECT id FROM public.all_events WHERE source_url = $1")
        .bind(&url)
        .fetch_one(&db)
        .await
        .unwrap();
    let unlabelled = read_events(&db, Pick::Ids(&[id]), 1).await.unwrap();
    assert!(
        save(&db, &unlabelled[0], &unlabelled[0].labels())
            .await
            .unwrap()
    );

    // A moved date keeps its row, so people going to it stay; one taken off is gone.
    let before = date_rows(&db, &url).await;
    fair.dates = vec![(starts + TimeDelta::hours(1), None)];
    assert_eq!(listed(fair.clone()).await, Outcome::Updated);
    assert_eq!(
        date_rows(&db, &url).await,
        [(before[0].0, starts + TimeDelta::hours(1))]
    );

    // The same fair on another calendar is listed once.
    let mut elsewhere = fair.clone();
    elsewhere.url = format!("https://campus.example.edu/{slug}/arts/fair");
    assert_eq!(listed(elsewhere).await, Outcome::AlreadyListed);

    // A club lists it: the preview goes.
    let club_event: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id) \
         VALUES ('Winter Fair with Games Club', 'Great Hall', 'Games Club', $1) RETURNING id",
    )
    .bind(school_id)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, $2)")
        .bind(club_event)
        .bind(starts + TimeDelta::hours(1))
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(drop_doubles(&db, school_id).await.unwrap(), 1);
    assert_eq!(seen("all_events").await, 0);

    // Once the school is open, a campus event is listed for everyone.
    sqlx::query("UPDATE public.schools SET campus_events_open = true WHERE id = $1")
        .bind(school_id)
        .execute(&db)
        .await
        .unwrap();
    let carnival = campus_event(&url, "Snow Carnival", office, starts + TimeDelta::days(9));
    assert_eq!(listed(carnival).await, Outcome::Listed);
    assert_eq!((seen("all_events").await, seen("events").await), (1, 1));
}

/// The school's campus events: each one's title and page, and its dates with the page of each.
async fn shows(db: &PgPool, school: i32) -> Vec<(String, String, Vec<DateTime<Utc>>, Vec<String>)> {
    sqlx::query_as(
        "SELECT e.title::text, e.source_url::text, array_agg(d.dtstart_utc ORDER BY d.dtstart_utc), \
             array_agg(d.source_url ORDER BY d.dtstart_utc) \
         FROM public.all_events e JOIN public.event_dates d ON d.event_id = e.id \
         WHERE e.school_id = $1 AND e.ingestion_source = 'campus_calendar' \
         GROUP BY e.id ORDER BY e.id",
    )
    .bind(school)
    .fetch_all(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn the_nights_of_a_show_are_dates_of_one_event_and_none_is_lost() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let school = schools::by_slug(&db, &slug).await.unwrap().unwrap();
    let office = office(&db, school_id, "Student Life Office").await;
    let source = Source::default();
    let first = Utc.with_ymd_and_hms(2099, 1, 12, 22, 0, 0).unwrap();
    let second = first + TimeDelta::days(1);
    let page = |name: &str| format!("https://campus.example.edu/{slug}/{name}");
    let night = |name: &str, starts: DateTime<Utc>| CampusEvent {
        dates: vec![(starts, None)],
        ..campus_event(&page(name), "Film Night", office, starts)
    };
    let listed = |event: CampusEvent| {
        let (db, school, source) = (db.clone(), school.clone(), source.clone());
        async move { list(&db, &school, &source, &event, &[]).await.unwrap() }
    };
    let show = |title: &str, dates: &[(DateTime<Utc>, &str)]| {
        (
            title.to_owned(),
            page(dates[0].1),
            dates.iter().map(|(starts, _)| *starts).collect::<Vec<_>>(),
            dates.iter().map(|(_, name)| page(name)).collect::<Vec<_>>(),
        )
    };

    // Two pages, one title, one place: one event with two dates.
    assert_eq!(listed(night("film", first)).await, Outcome::Listed);
    assert_eq!(listed(night("film-1", second)).await, Outcome::DatesAdded);
    assert_eq!(listed(night("film-1", second)).await, Outcome::Unchanged);
    assert_eq!(
        shows(&db, school_id).await,
        [show("Film Night", &[(first, "film"), (second, "film-1")])]
    );

    // In another hall it is an event of its own.
    let elsewhere = CampusEvent {
        location: "Church".to_owned(),
        ..night("film-2", first + TimeDelta::days(2))
    };
    assert_eq!(listed(elsewhere).await, Outcome::Listed);
    assert_eq!(shows(&db, school_id).await.len(), 2);

    // The first night starts later: the second one stays as it is.
    let later = first + TimeDelta::hours(1);
    assert_eq!(listed(night("film", later)).await, Outcome::Updated);
    assert_eq!(
        shows(&db, school_id).await[0],
        show("Film Night", &[(later, "film"), (second, "film-1")])
    );

    // The first night moves to another place, with the people going to it.
    let user = Uuid::new_v4();
    sqlx::query("INSERT INTO public.users (id, email, auth_id) VALUES ($1, $1::text || '@example.edu', $1::text)")
        .bind(user)
        .execute(&db)
        .await
        .unwrap();
    let row = date_rows(&db, &page("film")).await[0].0;
    sqlx::query(
        "INSERT INTO public.user_going_events (user_id, event_id, event_date_id) \
         SELECT $1, event_id, id FROM public.event_dates WHERE id = $2",
    )
    .bind(user)
    .bind(row)
    .execute(&db)
    .await
    .unwrap();
    let moved = CampusEvent {
        location: "Library".to_owned(),
        ..night("film", later)
    };
    assert_eq!(listed(moved).await, Outcome::Updated);
    let now = shows(&db, school_id).await;
    assert_eq!(now[0], show("Film Night", &[(second, "film-1")]));
    assert_eq!(now[2], show("Film Night", &[(later, "film")]));
    let going: (Uuid, String) = sqlx::query_as(
        "SELECT g.event_date_id, e.location::text FROM public.user_going_events g \
         JOIN public.all_events e ON e.id = g.event_id WHERE g.user_id = $1",
    )
    .bind(user)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(going, (row, "Library".to_owned()));

    // One page with two dates, the first of them on wat2do already: the second is listed.
    let gala = campus_event(&page("gala"), "Winter Gala", office, first);
    assert_eq!(listed(gala.clone()).await, Outcome::Listed);
    let longer = CampusEvent {
        url: page("arts-gala"),
        dates: vec![(first, None), (first + TimeDelta::days(5), None)],
        ..gala
    };
    assert_eq!(listed(longer).await, Outcome::DatesAdded);
    let gala = |dates: Vec<(DateTime<Utc>, &str)>| show("Winter Gala", &dates);
    let fifth = first + TimeDelta::days(5);
    let all = [(first, "gala"), (second, "gala"), (fifth, "arts-gala")];
    assert_eq!(shows(&db, school_id).await[3], gala(all.to_vec()));

    // A club lists the second date: only that one is taken back.
    let club_event: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id) \
         VALUES ('Winter Gala', 'Great Hall', 'Dance Club', $1) RETURNING id",
    )
    .bind(school_id)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, $2)")
        .bind(club_event)
        .bind(second)
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(drop_doubles(&db, school_id).await.unwrap(), 1);
    assert_eq!(shows(&db, school_id).await[3], gala(vec![all[0], all[2]]));
}

#[tokio::test]
async fn a_unions_event_is_everyones_to_see_at_a_closed_school() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let school = schools::by_slug(&db, &slug).await.unwrap().unwrap();
    let office = office(&db, school_id, "Student Life Office").await;
    let union: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, organizer_kind, status) \
         VALUES ('Students'' Union', $1, 'student_gov', 'approved') RETURNING id",
    )
    .bind(school_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let source = Source {
        default_club: "Student Life Office".into(),
        default_club_id: Some(office),
        ..Source::default()
    };
    let starts = Utc.with_ymd_and_hms(2099, 1, 9, 0, 30, 0).unwrap();
    let page = |name: &str| format!("https://campus.example.edu/{slug}/{name}");
    let listed = |event: CampusEvent| {
        let (db, school, source) = (db.clone(), school.clone(), source.clone());
        async move { list(&db, &school, &source, &event, &[]).await.unwrap() }
    };
    let public = || {
        let db = db.clone();
        async move {
            sqlx::query_as::<_, (String, bool)>(
                "SELECT e.title::text, EXISTS (SELECT 1 FROM public.events p WHERE p.id = e.id) \
                 FROM public.all_events e WHERE e.school_id = $1 ORDER BY e.title, e.id",
            )
            .bind(school_id)
            .fetch_all(&db)
            .await
            .unwrap()
        }
    };

    let carnival = campus_event(&page("carnival"), "Winter Carnival", union, starts);
    let fair = campus_event(&page("fair"), "Career Fair", office, starts);
    assert_eq!(listed(carnival).await, Outcome::Listed);
    assert_eq!(listed(fair).await, Outcome::Listed);
    let expected = [
        ("Career Fair".to_owned(), false),
        ("Winter Carnival".to_owned(), true),
    ];
    assert_eq!(public().await, expected);
    // The site reads the school's feed again for the union's only.
    assert!(!seen(&db, school_id, &[page("fair")]).await.unwrap());
    let both = [page("fair"), page("carnival")];
    assert!(seen(&db, school_id, &both).await.unwrap());

    // An office lists the carnival from another calendar: it is on wat2do already.
    let again = campus_event(&page("life/carnival"), "Winter Carnival", office, starts);
    assert_eq!(listed(again).await, Outcome::AlreadyListed);
    // Taking doubles back never touches what everyone sees.
    assert_eq!(drop_doubles(&db, school_id).await.unwrap(), 0);
    assert_eq!(public().await, expected);

    // The union lists what an office's calendar had first: the preview goes, the union's stays.
    let gala = |name: &str, host: i32| campus_event(&page(name), "Snow Gala", host, starts);
    assert_eq!(listed(gala("life/gala", office)).await, Outcome::Listed);
    let posted: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, club_id, school_id) \
         VALUES ('Snow Gala', 'Great Hall', 'Students'' Union', $1, $2) RETURNING id",
    )
    .bind(union)
    .bind(school_id)
    .fetch_one(&db)
    .await
    .unwrap();
    for day in 0..2 {
        sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, $2)")
            .bind(posted)
            .bind(starts + TimeDelta::days(day))
            .execute(&db)
            .await
            .unwrap();
    }
    assert_eq!(drop_doubles(&db, school_id).await.unwrap(), 2);
    let gala = ("Snow Gala".to_owned(), true);
    assert_eq!(
        public().await,
        [&expected[..1], &[gala], &expected[1..]].concat()
    );
}

#[tokio::test]
async fn a_source_says_what_it_is_read_for() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let office = office(&db, school_id, "Gryphon Athletics").await;
    sqlx::query(
        "INSERT INTO public.directory_sources (school_id, name, url, default_club) \
         VALUES ($1, 'Union events', $2 || '/union', 'Student Union')",
    )
    .bind(school_id)
    .bind(format!("https://campus.example.edu/{slug}"))
    .execute(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.directory_sources \
             (school_id, name, url, default_club, reads, default_club_id, home_places) \
         VALUES ($1, 'Games', $2 || '/games', 'Gryphon Athletics', 'varsity', $3, ARRAY['Guelph'])",
    )
    .bind(school_id)
    .bind(format!("https://campus.example.edu/{slug}"))
    .bind(office)
    .execute(&db)
    .await
    .unwrap();
    let sources: Vec<Source> = list_sources(&db)
        .await
        .unwrap()
        .into_iter()
        .filter(|source| source.school == slug)
        .collect();
    assert_eq!(sources[0].reads, Reads::Clubs);
    assert_eq!(sources[1].reads, Reads::Varsity);
    assert_eq!(sources[1].home_places, ["Guelph"]);
    assert_eq!(
        sources[1].default_host().unwrap().organization_id,
        Some(office)
    );
}

#[tokio::test]
async fn the_source_read_longest_ago_comes_first() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let mut ids: Vec<i64> = Vec::new();
    for name in ["one", "two", "three"] {
        let id = sqlx::query_scalar(
            "INSERT INTO public.directory_sources (school_id, name, url, default_club) \
             VALUES ($1, $2, $3, 'Student Union') RETURNING id",
        )
        .bind(school_id)
        .bind(name)
        .bind(format!("https://campus.example.edu/{slug}/{name}"))
        .fetch_one(&db)
        .await
        .unwrap();
        ids.push(id);
    }
    let order = || async {
        list_sources(&db)
            .await
            .unwrap()
            .into_iter()
            .filter(|source| source.school == slug)
            .map(|source| source.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(order().await, ids);

    // The usage limit ended a run after its first two sources: the third is next.
    mark_read(&db, ids[0]).await.unwrap();
    mark_read(&db, ids[1]).await.unwrap();
    assert_eq!(order().await, [ids[2], ids[0], ids[1]]);
}

#[tokio::test]
async fn a_source_fills_only_its_institutions_events_that_have_no_picture() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let school = schools::by_slug(&db, &slug).await.unwrap().unwrap();
    let office = office(&db, school_id, "Student Life Office").await;
    let host = |name: &'static str, kind: &'static str| {
        let db = db.clone();
        async move {
            sqlx::query_scalar::<_, i32>(
                "INSERT INTO public.clubs (club_name, school_id, organizer_kind, status) \
                 VALUES ($1, $2, $3, 'approved') RETURNING id",
            )
            .bind(name)
            .bind(school_id)
            .bind(kind)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };
    let union = host("Student Union", "student_gov").await;
    let club = host("Chess Club", "student_club").await;
    let source: i64 = sqlx::query_scalar(
        "INSERT INTO public.directory_sources (school_id, name, url, default_club) \
         VALUES ($1, 'Calendar', $2, 'Student Union') RETURNING id",
    )
    .bind(school_id)
    .bind(format!("https://campus.example.edu/{slug}"))
    .fetch_one(&db)
    .await
    .unwrap();
    let page = |name: &str| format!("https://campus.example.edu/{slug}/{name}");
    let remember = |url: String| {
        let db = db.clone();
        async move {
            sqlx::query(
                "INSERT INTO public.ingestion_items \
                     (source_url, school_id, source, directory_source_id, status) \
                 VALUES ($1, $2, 'directory', $3, 'done')",
            )
            .bind(url)
            .bind(school_id)
            .bind(source)
            .execute(&db)
            .await
            .unwrap();
        }
    };

    // The campus's own, written by the calendar reader.
    let starts = Utc.with_ymd_and_hms(2099, 2, 1, 17, 0, 0).unwrap();
    let own = [
        ("fair", "Winter Fair"),
        ("chess", "Chess Night"),
        ("poetry", "Poetry Reading"),
    ];
    for (index, (name, title)) in own.into_iter().enumerate() {
        let starts = starts + TimeDelta::days(index as i64 * 7);
        let event = CampusEvent {
            dates: vec![(starts, None)],
            ..campus_event(&page(name), title, office, starts)
        };
        let outcome = list(&db, &school, &Source::default(), &event, &[]).await;
        assert_eq!(outcome.unwrap(), Outcome::Listed);
        remember(page(name)).await;
    }
    for (statement, name) in [
        (
            "source_image_url = 'https://media.example.edu/own.jpg'",
            "chess",
        ),
        ("sports_game = true", "poetry"),
    ] {
        sqlx::query(&format!(
            "UPDATE public.all_events SET {statement} WHERE source_url = $1"
        ))
        .bind(page(name))
        .execute(&db)
        .await
        .unwrap();
    }
    // The queue's: the date carries no page, the event does.
    for (name, host, cohosts) in [
        ("gala", union, vec![]),
        ("open", club, vec![]),
        ("mixer", union, vec![club]),
    ] {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO public.events \
                 (title, location, club, school_id, club_id, cohost_club_ids, source_url) \
             VALUES ($1, 'Great Hall', 'Host', $2, $3, $4, $5) RETURNING id",
        )
        .bind(name)
        .bind(school_id)
        .bind(host)
        .bind(cohosts)
        .bind(page(name))
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, $2)")
            .bind(id)
            .bind(starts)
            .execute(&db)
            .await
            .unwrap();
        remember(page(name)).await;
    }

    let after = Utc::now() + TimeDelta::minutes(1);
    let waiting = unpictured(&db, school_id, source, after).await.unwrap();
    let mut pages: Vec<&str> = waiting.iter().map(|event| event.url.as_str()).collect();
    pages.sort_unstable();
    assert_eq!(pages, [page("fair"), page("gala")]);
    // What this run listed waits for the next one.
    let before = after - TimeDelta::hours(1);
    assert!(
        unpictured(&db, school_id, source, before)
            .await
            .unwrap()
            .is_empty()
    );

    // A picture is written once and never replaced.
    let new = "https://media.example.edu/new.jpg";
    assert!(give_picture(&db, waiting[0].id, new).await.unwrap());
    assert!(
        !give_picture(&db, waiting[0].id, "https://media.example.edu/other.jpg")
            .await
            .unwrap()
    );
    let stored: String =
        sqlx::query_scalar("SELECT source_image_url FROM public.all_events WHERE id = $1")
            .bind(waiting[0].id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(stored, new);
}

#[tokio::test]
async fn games_without_a_picture_get_their_own_teams_photos() {
    let Some(db) = database() else { return };
    let (school_id, slug) = school(&db).await;
    let school = schools::by_slug(&db, &slug).await.unwrap().unwrap();
    let office = office(&db, school_id, "Gryphon Athletics").await;
    let starts = Utc.with_ymd_and_hms(2099, 2, 1, 17, 0, 0).unwrap();
    let games: Vec<CampusEvent> = [
        "Women's Hockey vs York Lions",
        "Men's Hockey vs York Lions",
        "Women's Hockey vs Brock Badgers",
        "Women's Hockey vs Western Mustangs",
        "Women's Hockey vs Queen's Gaels",
    ]
    .into_iter()
    .enumerate()
    .map(|(index, title)| {
        let starts = starts + TimeDelta::days(index as i64 * 7);
        CampusEvent {
            dates: vec![(starts, None)],
            ..campus_event(
                &format!("https://gryphons.example.ca/{slug}/{index}"),
                title,
                office,
                starts,
            )
        }
    })
    .collect();
    for game in &games {
        let outcome = list(&db, &school, &Source::default(), game, &[]).await;
        assert_eq!(outcome.unwrap(), Outcome::Listed);
    }
    let own = "https://media.example.edu/own.jpg";
    sqlx::query("UPDATE public.all_events SET source_image_url = $2 WHERE source_url = $1")
        .bind(&games[2].url)
        .bind(own)
        .execute(&db)
        .await
        .unwrap();

    let photo = |name: &str| format!("https://media.example.edu/{name}.jpg");
    let team = |school: &str, players: Players, photos: &[&str]| TeamPhotos {
        school: school.to_owned(),
        sport: "Hockey".to_owned(),
        players,
        photos: photos.iter().map(|name| photo(name)).collect(),
    };
    let teams = [
        team("another-school", Players::Men, &["theirs"]),
        team(&slug, Players::Women, &["first", "second"]),
    ];
    let shown = || async {
        let mut pictures = Vec::new();
        for game in &games {
            let picture: Option<String> = sqlx::query_scalar(
                "SELECT source_image_url::text FROM public.all_events WHERE source_url = $1",
            )
            .bind(&game.url)
            .fetch_one(&db)
            .await
            .unwrap();
            pictures.push(picture);
        }
        pictures
    };
    assert_eq!(give(&db, &school, &games, &teams).await.unwrap(), 3);
    let expected = [
        Some(photo("first")),
        None,
        Some(own.to_owned()),
        Some(photo("second")),
        Some(photo("first")),
    ];
    assert_eq!(shown().await, expected);
    // The next read of the schedule changes nothing.
    assert_eq!(give(&db, &school, &games, &teams).await.unwrap(), 0);
    assert_eq!(shown().await, expected);
}

#[tokio::test]
async fn career_labels_are_read_once_a_text_and_loaded_without_harm() {
    let Some(db) = database() else { return };
    let _labels = test_database::career_labels(&db).await;
    let (school, _) = school(&db).await;
    let club: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, status) \
         VALUES ('Consulting \"Club\"', $1, 'approved') RETURNING id",
    )
    .bind(school)
    .fetch_one(&db)
    .await
    .unwrap();
    let event = i64::from(listed(&db, school, &instagram_post(), "poster").await);
    sqlx::query("UPDATE public.events SET description = E'Café\\nnight', club = '' WHERE id = $1")
        .bind(event as i32)
        .execute(&db)
        .await
        .unwrap();
    let position: i64 = sqlx::query_scalar(
        "INSERT INTO public.positions (club_id, school_id, title, description, position_type, \
             requirements, source_url, added_at) \
         VALUES ($1, $2, 'Analyst', 'Apply by Nov 14', 'executive', '[\"Excel\", \"Drive\"]', $3, \
             '2026-12-20T02:00:00Z') RETURNING id",
    )
    .bind(club)
    .bind(school)
    .bind(format!("https://example.com/{}", Uuid::new_v4().simple()))
    .fetch_one(&db)
    .await
    .unwrap();
    let ours = async || {
        let mut due = career_labels::due(&db, &[], 100_000).await.unwrap();
        due.retain(|item| {
            (item.kind == "event" && item.item_id == event)
                || (item.kind == "position" && item.item_id == position)
        });
        due
    };
    // An event with no date ahead is over: nothing to read.
    assert_eq!(ours().await.len(), 1);
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, now() + interval '1 day')",
    )
    .bind(event as i32)
    .execute(&db)
    .await
    .unwrap();
    let due = ours().await;
    let slug: String = sqlx::query_scalar("SELECT name FROM public.schools WHERE id = $1")
        .bind(school)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(
        due[0].shown,
        format!(
            r#"{{"kind":"event","location":"SLC","school":"{slug}","text":"Café\nnight","title":"Games Night"}}"#
        )
    );
    assert_eq!(due[0].posted, None);
    assert_eq!(
        due[1].shown,
        format!(
            r#"{{"club":"Consulting \"Club\"","kind":"position","position_type":"executive","requirements":"Excel; Drive","school":"{slug}","text":"Apply by Nov 14","title":"Analyst"}}"#
        )
    );
    assert_eq!(due[1].posted, "2026-12-19".parse().ok(), "its school's day");
    assert_eq!(
        due[1].source_hash,
        crate::api::auth::sha256_hex(&due[1].shown)
    );

    let line = |kind: &str, id: i64, hash: &str, closes_on: &str| {
        format!(
            r#"{{"kind":"{kind}","item_id":{id},"is_career":true,"topics":["consulting"],"exam":null,"online":false,"open_to":"unknown","companies":[],"company_role":null,"closes_on":{closes_on},"source_hash":"{hash}"}}"#
        )
    };
    let (event_hash, position_hash) = (&due[0].source_hash, &due[1].source_hash);
    let file = tempfile::NamedTempFile::new().unwrap();
    let load = async |lines: &[String]| {
        std::fs::write(file.path(), lines.join("\n")).unwrap();
        career_labels::load(&db, file.path())
            .await
            .map(|loaded| (loaded.lines, loaded.unusable, loaded.written))
    };
    let kept = async |kind: &str, id: i64| -> (Option<chrono::NaiveDate>, String) {
        sqlx::query_as(
            "SELECT closes_on, source_hash FROM public.career_labels WHERE kind = $1 AND item_id = $2",
        )
        .bind(kind)
        .bind(id)
        .fetch_one(&db)
        .await
        .unwrap()
    };
    // One without a deadline at all, one twice, one that is gone, one that contradicts itself.
    let first = [
        line("event", event, event_hash, "null").replace(r#""closes_on":null,"#, ""),
        line("position", position, position_hash, "null"),
        line("position", position, position_hash, r#""2026-11-14""#),
        line("event", 2_000_000_000, "gone", "null"),
        line("event", event, event_hash, "null").replace(r#"["consulting"]"#, "[]"),
        String::new(),
    ];
    assert_eq!(load(&first).await.unwrap(), (5, 1, 2));
    let closes = "2026-11-14".parse().ok();
    assert_eq!(
        kept("position", position).await,
        (closes, position_hash.clone())
    );
    assert_eq!(kept("event", event).await, (None, event_hash.clone()));
    assert!(ours().await.is_empty(), "a loaded text is not read again");
    // The same file again leaves the same rows.
    assert_eq!(load(&first).await.unwrap(), (5, 1, 2));
    assert_eq!(
        kept("position", position).await,
        (closes, position_hash.clone())
    );

    // A new text is read again, and an old file never takes its labels away.
    sqlx::query("UPDATE public.positions SET description = 'Apply by Dec 1' WHERE id = $1")
        .bind(position)
        .execute(&db)
        .await
        .unwrap();
    let changed = ours().await;
    assert_eq!(changed.len(), 1);
    assert_ne!(changed[0].source_hash, *position_hash);
    let decided = serde_json::from_str(&line("position", position, "", "null")).unwrap();
    let row = career_labels::Labelled {
        kind: "position".into(),
        item_id: position,
        decided: career_labels::read_labels(&decided).unwrap(),
        source_hash: changed[0].source_hash.clone(),
    };
    let rows = [row];
    assert_eq!(
        career_labels::save(&db, &rows, Newer::Rows).await.unwrap(),
        1
    );
    assert_eq!(load(&first).await.unwrap(), (5, 1, 1));
    assert_eq!(
        kept("position", position).await,
        (None, changed[0].source_hash.clone())
    );
    assert!(ours().await.is_empty());

    // A file that is not one of labels writes nothing.
    let broken = [line("event", event, "new", "null"), "{}".to_owned()];
    let error = load(&broken).await.unwrap_err();
    assert!(format!("{error:#}").contains("line 2"), "{error:#}");
    assert_eq!(kept("event", event).await.1, *event_hash);
}
