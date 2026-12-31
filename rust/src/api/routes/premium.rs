//! `/premium`: the career tier's lists, its Stripe checkout and billing, and
//! the API keys of the company data. Nobody the tier is not open to can tell
//! these routes from ones that do not exist.

use axum::Json;
use axum::extract::State;

use crate::api::AppState;
use crate::api::errors::ApiError;
use crate::api::premium::model::{
    CareerDataEvent, CareerEventsResponse, CareerPositionsResponse, CareerTopicFilter,
    PremiumApiKey, PremiumApiKeyCreated, PremiumBillingResponse, PremiumPlanRequest,
    PremiumResponse,
};
use crate::api::stripe::StripeRedirectResponse;

#[utoipa::path(
    get,
    path = "/premium",
    tag = "premium",
    operation_id = "get_premium",
    summary = "Get Premium",
    description = "The career tier as the visitor sees it: whether they are in, its prices and what its lists hold.",
    responses((status = 200, description = "Successful Response", body = PremiumResponse))
)]
pub async fn get_premium(
    State(_state): State<AppState>,
) -> Result<Json<PremiumResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    get,
    path = "/premium/events",
    tag = "premium",
    operation_id = "list_career_events",
    summary = "List Career Events",
    description = "Career events of every school the visitor can go to, theirs, online and open ones first, soonest first. Without a membership: the first few only, and none for a search or a school.",
    params(
        ("topic" = inline(Option<CareerTopicFilter>), Query, nullable),
        ("online" = Option<bool>, Query, description = "Only online events"),
        ("open" = Option<bool>, Query, description = "Only events that say another school's students may come"),
        ("school" = Option<String>, Query, nullable, max_length = 255, description = "A school's slug"),
        ("q" = Option<String>, Query, nullable, max_length = 200),
        ("page" = Option<i64>, Query, minimum = 1, maximum = 1000, description = "Page number (1-indexed)"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CareerEventsResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn list_career_events(
    State(_state): State<AppState>,
) -> Result<Json<CareerEventsResponse<'static>>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    get,
    path = "/premium/positions",
    tag = "premium",
    operation_id = "list_career_positions",
    summary = "List Career Positions",
    description = "Open career positions of every school, in the order and with the lock of `GET /premium/events`.",
    params(
        ("topic" = inline(Option<CareerTopicFilter>), Query, nullable),
        ("school" = Option<String>, Query, nullable, max_length = 255, description = "A school's slug"),
        ("q" = Option<String>, Query, nullable, max_length = 200),
        ("page" = Option<i64>, Query, minimum = 1, maximum = 1000, description = "Page number (1-indexed)"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CareerPositionsResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn list_career_positions(
    State(_state): State<AppState>,
) -> Result<Json<CareerPositionsResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    get,
    path = "/premium/data-sample",
    tag = "premium",
    operation_id = "get_career_data_sample",
    summary = "Get Career Data Sample",
    description = "One upcoming event as `GET /data/v1/events` sends it, as filled in as there is; null while there is none.",
    responses((status = 200, description = "Successful Response", body = Option<CareerDataEvent>))
)]
pub async fn get_career_data_sample(
    State(_state): State<AppState>,
) -> Result<Json<Option<CareerDataEvent>>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    post,
    path = "/premium/checkout",
    tag = "premium",
    operation_id = "start_premium_checkout",
    summary = "Start Premium Checkout",
    description = "Stripe's page to subscribe to a plan. It comes back to `/next?joined=1` once paid, else to `/next` (`/next/data` for the company plan), on the site of the school the request came from.",
    request_body = PremiumPlanRequest,
    responses(
        (status = 200, description = "Successful Response", body = StripeRedirectResponse),
        (status = 409, description = "The plan, or its other length, is running already"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn start_premium_checkout(
    State(_state): State<AppState>,
) -> Result<Json<StripeRedirectResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    get,
    path = "/premium/billing",
    tag = "premium",
    operation_id = "get_premium_billing",
    summary = "Get Premium Billing",
    description = "The visitor's plans, card and past payments, read from Stripe as they are now.",
    responses((status = 200, description = "Successful Response", body = PremiumBillingResponse))
)]
pub async fn get_premium_billing(
    State(_state): State<AppState>,
) -> Result<Json<PremiumBillingResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    post,
    path = "/premium/billing/portal",
    tag = "premium",
    operation_id = "open_premium_billing_portal",
    summary = "Open Premium Billing Portal",
    description = "A one-time link to Stripe's customer portal, to change the card or cancel. It comes back to `/profile?tab=billing`.",
    responses((status = 200, description = "Successful Response", body = StripeRedirectResponse))
)]
pub async fn open_premium_billing_portal(
    State(_state): State<AppState>,
) -> Result<Json<StripeRedirectResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    post,
    path = "/premium/billing/cancel",
    tag = "premium",
    operation_id = "cancel_premium",
    summary = "Cancel Premium",
    description = "Stop a plan at the end of the time paid for, never at once.",
    request_body = PremiumPlanRequest,
    responses(
        (status = 200, description = "Successful Response", body = PremiumBillingResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn cancel_premium(
    State(_state): State<AppState>,
) -> Result<Json<PremiumBillingResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    post,
    path = "/premium/billing/resume",
    tag = "premium",
    operation_id = "resume_premium",
    summary = "Resume Premium",
    description = "Take back a cancellation while the plan still runs.",
    request_body = PremiumPlanRequest,
    responses(
        (status = 200, description = "Successful Response", body = PremiumBillingResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn resume_premium(
    State(_state): State<AppState>,
) -> Result<Json<PremiumBillingResponse>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    get,
    path = "/premium/api-keys",
    tag = "premium",
    operation_id = "list_premium_api_keys",
    summary = "List Premium Api Keys",
    description = "The company's keys to `/data/v1`, newest first, with this month's use.",
    responses(
        (status = 200, description = "Successful Response", body = Vec<PremiumApiKey>),
        (status = 402, description = "No company plan is running"),
    )
)]
pub async fn list_premium_api_keys(
    State(_state): State<AppState>,
) -> Result<Json<Vec<PremiumApiKey>>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    post,
    path = "/premium/api-keys",
    tag = "premium",
    operation_id = "create_premium_api_key",
    summary = "Create Premium Api Key",
    description = "Make a key. This answer is the only place it is ever shown.",
    responses(
        (status = 200, description = "Successful Response", body = PremiumApiKeyCreated),
        (status = 402, description = "No company plan is running"),
        (status = 409, description = "The company made as many keys as it may"),
    )
)]
pub async fn create_premium_api_key(
    State(_state): State<AppState>,
) -> Result<Json<PremiumApiKeyCreated>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}

#[utoipa::path(
    delete,
    path = "/premium/api-keys/{key_id}",
    tag = "premium",
    operation_id = "delete_premium_api_key",
    summary = "Delete Premium Api Key",
    description = "Turn a key off at once and for good.",
    params(("key_id" = String, Path, format = Uuid)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn delete_premium_api_key(State(_state): State<AppState>) -> Result<Json<()>, ApiError> {
    Err(ApiError::not_found("Not Found"))
}
