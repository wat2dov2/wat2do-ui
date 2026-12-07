//! `/users/me/event-filters/{school}`: the events page filters a signed-in
//! user saved as "My filters", one set per school, so they come back on every
//! device. The site owns the filter shape and normalizes a set when it reads
//! it back, so the API keeps the object as sent, within a size cap.

use axum::Json;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::DbUser;
use crate::api::body::{Body, Extra, json_first};
use crate::api::errors::ApiError;
use crate::api::json;
use crate::api::routes::users::no_content;
use crate::api::validation::{Length, PathParams, Validator};
use crate::db::read_with_retry;
use crate::schools::normalize_slug;

const SCHOOL_NOT_FOUND: &str = "School not found";

/// The largest filter set kept, as JSON text (the table's check repeats it).
pub const MAX_SAVED_EVENT_FILTERS_BYTES: usize = 8192;

/// The user's saved filters for one school; both fields are null when none are saved.
#[derive(Debug, Serialize, ToSchema, PartialEq)]
pub struct SavedEventFiltersResponse {
    #[schema(value_type = Option<std::collections::HashMap<String, serde_json::Value>>, required = true)]
    pub filters: Option<Map<String, Value>>,
    #[serde(serialize_with = "json::option_datetime")]
    #[schema(value_type = Option<String>, format = DateTime, required = true)]
    pub updated_at: Option<DateTime<Utc>>,
}

/// The filters to save for the school.
#[allow(dead_code)]
#[derive(ToSchema)]
pub struct SavedEventFiltersRequest {
    #[schema(value_type = std::collections::HashMap<String, serde_json::Value>)]
    filters: Map<String, Value>,
}

fn school_slug(path: &PathParams) -> Result<String, ApiError> {
    let mut check = Validator::default();
    let slug = normalize_slug(
        &check
            .path(path, "school")
            .string(Length::default().max(255)),
    );
    check.finish()?;
    Ok(slug)
}

/// `SavedEventFiltersRequest`: one JSON object of at most `MAX_SAVED_EVENT_FILTERS_BYTES`.
fn parse_filters(mut body: Body) -> Result<Map<String, Value>, ApiError> {
    let filters = body.required_object("filters", false);
    if let Some(filters) = &filters
        && Value::Object(filters.clone()).to_string().len() > MAX_SAVED_EVENT_FILTERS_BYTES
    {
        body.field_error(
            "filters",
            Value::Object(filters.clone()),
            &format!("saved filters must be at most {MAX_SAVED_EVENT_FILTERS_BYTES} bytes"),
        );
    }
    body.finish()?;
    Ok(filters.unwrap_or_default())
}

/// The school's id, or a 404 for a slug no school has.
async fn school_id(db: &PgPool, slug: &str) -> Result<i32, ApiError> {
    read_with_retry(|| {
        sqlx::query_scalar::<_, i32>("SELECT id FROM public.schools WHERE slug = $1 LIMIT 1")
            .bind(slug)
            .fetch_optional(db)
    })
    .await?
    .ok_or_else(|| ApiError::http(StatusCode::NOT_FOUND, SCHOOL_NOT_FOUND))
}

async fn saved_filters(
    db: &PgPool,
    user_id: Uuid,
    school_id: i32,
) -> Result<SavedEventFiltersResponse, ApiError> {
    let row: Option<(Value, DateTime<Utc>)> = read_with_retry(|| {
        sqlx::query_as(
            "SELECT filters, updated_at FROM public.user_saved_event_filters \
             WHERE user_id = $1 AND school_id = $2",
        )
        .bind(user_id)
        .bind(school_id)
        .fetch_optional(db)
    })
    .await?;
    Ok(match row {
        Some((Value::Object(filters), updated_at)) => SavedEventFiltersResponse {
            filters: Some(filters),
            updated_at: Some(updated_at),
        },
        _ => SavedEventFiltersResponse {
            filters: None,
            updated_at: None,
        },
    })
}

