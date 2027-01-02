//! Club reads against a real Postgres loaded with our schema
//! (`api::test_database`): the reads anyone can make never say who owns a
//! club, only admins' reads do, and only a club's team reads its counts.

use axum::body::Body as HttpBody;
use axum::extract::Request;
use axum::http::{StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use crate::api::auth::test_tokens;
use crate::api::client_ip::Peer;
use crate::api::test_database::{database, peer};
use crate::api::{AppState, router};
use crate::settings::{Settings, test_settings};

fn state(db: PgPool) -> AppState {
    let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
    AppState::new(settings, db, None).unwrap()
}

/// A new account with `role`: its id, email and an access token.
async fn user(db: &PgPool, role: &str) -> (Uuid, String, String) {
    let (id, auth_id) = (Uuid::new_v4(), Uuid::new_v4().to_string());
    let email = format!("{}@example.com", Uuid::new_v4().simple());
    sqlx::query("INSERT INTO public.users (id, auth_id, email, role) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(&auth_id)
        .bind(&email)
        .bind(role)
        .execute(db)
        .await
        .unwrap();
    (id, email, test_tokens::access_token(&auth_id))
}

async fn get(state: &AppState, path: &str, token: Option<&str>) -> (StatusCode, Value) {
    send(state, "GET", path, token, None).await
}

async fn send(
    state: &AppState,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "testserver");
    if let Some(token) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let mut request = match body {
        Some(body) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(HttpBody::from(body.to_string()))
            .unwrap(),
        None => builder.body(HttpBody::empty()).unwrap(),
    };
    request.extensions_mut().insert(Peer(peer()));
    let response = crate::api::app(router(state.clone()))
        .oneshot(request)
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// Neither the owner's account email nor their user id is in `club`.
fn says_nothing_of_its_owner(club: &Value, owner: Uuid, owner_email: &str) {
    let text = club.to_string();
    assert!(club.get("owner_email").is_none(), "{text}");
    assert!(club.get("created_by").is_none(), "{text}");
    assert!(!text.contains(owner_email), "{text}");
    assert!(!text.contains(&owner.to_string()), "{text}");
}

#[tokio::test]
async fn only_admins_read_who_owns_a_club() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (owner, owner_email, owner_token) = user(&db, "user").await;
    let (_, _, admin_token) = user(&db, "admin").await;
    // A submitted club its owner claimed and manages.
    let marker = Uuid::new_v4().simple().to_string();
    let club_id: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, created_by, status, submitted) \
         SELECT $1, id, $2, 'approved', true FROM public.schools WHERE slug = 'uwaterloo' \
         RETURNING id",
    )
    .bind(format!("Owned club {marker}"))
    .bind(owner)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
        .bind(club_id)
        .bind(owner)
        .execute(&db)
        .await
        .unwrap();

    // The public club page and directory, read by anyone or by the club's own team.
    for token in [None, Some(owner_token.as_str())] {
        let (status, club) = get(&state, &format!("/clubs/{club_id}"), token).await;
        assert_eq!(status, StatusCode::OK, "{club}");
        says_nothing_of_its_owner(&club, owner, &owner_email);
        let (status, page) = get(
            &state,
            &format!("/clubs/?school=uwaterloo&ids={club_id}"),
            token,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert_eq!(page["items"][0]["id"], club_id, "{page}");
        says_nothing_of_its_owner(&page, owner, &owner_email);
    }
    let (status, mine) = get(&state, "/clubs/mine", Some(&owner_token)).await;
    assert_eq!(status, StatusCode::OK, "{mine}");
    assert_eq!(mine[0]["id"], club_id, "{mine}");
    says_nothing_of_its_owner(&mine, owner, &owner_email);

    // Admins' directory and review queue name the owner.
    let (status, page) = get(
        &state,
        &format!("/clubs/admin?ids={club_id}"),
        Some(&admin_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["items"][0]["owner_email"], owner_email.as_str());
    assert_eq!(page["items"][0]["created_by"], owner.to_string());
    let (status, page) = get(
        &state,
        &format!("/clubs/review?search={marker}"),
        Some(&admin_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["items"][0]["id"], club_id, "{page}");
    assert_eq!(page["items"][0]["owner_email"], owner_email.as_str());
    assert_eq!(page["items"][0]["created_by"], owner.to_string());

    // Nobody else reads the admins' directory, the club's own team included.
    let (status, _) = get(&state, "/clubs/admin", Some(&owner_token)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = get(&state, "/clubs/admin", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

/// The admin lists' search finds what an event says anywhere, as the public search does,
/// its id and its post's link, and a submission by what it says and the email given with it.
#[tokio::test]
async fn the_admin_search_reads_all_a_row_says() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, _, admin_token) = user(&db, "admin").await;
    let (host, school) = club(&db, "Data Science").await;
    let [company, post, guest] = [(); 3].map(|()| Uuid::new_v4().simple().to_string());
    let (cohost, _) = club(&db, &format!("Cohost {guest}")).await;
    // Its description alone names the company.
    let description = format!("Meet the engineers of Stripe-{company} over pizza.");
    let event: i32 = sqlx::query_scalar(
        "INSERT INTO public.events \
             (title, description, location, club, school_id, club_id, cohost_club_ids, source_url) \
         VALUES ('Info Session', $1, 'DC 1302', 'Data Science Club', $2, $3, $4, $5) RETURNING id",
    )
    .bind(&description)
    .bind(school)
    .bind(host)
    .bind([cohost])
    .bind(format!("https://www.instagram.com/p/{post}/"))
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc) \
         VALUES ($1, now() + interval '9 days'), ($1, now() + interval '2 days')",
    )
    .bind(event)
    .execute(&db)
    .await
    .unwrap();
    let report: Uuid = sqlx::query_scalar(
        "INSERT INTO public.reported_events (event_id, reason) VALUES ($1, 'Wrong room') \
         RETURNING id",
    )
    .bind(event)
    .fetch_one(&db)
    .await
    .unwrap();
    let submission: Uuid = sqlx::query_scalar(
        "INSERT INTO public.event_submissions (event_data, school_id, submitted_by_email) \
         VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(json!({"title": "Info Session", "club_id": host, "description": description}))
    .bind(school)
    .bind(format!("{guest}@example.com"))
    .fetch_one(&db)
    .await
    .unwrap();
    let submitted_club: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, ig, school_id, submitted, submitted_by_email) \
         VALUES ($1, $2, $3, true, $4) RETURNING id",
    )
    .bind(format!("Submitted club {}", Uuid::new_v4().simple()))
    .bind(format!("club.{post}"))
    .bind(school)
    .bind(format!("{guest}@example.com"))
    .fetch_one(&db)
    .await
    .unwrap();

    let (event, report) = (json!(event), json!(report));
    let (submission, submitted_club) = (json!(submission), json!(submitted_club));
    for (list, search, found) in [
        ("/events/admin", format!("stripe-{company}"), &event),
        ("/events/admin", format!("STRIPE%20{company}"), &event),
        ("/events/admin", format!("stripe{company}"), &event),
        ("/events/admin", format!("instagram.com/p/{post}"), &event),
        ("/events/admin", format!("cohost%20{guest}"), &event),
        ("/reports/", format!("stripe-{company}"), &report),
        ("/submissions/", format!("stripe-{company}"), &submission),
        ("/submissions/", format!("{guest}@example.com"), &submission),
        (
            "/clubs/review",
            format!("{guest}@example.com"),
            &submitted_club,
        ),
        ("/clubs/review", format!("@club.{post}"), &submitted_club),
    ] {
        let path = format!("{list}?search={search}");
        let (status, page) = get(&state, &path, Some(&admin_token)).await;
        assert_eq!(status, StatusCode::OK, "{path} {page}");
        assert_eq!(page["total"], 1, "{path} {page}");
        assert_eq!(&page["items"][0]["id"], found, "{path} {page}");
    }

    // From the middle of a word, a search does not run on into the next one.
    for (list, search) in [
        ("/events/admin", format!("ripe{company}")),
        ("/reports/", format!("ripe{company}")),
        ("/submissions/", format!("ripe{company}")),
        ("/clubs/review", format!("lub{post}")),
    ] {
        let path = format!("{list}?search={search}");
        let (status, page) = get(&state, &path, Some(&admin_token)).await;
        assert_eq!(status, StatusCode::OK, "{path} {page}");
        assert_eq!(page["total"], 0, "{path} {page}");
    }

    // Its id finds it, among whatever else holds those digits.
    let path = format!("/events/admin?page_size=100&search={event}");
    let (status, page) = get(&state, &path, Some(&admin_token)).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let found = page["items"].as_array().unwrap();
    assert!(found.iter().any(|item| item["id"] == event), "{page}");
}

