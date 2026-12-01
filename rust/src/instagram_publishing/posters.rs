//! The draft audit's poster check (Tony, 2026-11-28: "a cover with literally
//! no details"): a vision agent on the quality login looks at each slide's
//! poster and says whether it shows the event's key details, what it is plus
//! a date or time, as designed artwork or legible text, not a plain photo, a
//! video frame, a logo or an empty graphic.
//!
//! Each verdict is kept in `public.event_poster_checks` for the poster it
//! judged, so an event's poster is judged once; a new poster is judged again.
//! A failing event stays promotable: `store::poster_failed!` keeps it out of
//! carousel candidates and the featured row only while it has that poster.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;

use super::audit::quality_environment;
use super::curation::download_poster;
use crate::claude::{self, Agent};
use crate::controlbox::INSTAGRAM_PUBLISHING;
use crate::prompts;

/// The poster check's prompt in the local prompts folder ([`crate::prompts`]).
const PROMPT: &str = "instagram_publishing/poster_check_prompt.md";

pub const WORKDIR_PREFIX: &str = "wat2do-instagram-poster-check-";

/// Delete the folders interrupted checks left. Only a job's start may do it.
pub fn remove_leftovers() {
    claude::remove_leftovers(WORKDIR_PREFIX);
}

/// One slide's poster to check.
#[derive(Debug, Clone)]
pub struct Poster {
    pub event_id: i64,
    pub title: String,
    pub url: String,
}

/// The agent's verdict on one poster.
#[derive(Debug, Clone, Deserialize, PartialEq, sqlx::FromRow)]
pub struct Verdict {
    pub event_id: i64,
    pub shows_details: bool,
    pub reason: String,
}

/// The structured answer the poster check must give.
pub fn answer_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["verdicts"],
        "properties": {
            "verdicts": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["event_id", "shows_details", "reason"],
                    "properties": {
                        "event_id": {"type": "integer"},
                        "shows_details": {"type": "boolean"},
                        "reason": {"type": "string"},
                    },
                },
            },
        },
    })
}

/// Each poster's verdict: kept ones as they were, the rest judged now and
/// kept. A poster that cannot be downloaded gets none.
pub async fn check(db: &PgPool, posters: &[Poster]) -> Result<HashMap<i64, Verdict>> {
    let mut verdicts = kept(db, posters).await?;
    let unjudged: Vec<&Poster> = posters
        .iter()
        .filter(|poster| !verdicts.contains_key(&poster.event_id))
        .collect();
    if unjudged.is_empty() {
        return Ok(verdicts);
    }
    for verdict in judge(&unjudged).await? {
        let poster = unjudged
            .iter()
            .find(|poster| poster.event_id == verdict.event_id)
            .context("a verdict for a poster not asked about")?;
        keep(db, poster, &verdict).await?;
        verdicts.insert(verdict.event_id, verdict);
    }
    Ok(verdicts)
}

/// The kept verdicts on `posters` that judged the poster each event has now.
async fn kept(db: &PgPool, posters: &[Poster]) -> Result<HashMap<i64, Verdict>> {
    let ids: Vec<i32> = posters
        .iter()
        .map(|poster| poster.event_id as i32)
        .collect();
    let urls: Vec<&str> = posters.iter().map(|poster| poster.url.as_str()).collect();
    let rows: Vec<Verdict> = sqlx::query_as(
        "SELECT c.event_id::int8 AS event_id, c.shows_details, c.reason \
         FROM public.event_poster_checks c \
         JOIN unnest($1::int4[], $2::text[]) AS p (event_id, url) \
           ON p.event_id = c.event_id AND p.url = c.source_image_url",
    )
    .bind(&ids)
    .bind(&urls)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|verdict| (verdict.event_id, verdict))
        .collect())
}

/// Keep `verdict` on `poster`, replacing any verdict on an earlier poster.
async fn keep(db: &PgPool, poster: &Poster, verdict: &Verdict) -> Result<()> {
    sqlx::query(
        "INSERT INTO public.event_poster_checks \
             (event_id, source_image_url, shows_details, reason) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (event_id) DO UPDATE SET source_image_url = EXCLUDED.source_image_url, \
             shows_details = EXCLUDED.shows_details, reason = EXCLUDED.reason, \
             checked_at = now()",
    )
    .bind(poster.event_id as i32)
    .bind(&poster.url)
    .bind(verdict.shows_details)
    .bind(&verdict.reason)
    .execute(db)
    .await?;
    Ok(())
}

/// Have the agent look at `posters`; every poster it could be shown gets
/// exactly one verdict.
async fn judge(posters: &[&Poster]) -> Result<Vec<Verdict>> {
    let workdir = tempfile::Builder::new()
        .prefix(WORKDIR_PREFIX)
        .tempdir()
        .context("could not make the poster check folder")?;
    let folder = workdir.path().join("posters");
    std::fs::create_dir(&folder)?;
    let mut shown = Vec::new();
    for poster in posters {
        if let Some(file) = download_poster(Some(&poster.url), &folder, poster.event_id).await {
            shown.push(json!({
                "event_id": poster.event_id,
                "title": poster.title,
                "poster_file": file,
            }));
        }
    }
    if shown.is_empty() {
        return Ok(Vec::new());
    }
    let expected: Vec<i64> = shown
        .iter()
        .filter_map(|poster| poster["event_id"].as_i64())
        .collect();
    std::fs::write(
        workdir.path().join("posters.json"),
        crate::pyjson::dumps_unicode(&json!({"posters": shown}), Some(1)),
    )?;
    let schema = answer_schema();
    let answer = claude::run_agent(
        &prompts::read(PROMPT)?,
        workdir.path(),
        Agent {
            name: "Instagram poster check agent",
            job: "poster-check",
            model: &INSTAGRAM_PUBLISHING.draft_audit_model,
            effort: None,
            system_prompt: None,
            tools: &["Read"],
            allowed_tools: &["Read(./**)"],
            schema: &schema,
            timeout: Duration::from_secs_f64(INSTAGRAM_PUBLISHING.poster_check_timeout_seconds),
            env: quality_environment(),
        },
    )
    .await?;
    let verdicts: Vec<Verdict> = serde_json::from_value(answer["verdicts"].clone())?;
    check_verdicts(&verdicts, &expected)?;
    Ok(verdicts)
}

/// Exactly one verdict per poster shown, and none for anything else.
fn check_verdicts(verdicts: &[Verdict], expected: &[i64]) -> Result<()> {
    let mut judged: Vec<i64> = verdicts.iter().map(|verdict| verdict.event_id).collect();
    let mut expected = expected.to_vec();
    judged.sort_unstable();
    expected.sort_unstable();
    if judged != expected {
        bail!("the poster check judged events {judged:?}, not the posters {expected:?}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verdict(event_id: i64) -> Verdict {
        Verdict {
            event_id,
            shows_details: true,
            reason: "ok".into(),
        }
    }

    #[test]
    fn every_poster_shown_gets_exactly_one_verdict() {
        assert!(check_verdicts(&[verdict(2), verdict(1)], &[1, 2]).is_ok());
        assert!(check_verdicts(&[verdict(1)], &[1, 2]).is_err());
        assert!(check_verdicts(&[verdict(1), verdict(2), verdict(3)], &[1, 2]).is_err());
    }

    #[test]
    fn the_prompt_is_read_from_the_prompts_folder() {
        assert!(prompts::read(PROMPT).is_ok());
    }
}
