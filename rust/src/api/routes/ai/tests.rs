//! The image parsing routes: what the forms take from the model's lines, the
//! prompts, and the routes' checks before any database read.

use std::time::Duration;

use axum::body::Body as HttpBody;
use axum::http::{Method, Request, StatusCode, header};
use chrono::{DateTime, NaiveDate, Utc};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::extractor::*;
use super::{PosterEvent, accepts_events};
use crate::api::client_ip::Peer;
use crate::api::{AppState, router};
use crate::schools::School;
use crate::settings::{Settings, test_settings};
use crate::time_zones::Tz;

/// The form after `lines`, as the page gets it, and the clubs they named.
fn read<F: Form>(lines: &[&str]) -> (Value, Vec<String>) {
    let mut form = F::default();
    let clubs = lines
        .iter()
        .filter_map(|line| form.take_line(line, Tz::AMERICA_TORONTO))
        .collect();
    (serde_json::to_value(&form).unwrap(), clubs)
}

fn occurrences(dates: Value) -> Value {
    let line = json!({ "dates": dates }).to_string();
    read::<EventForm>(&[&line]).0["occurrences"].clone()
}

#[test]
fn an_events_form_fills_in_line_by_line() {
    let (form, clubs) = read::<EventForm>(&[
        "{\"title\": \" Winter Kickoff Social \"}\n",
        r#"{"club": "UW Board Games Club"}"#,
        r#"{"dates": [{"start": "2027-01-14T18:00", "end": "2027-01-14T20:00"}]}"#,
        r#"{"location": "SLC Great Hall"}"#,
        r#"{"price": 5.5}"#,
        r#"{"registration": true}"#,
        r#"{"food": ["Pizza", "", "Pizza", "Hot chocolate"]}"#,
        r#"{"category": "Games & Recreation"}"#,
        r#"{"description": "Board games and snacks."}"#,
    ]);
    assert_eq!(
        form,
        json!({
            "title": "Winter Kickoff Social",
            "description": "Board games and snacks.",
            "occurrences": [{"dtstart_local": "2027-01-14T18:00", "dtend_local": "2027-01-14T20:00"}],
            "location": "SLC Great Hall",
            "category": "Games & Recreation",
            "price": 5.5,
            "food": ["Pizza", "Hot chocolate"],
            "registration": true,
            "source_image_url": null,
        })
    );
    assert_eq!(clubs, ["UW Board Games Club"]);
}

