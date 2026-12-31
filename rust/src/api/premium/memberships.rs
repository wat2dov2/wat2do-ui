//! What people pay for, as Stripe says it stands (`premium_memberships`).
//!
//! Stripe's webhooks only say that something changed: their payload is never
//! kept. `sync` asks Stripe for all of the customer's subscriptions and copies
//! them, each stamped with when it was asked, so an event that comes twice, late
//! or out of order leaves the same rows.

use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use super::model::{PremiumAccess, PremiumMembership, PremiumMembershipStatus, PremiumPlan};
use crate::api::AppState;
use crate::api::errors::ApiError;
use crate::api::stripe::{Stripe, WebhookEvent};
use crate::controlbox::PREMIUM;
use crate::db::read_with_retry;

/// Stripe's events that can change what somebody has.
const EVENTS: [&str; 5] = [
    "checkout.session.completed",
    "customer.subscription.updated",
    "customer.subscription.deleted",
    "invoice.paid",
    "invoice.payment_failed",
];

/// Whether membership `m` would charge its owner again.
pub const RENEWS: &str =
    "(m.ends_at IS NULL AND m.status NOT IN ('canceled', 'incomplete_expired'))";

/// What the student plans and the company plan each open.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Product {
    Student,
    Company,
}

impl PremiumPlan {
    pub const NAMES: &[&str] = &["month", "term", "company"];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Month => "month",
            Self::Term => "term",
            Self::Company => "company",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        [Self::Month, Self::Term, Self::Company]
            .into_iter()
            .find(|plan| plan.as_str() == name)
    }

    pub fn product(self) -> Product {
        match self {
            Self::Month | Self::Term => Product::Student,
            Self::Company => Product::Company,
        }
    }
}

/// One row of `premium_memberships`.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct Membership {
    pub stripe_subscription_id: String,
    pub plan: String,
    pub status: String,
    pub price_cents: i32,
    pub currency: String,
    pub current_period_end: DateTime<Utc>,
    pub ends_at: Option<DateTime<Utc>>,
    /// Since when a past-due one is unpaid.
    pub late_since: Option<DateTime<Utc>>,
    /// The link its owner came by, if Stripe was told of one.
    pub link_code: Option<String>,
}

impl Membership {
    /// A subscription as Stripe's API gives it, if it is one of ours.
    fn from_stripe(subscription: &Value) -> Option<Self> {
        let time = |value: &Value| DateTime::from_timestamp(value.as_i64()?, 0);
        // Stripe keeps the period on what is subscribed to; ours is always one thing.
        let item = &subscription["items"]["data"][0];
        let current_period_end = time(&item["current_period_end"])?;
        let status = subscription["status"].as_str()?;
        // Stripe starts the next period before it takes the payment for it.
        let late_since = match status {
            "past_due" => Some(time(&item["current_period_start"])?),
            _ => None,
        };
        let stops_at_period_end = subscription["cancel_at_period_end"] == true;
        let ends_at = time(&subscription["ended_at"])
            .or_else(|| time(&subscription["cancel_at"]))
            .or(stops_at_period_end.then_some(current_period_end));
        Some(Self {
            stripe_subscription_id: subscription["id"].as_str()?.to_owned(),
            plan: PremiumPlan::from_name(subscription["metadata"]["plan"].as_str()?)?
                .as_str()
                .to_owned(),
            status: status.to_owned(),
            price_cents: item["price"]["unit_amount"].as_i64()?.try_into().ok()?,
            currency: item["price"]["currency"].as_str()?.to_owned(),
            current_period_end,
            ends_at,
            late_since,
            link_code: subscription["metadata"]["link_code"]
                .as_str()
                .map(str::to_owned),
        })
    }

    fn product(&self) -> Option<Product> {
        PremiumPlan::from_name(&self.plan).map(PremiumPlan::product)
    }

    /// Whether Stripe still takes payments for it, or would again.
    pub fn is_running(&self) -> bool {
        matches!(
            self.status.as_str(),
            "active" | "trialing" | "past_due" | "unpaid" | "paused"
        )
    }

    /// Whether it opens its product now: paid for, or only just late.
    fn is_open(&self, now: DateTime<Utc>) -> bool {
        let paid_until = self.late_since.unwrap_or(self.current_period_end);
        matches!(self.status.as_str(), "active" | "trialing" | "past_due")
            && still_open_until(paid_until) > now
    }

