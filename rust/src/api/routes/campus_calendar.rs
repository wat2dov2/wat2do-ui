//! `/events/campus`: a school's campus events that are not open to everyone yet
//! (`all_events.preview`), for the accounts trying them out (Tony, 2026-12-23).
//!
//! Everything else reads the `events` view, which leaves them out, so the feed,
//! search, pages, emails and Instagram cannot show one, and any other account is
//! answered 404 here, as `/clubs/campus` answers it.

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::api::AppState;
use crate::api::auth::DbUser;
use crate::api::errors::ApiError;
use crate::api::events::model::EventResponse;
use crate::api::events::store;
use crate::api::routes::clubs::campus::{NOT_SERVED, previews_campus_events};
use crate::api::validation::{Length, QueryParams, Validator};
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::schools::normalize_slug;

/// A school's campus events still to come, as `/events/{event_id}` gives an event.
#[derive(Serialize)]
struct CampusEvents<'a> {
    events: Vec<EventResponse<'a>>,
}

#[utoipa::path(
    get,
    path = "/events/campus",
    tag = "events",
    operation_id = "list_campus_events_events_campus_get",
    summary = "List Campus Events"
)]
pub async fn list_campus_events(
    State(state): State<AppState>,
    DbUser(user): DbUser,
    query: QueryParams,
) -> Result<Response, ApiError> {
    if !previews_campus_events(user.id, &state.settings.campus_events_user_ids) {
        return Err(ApiError::not_found(NOT_SERVED));
    }
    let mut check = Validator::default();
    let school = check
        .query(&query, "school")
        .string(Length::default().min(1).max(MAX_SCHOOL_LENGTH));
    check.finish()?;
    let events = match store::school_id(&state.db, &normalize_slug(&school)).await? {
        Some(school_id) => store::preview_events(&state.db, school_id).await?,
        None => Vec::new(),
    };
    let events = events.iter().map(|event| event.public()).collect();
    Ok(Json(CampusEvents { events }).into_response())
}