#[test]
fn a_detail_the_form_cannot_hold_stays_empty_and_the_others_count() {
    let empty = read::<EventForm>(&[]).0;
    for nothing in [
        "```json",
        "",
        "null",
        "[1]",
        r#"{"title": 5}"#,
        r#"{"title": "  "}"#,
        r#"{"club": ""}"#,
        r#"{"price": null, "registration": "maybe", "food": "Pizza"}"#,
        r#"{"price": -3, "category": "Parties", "dates": "soon"}"#,
        r#"{"event": false}"#,
    ] {
        assert_eq!(
            read::<EventForm>(&[nothing]),
            (empty.clone(), vec![]),
            "{nothing}"
        );
    }
    let (form, _) = read::<EventForm>(&[r#"{"title": "Gala", "price": "ten", "location": "SLC"}"#]);
    assert_eq!(
        (&form["title"], &form["location"]),
        (&json!("Gala"), &json!("SLC"))
    );
    assert_eq!(form["price"], json!(0.0));
}

#[test]
fn dates_stay_as_the_poster_prints_them() {
    let one = |start: &str, end: &str| json!([{"dtstart_local": start, "dtend_local": end}]);
    // Without an hour the day starts at midnight, as an event without one is stored.
    assert_eq!(
        occurrences(json!([{"start": "2027-01-29", "end": null}])),
        one("2027-01-29T00:00", "")
    );
    assert_eq!(
        occurrences(json!([{"start": "2027-01-29", "end": "2027-01-29"}])),
        one("2027-01-29T00:00", "")
    );
    // A trip of several days lasts to the end of its last one.
    assert_eq!(
        occurrences(json!([{"start": "2027-01-29", "end": "2027-01-31"}])),
        one("2027-01-29T00:00", "2027-01-31T23:59")
    );
    assert_eq!(
        occurrences(json!([{"start": "2027-01-29T22:00", "end": "2027-01-30T02:00"}])),
        one("2027-01-29T22:00", "2027-01-30T02:00")
    );
    // An end before its start is no end.
    assert_eq!(
        occurrences(json!([{"start": "2027-01-29T22:00", "end": "2027-01-29T02:00"}])),
        one("2027-01-29T22:00", "")
    );
    // In order, each once, without what is no date.
    assert_eq!(
        occurrences(json!([
            {"start": "2027-02-05T19:00"}, {"start": "TBA"}, {}, "2027-02-06",
            {"start": "2027-01-29T19:00:00"}, {"start": "2027-02-05T19:00"},
        ])),
        json!([
            {"dtstart_local": "2027-01-29T19:00", "dtend_local": ""},
            {"dtstart_local": "2027-02-05T19:00", "dtend_local": ""},
        ])
    );
}

#[test]
fn a_positions_form_fills_in_line_by_line() {
    let (form, clubs) = read::<PositionForm>(&[
        r#"{"title": "Events Lead"}"#,
        r#"{"club": "UW Board Games Club"}"#,
        r#"{"deadline": "2027-01-29T23:59"}"#,
        r#"{"position_type": "executive"}"#,
        r#"{"is_paid": false}"#,
        r#"{"commitment": "3 hours a week"}"#,
        r#"{"contact_email": "hi@example.com"}"#,
        r#"{"requirements": ["Free on Thursdays", "Free on Thursdays"]}"#,
        r#"{"description": "Plan our events."}"#,
    ]);
    assert_eq!(
        form,
        json!({
            "title": "Events Lead",
            "description": "Plan our events.",
            "position_type": "executive",
            "requirements": ["Free on Thursdays"],
            "commitment": "3 hours a week",
            "compensation": null,
            "is_paid": false,
            "location": null,
            "contact_email": "hi@example.com",
            "deadline_date": "2027-01-29",
            "deadline_at": "2027-01-29T23:59:00-05:00",
            "source_image_url": null,
        })
    );
    assert_eq!(clubs, ["UW Board Games Club"]);

    let (form, _) = read::<PositionForm>(&[
        r#"{"deadline": "2027-07-01", "position_type": "boss", "contact_email": "DM us"}"#,
    ]);
    assert_eq!(form["deadline_date"], "2027-07-01");
    assert_eq!(form["deadline_at"], Value::Null);
    assert_eq!(form["position_type"], "general");
    assert_eq!(form["contact_email"], Value::Null);
}

#[test]
fn a_long_detail_is_cut_to_what_the_position_form_holds() {
    use crate::constants::*;
    let long = "é".repeat(5000);
    let many: Vec<String> = (0..20).map(|n| format!("{n} {long}")).collect();
    let line = json!({"title": long, "description": long, "location": long, "requirements": many});
    let (form, _) = read::<PositionForm>(&[&line.to_string()]);
    let length = |value: &Value| value.as_str().unwrap().chars().count();
    assert_eq!(length(&form["title"]), MAX_POSITION_TITLE_LENGTH);
    assert_eq!(
        length(&form["description"]),
        MAX_POSITION_DESCRIPTION_LENGTH as usize
    );
    assert_eq!(length(&form["location"]), MAX_POSITION_DETAIL_LENGTH);
    let requirements = form["requirements"].as_array().unwrap();
    assert_eq!(requirements.len(), MAX_POSITION_REQUIREMENT_COUNT);
    assert_eq!(length(&requirements[0]), MAX_POSITION_REQUIREMENT_LENGTH);
}

fn waterloo() -> School {
    School {
        id: 1,
        slug: "uwaterloo".into(),
        name: "University of Waterloo".into(),
        timezone: "America/Toronto".into(),
        semester_start: NaiveDate::from_ymd_opt(2026, 9, 1),
        semester_end: NaiveDate::from_ymd_opt(2026, 12, 22),
        recipient_id: None,
    }
}

#[test]
fn a_prompt_says_where_and_when_the_poster_was_sent_in() {
    let at = |now: &str| now.parse::<DateTime<Utc>>().unwrap();
    let event = prompt::<EventForm>(&waterloo(), at("2026-12-22T03:30:00Z")).unwrap();
    assert!(!event.contains("{{"), "{event}");
    // The evening before in Waterloo, in its last week of the semester.
    for said in [
        "University of Waterloo",
        "Monday, 2026-12-21, 22:30",
        "America/Toronto",
        "The semester runs from 2026-09-01 to 2026-12-22.",
        "December 7 to December 31 is 2026, January 1 to December 6 is 2027.",
        "Games & Recreation",
    ] {
        assert!(event.contains(said), "{said}: {event}");
    }
    let later = prompt::<EventForm>(&waterloo(), at("2027-01-15T12:00:00Z")).unwrap();
    assert!(!later.contains("The semester runs"), "{later}");
    assert!(later.contains("the date is in 2027."), "{later}");
    let position = prompt::<PositionForm>(&waterloo(), at("2026-12-22T03:30:00Z")).unwrap();
    assert!(!position.contains("{{"), "{position}");
}

#[test]
fn a_page_is_told_the_form_so_far_then_where_the_poster_is() {
    let told = |event: PosterEvent<'_, EventForm>| serde_json::to_value(event).unwrap();
    let mut form = EventForm::default();
    form.take_line(r#"{"title": "Gala"}"#, Tz::UTC);
    form.set_club(7);
    let reading = told(PosterEvent::Reading { form: &form });
    assert_eq!(reading["type"], "reading");
    assert_eq!(reading["form"]["title"], "Gala");
    assert_eq!(reading["form"]["club_id"], 7);
    assert_eq!(told(PosterEvent::Read { form: &form })["type"], "read");
    assert_eq!(
        told(PosterEvent::Stored {
            url: Some("https://x/a.jpg")
        }),
        json!({"type": "stored", "url": "https://x/a.jpg"})
    );
    assert_eq!(told(PosterEvent::Failed), json!({"type": "failed"}));
}

#[test]
fn only_a_page_that_asks_for_events_gets_them() {
    let asked = |accept: Option<&str>| {
        let mut headers = header::HeaderMap::new();
        if let Some(accept) = accept {
            headers.insert(header::ACCEPT, accept.parse().unwrap());
        }
        accepts_events(&headers)
    };
    assert!(asked(Some("text/event-stream")));
    assert!(!asked(Some("*/*")));
    assert!(!asked(None));
}

fn state() -> AppState {
    let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
    // Nothing listens here: a test that reached the database would fail.
    let db = crate::db::connect_lazy(
        "postgres://localhost:1/none".parse().unwrap(),
        1,
        Duration::from_secs(1),
        Duration::from_millis(200),
        false,
    );
    AppState::new(settings, db, None).unwrap()
}

async fn post(
    path: &str,
    peer: &str,
    content_type: Option<&str>,
    body: &[u8],
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::HOST, "testserver");
    if let Some(content_type) = content_type {
        builder = builder.header(header::CONTENT_TYPE, content_type);
    }
    let mut request = builder.body(HttpBody::from(body.to_vec())).unwrap();
    request.extensions_mut().insert(Peer(peer.to_owned()));
    let response = crate::api::app(router(state()))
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

const FORM: &str = "multipart/form-data; boundary=b";

fn poster() -> Vec<u8> {
    b"--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"p.jpg\"\r\nContent-Type: image/jpeg\r\n\r\nimage\r\n--b--\r\n".to_vec()
}

#[tokio::test]
async fn the_campus_and_the_poster_are_required() {
    // test_event_image_requires_registered_campus (the 422 half)
    for path in ["/ai/parse-event-image", "/ai/parse-position-image"] {
        let (status, body) = post(path, "10.0.0.1", Some(FORM), &poster()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            body,
            json!({"detail": [{"type": "missing", "loc": ["query", "school"], "msg": "Field required", "input": null}]})
        );
        let (status, body) = post(&format!("{path}?school="), "10.0.0.2", None, b"").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            body,
            json!({"detail": [
                {"type": "string_too_short", "loc": ["query", "school"], "msg": "String should have at least 1 character", "input": "", "ctx": {"min_length": 1}},
                {"type": "missing", "loc": ["body", "file"], "msg": "Field required", "input": null},
            ]})
        );
    }
}

#[tokio::test]
async fn a_malformed_form_is_refused_before_anything_else() {
    let (status, body) = post(
        "/ai/parse-event-image?school=uwaterloo",
        "10.0.0.3",
        Some("multipart/form-data"),
        b"x",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, json!({"detail": "Missing boundary in multipart."}));
}

#[tokio::test]
async fn both_routes_share_one_limit_per_visitor() {
    // test_parse_event_image_anonymous_rate_limit
    let budget = crate::controlbox::RATE_LIMITS.default.maximum_requests;
    for attempt in 0..budget {
        let path = if attempt % 2 == 0 {
            "/ai/parse-event-image"
        } else {
            "/ai/parse-position-image"
        };
        let (status, _) = post(path, "10.0.0.9", Some(FORM), &poster()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    let (status, body) = post("/ai/parse-event-image", "10.0.0.9", Some(FORM), &poster()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["detail"], crate::api::messages::RATE_LIMIT_EXCEEDED);
    // Another visitor is unaffected.
    let (status, _) = post("/ai/parse-event-image", "10.0.0.10", Some(FORM), &poster()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}
