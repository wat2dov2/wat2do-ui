//! Campus partners against a real Postgres loaded with our schema
//! (`api::test_database`): an admin adds a partner, a club claimed from its
//! page records it, and once the claim is approved the club counts as
//! onboarded and its month shows in the partner's report.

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

/// A new account with `role`: its id and an access token.
async fn user(db: &PgPool, role: &str) -> (Uuid, String) {
    let (id, auth_id) = (Uuid::new_v4(), Uuid::new_v4().to_string());
    sqlx::query("INSERT INTO public.users (id, auth_id, email, role) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(&auth_id)
        .bind(format!("{}@example.com", Uuid::new_v4().simple()))
        .bind(role)
        .execute(db)
        .await
        .unwrap();
    (id, test_tokens::access_token(&auth_id))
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

/// A new unclaimed club at `school`.
async fn club(db: &PgPool, school: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, status) \
         SELECT $1, id, 'approved' FROM public.schools WHERE slug = $2 RETURNING id",
    )
    .bind(format!("Partner club {}", Uuid::new_v4().simple()))
    .bind(school)
    .fetch_one(db)
    .await
    .unwrap()
}

/// One event of `club_id` listed now, with one RSVP and one ticket checked in now.
async fn busy_event(db: &PgPool, club_id: i32, guest: Uuid) {
    let event_id: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, club_id, school_id) \
         SELECT 'Board game night', 'SLC', c.club_name, c.id, c.school_id \
         FROM public.clubs c WHERE c.id = $1 RETURNING id",
    )
    .bind(club_id)
    .fetch_one(db)
    .await
    .unwrap();
    let date_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, now()) RETURNING id",
    )
    .bind(event_id)
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO public.user_going_events (user_id, event_id, event_date_id) VALUES ($1, $2, $3)",
    )
    .bind(guest)
    .bind(event_id)
    .bind(date_id)
    .execute(db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO public.event_ticketing (event_id) VALUES ($1)")
        .bind(event_id)
        .execute(db)
        .await
        .unwrap();
    let release_id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.event_ticket_releases (event_id, on_sale_at, price_cents) \
         VALUES ($1, now() - interval '1 day', 0) RETURNING id",
    )
    .bind(event_id)
    .fetch_one(db)
    .await
    .unwrap();
    let code: String = (0..24)
        .map(|_| char::from(b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[fastrand::usize(..32)]))
        .collect();
    sqlx::query(
        "INSERT INTO public.tickets (event_id, event_date_id, release_id, holder_user_id, code, checked_in_at) \
         VALUES ($1, $2, $3, $4, $5, now())",
    )
    .bind(event_id)
    .bind(date_id)
    .bind(release_id)
    .bind(guest)
    .bind(code)
    .execute(db)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_club_claimed_from_a_partners_page_is_onboarded_once_approved() {
    let Some(db) = database() else { return };
    let state = state(db.clone());
    let (_, admin) = user(&db, "admin").await;
    let (_, claimant_token) = user(&db, "user").await;
    let marker = Uuid::new_v4().simple().to_string();
    let name = format!("Clubs Office {marker}");
    let create = json!({"school": "uwaterloo", "name": name, "kind": "clubs_office"});

    // Only admins add partners, and a school has one partner per address.
    let (status, _) = send(
        &state,
        "POST",
        "/campus-partners/",
        Some(&claimant_token),
        Some(create.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, partner) = send(
        &state,
        "POST",
        "/campus-partners/",
        Some(&admin),
        Some(create.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{partner}");
    let slug = format!("clubs-office-{marker}");
    assert_eq!(partner["slug"], slug.as_str());
    assert_eq!(partner["clubs_onboarded"], 0);
    let (status, _) = send(
        &state,
        "POST",
        "/campus-partners/",
        Some(&admin),
        Some(create),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = send(
        &state,
        "POST",
        "/campus-partners/",
        Some(&admin),
        Some(json!({"school": "nowhere", "name": "Res Life", "kind": "residence_life"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Its page answers on its own school's site only.
    let (status, page) = send(
        &state,
        "GET",
        &format!("/campus-partners/uwaterloo/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(
        page,
        json!({"slug": slug, "name": name, "kind": "clubs_office", "school": "uwaterloo"})
    );
    let (status, _) = send(
        &state,
        "GET",
        &format!("/campus-partners/ualberta/{slug}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // A claim names only a partner of the club's own school.
    let club_id = club(&db, "uwaterloo").await;
    let elsewhere = club(&db, "ualberta").await;
    let claim = |partner: &str| json!({"executive_role": "President", "campus_partner": partner});
    let (status, _) = send(
        &state,
        "POST",
        &format!("/clubs/{elsewhere}/claims"),
        Some(&claimant_token),
        Some(claim(&slug)),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = send(
        &state,
        "POST",
        &format!("/clubs/{club_id}/claims"),
        Some(&claimant_token),
        Some(claim("no-such-office")),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // A club that already has a team is not the partner's to onboard.
    let (run_by, _) = user(&db, "user").await;
    let run = club(&db, "uwaterloo").await;
    sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
        .bind(run)
        .bind(run_by)
        .execute(&db)
        .await
        .unwrap();
    let (status, _) = send(
        &state,
        "POST",
        &format!("/clubs/{run}/claims"),
        Some(&claimant_token),
        Some(claim(&slug)),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, sent) = send(
        &state,
        "POST",
        &format!("/clubs/{club_id}/claims"),
        Some(&claimant_token),
        Some(claim(&slug)),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{sent}");
    assert_eq!(sent["campus_partner"], name.as_str());

    let listed = |partners: &Value| -> Value {
        partners
            .as_array()
            .unwrap()
            .iter()
            .find(|partner| partner["slug"] == slug.as_str())
            .cloned()
            .unwrap()
    };
    let (status, partners) = send(&state, "GET", "/campus-partners/", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK, "{partners}");
    let row = listed(&partners);
    assert_eq!(
        (
            row["clubs_onboarded"].clone(),
            row["claims_pending"].clone()
        ),
        (json!(0), json!(1))
    );
    let token = row["report_token"].as_str().unwrap().to_owned();

    // Approving the claim onboards the club.
    let claim_id = sent["id"].as_str().unwrap();
    let (status, decided) = send(
        &state,
        "PATCH",
        &format!("/clubs/claims/{claim_id}"),
        Some(&admin),
        Some(json!({"status": "approved"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{decided}");
    assert_eq!(decided["campus_partner"], name.as_str());
    let (_, partners) = send(&state, "GET", "/campus-partners/", Some(&admin), None).await;
    let row = listed(&partners);
    assert_eq!(
        (
            row["clubs_onboarded"].clone(),
            row["claims_pending"].clone()
        ),
        (json!(1), json!(0))
    );

    // The report counts the club's month: its event, the RSVP and the check-in.
    let (guest, _) = user(&db, "user").await;
    busy_event(&db, club_id, guest).await;
    let (status, report) = send(
        &state,
        "GET",
        &format!("/campus-partner-reports/{token}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{report}");
    assert_eq!(report["partner"]["slug"], slug.as_str());
    assert_eq!(report["month_to_date"], true);
    assert_eq!(report["month"], report["first_month"]);
    assert_eq!(
        report["current"],
        json!({"clubs_onboarded": 1, "events_listed": 1, "rsvps": 1, "check_ins": 1})
    );
    assert_eq!(
        report["previous"],
        json!({"clubs_onboarded": 0, "events_listed": 0, "rsvps": 0, "check_ins": 0})
    );
    assert_eq!(report["clubs"].as_array().unwrap().len(), 1);
    assert_eq!(report["clubs"][0]["club_id"], club_id);
    assert_eq!(report["clubs"][0]["check_ins"], 1);
    assert!(
        report["school_clubs_claimed"].as_i64().unwrap()
            <= report["school_clubs"].as_i64().unwrap()
    );

    // The month before shows none of it, and a month to come is refused.
    let month = report["month"].as_str().unwrap();
    let windows = super::report::month_windows(month).unwrap();
    let before = windows.previous.format("%Y-%m").to_string();
    let (status, earlier) = send(
        &state,
        "GET",
        &format!("/campus-partner-reports/{token}?month={before}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{earlier}");
    assert_eq!(earlier["current"]["check_ins"], 0);
    assert_eq!(earlier["clubs"], json!([]));
    assert_eq!(earlier["month_to_date"], false);
    let after = windows.end.format("%Y-%m").to_string();
    let (status, _) = send(
        &state,
        "GET",
        &format!("/campus-partner-reports/{token}?month={after}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &state,
        "GET",
        &format!("/campus-partner-reports/{token}?month=2026-13"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = send(
        &state,
        "GET",
        &format!("/campus-partner-reports/{}", Uuid::new_v4()),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
