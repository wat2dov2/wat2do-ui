//! The morning post (`publish-all`, LaunchAgent `io.wat2do.instagram.publish` at
//! the control box's `publish_hour`:`publish_minute`): every school's ready
//! draft for today goes up through the Graph API at once (Tony, 2026-12-04:
//! "post all drafts at 9:35"; one sitting posting at a time put the last
//! school's carousel up 10.5 hours after 9:35), so the sittings only finish
//! each posted carousel, soonest posted first.
//!
//! Schools go in the order the sittings take them, the biggest wat2do audience
//! first, `publish_parallel_posts` at a time, each started
//! `publish_start_spacing_seconds` after the last. A draft with no slide is an
//! outro-only post (Tony, 2026-12-17), posted as one photo while its outro
//! lists an event. A school is left out, and
//! why is printed and logged, when its draft has fewer than
//! `minimum_event_slides` slides, its account rests (its account-guard breaker
//! is open, or its notification handling rests after an Instagram challenge),
//! its token cannot be used, or Instagram's `content_publishing_limit` is
//! spent. Each post is `publish_draft`'s claim and post, so a draft a sitting
//! or an admin claimed first is never posted twice. `--plan` reads the same
//! list and posts nothing.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::publishing::Publisher;
use super::{append_log, carousel_log_path, drafts, error_message, isoformat};
use crate::api::routes::instagram_publishing::batches::{
    KIND_EVENTS, STATUS_READY_FOR_REVIEW, too_few_slides,
};
use crate::controlbox::INSTAGRAM_PUBLISHING;

/// One school's ready draft for today, as the morning post found it.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct Draft {
    pub school: String,
    pub account: Option<String>,
    pub batch_id: Uuid,
    pub slides: i64,
    pub followers: Option<i64>,
}

/// Why an account is resting, if it is.
pub trait Rests {
    fn rest(&self, school: &str, account: &str, now: DateTime<Utc>) -> Option<String>;
}

/// The Mac's rests: an account whose account-guard breaker is open (a
/// checkpoint on the emulator or in Brave, `wat2do-browser account-guard`), or
/// that rests after an Instagram challenge (Python's `notification.pause`,
/// `~/.local/state/wat2do/notification-agent/paused.json`). A rest of kind
/// `action_limit` ("Try Again Later" in the app) holds only the app, so the
/// account's API post still goes up (`paused_rest`).
pub struct AccountRests {
    guard: std::result::Result<
        std::sync::Arc<crate::instagram_notifications::browser_queue::BrowserJobQueue>,
        String,
    >,
    paused: Value,
}

impl AccountRests {
    pub fn read() -> Self {
        let guard = crate::instagram_notifications::browser_queue::BrowserJobQueue::open(
            None,
            crate::host::RealHost::shared(),
        )
        .map_err(|error| error.to_string());
        let paused = std::fs::read_to_string(
            crate::instagram_notifications::browser_queue::home_directory()
                .join(".local/state/wat2do/notification-agent/paused.json"),
        )
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null);
        Self { guard, paused }
    }
}

impl Rests for AccountRests {
    fn rest(&self, school: &str, account: &str, now: DateTime<Utc>) -> Option<String> {
        match &self.guard {
            Ok(queue) => match queue.guard_tripped(account) {
                Ok(Some(reason)) => return Some(format!("account-guard breaker open ({reason})")),
                Ok(None) => {}
                Err(error) => return Some(format!("account guard unreadable: {error}")),
            },
            Err(error) => return Some(format!("account guard unreadable: {error}")),
        }
        paused_rest(&self.paused, school, now)
    }
}

/// Why `paused.json` keeps the school's API post down, if it does: any rest
/// still on, except an `action_limit` one, which limits only the app.
fn paused_rest(paused: &Value, school: &str, now: DateTime<Utc>) -> Option<String> {
    let entry = &paused[school];
    if entry["kind"].as_str() == Some("action_limit") {
        return None;
    }
    let until = entry["until"]
        .as_str()
        .and_then(|until| DateTime::parse_from_rfc3339(until).ok())?;
    (until > now).then(|| {
        format!(
            "notification handling rests until {} after \"{}\"",
            isoformat(&until.with_timezone(&Utc)),
            entry["shown"].as_str().unwrap_or_default()
        )
    })
}

/// What the morning post does with one draft.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Post,
    Skip(String),
}

