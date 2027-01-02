//! `/reading-map/`: how far visitors read a page and which of its sections they
//! had on screen, and for how long. Each page of `controlbox/reading_map.json`
//! sends one report as it is left; only daily totals per section are kept, never
//! who read. Our own accounts are left out.

use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::api::AppState;
use crate::api::auth::{AdminUser, OptionalUser, find_user};
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::json;
use crate::api::rate_limit::RateLimiter;
use crate::api::validation::{
    Length, Limits, QueryParams, Validator, json_content_type, parse_json_body,
};
use crate::controlbox::READING_MAP;
use crate::db::read_with_retry;

static LIMITER: LazyLock<RateLimiter> = LazyLock::new(|| RateLimiter::new(READING_MAP.rate_limit));

/// What one visit adds to one section. A visitor who comes back to the tab and
/// reads on sends a second report, with only what is new since the first.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SectionReading {
    section: String,
    /// The visit got at least this far down the page.
    reached: bool,
    /// It was on screen long enough to count.
    seen: bool,
    seconds: u32,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadingReport {
    /// The page's path.
    page: String,
    sections: Vec<SectionReading>,
}

#[derive(Debug, PartialEq, Serialize, ToSchema)]
pub struct SectionTotals {
    pub section: String,
    pub reached: i64,
    pub seen: i64,
    pub seconds: i64,
}

#[derive(Debug, PartialEq, Serialize, ToSchema)]
pub struct ReadingMapResponse {
    /// The first day this page was measured, whatever the window asked for.
    #[schema(value_type = Option<String>, format = Date, required = true)]
    #[serde(serialize_with = "json::option_date")]
    pub since: Option<NaiveDate>,
    /// The page's sections, top to bottom.
    pub sections: Vec<SectionTotals>,
}

/// The report's sections that the page has, each once and at most
/// `maximum_section_seconds` long. A tab opened before a redesign can still name
/// one that is gone, which is skipped.
fn counted<'a>(sections: &'a [String], report: &'a ReadingReport) -> Vec<&'a SectionReading> {
    sections
        .iter()
        .filter_map(|name| {
            report
                .sections
                .iter()
                .find(|reading| reading.section == *name)
        })
        .collect()
}

