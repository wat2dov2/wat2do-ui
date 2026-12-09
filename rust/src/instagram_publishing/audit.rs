//! The draft audit: right after curation saves a school's draft, a second
//! agent, on the quality login, checks every slide against the promotion rules
//! (`promotion_rules.md`, plus no religion or politics). A slide that fails
//! them leaves the draft through the admin editor's own save
//! ([`batches::update_batch`]) before a sitting can post it, and its event is
//! marked not promotable. Code has its own findings, which take a slide off
//! whatever the agent says ([`Finding`]): a place or start time still to be
//! announced ([`details::pending_detail`]), a source post that is a video, a
//! source post an earlier slide already shows ([`source_posts::over_cap`]),
//! and a poster that shows no event details ([`posters`]). Only a video marks
//! its event not promotable; the others stay promotable for when the club
//! names its place or posts a real poster. A slide carried from an earlier
//! draft (an earlier pick not yet posted) already passed an audit or was an
//! admin's choice, and its event is still promotable, so only code's findings
//! take it off. Every audit is logged to `draft-audits.jsonl` in the carousel
//! state folder, so what left which draft, and why, can be read back.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::curation::promotion_rules;
use super::details;
use super::drafts::Candidate;
use super::posters::{self, Poster};
use super::source_posts::{self, SlideSource};
use super::{append_log, carousel_log_path, job_error};
use crate::api::events::model::Event;
use crate::api::events::store;
use crate::api::routes::instagram_publishing::batches::{
    self, DraftUpdate, STATUS_FAILED, STATUS_READY_FOR_REVIEW,
};
use crate::claude::{self, Agent};
use crate::controlbox::INSTAGRAM_PUBLISHING;
use crate::prompts;

/// The audit agent's prompt in the local prompts folder ([`crate::prompts`]).
const PROMPT: &str = "instagram_publishing/draft_audit_prompt.md";

/// The audit prompt with the promotion rules in place, as both are now.
fn prompt() -> Result<String> {
    Ok(prompts::fill(
        &prompts::read(PROMPT)?,
        &[("promotion_rules", promotion_rules()?)],
    ))
}
pub const WORKDIR_PREFIX: &str = "wat2do-instagram-draft-audit-";

/// Delete the folders interrupted audits left. Only a job's start may do it:
/// judges run in parallel, and each one's folder must outlive its run.
pub fn remove_leftovers() {
    claude::remove_leftovers(WORKDIR_PREFIX);
}

/// What the audit agent reads about one slide's event.
#[derive(Debug, Clone)]
pub struct Slide {
    pub id: i64,
    pub title: String,
    pub club: Option<String>,
    pub category: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub price: Value,
    /// The post it was read from, and its poster.
    pub source_url: Option<String>,
    pub poster_url: Option<String>,
    /// What code found wrong with it, if anything: the slide leaves the draft
    /// whatever the agent says.
    pub finding: Option<Finding>,
}

/// Why code takes a slide off, whatever the agent says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Finding {
    /// Its place or start time is still to be announced.
    Pending(&'static str),
    /// It was read from a video: its poster can only be a frame.
    Video,
    /// An earlier slide was read from the same post.
    RepeatedPost,
    /// Its poster shows no event details, as the poster check said.
    Poster(String),
}

impl Finding {
    fn reason(&self) -> String {
        match self {
            Self::Pending(pending) => (*pending).to_owned(),
            Self::Video => "source post is a video".to_owned(),
            Self::RepeatedPost => "same source post as an earlier slide".to_owned(),
            Self::Poster(reason) => format!("poster shows no event details: {reason}"),
        }
    }

    /// Whether its event is judged not promotable for good: only a video, the
    /// rest may be fixed by the club.
    fn unpromotable(&self) -> bool {
        matches!(self, Self::Video)
    }
}