/// A club often names its guests on the poster alone: the event reader keeps them, every
/// search finds the event by them, and only the list, which the site searches, gives them.
#[tokio::test]
async fn a_company_named_on_the_poster_alone_finds_its_event() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, _, admin_token) = user(&db, "admin").await;
    let (host, school) = club(&db, "Finance Association").await;
    let tag = Uuid::new_v4().simple().to_string();
    let companies = [format!("Goldman {tag}"), format!("Barclays-{tag}")];
    let event: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id, club_id, companies) \
         VALUES ('Networking Night', 'DC 1302', 'Finance Association', $1, $2, $3) RETURNING id",
    )
    .bind(school)
    .bind(host)
    .bind(&companies)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc) \
         VALUES ($1, now() + interval '2 days')",
    )
    .bind(event)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO public.reported_events (event_id, reason) VALUES ($1, 'Wrong room')")
        .bind(event)
        .execute(&db)
        .await
        .unwrap();

    for (search, total) in [
        (format!("barclays%20{tag}"), 1),
        (format!("GOLDMAN{tag}"), 1),
        (format!("arclays{tag}"), 0),
    ] {
        for list in [
            "/events/?school=uwaterloo&include_past=true&",
            "/events/admin?",
            "/reports/?",
        ] {
            let path = format!("{list}search={search}");
            let (status, page) = get(&state, &path, Some(&admin_token)).await;
            assert_eq!(status, StatusCode::OK, "{path} {page}");
            assert_eq!(page["total"], total, "{path} {page}");
        }
    }
    let path = format!("/events/?school=uwaterloo&search=barclays%20{tag}");
    let (_, feed) = get(&state, &path, None).await;
    assert_eq!(feed["items"][0]["id"], event, "{feed}");
    assert_eq!(feed["items"][0]["companies"], json!(companies), "{feed}");
    let (status, page) = get(&state, &format!("/events/{event}"), None).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(page.get("companies").is_none(), "{page}");
}

