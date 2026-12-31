//! Stripe's webhooks, trusted only with a valid signature: `/webhooks/stripe`
//! for club tickets (Connect events, whose emails go out after the answer
//! Stripe waits for) and `/webhooks/stripe/premium` for the career tier.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use serde_json::{Value, json};

use crate::api::AppState;
use crate::api::errors::ApiError;
use crate::api::premium::memberships;
use crate::api::stripe::{self, WebhookEvent};
use crate::api::tickets::admission;

#[utoipa::path(
    post,
    path = "/webhooks/stripe",
    tag = "webhooks",
    operation_id = "receive_stripe_event_webhooks_stripe_post",
    summary = "Receive Stripe Event",
    description = "Stripe Connect events for club tickets: paid and expired checkouts, and account updates.",
    responses((status = 200, description = "Successful Response", body = Object))
)]
pub async fn receive_stripe_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Bytes,
) -> Result<Json<Value>, ApiError> {
    let event = verified(&state.settings.stripe_webhook_secret, &headers, &payload)?;
    admission::handle_webhook(&state, event).await?;
    Ok(Json(json!({"received": true})))
}

#[utoipa::path(
    post,
    path = "/webhooks/stripe/premium",
    tag = "webhooks",
    operation_id = "receive_stripe_premium_event_webhooks_stripe_premium_post",
    summary = "Receive Stripe Premium Event",
    description = "The platform account's events for the career tier: finished checkouts, and changed, paid and unpaid subscriptions.",
    responses((status = 200, description = "Successful Response", body = Object))
)]
pub async fn receive_stripe_premium_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    payload: Bytes,
) -> Result<Json<Value>, ApiError> {
    let secret = &state.settings.stripe_premium_webhook_secret;
    let event = verified(secret, &headers, &payload)?;
    memberships::handle_webhook(&state, event).await?;
    Ok(Json(json!({"received": true})))
}

fn verified(secret: &str, headers: &HeaderMap, payload: &[u8]) -> Result<WebhookEvent, ApiError> {
    let signature = headers
        .get("stripe-signature")
        .and_then(|value| value.to_str().ok());
    stripe::verified_event(secret, payload, signature, chrono::Utc::now().timestamp())
}
