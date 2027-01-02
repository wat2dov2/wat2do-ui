//! The brake on what the AI costs.
//!
//! The Claude API does not say how much of our credit is left, so we count what
//! every request costs. The count is in the database, where a restart never
//! resets it. The most a request can cost is set aside before it is sent, and
//! its price takes that place once the response says what it used. A request
//! that fails, or that nobody waits for, leaves the whole of it: the count can
//! be too high, but never too low.

use anthropic::types::messages::{MessageCreateParams, Usage};
use anyhow::Result;
use chrono::{Datelike, Months, NaiveDate};
use sqlx::PgPool;

use crate::controlbox::SITE_MESSAGES;

/// A dollar in the unit of the count. A token's price in it is its model's
/// price for a million of them in dollars.
const MICRO_DOLLARS: i64 = 1_000_000;

/// What the requests for one answer are paid from.
pub enum Credit<'a> {
    /// The credit of our account, counted on the UTC `day` of the answer.
    Ours { db: &'a PgPool, day: NaiveDate },
    /// Enough for any test of an answer without a database.
    #[cfg(test)]
    Endless,
}

/// The limit that one more request could pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Spent {
    Day,
    Month,
}

impl std::fmt::Display for Spent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let credit = &SITE_MESSAGES.ai.credit;
        write!(
            f,
            "the brake on the AI's cost is on, as one more request could "
        )?;
        match self {
            Self::Day => write!(f, "pass ${} a day", credit.maximum_dollars_per_day),
            Self::Month => write!(
                f,
                "leave less than ${} of the month's ${}",
                credit.stop_with_dollars_left, credit.dollars
            ),
        }
    }
}

impl std::error::Error for Spent {}

impl Credit<'_> {
    /// Sets aside the most `request` can cost and returns it, or fails with the
    /// limit ([`Spent`]) it could pass. The first one of an answer counts the answer.
    pub async fn reserve(&self, request: &MessageCreateParams, is_first: bool) -> Result<i64> {
        let most = most(request)?;
        match self {
            Self::Ours { db, day } => reserve(db, *day, most, is_first).await??,
            #[cfg(test)]
            Self::Endless => {}
        }
        Ok(most)
    }

    /// Puts the price of what a request used in the place of what was `reserved` for it.
    pub async fn settle(&self, reserved: i64, usage: &Usage) -> Result<()> {
        match self {
            Self::Ours { db, day } => settle(db, *day, reserved, price(usage)).await?,
            #[cfg(test)]
            Self::Endless => {}
        }
        Ok(())
    }
}

/// The most `request` can cost: a token is never less than one byte of it, and
/// writing to the cache is the dearest way to send one.
fn most(request: &MessageCreateParams) -> Result<i64> {
    let sent = serde_json::to_vec(request)?.len();
    let prices = SITE_MESSAGES.ai.prices();
    let written = request.max_tokens as f64 * prices.output;
    Ok((sent as f64 * prices.cache_write + written).ceil() as i64)
}

/// What a request cost that used `usage`.
fn price(usage: &Usage) -> i64 {
    let prices = SITE_MESSAGES.ai.prices();
    let cache_read = usage.cache_read_input_tokens.unwrap_or_default();
    let cache_write = usage.cache_creation_input_tokens.unwrap_or_default();
    let price = usage.input_tokens as f64 * prices.input
        + cache_read as f64 * prices.cache_read
        + cache_write as f64 * prices.cache_write
        + usage.output_tokens as f64 * prices.output;
    price.ceil() as i64
}

/// The first day whose cost comes out of the same credit as `day`'s. The credit
/// renews in the course of a day, so that day counts for both months.
fn credit_start(day: NaiveDate) -> NaiveDate {
    let renews_on = SITE_MESSAGES.ai.credit.renews_on_day;
    let month = if day.day() > renews_on {
        day
    } else {
        day - Months::new(1)
    };
    month
        .with_day(renews_on)
        .expect("every month has the day the credit renews on")
}

