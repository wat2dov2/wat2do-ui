//! Paying for the career tier: Stripe's checkout page, its customer portal,
//! and what the Billing tab shows. Everything about money is asked of Stripe
//! when it is needed; no card detail is ever stored.

use std::sync::LazyLock;

use axum::http::HeaderMap;
use chrono::DateTime;
use serde_json::{Value, json};
use sqlx::PgPool;

use super::memberships::{self, Membership, Memberships, Product};
use super::model::{
    PremiumBillingResponse, PremiumCard, PremiumInvoice, PremiumPlan, PremiumPrices,
};
use super::{access, links};
use crate::api::AppState;
use crate::api::auth::{User, sha256_hex};
use crate::api::errors::ApiError;
use crate::api::messages::{
    PREMIUM_NO_BILLING, PREMIUM_PAYMENTS_OFF, PREMIUM_PLAN_NOT_RUNNING, PREMIUM_PLAN_RUNNING,
};
use crate::api::rate_limit::RateLimiter;
use crate::api::secrets::token_urlsafe;
use crate::api::stripe::Stripe;
use crate::controlbox::{PREMIUM, TICKETING};
use crate::schools;

static LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(PREMIUM.billing_rate_limit));

/// The student membership's page, and the company data's.
const PAGE: &str = "/wat2offer";
const DATA_PAGE: &str = "/data";

/// Where somebody without a school pays from, as `schools.country` defaults to.
const DEFAULT_COUNTRY: &str = "CA";

/// Stripe, for one person's request. While only the preview accounts can see
/// the tier it takes payments with a test key alone, so no card is charged.
fn stripe<'a>(state: &'a AppState, user: &User) -> Result<Stripe<'a>, ApiError> {
    if state.settings.stripe_secret_key.is_empty()
        || !(state.premium_open || Stripe::is_test_key(state.settings))
    {
        return Err(ApiError::validation(PREMIUM_PAYMENTS_OFF));
    }
    LIMITER.check(&user.id.to_string())?;
    Stripe::new(state.settings)
}

/// The prices in the currency of the person's school's country.
pub async fn prices(db: &PgPool, user: Option<&User>) -> Result<PremiumPrices, ApiError> {
    let country: Option<String> =
        sqlx::query_scalar("SELECT country FROM public.schools WHERE id = $1")
            .bind(user.and_then(|user| user.school_id))
            .fetch_optional(db)
            .await?;
    let country = country.as_deref().unwrap_or(DEFAULT_COUNTRY);
    let currency = TICKETING
        .currency_by_country
        .get(country)
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("no currency for {country}")))?;
    Ok(PremiumPrices {
        currency: currency.clone(),
        month_cents: PREMIUM.prices.month_cents,
        term_cents: PREMIUM.prices.term_cents,
        term_months: PREMIUM.prices.term_months,
        company_month_cents: PREMIUM.prices.company_month_cents,
    })
}

