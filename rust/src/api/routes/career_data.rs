//! `/data/v1`: the company data, facts about career events and positions for
//! a company's own programs. The key is `Authorization: Bearer w2d_...`.

use axum::Json;
use axum::extract::State;
use axum::response::Response;

use crate::api::AppState;
use crate::api::cache_control;
use crate::api::errors::ApiError;
use crate::api::premium::api_keys::DataKey;
use crate::api::premium::data::{self, DataQuery};
use crate::api::premium::model::{
    CareerDataEventsResponse, CareerDataPositionsResponse, CareerOpenTo, CareerTopicFilter,
};
use crate::api::validation::QueryParams;

#[utoipa::path(
    get,
    path = "/data/v1/events",
    tag = "career-data",
    operation_id = "list_career_data_events",
    summary = "List Career Data Events",
    description = "Career events still on or ahead at every school, 100 a page.",
    params(
        ("topic" = inline(Option<CareerTopicFilter>), Query, nullable),
        ("school" = Option<String>, Query, nullable, max_length = 255, description = "A school's slug"),
        ("online" = Option<bool>, Query, nullable),
        ("open_to" = inline(Option<CareerOpenTo>), Query, nullable),
        ("company" = Option<String>, Query, nullable, max_length = 200, description = "A company the event names, whatever its case"),
        ("starts_after" = Option<String>, Query, nullable, format = DateTime),
        ("starts_before" = Option<String>, Query, nullable, format = DateTime),
        ("updated_after" = Option<String>, Query, nullable, format = DateTime),
        ("cursor" = Option<String>, Query, nullable, max_length = 100, description = "`next_cursor` of the page before"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CareerDataEventsResponse),
        (status = 401, description = "No key, or one that does not work"),
        (status = 402, description = "The key's company plan has ended"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
        (status = 429, description = "The key is over its minute or its month"),
    ),
    security(("HTTPBearer" = []))
)]
pub async fn list_career_data_events(
    State(state): State<AppState>,
    DataKey: DataKey,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let query = DataQuery::events(&query)?;
    let page = data::events(&state.db, &state.settings.frontend_url, &query).await?;
    Ok(cache_control::never(Json(page)))
}

#[utoipa::path(
    get,
    path = "/data/v1/positions",
    tag = "career-data",
    operation_id = "list_career_data_positions",
    summary = "List Career Data Positions",
    description = "Open career positions at every school, 100 a page.",
    params(
        ("topic" = inline(Option<CareerTopicFilter>), Query, nullable),
        ("school" = Option<String>, Query, nullable, max_length = 255, description = "A school's slug"),
        ("online" = Option<bool>, Query, nullable),
        ("open_to" = inline(Option<CareerOpenTo>), Query, nullable),
        ("company" = Option<String>, Query, nullable, max_length = 200, description = "A company the position names, whatever its case"),
        ("updated_after" = Option<String>, Query, nullable, format = DateTime),
        ("cursor" = Option<String>, Query, nullable, max_length = 100, description = "`next_cursor` of the page before"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CareerDataPositionsResponse),
        (status = 401, description = "No key, or one that does not work"),
        (status = 402, description = "The key's company plan has ended"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
        (status = 429, description = "The key is over its minute or its month"),
    ),
    security(("HTTPBearer" = []))
)]
pub async fn list_career_data_positions(
    State(state): State<AppState>,
    DataKey: DataKey,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let query = DataQuery::positions(&query)?;
    let page = data::positions(&state.db, &state.settings.frontend_url, &query).await?;
    Ok(cache_control::never(Json(page)))
}
