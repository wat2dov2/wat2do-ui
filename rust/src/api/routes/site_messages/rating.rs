//! What a visitor thinks of an answer: the thumbs under it. It is kept beside
//! the answer for the team, and changes nothing that the visitor or the AI sees.

use std::sync::LazyLock;

use anyhow::anyhow;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Response;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use super::account_id;
use crate::api::AppState;
use crate::api::auth::OptionalUser;
use crate::api::body::{Body, Extra, Str, merge_issues};
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::messages::SITE_MESSAGE_NOT_FOUND;
use crate::api::rate_limit::RateLimiter;
use crate::api::routes::users::no_content;
use crate::api::validation::{PathParams, Validator};
use crate::controlbox::SITE_MESSAGES;

const RATINGS: &[&str] = &["good", "bad"];

/// As many as messages before they are a flood, and counted apart from them.
static LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(SITE_MESSAGES.flood_limit));

#[derive(ToSchema)]
#[serde(rename_all = "lowercase")]
#[allow(dead_code)]
pub enum SiteMessageRating {
    Good,
    Bad,
}

#[derive(ToSchema)]
#[allow(dead_code)]
pub struct SiteMessageRatingUpdate {
    /// The conversation the message was sent in, which only its visitor knows.
    conversation_id: Uuid,
    /// None takes the last one back.
    #[schema(required)]
    rating: Option<SiteMessageRating>,
}

/// A validated `SiteMessageRatingUpdate`.
fn parse_rating(mut fields: Body) -> Result<(Uuid, Option<String>), ApiError> {
    let conversation_id = fields.required_uuid("conversation_id");
    if !fields.has_field("rating") {
        fields.missing("rating");
    }
    let rating = fields.string("rating", &Str::new().one_of(RATINGS)).value();
    fields.finish()?;
    let conversation_id =
        conversation_id.ok_or_else(|| ApiError::Internal(anyhow!("no conversation")))?;
    Ok((conversation_id, rating))
}

#[utoipa::path(
    put,
    path = "/site-messages/{message_id}/rating",
    tag = "site-messages",
    operation_id = "rate_site_message_site_messages__message_id__rating_put",
    summary = "Rate Site Message",
    description = "Keeps what the visitor thinks of the AI's answer to their message, in place of what they thought before.\n\n- 404 if the message is not theirs or the AI did not answer it.",
    params(("message_id" = Uuid, Path)),
    request_body = SiteMessageRatingUpdate,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn rate_site_message(
    State(state): State<AppState>,
    OptionalUser(auth_user): OptionalUser,
    ClientIp(client_ip): ClientIp,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut check = Validator::default();
    let id = check.path(&path, "message_id").uuid();
    let (conversation_id, rating) = merge_issues(
        check,
        Body::parse(&bytes, &headers, Extra::Forbid).and_then(parse_rating),
    )?;
    LIMITER.check(&client_ip)?;
    let user_id = account_id(&state.db, auth_user.as_ref()).await?;
    if !keep(&state.db, id, conversation_id, user_id, rating.as_deref()).await? {
        return Err(ApiError::not_found(SITE_MESSAGE_NOT_FOUND));
    }
    Ok(no_content())
}

/// Keeps `rating` with the answer to message `id`, or returns false when this
/// visitor has no such answer. A message sent before they signed in is theirs too.
pub(super) async fn keep(
    db: &PgPool,
    id: Uuid,
    conversation_id: Uuid,
    user_id: Option<Uuid>,
    rating: Option<&str>,
) -> sqlx::Result<bool> {
    let rated = sqlx::query(
        "UPDATE public.site_messages SET ai_answer_rating = $4 \
         WHERE id = $1 AND conversation_id = $2 AND (user_id IS NULL OR user_id = $3) \
           AND ai_answer IS NOT NULL",
    )
    .bind(id)
    .bind(conversation_id)
    .bind(user_id)
    .bind(rating)
    .execute(db)
    .await?;
    Ok(rated.rows_affected() == 1)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    const CONVERSATION: &str = "0b9f6a52-5d0c-4a39-9d8e-0c3a4f1d2e6b";

    fn parse(fields: Value) -> Result<(Uuid, Option<String>), ApiError> {
        parse_rating(Body::from_value(fields, Extra::Forbid))
    }

    #[test]
    fn a_rating_is_good_bad_or_taken_back() {
        for rating in [json!("good"), json!("bad"), Value::Null] {
            let parsed = parse(json!({"conversation_id": CONVERSATION, "rating": rating}));
            let expected = rating.as_str().map(str::to_owned);
            assert_eq!(parsed.unwrap(), (CONVERSATION.parse().unwrap(), expected));
        }
    }

    #[test]
    fn anything_else_is_refused() {
        for fields in [
            json!({"conversation_id": CONVERSATION, "rating": "great"}),
            json!({"conversation_id": CONVERSATION, "rating": true}),
            json!({"conversation_id": CONVERSATION}),
            json!({"conversation_id": "1", "rating": "good"}),
            json!({"rating": "good"}),
            json!({"conversation_id": CONVERSATION, "rating": "bad", "comment": "x"}),
        ] {
            match parse(fields.clone()) {
                Err(ApiError::RequestValidation(issues)) => assert_eq!(issues.len(), 1, "{fields}"),
                other => panic!("expected a 422 for {fields}, got {other:?}"),
            }
        }
    }
}
