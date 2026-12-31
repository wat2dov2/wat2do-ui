//! Keys to the company data. A key is shown once, when it is made; what is
//! kept is its SHA-256 and its last four characters.

use std::sync::LazyLock;

use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::request::Parts;
use chrono::{DateTime, Datelike, Months, NaiveTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use super::access;
use super::memberships::{Memberships, Product};
use super::model::{PremiumAccess, PremiumApiKey, PremiumApiKeyCreated};
use crate::api::AppState;
use crate::api::auth::{bearer_token, sha256_hex};
use crate::api::errors::ApiError;
use crate::api::messages::{
    DATA_KEY_INVALID, DATA_MINUTE_LIMIT, DATA_MONTH_LIMIT, DATA_PLAN_ENDED,
    PREMIUM_API_KEY_NOT_FOUND, PREMIUM_API_KEYS_TOO_MANY, PREMIUM_COMPANY_PLAN_REQUIRED,
};
use crate::api::rate_limit::RateLimiter;
use crate::api::secrets::token_urlsafe;
use crate::controlbox::PREMIUM;

/// What every key starts with, so that one left in public is recognised.
const PREFIX: &str = "w2d_";

/// Each key's requests in a minute.
static LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(PREMIUM.data_api.rate_limit));

/// The first day of a time's month, in UTC, which usage is counted from.
fn month_of(now: DateTime<Utc>) -> chrono::NaiveDate {
    now.date_naive().with_day(1).expect("every month has a 1st")
}

/// Refuse somebody whose company plan isn't running.
async fn require_company_plan(db: &PgPool, user_id: Uuid) -> Result<(), ApiError> {
    let memberships = Memberships::of(db, user_id).await?;
    if memberships.access(Product::Company, Utc::now()) == PremiumAccess::None {
        return Err(ApiError::http(
            StatusCode::PAYMENT_REQUIRED,
            PREMIUM_COMPANY_PLAN_REQUIRED,
        ));
    }
    Ok(())
}

pub async fn list(db: &PgPool, user_id: Uuid) -> Result<Vec<PremiumApiKey>, ApiError> {
    require_company_plan(db, user_id).await?;
    Ok(sqlx::query_as(
        "SELECT k.id, k.last4, k.created_at, coalesce((SELECT sum(u.requests) \
             FROM public.premium_api_usage u WHERE u.key_id = k.id AND u.day >= $2), 0)::bigint \
             AS requests_this_month \
         FROM public.premium_api_keys k WHERE k.user_id = $1 AND k.revoked_at IS NULL \
         ORDER BY k.created_at DESC, k.id",
    )
    .bind(user_id)
    .bind(month_of(Utc::now()))
    .fetch_all(db)
    .await?)
}

/// Make a key. Those made this month count even once deleted, so nobody gets
/// a fresh month of requests by swapping keys.
pub async fn create(db: &PgPool, user_id: Uuid) -> Result<PremiumApiKeyCreated, ApiError> {
    require_company_plan(db, user_id).await?;
    let mut transaction = db.begin().await?;
    // One at a time per person, so two requests at once can't both take the last place.
    sqlx::query("SELECT 1 FROM public.users WHERE id = $1 FOR UPDATE")
        .bind(user_id)
        .execute(&mut *transaction)
        .await?;
    let made: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.premium_api_keys \
         WHERE user_id = $1 AND (revoked_at IS NULL OR created_at >= $2)",
    )
    .bind(user_id)
    .bind(month_of(Utc::now()).and_time(NaiveTime::MIN).and_utc())
    .fetch_one(&mut *transaction)
    .await?;
    if made >= PREMIUM.data_api.keys_per_month {
        return Err(ApiError::conflict(PREMIUM_API_KEYS_TOO_MANY));
    }
    let key = format!("{PREFIX}{}", token_urlsafe(32));
    let api_key = sqlx::query_as(
        "INSERT INTO public.premium_api_keys (user_id, key_sha256, last4) \
         VALUES ($1, $2, $3) \
         RETURNING id, last4, created_at, 0::bigint AS requests_this_month",
    )
    .bind(user_id)
    .bind(sha256_hex(&key))
    .bind(&key[key.len() - 4..])
    .fetch_one(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(PremiumApiKeyCreated { key, api_key })
}

/// Turn a key off. Somebody whose plan has ended can still do this.
pub async fn revoke(db: &PgPool, user_id: Uuid, key_id: Uuid) -> Result<(), ApiError> {
    let revoked = sqlx::query(
        "UPDATE public.premium_api_keys SET revoked_at = now() \
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(key_id)
    .bind(user_id)
    .execute(db)
    .await?;
    if revoked.rows_affected() == 0 {
        return Err(ApiError::not_found(PREMIUM_API_KEY_NOT_FOUND));
    }
    Ok(())
}

/// A request to the company data with a key that works, now counted against its
/// minute and its month.
pub struct DataKey;

impl FromRequestParts<AppState> for DataKey {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let invalid = || ApiError::authentication(DATA_KEY_INVALID);
        let key = bearer_token(&parts.headers)
            .filter(|key| key.starts_with(PREFIX))
            .ok_or_else(invalid)?;
        let (key_id, user_id, email): (Uuid, Uuid, String) = sqlx::query_as(
            "SELECT k.id, u.id, u.email FROM public.premium_api_keys k \
             JOIN public.users u ON u.id = k.user_id \
             WHERE k.key_sha256 = $1 AND k.revoked_at IS NULL",
        )
        .bind(sha256_hex(key))
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(invalid)?;
        if !access::open_to(state, &email) {
            return Err(invalid());
        }
        let now = Utc::now();
        let memberships = Memberships::of(&state.db, user_id).await?;
        if memberships.access(Product::Company, now) == PremiumAccess::None {
            return Err(ApiError::http(
                StatusCode::PAYMENT_REQUIRED,
                DATA_PLAN_ENDED,
            ));
        }
        LIMITER
            .check(&key_id.to_string())
            .map_err(|refusal| match refusal {
                ApiError::RateLimited { retry_after, .. } => ApiError::RateLimited {
                    detail: DATA_MINUTE_LIMIT.to_owned(),
                    retry_after,
                },
                other => other,
            })?;
        count(&state.db, key_id, now).await?;
        Ok(Self)
    }
}

/// Count one request, or refuse it when the key has used up its month.
async fn count(db: &PgPool, key_id: Uuid, now: DateTime<Utc>) -> Result<(), ApiError> {
    let month = month_of(now);
    let counted: Option<i32> = sqlx::query_scalar(
        "INSERT INTO public.premium_api_usage AS usage (key_id, day, requests) \
         SELECT $1, $2, 1 WHERE (SELECT coalesce(sum(u.requests), 0) \
             FROM public.premium_api_usage u WHERE u.key_id = $1 AND u.day >= $3) < $4 \
         ON CONFLICT (key_id, day) DO UPDATE SET requests = usage.requests + 1 \
         RETURNING requests",
    )
    .bind(key_id)
    .bind(now.date_naive())
    .bind(month)
    .bind(PREMIUM.data_api.requests_per_month)
    .fetch_optional(db)
    .await?;
    if counted.is_some() {
        return Ok(());
    }
    let next_month = (month + Months::new(1)).and_time(NaiveTime::MIN).and_utc();
    Err(ApiError::RateLimited {
        detail: DATA_MONTH_LIMIT.to_owned(),
        retry_after: (next_month - now).num_seconds().max(1).unsigned_abs(),
    })
}
