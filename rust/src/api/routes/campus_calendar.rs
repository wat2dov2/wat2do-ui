//! `/events/campus`: the events of a school's own department calendars, for the
//! accounts trying campus events out (Tony, 2026-12-23).
//!
//! They live in `campus_calendar_events`, apart from `events`, and this route
//! alone reads that table. The feed, search, pages, emails and Instagram never
//! do, so no one else can be shown one, and any other account is answered 404,
//! as `/clubs/campus` answers it.

use axum::Json;
use axum::extract::State;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::types::Json as Jsonb;
use utoipa::ToSchema;

use crate::api::AppState;
use crate::api::auth::DbUser;
use crate::api::errors::ApiError;
use crate::api::json;
use crate::api::routes::clubs::campus::{NOT_SERVED, previews_campus_events};
use crate::api::validation::{Length, QueryParams, Validator};
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::db::read_with_retry;
use crate::schools::normalize_slug;

/// One date of a department calendar's event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct CampusCalendarDate {
    #[serde(serialize_with = "json::datetime")]
    #[schema(value_type = String, format = DateTime)]
    pub dtstart_utc: DateTime<Utc>,
    #[serde(serialize_with = "json::option_datetime")]
    #[schema(value_type = Option<String>, format = DateTime, required = true)]
    pub dtend_utc: Option<DateTime<Utc>>,
}

/// An event of a department's calendar. Where it was found is never told.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct CampusCalendarEvent {
    /// Its own numbering: not the id of an event `/events/{event_id}` serves.
    pub id: i32,
    pub title: String,
    /// The organization that runs it. Whether the event is a club's or the
    /// campus's is its organization's to say (`/clubs/campus`), as for every
    /// other event.
    pub club_id: i32,
    pub host: String,
    #[schema(required = true)]
    pub club_logo_url: Option<String>,
    #[schema(required = true)]
    pub description: Option<String>,
    pub location: String,
    pub category: String,
    #[schema(value_type = Vec<CampusCalendarDate>)]
    pub occurrences: Jsonb<Vec<CampusCalendarDate>>,
    /// Its poster in our own storage; null when its page has no picture of it.
    #[schema(required = true)]
    pub image_url: Option<String>,
    #[serde(serialize_with = "json::datetime")]
    #[schema(value_type = String, format = DateTime)]
    pub added_at: DateTime<Utc>,
}

/// A school's department calendar events still to come.
#[derive(Debug, Serialize, ToSchema)]
pub struct CampusCalendar {
    pub events: Vec<CampusCalendarEvent>,
}

#[utoipa::path(
    get,
    path = "/events/campus",
    tag = "events",
    operation_id = "list_campus_calendar_events_events_campus_get",
    summary = "List Campus Calendar Events",
    description = "The events still to come on the school's department calendars, for the accounts trying campus events out; 404 for every other account.",
    params(("school" = String, Query, min_length = 1, max_length = 255)),
    responses(
        (status = 200, description = "Successful Response", body = CampusCalendar),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn list_campus_calendar_events(
    State(state): State<AppState>,
    DbUser(user): DbUser,
    query: QueryParams,
) -> Result<Json<CampusCalendar>, ApiError> {
    if !previews_campus_events(user.id, &state.settings.campus_events_user_ids) {
        return Err(ApiError::not_found(NOT_SERVED));
    }
    let mut check = Validator::default();
    let school = check
        .query(&query, "school")
        .string(Length::default().min(1).max(MAX_SCHOOL_LENGTH));
    check.finish()?;
    let school = normalize_slug(&school);
    let events = read_with_retry(|| {
        sqlx::query_as::<_, CampusCalendarEvent>(
            "SELECT e.id, e.title, e.club_id, c.club_name AS host, c.logo_url AS club_logo_url, \
                 e.description, e.location, e.category, e.occurrences, e.image_url, e.added_at \
             FROM public.campus_calendar_events e JOIN public.schools s ON s.id = e.school_id \
                 JOIN public.clubs c ON c.id = e.club_id \
             WHERE s.slug = $1 AND EXISTS (\
                 SELECT 1 FROM jsonb_to_recordset(e.occurrences) \
                     AS d(dtstart_utc timestamptz, dtend_utc timestamptz) \
                 WHERE coalesce(d.dtend_utc, d.dtstart_utc) >= now()) \
             ORDER BY e.id",
        )
        .bind(&school)
        .fetch_all(&state.db)
    })
    .await?;
    Ok(Json(CampusCalendar { events }))
}