impl Slide {
    /// A draft's slide, its start time read in the school's `zone` as a
    /// carousel posted `now` prints it ([`batches::promoted_occurrence`]).
    fn from_event(event: &Event, zone: &str, now: DateTime<Utc>) -> Self {
        let pending = batches::promoted_occurrence(event, now).and_then(|occurrence| {
            details::pending_detail(
                &event.title,
                event.description.as_deref(),
                event.location.as_deref(),
                occurrence.dtstart_utc,
                zone,
            )
        });
        Self {
            id: event.id,
            title: event.title.clone(),
            club: event.club.clone(),
            category: event.category.clone(),
            description: event.description.clone(),
            location: event.location.clone(),
            price: event.price.map_or(Value::Null, Value::from),
            source_url: event.source_url.clone(),
            poster_url: event.source_image_url.clone(),
            finding: pending.map(Finding::Pending),
        }
    }
}

impl From<&Candidate> for Slide {
    fn from(event: &Candidate) -> Self {
        Self {
            id: event.id,
            title: event.title.clone(),
            club: event.club.clone(),
            category: event.category.clone(),
            description: event.description.clone(),
            location: event.location.clone(),
            price: event.price.clone().unwrap_or(Value::Null),
            source_url: event.source_url.clone(),
            poster_url: event.source_image_url.clone(),
            finding: event.pending_detail().map(Finding::Pending),
        }
    }
}

impl Slide {
    fn to_json(&self) -> Value {
        json!({
            "event_id": self.id,
            "title": self.title,
            "club": self.club,
            "category": self.category,
            "description": self.description,
            "location": self.location,
            "price": self.price,
            "found_by_code": self.finding.as_ref().map(Finding::reason),
        })
    }
}

/// The agent's verdict on one slide.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Verdict {
    pub event_id: i64,
    pub promotable: bool,
    pub reason: String,
}

/// The agent's answer: a verdict per slide, and the cover sentence to keep.
#[derive(Debug, Clone, Deserialize)]
pub struct Judgement {
    pub verdicts: Vec<Verdict>,
    pub cover_body: String,
}

impl Judgement {
    pub fn failing(&self) -> Vec<&Verdict> {
        self.verdicts
            .iter()
            .filter(|verdict| !verdict.promotable)
            .collect()
    }

    /// A carried slide stays unless code found something wrong with it: the
    /// agent judged it on an earlier day, and a pick is not judged again.
    fn keep_carried(&mut self, slides: &[Slide], carried: &[i64]) {
        for verdict in &mut self.verdicts {
            let found = slides
                .iter()
                .any(|slide| slide.id == verdict.event_id && slide.finding.is_some());
            if carried.contains(&verdict.event_id) && !found {
                verdict.promotable = true;
            }
        }
    }

    /// Code has the last word on its findings: such a slide fails, with that
    /// reason, whatever the agent said.
    fn fail_found(&mut self, slides: &[Slide]) {
        for verdict in &mut self.verdicts {
            let finding = slides
                .iter()
                .find(|slide| slide.id == verdict.event_id)
                .and_then(|slide| slide.finding.as_ref());
            if let Some(finding) = finding {
                verdict.promotable = false;
                verdict.reason = finding.reason();
            }
        }
    }
}

/// The structured answer the audit agent must give.
pub fn answer_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["verdicts", "cover_body"],
        "properties": {
            "verdicts": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["event_id", "promotable", "reason"],
                    "properties": {
                        "event_id": {"type": "integer"},
                        "promotable": {"type": "boolean"},
                        "reason": {"type": "string"},
                    },
                },
            },
            "cover_body": {"type": "string"},
        },
    })
}

/// The quality login's environment: what Claude Code itself needs, plus
/// `quality_claude_config_dir`, so these runs never spend ingestion's login.
pub fn quality_environment() -> HashMap<String, String> {
    let mut env = claude::claude_environment();
    let dir = &INSTAGRAM_PUBLISHING.quality_claude_config_dir;
    let home = std::env::var("HOME").unwrap_or_default();
    let dir = dir
        .strip_prefix("~/")
        .map_or_else(|| dir.clone(), |rest| format!("{home}/{rest}"));
    env.insert("CLAUDE_CONFIG_DIR".into(), dir);
    env
}

