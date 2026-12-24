//! `/clubs/campus`: the clubs a school's campus runs (`clubs.organizer_kind`
//! `campus`: its offices, varsity athletics, careers, residence, student
//! life), for the accounts trying campus events out.
//!
//! While campus events are tried out (Tony, 2026-12-12: only his own
//! account), the kind is told to no one else: every public response reads
//! as it did before clubs had kinds, and this route answers 404 to any other
//! account, so the site shows campus organizers only to the listed accounts.

use axum::Json;
use axum::extract::State;
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::DbUser;
use crate::api::errors::ApiError;
use crate::api::validation::{Length, QueryParams, Validator};
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::db::read_with_retry;
use crate::schools::normalize_slug;

/// What the route answers an account that is not trying campus events out:
/// the same as a path the API does not serve.
pub const NOT_SERVED: &str = "Not Found";

/// While campus events are tried out, exactly the accounts
/// `CAMPUS_EVENTS_USER_IDS` lists see which clubs the campus runs, whatever
/// their role.
pub fn previews_campus_events(user: Uuid, listed: &[Uuid]) -> bool {
    listed.contains(&user)
}

/// The clubs a school's campus runs.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct CampusClubs {
    /// The school's approved clubs whose organizer is the campus, by id.
    pub club_ids: Vec<i64>,
}

/// The approved clubs of `school` (a slug) that its campus runs, by id.
pub async fn campus_club_ids(db: &sqlx::PgPool, school: &str) -> Result<Vec<i64>, ApiError> {
    let ids = read_with_retry(|| {
        sqlx::query_scalar::<_, i32>(
            "SELECT c.id FROM public.clubs c JOIN public.schools s ON s.id = c.school_id \
             WHERE s.slug = $1 AND c.status = 'approved' AND c.organizer_kind = 'campus' \
             ORDER BY c.id",
        )
        .bind(school)
        .fetch_all(db)
    })
    .await?;
    Ok(ids.into_iter().map(i64::from).collect())
}

#[utoipa::path(
    get,
    path = "/clubs/campus",
    tag = "clubs",
    operation_id = "list_campus_clubs_clubs_campus_get",
    summary = "List Campus Clubs",
    description = "The school's clubs its campus runs, for the accounts trying campus events out; 404 for every other account.",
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
    let club_ids = campus_club_ids(&state.db, &normalize_slug(&school)).await?;
    Ok(Json(CampusClubs { club_ids }))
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