#[utoipa::path(
    post,
    path = "/reading-map/",
    tag = "reading-map",
    operation_id = "record_reading",
    summary = "Record Reading",
    description = "Adds one visit to a page's daily totals per section. Nothing about the visitor is kept, and our own accounts are not counted.",
    request_body = ReadingReport,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn record_reading(
    State(state): State<AppState>,
    OptionalUser(auth_user): OptionalUser,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<StatusCode, ApiError> {
    LIMITER.check(&client_ip)?;
    let report: ReadingReport = parse_json_body(&bytes, json_content_type(&headers))?;
    let Some(sections) = READING_MAP.pages.get(&report.page) else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let readings = counted(sections, &report);
    if readings.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }
    if let Some(auth_user) = auth_user
        && find_user(&state.db, &auth_user.id)
            .await?
            .is_some_and(|user| user.is_admin())
    {
        return Ok(StatusCode::NO_CONTENT);
    }
    let names: Vec<&str> = readings.iter().map(|r| r.section.as_str()).collect();
    let reached: Vec<i32> = readings.iter().map(|r| i32::from(r.reached)).collect();
    let seen: Vec<i32> = readings.iter().map(|r| i32::from(r.seen)).collect();
    let seconds: Vec<i64> = readings
        .iter()
        .map(|r| i64::from(r.seconds.min(READING_MAP.maximum_section_seconds)))
        .collect();
    sqlx::query(
        "INSERT INTO public.page_section_reading AS total (page, section, reached, seen, seconds) \
         SELECT $1, visit.section, visit.reached, visit.seen, visit.seconds \
         FROM unnest($2::text[], $3::int[], $4::int[], $5::bigint[]) \
              AS visit (section, reached, seen, seconds) \
         ON CONFLICT (page, day, section) DO UPDATE SET \
             reached = total.reached + EXCLUDED.reached, \
             seen = total.seen + EXCLUDED.seen, \
             seconds = total.seconds + EXCLUDED.seconds",
    )
    .bind(&report.page)
    .bind(names)
    .bind(reached)
    .bind(seen)
    .bind(seconds)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/reading-map/",
    tag = "reading-map",
    operation_id = "get_reading_map",
    summary = "Get Reading Map",
    description = "How many visits reached and saw each section of a page, and for how long. Admin only.",
    params(
        ("page" = String, Query, description = "The page's path"),
        ("days" = Option<i64>, Query, nullable, minimum = 1, maximum = 365, description = "Only the last days, today included; every day without it"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = ReadingMapResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn get_reading_map(
    State(state): State<AppState>,
    AdminUser(_): AdminUser,
    query: QueryParams,
) -> Result<Json<ReadingMapResponse>, ApiError> {
    let mut check = Validator::default();
    let page = check.query(&query, "page").string(Length::default().min(1));
    let days = check
        .query(&query, "days")
        .optional_int(Limits::default().ge(1).le(365));
    check.finish()?;
    let sections = READING_MAP.pages.get(&page).cloned().unwrap_or_default();
    let (since, totals) = read_with_retry(|| {
        sqlx::query_as::<_, (Option<NaiveDate>, sqlx::types::Json<Vec<Totals>>)>(
            "SELECT (SELECT min(day) FROM public.page_section_reading WHERE page = $1), \
                    coalesce(json_agg(section_totals), '[]') \
             FROM (SELECT section, sum(reached) AS reached, sum(seen) AS seen, \
                          sum(seconds) AS seconds \
                   FROM public.page_section_reading \
                   WHERE page = $1 \
                     AND ($2::int IS NULL OR day > (now() AT TIME ZONE 'utc')::date - $2) \
                   GROUP BY section) AS section_totals",
        )
        .bind(&page)
        .bind(days.map(|days| days as i32))
        .fetch_one(&state.db)
    })
    .await?;
    Ok(Json(ReadingMapResponse {
        since,
        sections: in_page_order(sections, &totals.0),
    }))
}

/// One section's totals as the database sums them.
#[derive(Debug, Deserialize)]
struct Totals {
    section: String,
    reached: i64,
    seen: i64,
    seconds: i64,
}

/// Every section of the page, those nobody reached yet included.
fn in_page_order(sections: Vec<String>, totals: &[Totals]) -> Vec<SectionTotals> {
    sections
        .into_iter()
        .map(|section| {
            let found = totals.iter().find(|totals| totals.section == section);
            SectionTotals {
                reached: found.map_or(0, |totals| totals.reached),
                seen: found.map_or(0, |totals| totals.seen),
                seconds: found.map_or(0, |totals| totals.seconds),
                section,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn report(sections: Value) -> ReadingReport {
        serde_json::from_value(json!({"page": "/about", "sections": sections})).unwrap()
    }

    #[test]
    fn a_report_counts_each_section_of_the_page_once() {
        let sections = ["story".to_owned(), "contact".to_owned()];
        let reading = |section: &str, seconds: u32| json!({"section": section, "reached": true, "seen": true, "seconds": seconds});
        let report = report(json!([
            reading("contact", 4),
            reading("gone", 9),
            reading("contact", 50),
            reading("story", 7),
        ]));
        let kept: Vec<_> = counted(&sections, &report)
            .iter()
            .map(|reading| (reading.section.as_str(), reading.seconds))
            .collect();
        assert_eq!(kept, [("story", 7), ("contact", 4)]);
    }

    #[test]
    fn the_map_lists_every_section_in_page_order() {
        let totals = [Totals {
            section: "contact".into(),
            reached: 3,
            seen: 2,
            seconds: 30,
        }];
        let map = in_page_order(vec!["story".into(), "contact".into()], &totals);
        assert_eq!(
            map.iter()
                .map(|s| (s.section.as_str(), s.reached, s.seen, s.seconds))
                .collect::<Vec<_>>(),
            [("story", 0, 0, 0), ("contact", 3, 2, 30)]
        );
    }
}

/// Against a real Postgres, in CI's "Rust database tests", which runs the modules of this name.
#[cfg(test)]
mod database_tests {
    use axum::body::Body;
    use axum::http::{Method, Request, header};
    use chrono::Utc;
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use sqlx::PgPool;
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::*;
    use crate::api::auth::test_tokens::access_token;
    use crate::api::client_ip::Peer;
    use crate::api::router;
    use crate::api::test_database::{database, peer};
    use crate::settings::{Settings, test_settings};

    async fn call(
        db: &PgPool,
        token: Option<&str>,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
        let state = AppState::new(settings, db.clone(), None).unwrap();
        let mut builder = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "testserver")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let mut request = builder.body(body).unwrap();
        request.extensions_mut().insert(Peer(peer()));
        let response = crate::api::app(router(state))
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

    async fn account(db: &PgPool, role: &str) -> String {
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO public.users (id, email, auth_id, full_name, role) \
             VALUES ($1, $2, $3, 'Tester', $4)",
        )
        .bind(id)
        .bind(format!("{role}-{}@example.com", id.simple()))
        .bind(id.to_string())
        .bind(role)
        .execute(db)
        .await
        .unwrap();
        access_token(&id.to_string())
    }

    #[tokio::test]
    async fn visits_add_up_per_day_and_ours_are_left_out() {
        let Some(db) = database() else { return };
        sqlx::query("DELETE FROM public.page_section_reading")
            .execute(&db)
            .await
            .unwrap();
        let (member, admin) = (account(&db, "user").await, account(&db, "admin").await);
        let send = async |token: Option<&str>, page: &str, sections: Value| {
            let body = json!({"page": page, "sections": sections});
            call(&db, token, Method::POST, "/reading-map/", Some(body))
                .await
                .0
        };
        let visit = json!([
            {"section": "photos", "reached": true, "seen": true, "seconds": 5},
            {"section": "story", "reached": true, "seen": true, "seconds": 9999},
        ]);
        let more = json!([{"section": "photos", "reached": false, "seen": false, "seconds": 3}]);
        for (token, page, sections) in [
            (None, "/about", visit.clone()),
            (Some(member.as_str()), "/about", visit.clone()),
            (None, "/about", more),
            (Some(admin.as_str()), "/about", visit.clone()),
            (None, "/events", visit.clone()),
            (None, "/about", json!([])),
        ] {
            assert_eq!(send(token, page, sections).await, StatusCode::NO_CONTENT);
        }
        let negative = json!([{"section": "photos", "reached": true, "seen": true, "seconds": -1}]);
        assert_eq!(
            send(None, "/about", negative).await,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        // Out of a one-day window, in a longer one.
        sqlx::query(
            "INSERT INTO public.page_section_reading (day, page, section, reached, seen, seconds) \
             VALUES ((now() AT TIME ZONE 'utc')::date - 3, '/about', 'photos', 10, 10, 100)",
        )
        .execute(&db)
        .await
        .unwrap();

        let map = async |token: Option<&str>, days: Option<i32>| {
            let days = days.map_or_else(String::new, |days| format!("&days={days}"));
            let path = format!("/reading-map/?page=/about{days}");
            call(&db, token, Method::GET, &path, None).await
        };
        assert_eq!(map(None, Some(1)).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(map(Some(&member), Some(1)).await.0, StatusCode::FORBIDDEN);
        let (status, today) = map(Some(&admin), Some(1)).await;
        assert_eq!(status, StatusCode::OK);
        let first_day = (Utc::now().date_naive() - chrono::Duration::days(3)).to_string();
        assert_eq!(today["since"], json!(first_day));
        assert_eq!(
            today["sections"][0],
            json!({"section": "photos", "reached": 2, "seen": 2, "seconds": 13})
        );
        let longest = 2 * READING_MAP.maximum_section_seconds;
        assert_eq!(
            today["sections"][1],
            json!({"section": "story", "reached": 2, "seen": 2, "seconds": longest})
        );
        assert_eq!(
            today["sections"][2],
            json!({"section": "features", "reached": 0, "seen": 0, "seconds": 0})
        );
        for days in [Some(30), None] {
            assert_eq!(
                map(Some(&admin), days).await.1["sections"][0],
                json!({"section": "photos", "reached": 12, "seen": 12, "seconds": 113})
            );
        }
    }
}
