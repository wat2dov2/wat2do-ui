//! `/premium`: the career tier's lists, its Stripe checkout and billing, and
//! the API keys of the company data. Nobody the tier is not open to can tell
//! these routes from ones that do not exist.

use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Response;
use chrono::Utc;

use super::users::no_content;
use crate::api::AppState;
use crate::api::auth::User;
use crate::api::body::{Body, Extra, Str};
use crate::api::cache_control;
use crate::api::client_ip::Peer;
use crate::api::errors::ApiError;
use crate::api::premium::access::{Customer, Visitor};
use crate::api::premium::listing::{self, ListQuery, Reader};
use crate::api::premium::memberships::{Memberships, Product};
use crate::api::premium::model::{
    CareerDataEvent, CareerDataLimits, CareerEventsResponse, CareerPositionsResponse,
    CareerTopicFilter, PremiumAccess, PremiumApiKey, PremiumApiKeyCreated, PremiumBillingResponse,
    PremiumCheckoutRequest, PremiumPlan, PremiumPlanRequest, PremiumResponse, PremiumVisitRequest,
};
use crate::api::premium::{api_keys, billing, data, links};
use crate::api::rate_limit::RateLimiter;
use crate::api::stripe::{Stripe, StripeRedirectResponse};
use crate::api::validation::{PathParams, QueryParams, Validator};
use crate::controlbox::PREMIUM;

static VISIT_LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(PREMIUM.visit_rate_limit));

/// Whose list a visitor reads.
async fn reader(state: &AppState, user: Option<User>) -> Result<Reader, ApiError> {
    let Some(user) = user else {
        return Ok(Reader {
            school_id: None,
            is_member: false,
        });
    };
    let memberships = Memberships::of(&state.db, user.id).await?;
    Ok(Reader {
        school_id: user.school_id,
        is_member: memberships.access(Product::Student, Utc::now()) == PremiumAccess::Member,
    })
}

fn incomplete() -> ApiError {
    ApiError::Internal(anyhow::anyhow!("validated body is incomplete"))
}

/// The plan a body names, once all of its fields are taken.
fn plan(mut fields: Body) -> Result<PremiumPlan, ApiError> {
    let plan = fields.required_string("plan", &Str::new().one_of(PremiumPlan::NAMES));
    fields.finish()?;
    plan.as_deref()
        .and_then(PremiumPlan::from_name)
        .ok_or_else(incomplete)
}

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
    State(state): State<AppState>,
    Visitor(user): Visitor,
) -> Result<Response, ApiError> {
    let now = Utc::now();
    let memberships = match &user {
        Some(user) => Memberships::of(&state.db, user.id).await?,
        None => Memberships::default(),
    };
    let school_id = user.as_ref().and_then(|user| user.school_id);
    let (schools, counts) = listing::counts(&state.db, school_id, now).await?;
    let limits = &PREMIUM.data_api;
    Ok(cache_control::never(Json(PremiumResponse {
        access: memberships.access(Product::Student, now),
        company_access: memberships.access(Product::Company, now),
        test_mode: Stripe::is_test_key(state.settings),
        prices: billing::prices(&state.db, user.as_ref()).await?,
        schools,
        counts,
        data_limits: CareerDataLimits {
            page_size: limits.page_size,
            per_minute: limits.rate_limit.maximum_requests as i64,
            per_month: limits.requests_per_month,
        },
    })))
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
    State(state): State<AppState>,
    Visitor(user): Visitor,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let query = ListQuery::events(&query)?;
    listing::events(&state.db, reader(&state, user).await?, &query).await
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
    State(state): State<AppState>,
    Visitor(user): Visitor,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let query = ListQuery::positions(&query)?;
    listing::positions(&state.db, reader(&state, user).await?, &query).await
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
    State(state): State<AppState>,
    Visitor(_): Visitor,
) -> Result<Response, ApiError> {
    let sample = data::sample(&state.db, &state.settings.frontend_url).await?;
    Ok(cache_control::never(Json(sample)))
}

#[utoipa::path(
    post,
    path = "/premium/visits",
    tag = "premium",
    operation_id = "record_premium_visit",
    summary = "Record Premium Visit",
    description = "Count one visit by an advertised link. The answer is the same for a code that is not ours, which counts nowhere, and nothing about the visitor is kept.",
    request_body = PremiumVisitRequest,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn record_premium_visit(
    State(state): State<AppState>,
    Visitor(_): Visitor,
    peer: Option<axum::Extension<Peer>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let peer = peer.map(|axum::Extension(Peer(peer))| peer);
    VISIT_LIMITER.check(&state.trust.client_ip(peer.as_deref(), &headers))?;
    let mut fields = Body::parse(&body, &headers, Extra::Forbid)?;
    let from = fields.required_string("from", &Str::new());
    fields.finish()?;
    links::count_visit(&state.db, &from.ok_or_else(incomplete)?).await?;
    Ok(no_content())
}

#[utoipa::path(
    post,
    path = "/premium/checkout",
    tag = "premium",
    operation_id = "start_premium_checkout",
    summary = "Start Premium Checkout",
    description = "Stripe's page to subscribe to a plan. It comes back to `/wat2offer?joined=1` once paid, else to `/wat2offer?unpaid=1` (`/data` for the company plan), on the site the request came from.",
    request_body = PremiumCheckoutRequest,
    responses(
        (status = 200, description = "Successful Response", body = StripeRedirectResponse),
        (status = 409, description = "The plan, or its other length, is running already"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn start_premium_checkout(
    State(state): State<AppState>,
    Customer(user): Customer,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let mut fields = Body::parse(&body, &headers, Extra::Forbid)?;
    let from = fields.string("from", &Str::new()).value();
    let plan = plan(fields)?;
    let url = billing::checkout_url(&state, &headers, &user, plan, from.as_deref()).await?;
    Ok(cache_control::never(Json(StripeRedirectResponse { url })))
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
    State(state): State<AppState>,
    Customer(user): Customer,
) -> Result<Response, ApiError> {
    let billing = billing::billing(&state, &user).await?;
    Ok(cache_control::never(Json(billing)))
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
    State(state): State<AppState>,
    Customer(user): Customer,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let url = billing::portal_url(&state, &headers, &user).await?;
    Ok(cache_control::never(Json(StripeRedirectResponse { url })))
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
    State(state): State<AppState>,
    Customer(user): Customer,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let plan = plan(Body::parse(&body, &headers, Extra::Forbid)?)?;
    let billing = billing::set_renewal(&state, &user, plan, false).await?;
    Ok(cache_control::never(Json(billing)))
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
    State(state): State<AppState>,
    Customer(user): Customer,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let plan = plan(Body::parse(&body, &headers, Extra::Forbid)?)?;
    let billing = billing::set_renewal(&state, &user, plan, true).await?;
    Ok(cache_control::never(Json(billing)))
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
    State(state): State<AppState>,
    Customer(user): Customer,
) -> Result<Response, ApiError> {
    let keys = api_keys::list(&state.db, user.id).await?;
    Ok(cache_control::never(Json(keys)))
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
    State(state): State<AppState>,
    Customer(user): Customer,
) -> Result<Response, ApiError> {
    let created = api_keys::create(&state.db, user.id).await?;
    Ok(cache_control::never(Json(created)))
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
pub async fn delete_premium_api_key(
    State(state): State<AppState>,
    Customer(user): Customer,
    path: PathParams,
) -> Result<Response, ApiError> {
    let mut check = Validator::default();
    let key_id = check.path(&path, "key_id").uuid();
    check.finish()?;
    api_keys::revoke(&state.db, user.id, key_id).await?;
    Ok(no_content())
}