/// Have the audit agent judge `slides`, a draft of `school` whose cover reads
/// `cover_body`; every slide gets exactly one verdict.
pub async fn judge(school: &str, cover_body: &str, slides: &[Slide]) -> Result<Judgement> {
    let workdir = tempfile::Builder::new()
        .prefix(WORKDIR_PREFIX)
        .tempdir()
        .context("could not make the draft audit folder")?;
    let draft = json!({
        "school": school,
        "cover_body": cover_body,
        "events": slides.iter().map(Slide::to_json).collect::<Vec<_>>(),
    });
    std::fs::write(
        workdir.path().join("draft.json"),
        crate::pyjson::dumps_unicode(&draft, Some(1)),
    )?;
    let schema = answer_schema();
    let answer = claude::run_agent(
        &prompt()?,
        workdir.path(),
        Agent {
            name: "Instagram draft audit agent",
            job: "draft-audit",
            model: &INSTAGRAM_PUBLISHING.draft_audit_model,
            effort: None,
            system_prompt: None,
            tools: &["Read"],
            allowed_tools: &["Read(./**)"],
            schema: &schema,
            timeout: Duration::from_secs_f64(INSTAGRAM_PUBLISHING.draft_audit_timeout_seconds),
            env: quality_environment(),
        },
    )
    .await?;
    let mut judgement: Judgement = serde_json::from_value(Value::Object(answer))?;
    check_verdicts(&judgement, slides)?;
    judgement.fail_found(slides);
    Ok(judgement)
}

/// Exactly one verdict per slide, and none for anything else.
fn check_verdicts(judgement: &Judgement, slides: &[Slide]) -> Result<()> {
    let mut judged: Vec<i64> = judgement.verdicts.iter().map(|v| v.event_id).collect();
    let mut expected: Vec<i64> = slides.iter().map(|slide| slide.id).collect();
    judged.sort_unstable();
    expected.sort_unstable();
    if judged != expected {
        bail!("the draft audit judged events {judged:?}, not the slides {expected:?}");
    }
    Ok(())
}

/// The cover to keep: the agent's when it is a valid cover, else the draft's.
fn kept_cover(judgement: &Judgement, draft_cover: &str) -> String {
    let cover = judgement.cover_body.trim();
    if cover.chars().count() <= INSTAGRAM_PUBLISHING.cover_body_character_limit {
        cover.to_owned()
    } else {
        draft_cover.to_owned()
    }
}

/// Audit one saved draft: take off its slides that fail the rules, mark those
/// events not promotable, and log what happened; `carried` are the slides
/// carried from an earlier draft ([`Judgement::keep_carried`]). A failed audit
/// is logged and leaves the draft as curation saved it.
pub async fn audit_draft(db: &PgPool, batch_id: Uuid, carried: &[i64]) -> Result<()> {
    let batch = batches::get_batch(db, batch_id).await.map_err(job_error)?;
    if batch.row.status != STATUS_READY_FOR_REVIEW {
        return Ok(());
    }
    let zone = store::school_timezone(db, Some(&batch.row.school))
        .await
        .map_err(job_error)?;
    let slides: Vec<Slide> = batch
        .items
        .iter()
        .filter_map(|item| item.event.as_ref())
        .map(|event| Slide::from_event(event, &zone, Utc::now()))
        .collect();
    if slides.is_empty() {
        return Ok(());
    }
    let school = batch.row.school.as_str();
    let outcome = remove_failing(db, &batch, &slides, carried).await;
    let entry = match &outcome {
        Ok(removed) => json!({"removed": removed, "kept": slides.len() - removed.len()}),
        Err(error) => json!({"error": format!("{error:#}"), "kept": slides.len()}),
    };
    let entry = json!({
        "at": Utc::now().to_rfc3339(),
        "school": school,
        "batch_id": batch_id.to_string(),
        "result": entry,
    });
    tracing::info!("Instagram draft audit: {entry}");
    append_log(&carousel_log_path("draft-audits.jsonl"), &entry);
    outcome.map(|_| ())
}