/// An approved club at Waterloo, and the school's id.
async fn club(db: &PgPool, name: &str) -> (i32, i32) {
    sqlx::query_as(
        "INSERT INTO public.clubs (club_name, school_id, status) \
         SELECT $1, id, 'approved' FROM public.schools WHERE slug = 'uwaterloo' \
         RETURNING id, school_id",
    )
    .bind(format!("{name} {}", Uuid::new_v4().simple()))
    .fetch_one(db)
    .await
    .unwrap()
}

/// An event `host` runs with `cohosts`, on from `start` to `end` from now.
async fn event(
    db: &PgPool,
    school: i32,
    host: i32,
    cohosts: &[i32],
    start: chrono::Duration,
    end: Option<chrono::Duration>,
) {
    let event: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id, club_id, cohost_club_ids) \
         VALUES ('Board Games Night', 'SLC', 'Counted Club', $1, $2, $3) RETURNING id",
    )
    .bind(school)
    .bind(host)
    .bind(cohosts)
    .fetch_one(db)
    .await
    .unwrap();
    let now = chrono::Utc::now();
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) VALUES ($1, $2, $3)",
    )
    .bind(event)
    .bind(now + start)
    .bind(end.map(|end| now + end))
    .execute(db)
    .await
    .unwrap();
}