/// Adds `cost` to `day`, or says which limit that could pass: the month's, which
/// takes longer to lift, before the day's. However many ask at once, each one
/// waits for the days of its month and counts what
/// those before it have added. Only at midnight one that still counts on the old
/// day can miss those that make the new day's row at that very moment, a few
/// cents that the dollars left over have room for.
async fn reserve(
    db: &PgPool,
    day: NaiveDate,
    cost: i64,
    is_first: bool,
) -> sqlx::Result<Result<(), Spent>> {
    let credit = &SITE_MESSAGES.ai.credit;
    let (is_reserved, is_month_spent): (bool, bool) = sqlx::query_as(
        "WITH month AS MATERIALIZED ( \
             SELECT day, spent_micro_dollars AS spent FROM public.site_message_ai_days \
             WHERE day BETWEEN $2::date AND $2::date + interval '1 month' \
             ORDER BY day FOR UPDATE), \
         others AS MATERIALIZED ( \
             SELECT coalesce(sum(spent), 0)::bigint AS spent FROM month WHERE day <> $1::date), \
         reserved AS ( \
             INSERT INTO public.site_message_ai_days AS today (day, answers, spent_micro_dollars) \
             SELECT $1::date, 1, $3::bigint FROM others \
             WHERE $3::bigint <= $4::bigint AND others.spent + $3::bigint <= $5::bigint \
             ON CONFLICT (day) DO UPDATE SET \
                 answers = today.answers + $6::integer, \
                 spent_micro_dollars = today.spent_micro_dollars + $3::bigint \
             WHERE today.spent_micro_dollars + $3::bigint <= $4::bigint \
                 AND (SELECT spent FROM others) + today.spent_micro_dollars + $3::bigint <= $5::bigint \
             RETURNING day) \
         SELECT EXISTS (SELECT 1 FROM reserved), \
             (SELECT coalesce(sum(spent), 0) FROM month) + $3::bigint > $5::bigint",
    )
    .bind(day)
    .bind(credit_start(day))
    .bind(cost)
    .bind(credit.maximum_dollars_per_day * MICRO_DOLLARS)
    .bind((credit.dollars - credit.stop_with_dollars_left) * MICRO_DOLLARS)
    .bind(i32::from(is_first))
    .fetch_one(db)
    .await?;
    Ok(if is_reserved {
        Ok(())
    } else if is_month_spent {
        Err(Spent::Month)
    } else {
        Err(Spent::Day)
    })
}