/// Code's findings on the draft's slides (in slide order), from the
/// database, the source posts and the poster check; a poster check that
/// cannot run is logged and finds nothing.
async fn find(db: &PgPool, slides: &mut [Slide]) -> Result<()> {
    let ids: Vec<i64> = slides.iter().map(|slide| slide.id).collect();
    let videos = source_posts::video_sourced_ids(db, &ids).await?;
    for slide in slides.iter_mut().filter(|slide| slide.finding.is_none()) {
        if videos.contains(&slide.id) {
            slide.finding = Some(Finding::Video);
        }
    }
    let shown: Vec<Poster> = slides
        .iter()
        .filter(|slide| slide.finding.is_none())
        .filter_map(|slide| {
            Some(Poster {
                event_id: slide.id,
                title: slide.title.clone(),
                url: slide.poster_url.clone()?,
            })
        })
        .collect();
    match posters::check(db, &shown).await {
        Ok(verdicts) => {
            for slide in slides.iter_mut().filter(|slide| slide.finding.is_none()) {
                if let Some(verdict) = verdicts.get(&slide.id).filter(|v| !v.shows_details) {
                    slide.finding = Some(Finding::Poster(verdict.reason.clone()));
                }
            }
        }
        Err(error) => tracing::error!("Instagram poster check failed: {error:#}"),
    }
    let standing: Vec<usize> = (0..slides.len())
        .filter(|index| slides[*index].finding.is_none())
        .collect();
    let sources: Vec<SlideSource<'_>> = standing
        .iter()
        .map(|index| SlideSource {
            post: slides[*index].source_url.as_deref(),
            poster: slides[*index].poster_url.as_deref(),
        })
        .collect();
    let repeated: Vec<usize> = source_posts::over_cap(&sources)
        .into_iter()
        .map(|over| standing[over])
        .collect();
    for index in repeated {
        slides[index].finding = Some(Finding::RepeatedPost);
    }
    Ok(())
}

/// Judge the draft's slides, and save it without the failing ones.
async fn remove_failing(
    db: &PgPool,
    batch: &batches::Batch,
    slides: &[Slide],
    carried: &[i64],
) -> Result<Vec<Value>> {
    let mut slides = slides.to_vec();
    find(db, &mut slides).await?;
    let slides = slides.as_slice();
    let mut judgement = judge(&batch.row.school, &batch.row.cover_body, slides).await?;
    judgement.keep_carried(slides, carried);
    let failing = judgement.failing();
    if failing.is_empty() {
        return Ok(Vec::new());
    }
    let failing_ids: Vec<i64> = failing.iter().map(|verdict| verdict.event_id).collect();
    let kept: Vec<i64> = slides
        .iter()
        .map(|slide| slide.id)
        .filter(|id| !failing_ids.contains(id))
        .collect();
    if kept.is_empty() {
        fail_batch(db, batch.row.id, &failing).await?;
    } else {
        batches::update_batch(
            db,
            batch.row.id,
            DraftUpdate {
                version: i64::from(batch.row.version),
                caption_intro: batch.row.caption_intro.clone(),
                cover_body: kept_cover(&judgement, &batch.row.cover_body),
                event_ids: kept,
            },
        )
        .await
        .map_err(job_error)?;
    }
    // Of code's findings only a video makes an event unpromotable for good.
    let ids: Vec<i32> = failing
        .iter()
        .filter(|verdict| {
            slides.iter().any(|slide| {
                slide.id == verdict.event_id
                    && slide.finding.as_ref().is_none_or(Finding::unpromotable)
            })
        })
        .map(|verdict| verdict.event_id as i32)
        .collect();
    sqlx::query("UPDATE public.events SET promotable = false WHERE id = ANY($1)")
        .bind(&ids)
        .execute(db)
        .await?;
    Ok(failing
        .iter()
        .map(|verdict| {
            let title = slides
                .iter()
                .find(|slide| slide.id == verdict.event_id)
                .map(|slide| slide.title.as_str());
            json!({"event_id": verdict.event_id, "title": title, "reason": verdict.reason})
        })
        .collect())
}