/// A position `host` posts with `cohosts`, open until `deadline` days from today
/// (UTC's, which can be a day ahead of the school's).
async fn position(
    db: &PgPool,
    school: i32,
    host: i32,
    cohosts: &[i32],
    deadline: i64,
    active: bool,
) {
    sqlx::query(
        "INSERT INTO public.positions (club_id, school_id, title, description, position_type, \
         source_url, deadline_date, is_active, cohost_club_ids) \
         VALUES ($1, $2, 'Treasurer', 'Keeps the books.', 'executive', $3, \
         CURRENT_DATE + $4::int, $5, $6)",
    )
    .bind(host)
    .bind(school)
    .bind(format!("https://example.com/{}", Uuid::new_v4().simple()))
    .bind(i32::try_from(deadline).unwrap())
    .bind(active)
    .bind(cohosts)
    .execute(db)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_clubs_team_reads_its_upcoming_events_open_positions_and_members() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (officer, _, officer_token) = user(&db, "user").await;
    let (teammate, _, _) = user(&db, "user").await;
    let (_, _, stranger_token) = user(&db, "user").await;
    let (_, _, admin_token) = user(&db, "admin").await;
    let (counted, school) = club(&db, "Counted club").await;
    let (partner, _) = club(&db, "Partner club").await;
    for member in [officer, teammate] {
        sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
            .bind(counted)
            .bind(member)
            .execute(&db)
            .await
            .unwrap();
    }
    let hours = chrono::Duration::hours;
    // Still to come, on now, and co-hosted count; an event that is over does not.
    event(&db, school, counted, &[], hours(24), Some(hours(27))).await;
    event(&db, school, counted, &[], hours(-1), Some(hours(2))).await;
    event(&db, school, partner, &[counted], hours(48), None).await;
    event(&db, school, counted, &[], hours(-50), Some(hours(-47))).await;
    // Open and co-hosted positions count; a closed or withdrawn one does not.
    position(&db, school, counted, &[], 7, true).await;
    position(&db, school, partner, &[counted], 7, true).await;
    position(&db, school, counted, &[], -2, true).await;
    position(&db, school, counted, &[], 7, false).await;

    let path = format!("/clubs/{counted}/counts");
    let expected = serde_json::json!({ "upcoming_events": 3, "open_positions": 2, "members": 2 });
    for token in [&officer_token, &admin_token] {
        let (status, counts) = get(&state, &path, Some(token)).await;
        assert_eq!(status, StatusCode::OK, "{counts}");
        assert_eq!(counts, expected);
    }
    // Nobody outside the team reads them.
    let (status, _) = get(&state, &path, Some(&stranger_token)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = get(&state, &path, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = get(&state, "/clubs/2147483647/counts", Some(&admin_token)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_school_lists_one_club_per_instagram_account() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (member, _, token) = user(&db, "user").await;
    let handle = format!("club{}", &Uuid::new_v4().simple().to_string()[..12]);
    let (listed, _) = club(&db, &format!("Listed {handle}")).await;
    sqlx::query("UPDATE public.clubs SET ig = $2 WHERE id = $1")
        .bind(listed)
        .bind(format!("@{}", handle.to_uppercase()))
        .execute(&db)
        .await
        .unwrap();

    // Submitting the account again, however it is written, names the listed club.
    let (status, body) = send(
        &state,
        "POST",
        "/clubs/",
        Some(&token),
        Some(json!({
            "club_name": "Same club, new name",
            "categories": ["Business"],
            "ig": format!("https://www.instagram.com/{handle}/"),
            "school": "uwaterloo",
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["club_id"], listed, "{body}");
    assert_eq!(body["matched"], "instagram", "{body}");
    assert!(
        body["club_name"]
            .as_str()
            .unwrap()
            .starts_with(&format!("Listed {handle}")),
        "{body}"
    );
    let (count,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM public.clubs WHERE public.club_handle_key(ig) = $1")
            .bind(&handle)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(count, 1);

    // A club its team edits cannot take the account either, but keeps its own.
    let (own, _) = club(&db, &format!("Own {handle}")).await;
    sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
        .bind(own)
        .bind(member)
        .execute(&db)
        .await
        .unwrap();
    let path = format!("/clubs/{own}");
    let (status, body) = send(
        &state,
        "PATCH",
        &path,
        Some(&token),
        Some(json!({"ig": handle})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["club_id"], listed, "{body}");
    let own_handle = format!("{handle}own");
    let (status, body) = send(
        &state,
        "PATCH",
        &path,
        Some(&token),
        Some(json!({"ig": own_handle})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = send(
        &state,
        "PATCH",
        &path,
        Some(&token),
        Some(json!({"ig": format!("@{own_handle}")})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // The database holds the same line for every other writer.
    let duplicate = sqlx::query(
        "INSERT INTO public.clubs (club_name, ig, school_id) \
         SELECT 'Duplicate', $1, id FROM public.schools WHERE slug = 'uwaterloo'",
    )
    .bind(handle.as_str())
    .execute(&db)
    .await;
    assert!(duplicate.is_err());
}

#[tokio::test]
async fn a_school_lists_one_club_per_name() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, _, token) = user(&db, "user").await;
    // A word no other club at Waterloo has, so this test's names meet only each other.
    let word = format!("Zq{}", &Uuid::new_v4().simple().to_string()[..10]);
    let (listed,): (i32,) = sqlx::query_as(
        "INSERT INTO public.clubs (club_name, school_id, status) \
         SELECT $1, id, 'approved' FROM public.schools WHERE slug = 'uwaterloo' RETURNING id",
    )
    .bind(format!("Waterloo {word} Students' Association"))
    .fetch_one(&db)
    .await
    .unwrap();
    let submit = |name: String, allow_similar_name: bool| {
        let state = state.clone();
        let token = token.clone();
        async move {
            send(
                &state,
                "POST",
                "/clubs/",
                Some(&token),
                Some(json!({
                    "club_name": name,
                    "categories": ["Arts & Culture"],
                    "school": "uwaterloo",
                    "allow_similar_name": allow_similar_name,
                })),
            )
            .await
        }
    };

    // The same club without the school's name, in other case and plural, is refused,
    // even when the sender says it is a different club.
    for allow_similar_name in [false, true] {
        let (status, body) = submit(
            format!("{} student association", word.to_lowercase()),
            allow_similar_name,
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(body["club_id"], listed, "{body}");
        assert_eq!(body["matched"], "name", "{body}");
    }

    // A name only like it is asked about, and goes through once they say it is another club.
    let (status, body) = submit(format!("UW {word} Club"), false).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["club_id"], listed, "{body}");
    assert_eq!(body["matched"], "similar_name", "{body}");
    let (status, body) = submit(format!("UW {word} Club"), true).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["status"], "pending", "{body}");

    // A rejected club never blocks a name.
    sqlx::query("UPDATE public.clubs SET status = 'rejected' WHERE id = $1 OR club_name = $2")
        .bind(listed)
        .bind(format!("UW {word} Club"))
        .execute(&db)
        .await
        .unwrap();
    let (status, body) = submit(format!("{word} Students Association"), false).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

/// The school's follow row for `handle`: its status, reason and whether it is marked removed.
async fn follow_row(
    db: &PgPool,
    school: i32,
    handle: &str,
) -> Option<(String, Option<String>, bool)> {
    sqlx::query_as(
        "SELECT status, reason, removed_at IS NOT NULL FROM public.instagram_follow_candidates \
         WHERE school_id = $1 AND handle = $2",
    )
    .bind(school)
    .bind(handle)
    .fetch_optional(db)
    .await
    .unwrap()
}

/// An event at `school` hosted by `club` (or by no club, with only `ig_handle`).
async fn hosted_event(db: &PgPool, school: i32, club: Option<i32>, ig_handle: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, ig_handle, school_id, club_id) \
         VALUES ('Design Night', 'E7', 'ASME', $3, $1, $2) RETURNING id",
    )
    .bind(school)
    .bind(club)
    .bind(ig_handle)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn event_exists(db: &PgPool, id: i32) -> bool {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM public.events WHERE id = $1)")
        .bind(id)
        .fetch_one(db)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_admin_removes_a_club_added_by_mistake_for_good() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (member, _, member_token) = user(&db, "user").await;
    let (_, _, admin_token) = user(&db, "admin").await;
    let handle = format!("asme{}", &Uuid::new_v4().simple().to_string()[..10]);
    let (other_club, _) = club(&db, "Other club").await;
    let (club, school) = club(&db, "ASME").await;
    sqlx::query("UPDATE public.clubs SET ig = $2 WHERE id = $1")
        .bind(club)
        .bind(format!("@{}", handle.to_uppercase()))
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
        .bind(club)
        .bind(member)
        .execute(&db)
        .await
        .unwrap();
    // The crawl followed it for this school.
    sqlx::query(
        "INSERT INTO public.instagram_follow_candidates \
             (school_id, handle, source, status, followed_at, club_id) \
         VALUES ($1, $2, 'crawl', 'followed', now(), $3)",
    )
    .bind(school)
    .bind(&handle)
    .bind(club)
    .execute(&db)
    .await
    .unwrap();
    let hosted = hosted_event(&db, school, Some(club), &handle).await;
    let unlinked = hosted_event(&db, school, None, &format!("@{handle}")).await;
    let other = hosted_event(&db, school, Some(other_club), "otherclub").await;

    // Only admins remove a club this way, not even its own team.
    let path = format!("/clubs/{club}/remove");
    let (status, _) = send(&state, "POST", &path, Some(&member_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = send(&state, "POST", &path, None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(event_exists(&db, hosted).await);

    let (status, body) = send(&state, "POST", &path, Some(&admin_token), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    // The club and its events are gone, and nobody else's.
    let (status, _) = get(&state, &format!("/clubs/{club}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!event_exists(&db, hosted).await);
    assert!(!event_exists(&db, unlinked).await);
    assert!(event_exists(&db, other).await);
    // The school still follows it, so it waits to be unfollowed, marked removed.
    assert_eq!(
        follow_row(&db, school, &handle).await,
        Some((
            "unfollow".into(),
            Some(super::removal::REMOVED_REASON.into()),
            true
        ))
    );
    // Once unfollowed, nothing can queue it again.
    for status in ["rejected", "pending", "approved", "followed"] {
        sqlx::query(
            "UPDATE public.instagram_follow_candidates SET status = $3 \
             WHERE school_id = $1 AND handle = $2",
        )
        .bind(school)
        .bind(&handle)
        .bind(status)
        .execute(&db)
        .await
        .unwrap();
    }
    assert_eq!(
        follow_row(&db, school, &handle).await.map(|row| row.0),
        Some("unfollow".into())
    );
    let (status, _) = send(&state, "POST", &path, Some(&admin_token), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn removing_a_club_never_followed_keeps_its_account_from_being_queued() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, _, admin_token) = user(&db, "admin").await;
    let handle = format!("mistake{}", &Uuid::new_v4().simple().to_string()[..10]);
    let (club, school) = club(&db, "Mistake").await;
    sqlx::query("UPDATE public.clubs SET ig = $2 WHERE id = $1")
        .bind(club)
        .bind(format!("https://www.instagram.com/{handle}/"))
        .execute(&db)
        .await
        .unwrap();

    let (status, body) = send(
        &state,
        "POST",
        &format!("/clubs/{club}/remove"),
        Some(&admin_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        follow_row(&db, school, &handle).await,
        Some((
            "rejected".into(),
            Some(super::removal::REMOVED_REASON.into()),
            true
        ))
    );
    // The club sync's and the crawl's inserts keep the row; a status change is refused.
    sqlx::query(
        "INSERT INTO public.instagram_follow_candidates (school_id, handle, source) \
         VALUES ($1, $2, 'crawl') ON CONFLICT (school_id, handle) DO NOTHING",
    )
    .bind(school)
    .bind(&handle)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE public.instagram_follow_candidates SET status = 'approved' \
         WHERE school_id = $1 AND handle = $2",
    )
    .bind(school)
    .bind(&handle)
    .execute(&db)
    .await
    .unwrap();
    assert_eq!(
        follow_row(&db, school, &handle).await.map(|row| row.0),
        Some("rejected".into())
    );
}

/// A carousel the school posted `days_ago`, with `events` as its slides in order and the
/// caption numbering them; its id.
async fn posted_carousel(db: &PgPool, school: i32, events: &[i32], days_ago: i32) -> Uuid {
    let account = format!("test{}", &Uuid::new_v4().simple().to_string()[..12]);
    let entries: Vec<String> = (1..=events.len())
        .map(|number| format!("{number}. Design Night - @club{number}\n   🗓 Wed\n   📍 E7"))
        .collect();
    let caption = format!("New events!\n\n{}\n\nWhich one?", entries.join("\n\n"));
    let batch: Uuid = sqlx::query_scalar(
        "INSERT INTO public.instagram_publish_batches \
             (account_key, local_date, window_start, window_end, status, caption, school_id, \
              permalink, published_at) \
         VALUES ($1, current_date, now() - interval '1 day', now(), 'published', $2, $3, \
                 'https://www.instagram.com/p/ABCDEFGHIJK/', now() - make_interval(days => $4)) \
         RETURNING id",
    )
    .bind(&account)
    .bind(&caption)
    .bind(school)
    .bind(days_ago)
    .fetch_one(db)
    .await
    .unwrap();
    for (index, event) in events.iter().enumerate() {
        sqlx::query(
            "INSERT INTO public.instagram_publish_items \
                 (batch_id, account_key, event_id, position, published_asset_url, published_at) \
             VALUES ($1, $2, $3, $4, $5, now())",
        )
        .bind(batch)
        .bind(&account)
        .bind(event)
        .bind(index as i32 + 1)
        .bind(format!("https://media.example.test/slide-{event}.jpg"))
        .execute(db)
        .await
        .unwrap();
    }
    batch
}

/// A queued carousel edit: its batch, event, handle, event title, slide image, caption
/// entry and status.
type QueuedEdit = (
    Uuid,
    Option<i32>,
    String,
    String,
    Option<String>,
    Option<String>,
    String,
);

#[tokio::test]
async fn removing_a_club_queues_its_slides_on_recent_carousels_for_the_app() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, _, admin_token) = user(&db, "admin").await;
    let handle = format!("mistake{}", &Uuid::new_v4().simple().to_string()[..10]);
    let (other_club, _) = club(&db, "Other club").await;
    let (club, school) = club(&db, "Mistake").await;
    sqlx::query("UPDATE public.clubs SET ig = $2 WHERE id = $1")
        .bind(club)
        .bind(&handle)
        .execute(&db)
        .await
        .unwrap();
    let theirs = hosted_event(&db, school, Some(club), &handle).await;
    let other = hosted_event(&db, school, Some(other_club), "otherclub").await;
    let recent = posted_carousel(&db, school, &[other, theirs], 3).await;
    // Posted before the scope: left as it is.
    let old = posted_carousel(&db, school, &[theirs, other], 61).await;

    let (status, body) = send(
        &state,
        "POST",
        &format!("/clubs/{club}/remove"),
        Some(&admin_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    let edits: Vec<QueuedEdit> = sqlx::query_as(
        "SELECT e.batch_id, e.event_id, e.handle, e.event_title, e.slide_url, \
                    e.caption_entry, e.status \
             FROM public.instagram_carousel_edits AS e \
             WHERE e.batch_id = ANY($1) ORDER BY e.id",
    )
    .bind([recent, old])
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(
        edits,
        vec![(
            recent,
            Some(theirs),
            handle.clone(),
            "Design Night".into(),
            Some(format!("https://media.example.test/slide-{theirs}.jpg")),
            Some("2. Design Night - @club2".into()),
            "pending".into(),
        )]
    );
    // The slide itself stays until the app has taken it off the post.
    let item: Option<Option<i32>> = sqlx::query_scalar(
        "SELECT i.event_id FROM public.instagram_publish_items AS i \
         JOIN public.instagram_carousel_edits AS e ON e.item_id = i.id WHERE e.batch_id = $1",
    )
    .bind(recent)
    .fetch_optional(&db)
    .await
    .unwrap();
    assert_eq!(item, Some(None));
}

#[tokio::test]
async fn a_finished_carousel_edit_drops_the_slide_and_keeps_the_new_caption() {
    let Some(db) = database() else { return };
    let (club, school) = club(&db, "Mistake").await;
    let a = hosted_event(&db, school, Some(club), "a").await;
    let b = hosted_event(&db, school, Some(club), "b").await;
    let c = hosted_event(&db, school, Some(club), "c").await;
    let batch = posted_carousel(&db, school, &[a, b, c], 1).await;
    let edit: i64 = sqlx::query_scalar(
        "INSERT INTO public.instagram_carousel_edits (batch_id, item_id, school_id, handle) \
         SELECT batch_id, id, $2, 'b' FROM public.instagram_publish_items \
         WHERE batch_id = $1 AND event_id = $3 RETURNING id",
    )
    .bind(batch)
    .bind(school)
    .bind(b)
    .fetch_one(&db)
    .await
    .unwrap();

    sqlx::query("SELECT public.finish_carousel_edit($1, $2, $3)")
        .bind(batch)
        .bind(vec![edit])
        .bind("New caption")
        .execute(&db)
        .await
        .unwrap();

    let slides: Vec<(Option<i32>, i32)> = sqlx::query_as(
        "SELECT event_id, position FROM public.instagram_publish_items \
         WHERE batch_id = $1 ORDER BY position",
    )
    .bind(batch)
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(slides, vec![(Some(a), 1), (Some(c), 2)]);
    let caption: String =
        sqlx::query_scalar("SELECT caption FROM public.instagram_publish_batches WHERE id = $1")
            .bind(batch)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(caption, "New caption");
    let (status, item): (String, Option<Uuid>) =
        sqlx::query_as("SELECT status, item_id FROM public.instagram_carousel_edits WHERE id = $1")
            .bind(edit)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!((status.as_str(), item), ("done", None));
}

#[tokio::test]
async fn only_listed_accounts_learn_which_hosts_are_not_clubs() {
    let Some(db) = database() else { return };
    let (listed, _, listed_token) = user(&db, "user").await;
    let (_, _, admin_token) = user(&db, "admin").await;
    let setting = format!(r#"["{listed}"]"#);
    let settings: &'static Settings = Box::leak(Box::new(test_settings(&[(
        "CAMPUS_EVENTS_USER_IDS",
        &setting,
    )])));
    let state = AppState::new(settings, db.clone(), None).unwrap();
    let (varsity, _) = club(&db, "Varsity team").await;
    let (union, _) = club(&db, "Students' union").await;
    let (student, _) = club(&db, "Student club").await;
    for (id, kind) in [(varsity, "campus"), (union, "student_gov")] {
        sqlx::query("UPDATE public.clubs SET organizer_kind = $2 WHERE id = $1")
            .bind(id)
            .bind(kind)
            .execute(&db)
            .await
            .unwrap();
    }

    // An office that only the preview has, with an event not open to everyone yet.
    let (office, school) = club(&db, "Sustainability Office").await;
    sqlx::query(
        "UPDATE public.clubs SET organizer_kind = 'campus', status = 'preview' WHERE id = $1",
    )
    .bind(office)
    .execute(&db)
    .await
    .unwrap();
    preview_event(&db, school, office, "Free Store", 7).await;

    // The listed account learns the campus's clubs, a union not among them, and is told it previews them.
    let (status, campus) = get(
        &state,
        "/clubs/campus?school=UWaterloo",
        Some(&listed_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{campus}");
    let ids: Vec<i64> = serde_json::from_value(campus["club_ids"].clone()).unwrap();
    for (id, campus_runs) in [
        (varsity, true),
        (office, true),
        (union, false),
        (student, false),
    ] {
        assert_eq!(ids.contains(&i64::from(id)), campus_runs, "{campus}");
    }
    let previewed: Vec<&serde_json::Value> = campus["preview_clubs"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|club| {
            [varsity, union, student, office]
                .iter()
                .any(|id| club["id"] == *id)
        })
        .collect();
    assert_eq!(previewed.len(), 1, "{campus}");
    assert_eq!(previewed[0]["id"], office, "{campus}");
    assert_eq!(previewed[0]["event_count"], 1, "{campus}");
    let (_, me) = get(&state, "/users/me", Some(&listed_token)).await;
    assert_eq!(me["campus_events"], true, "{me}");

    // Any other account, an admin included, is answered as if the route did not exist.
    let (status, body) = get(&state, "/clubs/campus?school=uwaterloo", Some(&admin_token)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, json!({"detail": "Not Found"}));
    let (_, me) = get(&state, "/users/me", Some(&admin_token)).await;
    assert_eq!(me["campus_events"], false, "{me}");

    // An admin's claims list embeds the club as stored, its kind left out.
    sqlx::query(
        "INSERT INTO public.club_claims (club_id, user_id, executive_role) VALUES ($1, $2, 'Coach')",
    )
    .bind(varsity)
    .bind(listed)
    .execute(&db)
    .await
    .unwrap();
    let (status, claims) = get(&state, "/clubs/claims?page_size=100", Some(&admin_token)).await;
    assert_eq!(status, StatusCode::OK, "{claims}");
    let claim = claims["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|claim| claim["club_id"] == varsity)
        .unwrap_or_else(|| panic!("{claims}"));
    assert_eq!(claim["clubs"]["id"], varsity, "{claim}");
    assert!(claim["clubs"].get("organizer_kind").is_none(), "{claim}");

    // Public reads never tell a club's kind.
    for token in [None, Some(listed_token.as_str())] {
        let (_, page) = get(&state, &format!("/clubs/{varsity}"), token).await;
        assert!(page.get("organizer_kind").is_none(), "{page}");
        let (_, page) = get(
            &state,
            &format!("/clubs/?school=uwaterloo&ids={varsity}"),
            token,
        )
        .await;
        assert_eq!(page["items"][0]["id"], varsity, "{page}");
        assert!(page["items"][0].get("organizer_kind").is_none(), "{page}");
    }

    // The previewed office has no page and is in no list, for the listed account too.
    for token in [
        None,
        Some(admin_token.as_str()),
        Some(listed_token.as_str()),
    ] {
        let (status, page) = get(&state, &format!("/clubs/{office}"), token).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{page}");
        let path = format!("/clubs/?school=uwaterloo&ids={office}");
        let (_, page) = get(&state, &path, token).await;
        assert_eq!(page["items"], json!([]), "{page}");
    }
    // Nor does it block, and so name itself to, someone adding a club of its name.
    let name: String = sqlx::query_scalar("SELECT club_name FROM public.clubs WHERE id = $1")
        .bind(office)
        .fetch_one(&db)
        .await
        .unwrap();
    assert!(
        super::duplicates::ensure_name_new(&db, "uwaterloo", &name, false)
            .await
            .is_ok()
    );
}

/// A campus event of `host`, `days` from now, that is not open to everyone yet.
async fn preview_event(db: &PgPool, school: i32, host: i32, title: &str, days: i32) -> i32 {
    let event: i32 = sqlx::query_scalar(
        "INSERT INTO public.all_events \
             (school_id, club_id, club, title, location, category, source_url, source_image_url, \
              ingestion_source, preview) \
         VALUES ($1, $2, 'Residence Life', $3, 'Atrium', 'Games & Recreation', $4, \
             'https://media.example.com/poster.jpg', 'campus_calendar', true) RETURNING id",
    )
    .bind(school)
    .bind(host)
    .bind(title)
    .bind(format!("https://office.example.com/{}", Uuid::new_v4()))
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc, tz) \
         VALUES ($1, now() + make_interval(days => $2), 'America/Toronto')",
    )
    .bind(event)
    .bind(days)
    .execute(db)
    .await
    .unwrap();
    event
}

#[tokio::test]
async fn preview_events_reach_only_listed_accounts() {
    let Some(db) = database() else { return };
    let (listed, _, listed_token) = user(&db, "user").await;
    let (_, _, admin_token) = user(&db, "admin").await;
    let setting = format!(r#"["{listed}"]"#);
    let settings: &'static Settings = Box::leak(Box::new(test_settings(&[(
        "CAMPUS_EVENTS_USER_IDS",
        &setting,
    )])));
    let state = AppState::new(settings, db.clone(), None).unwrap();
    let title = format!("Speed friending {}", Uuid::new_v4());
    let (residence, school) = club(&db, "Residence Life").await;
    let event = preview_event(&db, school, residence, &title, 7).await;
    preview_event(&db, school, residence, &format!("Past {title}"), -7).await;

    // The listed account gets the one still to come, host named, with its poster and its link.
    let (status, campus) = get(
        &state,
        "/events/campus?school=UWaterloo",
        Some(&listed_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{campus}");
    let mine: Vec<&serde_json::Value> = campus["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["title"].as_str().unwrap().ends_with(&title))
        .collect();
    assert_eq!(mine.len(), 1, "{campus}");
    assert_eq!(mine[0]["id"], event);
    assert_eq!(mine[0]["club_id"], residence);
    assert_eq!(
        mine[0]["source_image_url"],
        "https://media.example.com/poster.jpg"
    );
    assert!(
        mine[0]["source_url"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://office.example.com/")),
        "{campus}"
    );
    assert_eq!(mine[0]["announced_at"], json!(null), "{campus}");
    assert_eq!(mine[0]["occurrences"].as_array().unwrap().len(), 1);

    // Any other account, an admin included, is answered as if the route did not exist.
    let (status, body) = get(
        &state,
        "/events/campus?school=uwaterloo",
        Some(&admin_token),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, json!({"detail": "Not Found"}));
    let (status, _) = get(&state, "/events/campus?school=uwaterloo", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // No list, page or count has it, not even for the listed account.
    let search = title.replace(' ', "%20");
    let feeds = [
        format!("/events/?school=uwaterloo&include_past=true&search={search}"),
        format!("/events/?include_past=true&search={search}"),
        format!("/events/?school=uwaterloo&club_id={residence}"),
    ];
    for token in [
        None,
        Some(listed_token.as_str()),
        Some(admin_token.as_str()),
    ] {
        for path in &feeds {
            let (status, feed) = get(&state, path, token).await;
            assert_eq!(status, StatusCode::OK, "{path} {feed}");
            assert!(!feed.to_string().contains(&title), "{path} {feed}");
        }
        let (status, page) = get(&state, &format!("/events/{event}"), token).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{page}");
    }
    let (status, page) = get(
        &state,
        &format!("/events/admin?search={search}"),
        Some(&admin_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["items"], json!([]), "{page}");
    let (status, counts) = get(
        &state,
        &format!("/clubs/{residence}/counts"),
        Some(&admin_token),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{counts}");
    assert_eq!(counts["upcoming_events"], 0, "{counts}");

    // Open to everyone, it is an event like any other.
    sqlx::query("UPDATE public.all_events SET preview = false WHERE id = $1")
        .bind(event)
        .execute(&db)
        .await
        .unwrap();
    let (status, page) = get(&state, &format!("/events/{event}"), None).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["title"], title);
}

/// Everything that names `events` reads the view, so its columns must stay the
/// table's: a column added to one alone would be missing from every read.
#[tokio::test]
async fn the_events_view_has_every_column_but_preview() {
    let Some(db) = database() else { return };
    let missing: Vec<String> = sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'all_events' \
         EXCEPT SELECT column_name::text FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = 'events'",
    )
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(missing, ["preview"]);
}

/// The ingestion agent reads untrusted posts, so it is not told of a preview
/// event, and cannot change one.
#[tokio::test]
async fn the_ingestion_agent_cannot_meet_a_preview_event() {
    let Some(db) = database() else { return };
    let (host, school) = club(&db, "Sustainability Office").await;
    let event = preview_event(&db, school, host, "Free Store", 7).await;
    let mut agent = db.begin().await.unwrap();
    sqlx::query("SET LOCAL ROLE wat2do_ingest_agent")
        .execute(&mut *agent)
        .await
        .unwrap();
    let seen: i64 = sqlx::query_scalar("SELECT count(*) FROM public.events WHERE id = $1")
        .bind(event)
        .fetch_one(&mut *agent)
        .await
        .unwrap();
    assert_eq!(seen, 0);
    let changed = sqlx::query("UPDATE public.events SET title = 'Changed' WHERE id = $1")
        .bind(event)
        .execute(&mut *agent)
        .await
        .unwrap();
    assert_eq!(changed.rows_affected(), 0);
    let refused = sqlx::query("SELECT 1 FROM public.all_events LIMIT 1")
        .execute(&mut *agent)
        .await;
    assert!(refused.is_err());
}