async fn settle(db: &PgPool, day: NaiveDate, reserved: i64, price: i64) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE public.site_message_ai_days \
         SET spent_micro_dollars = spent_micro_dollars - $2 + $3 WHERE day = $1",
    )
    .bind(day)
    .bind(reserved)
    .bind(price)
    .execute(db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn usage(input: i64, cache_read: i64, cache_write: i64, output: i64) -> Usage {
        serde_json::from_value(json!({
            "input_tokens": input, "cache_read_input_tokens": cache_read,
            "cache_creation_input_tokens": cache_write, "output_tokens": output,
        }))
        .unwrap()
    }

    #[test]
    fn an_answer_costs_what_its_tokens_cost() {
        // One of the first live answers: 2.28 cents.
        assert_eq!(price(&usage(1362, 10_770, 5385, 557)), 22_834);
        assert_eq!(price(&usage(0, 1, 0, 0)), 1, "rounded up");
    }

    #[test]
    fn a_credit_month_has_the_day_it_renews_on_at_both_ends() {
        for (day, start) in [
            ("2026-12-10", "2026-11-10"),
            ("2026-12-11", "2026-12-10"),
            ("2026-12-31", "2026-12-10"),
            ("2027-01-01", "2026-12-10"),
            ("2027-01-09", "2026-12-10"),
            ("2027-01-10", "2026-12-10"),
            ("2027-01-11", "2027-01-10"),
            ("2027-03-31", "2027-03-10"),
        ] {
            let started = credit_start(day.parse().unwrap());
            assert_eq!(started.to_string(), start, "{day}");
        }
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
pub mod database_tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use futures_util::future::join_all;

    use super::*;
    use crate::api::test_database::database;

    /// The 20th of a month no other test uses, long before any message, with
    /// nothing counted a month before and after it.
    pub async fn own_day(db: &PgPool) -> NaiveDate {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let month = Months::new(3 * NEXT.fetch_add(1, Ordering::SeqCst));
        let day = NaiveDate::from_ymd_opt(1000, 1, 20).unwrap() + month;
        // An earlier run can have left its own.
        sqlx::query(
            "DELETE FROM public.site_message_ai_days \
             WHERE day BETWEEN $1::date - interval '1 month' AND $1::date + interval '1 month'",
        )
        .bind(day)
        .execute(db)
        .await
        .unwrap();
        day
    }

    pub async fn set_spent(db: &PgPool, day: NaiveDate, spent: i64) {
        sqlx::query(
            "INSERT INTO public.site_message_ai_days (day, answers, spent_micro_dollars) \
             VALUES ($1, 1, $2) \
             ON CONFLICT (day) DO UPDATE SET spent_micro_dollars = excluded.spent_micro_dollars",
        )
        .bind(day)
        .bind(spent)
        .execute(db)
        .await
        .unwrap();
    }

    /// The answers counted on `day` and what they cost.
    pub async fn counted(db: &PgPool, day: NaiveDate) -> Option<(i32, i64)> {
        sqlx::query_as(
            "SELECT answers, spent_micro_dollars FROM public.site_message_ai_days WHERE day = $1",
        )
        .bind(day)
        .fetch_optional(db)
        .await
        .unwrap()
    }

    /// What a credit month and a day may cost.
    pub fn limits() -> (i64, i64) {
        let credit = &SITE_MESSAGES.ai.credit;
        (
            (credit.dollars - credit.stop_with_dollars_left) * MICRO_DOLLARS,
            credit.maximum_dollars_per_day * MICRO_DOLLARS,
        )
    }

    /// How many of 40 requests at the same moment get `cost`, each on one of `days`.
    async fn granted(days: &[NaiveDate], cost: i64) -> usize {
        // Another pool holds nothing the first one knew, as after a restart.
        let db = database().unwrap();
        let claims = (0..40).map(|n| reserve(&db, days[n % days.len()], cost, true));
        let claims = join_all(claims).await;
        claims
            .into_iter()
            .filter(|claim| claim.as_ref().unwrap().is_ok())
            .count()
    }

    #[tokio::test]
    async fn a_day_never_passes_its_limit_however_many_ask_at_once() {
        let Some(db) = database() else { return };
        let (_, a_day) = limits();
        // The day has no row yet, so they all race to make it.
        let day = own_day(&db).await;
        assert_eq!(granted(&[day], a_day / 7).await, 7);
        assert_eq!(counted(&db, day).await, Some((7, a_day / 7 * 7)));
        let refused = reserve(&db, day, a_day / 7, true).await.unwrap();
        assert_eq!(refused, Err(Spent::Day));
        let next = day.succ_opt().unwrap();
        let reserved = reserve(&db, next, a_day, true).await.unwrap();
        assert_eq!(reserved, Ok(()), "a new day");

        let other = own_day(&db).await;
        let refused = reserve(&db, other, a_day + 1, true).await.unwrap();
        assert_eq!(refused, Err(Spent::Day));
        assert_eq!(counted(&db, other).await, None);
    }

    #[tokio::test]
    async fn a_credit_month_never_passes_its_limit_however_many_ask_at_once() {
        let Some(db) = database() else { return };
        let (a_month, a_day) = limits();
        let day = own_day(&db).await;
        let days = [day, day.succ_opt().unwrap()];
        for day in days {
            set_spent(&db, day, 0).await;
        }
        let cost = a_day / 100;
        let earlier = day.pred_opt().unwrap();
        set_spent(&db, earlier, a_month - 9 * cost).await;
        // Around midnight requests count on two days, and both see each other.
        assert_eq!(granted(&days, cost).await, 9);
        let mut spent = 0;
        for day in [earlier, days[0], days[1]] {
            spent += counted(&db, day).await.unwrap().1;
        }
        assert_eq!(spent, a_month);
        let refused = reserve(&db, day, 1, false).await.unwrap();
        assert_eq!(refused, Err(Spent::Month), "the last cent");
        // A day that is used up as well comes back before the month does.
        set_spent(&db, day, limits().1).await;
        let refused = reserve(&db, day, 1, false).await.unwrap();
        assert_eq!(refused, Err(Spent::Month));
    }

    #[tokio::test]
    async fn a_credit_month_starts_again_after_the_day_it_renews_on() {
        let Some(db) = database() else { return };
        let (a_month, _) = limits();
        // Around a year's change: what December 10 and later cost counts to January 10.
        let year = 900;
        let date = |year, month, day| NaiveDate::from_ymd_opt(year, month, day).unwrap();
        set_spent(&db, date(year, 12, 9), a_month).await;
        set_spent(&db, date(year, 12, 10), a_month).await;
        set_spent(&db, date(year + 1, 1, 10), 0).await;
        for (day, is_free) in [
            (date(year, 12, 9), false),
            (date(year, 12, 31), false),
            (date(year + 1, 1, 9), false),
            (date(year + 1, 1, 10), false),
            (date(year + 1, 1, 11), true),
        ] {
            let reserved = reserve(&db, day, 1, true).await.unwrap();
            assert_eq!(reserved.is_ok(), is_free, "{day}");
        }
        // The credit of January 11 may have come on the 10th, so that day counts again.
        set_spent(&db, date(year + 1, 1, 10), a_month).await;
        for (day, is_free) in [
            (date(year + 1, 1, 11), false),
            (date(year + 1, 2, 11), true),
        ] {
            let reserved = reserve(&db, day, 1, true).await.unwrap();
            assert_eq!(reserved.is_ok(), is_free, "{day}");
        }
    }

    #[tokio::test]
    async fn a_price_takes_the_place_of_what_was_set_aside() {
        let Some(db) = database() else { return };
        let day = own_day(&db).await;
        for (cost, is_first) in [(60_000, true), (70_000, false)] {
            let reserved = reserve(&db, day, cost, is_first).await.unwrap();
            assert_eq!(reserved, Ok(()));
        }
        assert_eq!(counted(&db, day).await, Some((1, 130_000)), "one answer");
        settle(&db, day, 60_000, 2500).await.unwrap();
        assert_eq!(counted(&db, day).await, Some((1, 72_500)));
    }
}
