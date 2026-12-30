//! `GET /meta/constants`: the shared domain enums the frontend loads once
//! (`routers/meta.py`), and `GET /meta/daily-reads`: how much the Mac read in
//! the last day, which the sign-up popup says.

use axum::Json;
use axum::extract::State;
use axum::response::Response;
use indexmap::IndexMap;
use serde::Serialize;
use utoipa::ToSchema;

use crate::api::AppState;
use crate::api::cache_control;
use crate::api::errors::ApiError;
use crate::constants::{
    CLUB_CATEGORIES, EVENT_CATEGORIES, INTEREST_TO_CATEGORIES, REPORT_STATUSES,
};
use crate::controlbox::API_CACHE;

/// Shared domain constants that the frontend must stay in sync with.
///
/// The frontend fetches this once on app init so both layers
/// always agree on categories, interest mappings, and status enums.
#[derive(Debug, Serialize, ToSchema)]
pub struct AppConstantsResponse {
    #[schema(value_type = Vec<String>)]
    pub event_categories: Vec<&'static str>,
    #[schema(value_type = Vec<String>)]
    pub club_categories: Vec<&'static str>,
    #[schema(value_type = Vec<String>)]
    pub interests: Vec<&'static str>,
    #[schema(value_type = std::collections::HashMap<String, Vec<String>>)]
    pub interest_to_categories: IndexMap<&'static str, Vec<&'static str>>,
    #[schema(value_type = Vec<String>)]
    pub report_statuses: Vec<&'static str>,
}

fn constants() -> AppConstantsResponse {
    AppConstantsResponse {
        event_categories: EVENT_CATEGORIES.to_vec(),
        club_categories: CLUB_CATEGORIES.to_vec(),
        interests: INTEREST_TO_CATEGORIES
            .iter()
            .map(|(interest, _)| *interest)
            .collect(),
        interest_to_categories: INTEREST_TO_CATEGORIES
            .iter()
            .map(|(interest, categories)| (*interest, categories.to_vec()))
            .collect(),
        report_statuses: REPORT_STATUSES.to_vec(),
    }
}

#[utoipa::path(
    get,
    path = "/meta/constants",
    tag = "meta",
    operation_id = "get_constants_meta_constants_get",
    summary = "Get Constants",
    description = "Return shared domain constants for frontend consumption.\n\nPublic and cacheable: the same for every visitor and changed only by a\ndeploy, so browsers and the CDN keep them as ``controlbox/api_cache.json``\nsays.",
    responses((status = 200, description = "Successful Response", body = AppConstantsResponse))
)]
pub async fn get_constants() -> Response {
    cache_control::shared(Json(constants()), &API_CACHE.constants)
}

/// What the Mac read in the last 24 hours to find events.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub struct DailyReadsResponse {
    /// Clubs' Instagram profiles, each counted once.
    pub instagram_profiles: i64,
    /// Universities' websites, each counted once however many of its calendars were read.
    pub campus_websites: i64,
}

#[utoipa::path(
    get,
    path = "/meta/daily-reads",
    tag = "meta",
    operation_id = "get_daily_reads_meta_daily_reads_get",
    summary = "Get Daily Reads",
    description = "Public: how many Instagram profiles and campus websites were read in the last 24 hours.",
    responses((status = 200, description = "Successful Response", body = DailyReadsResponse))
)]
pub async fn get_daily_reads(State(state): State<AppState>) -> Result<Response, ApiError> {
    let reads = crate::db::read_with_retry(|| {
        sqlx::query_as::<_, DailyReadsResponse>(
            "SELECT (SELECT count(*) FROM public.instagram_post_sweep \
                     WHERE outcome = 'read' AND read_at > now() - interval '1 day') AS instagram_profiles, \
                    (SELECT count(DISTINCT split_part(url, '/', 3)) FROM public.directory_sources \
                     WHERE read_at > now() - interval '1 day') AS campus_websites",
        )
        .fetch_one(&state.db)
    })
    .await?;
    Ok(cache_control::shared(Json(reads), &API_CACHE.constants))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_keep_python_order() {
        let body = serde_json::to_string(&constants()).unwrap();
        assert!(
            body.starts_with(r#"{"event_categories":["Arts & Culture","Academics & Science","#)
        );
        assert!(body.contains(r#""interest_to_categories":{"Arts & Culture":["Arts & Culture"],"#));
        assert!(body.ends_with(r#""report_statuses":["pending","resolved","dismissed"]}"#));
    }
}