/// Today's ready drafts of every school that is not hidden, biggest audience
/// first (its newest `instagram_account_snapshots` row; none last), then by slug.
pub async fn ready_drafts(db: &PgPool, now: DateTime<Utc>) -> Result<Vec<Draft>> {
    Ok(sqlx::query_as::<_, Draft>(
        "SELECT b.account_key AS school, a.instagram_username AS account, b.id AS batch_id, \
             (SELECT count(*) FROM public.instagram_publish_items i WHERE i.batch_id = b.id) AS slides, \
             (SELECT snapshot.followers_count::int8 FROM public.instagram_account_snapshots snapshot \
              WHERE snapshot.account_key = b.account_key \
              ORDER BY snapshot.captured_on DESC LIMIT 1) AS followers \
         FROM public.instagram_publish_batches b \
         JOIN public.schools s ON s.id = b.school_id \
         LEFT JOIN public.instagram_publishing_accounts a ON a.account_key = b.account_key \
         WHERE b.batch_kind = $1 AND b.local_date = $2 AND b.status = $3 AND NOT s.hidden \
         ORDER BY followers DESC NULLS LAST, b.account_key",
    )
    .bind(KIND_EVENTS)
    .bind(drafts::local_date(now))
    .bind(STATUS_READY_FOR_REVIEW)
    .fetch_all(db)
    .await?)
}

/// Whether the draft goes up, or why not, before asking Instagram anything.
/// A draft with no slide goes up as its outro alone; its claim refuses it
/// when that outro would list no event.
pub fn verdict(draft: &Draft, rests: &dyn Rests, now: DateTime<Utc>) -> Verdict {
    if too_few_slides(draft.slides as usize) {
        return Verdict::Skip(format!(
            "too few events: {} slides, at least {} needed",
            draft.slides, INSTAGRAM_PUBLISHING.minimum_event_slides
        ));
    }
    let Some(account) = draft.account.as_deref() else {
        return Verdict::Skip("no Instagram account is connected".into());
    };
    match rests.rest(&draft.school, account, now) {
        Some(reason) => Verdict::Skip(format!("the account rests: {reason}")),
        None => Verdict::Post,
    }
}

/// The verdict after Instagram's own answer: the account's token works and
/// its publishing limit is not spent.
async fn checked(publisher: &Publisher<'_>, draft: &Draft, verdict: Verdict) -> (Verdict, Value) {
    if verdict != Verdict::Post {
        return (verdict, Value::Null);
    }
    match publisher.publishing_quota(&draft.school).await {
        Ok(quota) if quota.used >= quota.total => (
            Verdict::Skip(format!(
                "Instagram's publishing limit is spent ({} of {})",
                quota.used, quota.total
            )),
            json!({"used": quota.used, "total": quota.total}),
        ),
        Ok(quota) => (
            Verdict::Post,
            json!({"used": quota.used, "total": quota.total}),
        ),
        Err(error) => (
            Verdict::Skip(format!(
                "Instagram's API refused the account: {}",
                error_message(&error)
            )),
            Value::Null,
        ),
    }
}

/// One school's line in the printed answer and the log.
fn line(draft: &Draft, verdict: &Verdict, quota: &Value) -> Value {
    let mut line = json!({
        "school": draft.school,
        "account": draft.account,
        "batch_id": draft.batch_id,
        "slides": draft.slides,
        "followers": draft.followers,
        "quota": quota,
    });
    match verdict {
        Verdict::Post => line["plan"] = json!("post"),
        Verdict::Skip(reason) => {
            line["plan"] = json!("skip");
            line["reason"] = json!(reason);
        }
    }
    line
}

/// `publish-all`: post each of `drafts` (`ready_drafts`), or with `plan` only
/// say what would happen. Returns one line per draft, in order.
pub async fn publish_all(
    publisher: &Publisher<'_>,
    drafts: Vec<Draft>,
    rests: &dyn Rests,
    now: DateTime<Utc>,
    plan: bool,
    log: &Path,
) -> Vec<Value> {
    let mut planned = Vec::new();
    for draft in drafts {
        let (verdict, quota) = checked(publisher, &draft, verdict(&draft, rests, now)).await;
        planned.push((draft, verdict, quota));
    }
    if plan {
        return planned
            .iter()
            .map(|(draft, verdict, quota)| line(draft, verdict, quota))
            .collect();
    }
    let spacing = Duration::from_secs_f64(INSTAGRAM_PUBLISHING.publish_start_spacing_seconds);
    let mut lines: Vec<(usize, Value)> =
        futures_util::stream::iter(planned.into_iter().enumerate())
            .map(|(index, (draft, verdict, quota))| async move {
                let mut line = line(&draft, &verdict, &quota);
                if verdict == Verdict::Post {
                    tokio::time::sleep(spacing * index as u32).await;
                    line["started"] = json!(isoformat(&Utc::now()));
                    // Its own claim decides: a draft a sitting or an admin took first is skipped.
                    let outcome = match publisher.publish_draft(&draft.school, now).await {
                        Ok(outcome) => outcome.to_json(),
                        Err(error) => json!({"status": "error", "error": error_message(&error)}),
                    };
                    line["outcome"] = outcome;
                    line["ended"] = json!(isoformat(&Utc::now()));
                }
                append(log, &line);
                (index, line)
            })
            .buffer_unordered(INSTAGRAM_PUBLISHING.publish_parallel_posts)
            .collect()
            .await;
    lines.sort_by_key(|(index, _)| *index);
    lines.into_iter().map(|(_, line)| line).collect()
}