    pub fn response(&self) -> Option<PremiumMembership> {
        let status = match self.status.as_str() {
            "active" | "trialing" => PremiumMembershipStatus::Active,
            "past_due" | "unpaid" | "paused" => PremiumMembershipStatus::PastDue,
            "canceled" => PremiumMembershipStatus::Canceled,
            // A first payment that never went through.
            _ => return None,
        };
        let renews = self.is_running() && self.ends_at.is_none();
        Some(PremiumMembership {
            plan: PremiumPlan::from_name(&self.plan)?,
            status,
            renews_at: renews.then_some(self.current_period_end),
            ends_at: self.ends_at,
            pay_by: self.late_since.map(still_open_until),
            price_cents: self.price_cents.into(),
            currency: self.currency.clone(),
        })
    }
}

/// When a plan that was paid until `paid_until` stops opening its product.
fn still_open_until(paid_until: DateTime<Utc>) -> DateTime<Utc> {
    paid_until + Duration::days(PREMIUM.late_payment_days)
}

/// Everything one person has or had.
#[derive(Debug, Default)]
pub struct Memberships(pub Vec<Membership>);

impl Memberships {
    pub async fn of(db: &PgPool, user_id: Uuid) -> Result<Self, ApiError> {
        let memberships = read_with_retry(|| {
            sqlx::query_as(
                "SELECT stripe_subscription_id, plan, status, price_cents, currency, \
                 current_period_end, ends_at, late_since, link_code \
                 FROM public.premium_memberships WHERE user_id = $1",
            )
            .bind(user_id)
            .fetch_all(db)
        })
        .await?;
        Ok(Self(memberships))
    }

    /// The one that counts for a product: the running one, else the last.
    pub fn current(&self, product: Product) -> Option<&Membership> {
        self.0
            .iter()
            .filter(|membership| {
                membership.product() == Some(product) && membership.response().is_some()
            })
            .max_by_key(|membership| (membership.is_running(), membership.current_period_end))
    }

    pub fn access(&self, product: Product, now: DateTime<Utc>) -> PremiumAccess {
        let open = self
            .0
            .iter()
            .any(|membership| membership.product() == Some(product) && membership.is_open(now));
        if open {
            PremiumAccess::Member
        } else {
            PremiumAccess::None
        }
    }
}

/// Somebody's customer id at Stripe, once they have one.
pub async fn customer_id(db: &PgPool, user_id: Uuid) -> Result<Option<String>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT stripe_customer_id FROM public.premium_customers WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Ask Stripe for a customer's subscriptions, keep them, and give them back as
/// Stripe did, newest first.
pub async fn sync(
    db: &PgPool,
    stripe: &Stripe<'_>,
    user_id: Uuid,
    customer_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let read_at: DateTime<Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(db)
        .await?;
    let subscriptions = stripe.subscriptions(customer_id).await?;
    for membership in subscriptions.iter().filter_map(Membership::from_stripe) {
        sqlx::query(
            "INSERT INTO public.premium_memberships AS kept (stripe_subscription_id, user_id, \
             plan, status, price_cents, currency, current_period_end, ends_at, late_since, \
             link_code, read_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, \
             (SELECT code FROM public.premium_links WHERE code = $10), $11) \
             ON CONFLICT (stripe_subscription_id) DO UPDATE SET plan = EXCLUDED.plan, \
             status = EXCLUDED.status, price_cents = EXCLUDED.price_cents, \
             currency = EXCLUDED.currency, current_period_end = EXCLUDED.current_period_end, \
             ends_at = EXCLUDED.ends_at, late_since = EXCLUDED.late_since, \
             link_code = EXCLUDED.link_code, read_at = EXCLUDED.read_at \
             WHERE kept.read_at <= EXCLUDED.read_at",
        )
        .bind(&membership.stripe_subscription_id)
        .bind(user_id)
        .bind(&membership.plan)
        .bind(&membership.status)
        .bind(membership.price_cents)
        .bind(&membership.currency)
        .bind(membership.current_period_end)
        .bind(membership.ends_at)
        .bind(membership.late_since)
        .bind(&membership.link_code)
        .bind(read_at)
        .execute(db)
        .await?;
    }
    Ok(subscriptions)
}

/// Apply one event of the platform's webhook. An error makes Stripe send it again.
pub async fn handle_webhook(state: &AppState, event: WebhookEvent) -> Result<(), ApiError> {
    if !EVENTS.contains(&event.kind.as_str()) {
        return Ok(());
    }
    let Some(customer_id) = event.object["customer"].as_str() else {
        return Ok(());
    };
    let user_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM public.premium_customers WHERE stripe_customer_id = $1",
    )
    .bind(customer_id)
    .fetch_optional(&state.db)
    .await?;
    let Some(user_id) = user_id else {
        tracing::warn!("Stripe {} names unknown customer {customer_id}", event.kind);
        return Ok(());
    };
    sync(
        &state.db,
        &Stripe::new(state.settings)?,
        user_id,
        customer_id,
    )
    .await?;
    Ok(())
}
