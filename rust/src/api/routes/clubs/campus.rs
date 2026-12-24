//! `/clubs/campus`: a school's hosts that are not student clubs
//! (`clubs.organizer_kind`): those its campus runs (`campus`: its offices,
//! varsity athletics, careers, residence, student life) and its student
//! unions (`student_gov`), for the accounts trying campus events out.
//!
//! While campus events are tried out (Tony, 2026-12-12: only his own
//! account), the kind is told to no one else: every public response reads
//! as it did before clubs had kinds, and this route answers 404 to any other
//! account, so only the listed accounts see which hosts are not clubs.

use axum::Json;
use axum::extract::State;
use serde::Serialize;
use sqlx::Row;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::DbUser;
use crate::api::errors::ApiError;
use crate::api::routes::clubs::{CLUB_JOINS, ClubResponse, Computed, club_columns};
use crate::api::validation::{Length, QueryParams, Validator};
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::db::read_with_retry;
use crate::schools::normalize_slug;

/// What the route answers an account that is not trying campus events out:
/// the same as a path the API does not serve.
pub const NOT_SERVED: &str = "Not Found";

/// While campus events are tried out, exactly the accounts
/// `CAMPUS_EVENTS_USER_IDS` lists see which hosts are not student clubs,
/// whatever their role.
pub fn previews_campus_events(user: Uuid, listed: &[Uuid]) -> bool {
    listed.contains(&user)
}

/// A school's hosts that are not student clubs, by club id.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct CampusClubs {
    /// Those the campus runs.
    pub club_ids: Vec<i64>,
    /// Its student unions, graduate and college ones included.
    pub student_gov_ids: Vec<i64>,
    /// The hosts of its department calendars that no public page or list has
    /// yet (`preview`), each with how many of those calendars' events it runs;
    /// `club_ids` has them too.
    pub preview_clubs: Vec<ClubResponse>,
}

/// The `preview` hosts of `school` (a slug).
async fn preview_clubs(db: &sqlx::PgPool, school: &str) -> Result<Vec<ClubResponse>, ApiError> {
    let sql = format!(
        "SELECT {}, (SELECT count(*) FROM public.campus_calendar_events e \
                     WHERE e.club_id = c.id) AS calendar_event_count \
         FROM public.clubs c {CLUB_JOINS} \
         WHERE s.slug = $1 AND c.status = 'preview' ORDER BY c.id",
        club_columns(Computed {
            owner: false,
            event_count: false,
        })
    );
    let rows = read_with_retry(|| sqlx::query(&sql).bind(school).fetch_all(db)).await?;
    let clubs: Result<Vec<_>, sqlx::Error> = rows
        .iter()
        .map(|row| {
            Ok(ClubResponse {
                event_count: row.try_get("calendar_event_count")?,
                ..ClubResponse::from_row(row)?
            })
        })
        .collect();
    Ok(clubs?)
}

/// The hosts of `school` (a slug) that are not student clubs.
async fn campus_clubs(db: &sqlx::PgPool, school: &str) -> Result<CampusClubs, ApiError> {
    let (club_ids, student_gov_ids) = read_with_retry(|| {
        sqlx::query_as::<_, (Vec<i64>, Vec<i64>)>(
            "SELECT \
                 COALESCE(array_agg(c.id::bigint ORDER BY c.id) \
                     FILTER (WHERE c.organizer_kind = 'campus'), '{}'), \
                 COALESCE(array_agg(c.id::bigint ORDER BY c.id) \
                     FILTER (WHERE c.organizer_kind = 'student_gov'), '{}') \
             FROM public.clubs c JOIN public.schools s ON s.id = c.school_id \
             WHERE s.slug = $1 AND c.status IN ('approved', 'preview')",
        )
        .bind(school)
        .fetch_one(db)
    })
    .await?;
    Ok(CampusClubs {
        club_ids,
        student_gov_ids,
        preview_clubs: preview_clubs(db, school).await?,
    })
}

#[utoipa::path(
    get,
    path = "/clubs/campus",
    tag = "clubs",
    operation_id = "list_campus_clubs_clubs_campus_get",
    summary = "List Campus Clubs",
    description = "The school's hosts that are not student clubs (its campus's and its student unions), for the accounts trying campus events out; 404 for every other account.",
    params(("school" = String, Query, min_length = 1, max_length = 255)),
    responses(
        (status = 200, description = "Successful Response", body = CampusClubs),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn list_campus_clubs(
    State(state): State<AppState>,
    DbUser(user): DbUser,
    query: QueryParams,
) -> Result<Json<CampusClubs>, ApiError> {
    if !previews_campus_events(user.id, &state.settings.campus_events_user_ids) {
        return Err(ApiError::not_found(NOT_SERVED));
    }
    let mut check = Validator::default();
    let school = check
        .query(&query, "school")
        .string(Length::default().min(1).max(MAX_SCHOOL_LENGTH));
    check.finish()?;
    campus_clubs(&state.db, &normalize_slug(&school))
        .await
        .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_accounts_preview_campus_events() {
        let listed = Uuid::from_u128(7);
        let other = Uuid::from_u128(8);
        assert!(previews_campus_events(listed, &[listed]));
        assert!(!previews_campus_events(other, &[listed]));
        assert!(!previews_campus_events(listed, &[]));
    }
}