/// Stripe's page to subscribe to a plan. Somebody who has the plan, or its
/// other length, is refused, and a page they opened earlier for it stops
/// working, so nobody pays for one thing twice. `from` is the code of the link
/// they came by.
pub async fn checkout_url(
    state: &AppState,
    headers: &HeaderMap,
    user: &User,
    plan: PremiumPlan,
    from: Option<&str>,
) -> Result<String, ApiError> {
    let stripe = stripe(state, user)?;
    let link_code = match from {
        Some(code) => links::known(&state.db, code).await?,
        None => None,
    };
    let customer_id = customer(state, &stripe, user).await?;
    // One page at a time per person: a second click waits here until the first
    // has its page, and then closes that one. Released at the end of this function.
    let mut turn = state.db.begin().await?;
    sqlx::query("SELECT 1 FROM public.premium_customers WHERE user_id = $1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *turn)
        .await?;
    memberships::sync(&state.db, &stripe, user.id, &customer_id).await?;
    let memberships = Memberships::of(&state.db, user.id).await?;
    if memberships
        .current(plan.product())
        .is_some_and(Membership::is_running)
    {
        return Err(ApiError::conflict(PREMIUM_PLAN_RUNNING));
    }
    for session in stripe.open_checkout_sessions(&customer_id).await? {
        let opened_for = session["metadata"]["plan"]
            .as_str()
            .and_then(PremiumPlan::from_name);
        if let (Some(id), Some(opened_for)) = (session["id"].as_str(), opened_for)
            && opened_for.product() == plan.product()
        {
            stripe.expire_checkout_session(id).await?;
        }
    }
    let mut prices = prices(&state.db, Some(user)).await?;
    // Stripe bills one customer in one currency, wherever they study later.
    if let Some(paid) = memberships.0.iter().find(|paid| paid.is_running()) {
        prices.currency.clone_from(&paid.currency);
    }
    let site = access::site(state, headers, user).await?;
    let params = checkout_params(plan, link_code, &prices, &customer_id, user, &site);
    let key = format!("premium-checkout-{}", token_urlsafe(12));
    let session = stripe.create_checkout_session(None, &params, &key).await?;
    turn.rollback().await?;
    Ok(session.url)
}

/// The person's customer at Stripe, made on first use.
async fn customer(state: &AppState, stripe: &Stripe<'_>, user: &User) -> Result<String, ApiError> {
    if let Some(id) = memberships::customer_id(&state.db, user.id).await? {
        return Ok(id);
    }
    let id = stripe.create_customer(user.id, &user.email).await?;
    // Two first checkouts at once: both go on with the one that was kept.
    Ok(sqlx::query_scalar(
        "INSERT INTO public.premium_customers AS kept (user_id, stripe_customer_id) \
         VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE \
         SET stripe_customer_id = kept.stripe_customer_id RETURNING stripe_customer_id",
    )
    .bind(user.id)
    .bind(id)
    .fetch_one(&state.db)
    .await?)
}

fn checkout_params(
    plan: PremiumPlan,
    link_code: Option<&str>,
    prices: &PremiumPrices,
    customer_id: &str,
    user: &User,
    site: &str,
) -> Value {
    let (cents, months, name, page) = match plan {
        PremiumPlan::Month => (prices.month_cents, 1, &PREMIUM.product_name, PAGE),
        PremiumPlan::Term => (
            prices.term_cents,
            prices.term_months,
            &PREMIUM.product_name,
            PAGE,
        ),
        PremiumPlan::Company => (
            prices.company_month_cents,
            1,
            &PREMIUM.company_product_name,
            DATA_PAGE,
        ),
    };
    let mut metadata = json!({"plan": plan.as_str()});
    if let Some(code) = link_code {
        metadata["link_code"] = code.into();
    }
    json!({
        "mode": "subscription",
        "payment_method_types": ["card"],
        "customer": customer_id,
        "client_reference_id": user.id.to_string(),
        "line_items": [{
            "quantity": 1,
            "price_data": {
                "currency": prices.currency,
                "unit_amount": cents,
                "recurring": {"interval": "month", "interval_count": months},
                "product_data": {"name": name},
            },
        }],
        "metadata": metadata,
        "subscription_data": {"metadata": metadata},
        "success_url": format!("{site}{page}?joined=1"),
        "cancel_url": format!("{site}{page}?unpaid=1"),
    })
}

/// What the Billing tab shows, as Stripe has it now.
pub async fn billing(state: &AppState, user: &User) -> Result<PremiumBillingResponse, ApiError> {
    let Some(customer_id) = memberships::customer_id(&state.db, user.id).await? else {
        return Ok(PremiumBillingResponse {
            membership: None,
            company: None,
            card: None,
            invoices: Vec::new(),
        });
    };
    let stripe = stripe(state, user)?;
    let (subscriptions, customer, invoices, charges) = tokio::try_join!(
        memberships::sync(&state.db, &stripe, user.id, &customer_id),
        stripe.customer(&customer_id),
        stripe.invoices(&customer_id),
        stripe.charges(&customer_id),
    )?;
    let memberships = Memberships::of(&state.db, user.id).await?;
    let current = |product| memberships.current(product).and_then(Membership::response);
    Ok(PremiumBillingResponse {
        membership: current(Product::Student),
        company: current(Product::Company),
        card: card(&memberships, &subscriptions, &customer),
        invoices: invoices
            .iter()
            .filter_map(|invoice| paid_or_due(invoice, &memberships, &charges))
            .collect(),
    })
}

/// The card the next payment is taken from: a running plan's own, else the customer's.
fn card(
    memberships: &Memberships,
    subscriptions: &[Value],
    customer: &Value,
) -> Option<PremiumCard> {
    let running = |subscription: &&Value| {
        memberships.0.iter().any(|membership| {
            membership.is_running() && subscription["id"] == membership.stripe_subscription_id
        })
    };
    subscriptions
        .iter()
        .filter(running)
        .map(|subscription| &subscription["default_payment_method"])
        .chain([&customer["invoice_settings"]["default_payment_method"]])
        .find_map(|payment_method| {
            let card = &payment_method["card"];
            Some(PremiumCard {
                brand: card["brand"].as_str()?.to_owned(),
                last4: card["last4"].as_str()?.to_owned(),
                exp: format!(
                    "{:02}/{:02}",
                    card["exp_month"].as_i64()?,
                    card["exp_year"].as_i64()? % 100
                ),
            })
        })
}

/// One invoice as the Billing tab lists it: what it was for is on its
/// subscription, and what was given back on the charges that paid it.
fn paid_or_due(
    invoice: &Value,
    memberships: &Memberships,
    charges: &[Value],
) -> Option<PremiumInvoice> {
    let subscription_id = &invoice["parent"]["subscription_details"]["subscription"];
    let plan = memberships
        .0
        .iter()
        .find(|membership| *subscription_id == membership.stripe_subscription_id)
        .and_then(|membership| PremiumPlan::from_name(&membership.plan));
    let refunded_cents = charges
        .iter()
        .filter(|charge| {
            let payments = invoice["payments"]["data"].as_array();
            charge["payment_intent"].is_string()
                && payments.is_some_and(|payments| {
                    payments.iter().any(|payment| {
                        payment["payment"]["payment_intent"] == charge["payment_intent"]
                    })
                })
        })
        .filter_map(|charge| charge["amount_refunded"].as_i64())
        .sum();
    let status = match invoice["status"].as_str()? {
        "paid" if refunded_cents > 0 && refunded_cents >= invoice["amount_paid"].as_i64()? => {
            "refunded"
        }
        "paid" => "paid",
        "void" => "void",
        "open" | "uncollectible" => "open",
        // A draft is Stripe's own, not yet asked for.
        _ => return None,
    };
    Some(PremiumInvoice {
        date: DateTime::from_timestamp(invoice["created"].as_i64()?, 0)?,
        plan,
        amount_cents: invoice["total"].as_i64()?,
        refunded_cents,
        currency: invoice["currency"].as_str()?.to_owned(),
        status: status.to_owned(),
        url: invoice["hosted_invoice_url"].as_str().map(str::to_owned),
    })
}

/// A one-time link to Stripe's portal, which comes back to the Billing tab.
pub async fn portal_url(
    state: &AppState,
    headers: &HeaderMap,
    user: &User,
) -> Result<String, ApiError> {
    let customer_id = memberships::customer_id(&state.db, user.id)
        .await?
        .ok_or_else(|| ApiError::validation(PREMIUM_NO_BILLING))?;
    let stripe = stripe(state, user)?;
    let site = access::site(state, headers, user).await?;
    let configuration_id = portal_configuration(&stripe, &state.settings.frontend_url).await?;
    let return_url = format!("{site}/profile?tab=billing");
    stripe
        .billing_portal(&customer_id, &configuration_id, &return_url)
        .await
}

/// What the portal lets somebody do: change their card, see their invoices,
/// and stop a plan at the end of the time paid for. A plan is changed on our
/// own page, which knows which of them go together.
fn portal_settings(frontend_url: &str) -> Value {
    json!({
        "business_profile": {"privacy_policy_url": format!("{frontend_url}/data-policy")},
        "features": {
            "payment_method_update": {"enabled": true},
            "invoice_history": {"enabled": true},
            "subscription_cancel": {"enabled": true, "mode": "at_period_end"},
            "subscription_update": {"enabled": false},
            "customer_update": {"enabled": false},
        },
    })
}

/// The id of Stripe's copy of `portal_settings`, made on first use. Its
/// metadata carries their hash, so changed settings make a copy of their own.
async fn portal_configuration(stripe: &Stripe<'_>, frontend_url: &str) -> Result<String, ApiError> {
    let mut params = portal_settings(&schools::frontend_url(frontend_url, None)?);
    let hash = sha256_hex(&params.to_string());
    let metadata = json!({"wat2do": "career-tier", "settings": hash});
    let made = stripe.portal_configurations().await?;
    let ours = made
        .iter()
        .find(|configuration| configuration["metadata"] == metadata)
        .and_then(|configuration| configuration["id"].as_str());
    if let Some(id) = ours {
        return Ok(id.to_owned());
    }
    params["metadata"] = metadata;
    // The same key for two first clicks at once, so Stripe makes one.
    let key = format!("portal-configuration-{hash}");
    stripe.create_portal_configuration(&params, &key).await
}

/// Stop a plan at the end of the time paid for, or take that back while it runs.
pub async fn set_renewal(
    state: &AppState,
    user: &User,
    plan: PremiumPlan,
    renews: bool,
) -> Result<PremiumBillingResponse, ApiError> {
    let not_running = || ApiError::validation(PREMIUM_PLAN_NOT_RUNNING);
    let stripe = stripe(state, user)?;
    let customer_id = memberships::customer_id(&state.db, user.id)
        .await?
        .ok_or_else(not_running)?;
    let subscriptions = memberships::sync(&state.db, &stripe, user.id, &customer_id).await?;
    let memberships = Memberships::of(&state.db, user.id).await?;
    let membership = memberships
        .current(plan.product())
        .filter(|membership| membership.is_running())
        .ok_or_else(not_running)?;
    if renews != membership.ends_at.is_none() {
        let id = &membership.stripe_subscription_id;
        let subscription = subscriptions
            .iter()
            .find(|subscription| subscription["id"] == *id)
            .ok_or_else(not_running)?;
        // The portal can set the stop as a date, which is taken back as a date.
        let change = if !renews {
            json!({"cancel_at_period_end": true})
        } else if subscription["cancel_at_period_end"] == true {
            json!({"cancel_at_period_end": false})
        } else {
            json!({"cancel_at": ""})
        };
        stripe.change_subscription(id, &change).await?;
    }
    billing(state, user).await
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    fn user() -> User {
        User {
            id: Uuid::nil(),
            email: "maya@example.com".into(),
            role: "user".into(),
            school_id: None,
            school: None,
        }
    }

    fn prices() -> PremiumPrices {
        PremiumPrices {
            currency: "usd".into(),
            month_cents: 500,
            term_cents: 1200,
            term_months: 4,
            company_month_cents: 9900,
        }
    }

    #[test]
    fn each_plan_is_one_subscription_that_comes_back_to_its_own_page() {
        let site = "https://uwaterloo.wat2do.io";
        for (plan, cents, months, page) in [
            (PremiumPlan::Month, 500, 1, "/wat2offer"),
            (PremiumPlan::Term, 1200, 4, "/wat2offer"),
            (PremiumPlan::Company, 9900, 1, "/data"),
        ] {
            let params = checkout_params(plan, None, &prices(), "cus_1", &user(), site);
            let price = &params["line_items"][0]["price_data"];
            assert_eq!(params["mode"], "subscription");
            assert_eq!(price["unit_amount"], cents);
            assert_eq!(price["currency"], "usd");
            assert_eq!(price["recurring"]["interval"], "month");
            assert_eq!(price["recurring"]["interval_count"], months);
            assert_eq!(
                params["subscription_data"]["metadata"],
                json!({"plan": plan.as_str()})
            );
            assert_eq!(params["success_url"], format!("{site}{page}?joined=1"));
            assert_eq!(params["cancel_url"], format!("{site}{page}?unpaid=1"));
        }
    }

    #[test]
    fn an_invoice_shows_what_the_customer_can_do_with_it() {
        let read = |status: &str| {
            let invoice = json!({
                "created": 1_800_000_000, "total": 500, "amount_paid": 500, "currency": "cad",
                "status": status, "hosted_invoice_url": "https://invoice.stripe.com/i/1",
            });
            paid_or_due(&invoice, &Memberships::default(), &[])
        };
        assert_eq!(read("paid").unwrap().status, "paid");
        assert_eq!(read("uncollectible").unwrap().status, "open");
        assert_eq!(read("void").unwrap().status, "void");
        assert!(read("draft").is_none());
    }
}