/// `~/.local/state/wat2do/instagram-carousels/publish-all.jsonl`.
pub fn log_path() -> PathBuf {
    carousel_log_path("publish-all.jsonl")
}

/// Append one line to the log; a log that cannot be written only warns.
pub fn append(path: &Path, entry: &Value) {
    tracing::info!("Instagram morning post: {entry}");
    append_log(path, entry);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Resting(&'static str);

    impl Rests for Resting {
        fn rest(&self, _: &str, account: &str, _: DateTime<Utc>) -> Option<String> {
            (account == self.0).then(|| "a checkpoint".to_owned())
        }
    }

    fn draft(account: Option<&str>, slides: i64) -> Draft {
        Draft {
            school: "upenn".into(),
            account: account.map(str::to_owned),
            batch_id: Uuid::nil(),
            slides,
            followers: Some(10),
        }
    }

    #[test]
    fn a_thin_draft_or_a_resting_account_is_left_out() {
        let rests = Resting("wat2do.upenn");
        let now = Utc::now();
        let enough = INSTAGRAM_PUBLISHING.minimum_event_slides as i64;
        assert_eq!(
            verdict(&draft(Some("wat2do.mit"), enough), &rests, now),
            Verdict::Post
        );
        // A carousel short of the minimum (none while one featured event is enough).
        for slides in 1..enough {
            assert_eq!(
                verdict(&draft(Some("wat2do.mit"), slides), &rests, now),
                Verdict::Skip(format!(
                    "too few events: {slides} slides, at least {enough} needed"
                ))
            );
        }
        assert_eq!(
            verdict(&draft(Some("wat2do.upenn"), enough), &rests, now),
            Verdict::Skip("the account rests: a checkpoint".into())
        );
        assert_eq!(
            verdict(&draft(None, enough), &rests, now),
            Verdict::Skip("no Instagram account is connected".into())
        );
        // Tony, 2026-12-17: with no featured event, the draft posts its outro alone.
        assert_eq!(
            verdict(&draft(Some("wat2do.mit"), 0), &rests, now),
            Verdict::Post
        );
        assert_eq!(
            verdict(&draft(Some("wat2do.upenn"), 0), &rests, now),
            Verdict::Skip("the account rests: a checkpoint".into())
        );
    }

    #[test]
    fn an_action_limit_rest_keeps_only_the_app_down_not_the_api_post() {
        let now = Utc::now();
        let until = isoformat(&(now + chrono::Duration::hours(20)));
        let paused = json!({
            "ubc": {"until": until, "shown": "Try Again Later", "kind": "action_limit"},
            "upenn": {"until": until, "shown": "Confirm you're human", "kind": "challenge"},
            "sfu": {"until": until, "shown": "a checkpoint"},
            "mit": {"until": isoformat(&(now - chrono::Duration::hours(1))), "shown": "a checkpoint"},
        });
        assert_eq!(paused_rest(&paused, "ubc", now), None);
        assert!(
            paused_rest(&paused, "upenn", now)
                .is_some_and(|reason| reason.ends_with("after \"Confirm you're human\""))
        );
        // A rest written before kinds existed holds every channel, as before.
        assert!(paused_rest(&paused, "sfu", now).is_some());
        assert_eq!(paused_rest(&paused, "mit", now), None);
        assert_eq!(paused_rest(&paused, "nyu", now), None);
    }

    #[test]
    fn a_line_says_the_plan_and_why() {
        let skipped = line(
            &draft(Some("wat2do.upenn"), 3),
            &Verdict::Skip("the account rests: a checkpoint".into()),
            &Value::Null,
        );
        assert_eq!(skipped["plan"], "skip");
        assert_eq!(skipped["reason"], "the account rests: a checkpoint");
        let posted = line(
            &draft(Some("wat2do.mit"), 3),
            &Verdict::Post,
            &json!({"used": 1, "total": 100}),
        );
        assert_eq!(posted["plan"], "post");
        assert!(posted.get("reason").is_none());
    }
}