async fn save_filters(
    db: &PgPool,
    user_id: Uuid,
    school_id: i32,
    filters: Map<String, Value>,
) -> Result<SavedEventFiltersResponse, ApiError> {
    let (filters, updated_at): (Value, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO public.user_saved_event_filters (user_id, school_id, filters) \
         VALUES ($1, $2, $3) \
         ON CONFLICT (user_id, school_id) DO UPDATE \
         SET filters = EXCLUDED.filters, updated_at = now() \
         RETURNING filters, updated_at",
    )
    .bind(user_id)
    .bind(school_id)
    .bind(Value::Object(filters))
    .fetch_one(db)
    .await?;
    Ok(SavedEventFiltersResponse {
        filters: match filters {
            Value::Object(filters) => Some(filters),
            _ => None,
        },
        updated_at: Some(updated_at),
    })
}

async fn forget_filters(db: &PgPool, user_id: Uuid, slug: &str) -> Result<(), ApiError> {
    sqlx::query(
        "DELETE FROM public.user_saved_event_filters \
         WHERE user_id = $1 AND school_id = (SELECT id FROM public.schools WHERE slug = $2)",
    )
    .bind(user_id)
    .bind(slug)
    .execute(db)
    .await?;
    Ok(())
}

#[utoipa::path(
    get,
    path = "/users/me/event-filters/{school}",
    tag = "users",
    operation_id = "get_my_event_filters_users_me_event_filters__school__get",
    summary = "Get My Event Filters",
    description = "The events page filters the user saved for the school; null when none are saved.\n\n- 404 if no school has the slug.",
    params(("school" = String, Path)),
    responses(
        (status = 200, description = "Successful Response", body = SavedEventFiltersResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn get_my_event_filters(
    State(state): State<AppState>,
    DbUser(user): DbUser,
    path: PathParams,
) -> Result<Json<SavedEventFiltersResponse>, ApiError> {
    let school = school_id(&state.db, &school_slug(&path)?).await?;
    Ok(Json(saved_filters(&state.db, user.id, school).await?))
}

#[utoipa::path(
    put,
    path = "/users/me/event-filters/{school}",
    tag = "users",
    operation_id = "save_my_event_filters_users_me_event_filters__school__put",
    summary = "Save My Event Filters",
    description = "Save the user's events page filters for the school, replacing any saved before.\n\n- 404 if no school has the slug.",
    params(("school" = String, Path)),
    request_body = SavedEventFiltersRequest,
    responses(
        (status = 200, description = "Successful Response", body = SavedEventFiltersResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn save_my_event_filters(
    State(state): State<AppState>,
    request: Request,
) -> Result<Json<SavedEventFiltersResponse>, ApiError> {
    let (mut parts, bytes) = json_first(request).await?;
    let DbUser(user) = DbUser::from_request_parts(&mut parts, &state).await?;
    let path = PathParams::from_request_parts(&mut parts, &state).await?;
    let slug = school_slug(&path)?;
    let filters = parse_filters(Body::parse(&bytes, &parts.headers, Extra::Forbid)?)?;
    let school = school_id(&state.db, &slug).await?;
    Ok(Json(
        save_filters(&state.db, user.id, school, filters).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/users/me/event-filters/{school}",
    tag = "users",
    operation_id = "delete_my_event_filters_users_me_event_filters__school__delete",
    summary = "Delete My Event Filters",
    description = "Forget the user's saved filters for the school; forgetting none changes nothing.",
    params(("school" = String, Path)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn delete_my_event_filters(
    State(state): State<AppState>,
    DbUser(user): DbUser,
    path: PathParams,
) -> Result<Response, ApiError> {
    forget_filters(&state.db, user.id, &school_slug(&path)?).await?;
    Ok(no_content())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn issues(value: Value) -> Value {
        match parse_filters(Body::from_value(value, Extra::Forbid)) {
            Err(ApiError::RequestValidation(issues)) => json!(issues),
            other => panic!("expected a 422, got {other:?}"),
        }
    }

    #[test]
    fn a_filter_object_is_kept_as_sent() {
        let filters =
            json!({"locations": ["SLC"], "freeFoodOnCampus": true, "dateFilter": "thisWeek"});
        let parsed =
            parse_filters(Body::from_value(json!({"filters": filters}), Extra::Forbid)).unwrap();
        assert_eq!(Value::Object(parsed), filters);
    }

    #[test]
    fn only_one_bounded_object_is_accepted() {
        assert_eq!(issues(json!({}))[0]["type"], "missing");
        assert_eq!(issues(json!({"filters": null}))[0]["type"], "dict_type");
        assert_eq!(issues(json!({"filters": ["SLC"]}))[0]["type"], "dict_type");
        let extra = issues(json!({"filters": {}, "user_id": "x"}));
        assert_eq!(extra[0]["type"], "extra_forbidden");
        assert_eq!(extra[0]["loc"], json!(["body", "user_id"]));
        let huge =
            issues(json!({"filters": {"locations": ["x".repeat(MAX_SAVED_EVENT_FILTERS_BYTES)]}}));
        assert_eq!(huge[0]["type"], "value_error");
        assert_eq!(huge[0]["loc"], json!(["body", "filters"]));
    }

    #[test]
    fn nothing_saved_reads_as_nulls() {
        let none = SavedEventFiltersResponse {
            filters: None,
            updated_at: None,
        };
        assert_eq!(
            serde_json::to_value(&none).unwrap(),
            json!({"filters": null, "updated_at": null})
        );
    }
}

/// The saved filters against a real Postgres loaded with our schema; it runs
/// only when `WAT2DO_TEST_DATABASE_URL` is set (CI's "Rust database tests" job).
#[cfg(test)]
mod database_tests {
    use super::*;
    use crate::api::test_database::database;
    use serde_json::json;

    #[tokio::test]
    async fn filters_are_saved_replaced_and_forgotten_per_school() {
        let Some(db) = database() else { return };
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO public.users (id, email, auth_id, full_name) VALUES ($1, $2, $3, 'Reader')",
        )
        .bind(id)
        .bind(format!("reader-{}@example.com", id.simple()))
        .bind(id.to_string())
        .execute(&db)
        .await
        .unwrap();
        let school: i32 = sqlx::query_scalar("SELECT id FROM public.schools ORDER BY id LIMIT 1")
            .fetch_one(&db)
            .await
            .unwrap();
        let slug: String = sqlx::query_scalar("SELECT slug FROM public.schools WHERE id = $1")
            .bind(school)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(school_id(&db, &slug).await.unwrap(), school);
        assert!(school_id(&db, "no-such-school").await.is_err());

        let empty = saved_filters(&db, id, school).await.unwrap();
        assert_eq!(empty.filters, None);
        assert_eq!(empty.updated_at, None);

        let first = json!({"locations": ["SLC"]}).as_object().unwrap().clone();
        let saved = save_filters(&db, id, school, first.clone()).await.unwrap();
        assert_eq!(saved.filters, Some(first));
        let second = json!({"featured": true}).as_object().unwrap().clone();
        save_filters(&db, id, school, second.clone()).await.unwrap();
        let read = saved_filters(&db, id, school).await.unwrap();
        assert_eq!(read.filters, Some(second));
        assert!(read.updated_at.is_some());

        forget_filters(&db, id, &slug).await.unwrap();
        assert_eq!(saved_filters(&db, id, school).await.unwrap().filters, None);
        // The table refuses anything but an object.
        assert!(
            sqlx::query(
                "INSERT INTO public.user_saved_event_filters (user_id, school_id, filters) \
                 VALUES ($1, $2, '[]'::jsonb)",
            )
            .bind(id)
            .bind(school)
            .execute(&db)
            .await
            .is_err()
        );
    }
}