/// A draft with no slide left: marked failed with why, so no sitting posts it
/// and an admin can still see and edit it.
async fn fail_batch(db: &PgPool, batch_id: Uuid, failing: &[&Verdict]) -> Result<()> {
    let reasons: Vec<String> = failing
        .iter()
        .map(|verdict| format!("{}: {}", verdict.event_id, verdict.reason))
        .collect();
    sqlx::query(
        "UPDATE public.instagram_publish_batches SET status = $2, error_message = $3, \
         updated_at = now() WHERE id = $1 AND status = $4",
    )
    .bind(batch_id)
    .bind(STATUS_FAILED)
    .bind(format!(
        "The draft audit took off every slide ({})",
        reasons.join("; ")
    ))
    .bind(STATUS_READY_FOR_REVIEW)
    .execute(db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slide(id: i64) -> Slide {
        Slide {
            id,
            title: format!("Event {id}"),
            club: None,
            category: None,
            description: None,
            location: None,
            price: Value::Null,
            source_url: None,
            poster_url: None,
            finding: None,
        }
    }

    fn judgement(verdicts: &[(i64, bool)], cover: &str) -> Judgement {
        Judgement {
            verdicts: verdicts
                .iter()
                .map(|(event_id, promotable)| Verdict {
                    event_id: *event_id,
                    promotable: *promotable,
                    reason: "ok".into(),
                })
                .collect(),
            cover_body: cover.into(),
        }
    }

    #[test]
    fn the_prompt_carries_the_promotion_rules() {
        let prompt = prompt().unwrap();
        assert!(!prompt.contains("{{"));
        assert!(prompt.contains(&promotion_rules().unwrap()));
    }

    #[test]
    fn every_slide_gets_exactly_one_verdict() {
        let slides = [slide(1), slide(2)];
        assert!(check_verdicts(&judgement(&[(2, true), (1, false)], ""), &slides).is_ok());
        assert!(check_verdicts(&judgement(&[(1, true)], ""), &slides).is_err());
        assert!(
            check_verdicts(&judgement(&[(1, true), (2, true), (3, true)], ""), &slides).is_err()
        );
        assert_eq!(
            judgement(&[(1, true), (2, false)], "")
                .failing()
                .iter()
                .map(|verdict| verdict.event_id)
                .collect::<Vec<_>>(),
            [2]
        );
    }

    #[test]
    fn a_slide_code_found_wrong_fails_whatever_the_agent_says() {
        let mut slides = [slide(1), slide(2), slide(3), slide(4), slide(5)];
        slides[1].finding = Some(Finding::Pending("location TBD"));
        slides[2].finding = Some(Finding::Video);
        slides[3].finding = Some(Finding::RepeatedPost);
        slides[4].finding = Some(Finding::Poster("video frame, no details".into()));
        let mut judgement = judgement(&[(1, true), (2, true), (3, true), (4, true), (5, true)], "");
        judgement.fail_found(&slides);
        let failing: Vec<(i64, &str)> = judgement
            .failing()
            .iter()
            .map(|verdict| (verdict.event_id, verdict.reason.as_str()))
            .collect();
        assert_eq!(
            failing,
            [
                (2, "location TBD"),
                (3, "source post is a video"),
                (4, "same source post as an earlier slide"),
                (5, "poster shows no event details: video frame, no details"),
            ]
        );
        assert_eq!(slides[1].to_json()["found_by_code"], "location TBD");
        assert_eq!(slides[0].to_json()["found_by_code"], Value::Null);
        // Only a video makes its event unpromotable for good.
        let unpromotable: Vec<bool> = slides[1..]
            .iter()
            .map(|slide| slide.finding.as_ref().unwrap().unpromotable())
            .collect();
        assert_eq!(unpromotable, [false, true, false, false]);
    }

    #[test]
    fn a_carried_slide_leaves_only_for_what_code_found() {
        let mut slides = [slide(1), slide(2), slide(3)];
        slides[2].finding = Some(Finding::Video);
        let mut judgement = judgement(&[(1, false), (2, false), (3, true)], "");
        judgement.fail_found(&slides);
        // 1 and 3 were carried from an earlier draft; 2 is a new pick.
        judgement.keep_carried(&slides, &[1, 3]);
        let failing: Vec<i64> = judgement
            .failing()
            .iter()
            .map(|verdict| verdict.event_id)
            .collect();
        assert_eq!(failing, [2, 3]);
    }

    #[test]
    fn an_overlong_cover_keeps_the_drafts() {
        let long = "x".repeat(INSTAGRAM_PUBLISHING.cover_body_character_limit + 1);
        assert_eq!(kept_cover(&judgement(&[], &long), "Old"), "Old");
        assert_eq!(kept_cover(&judgement(&[], " New "), "Old"), "New");
    }
}
