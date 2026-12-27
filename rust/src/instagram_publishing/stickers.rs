//! The stickers on event slides: which labels an event may carry, and choosing
//! them for events no curation judged.
//!
//! Curation gives stickers only to the events it picks, so an event an admin
//! added by hand was drawn without any (Tony, 2026-12-26; 28 of the 34 event
//! slides posted the day before had none). Claude (`label_model`, one call
//! without tools per `sticker_batch_size` events) now chooses them at two
//! moments: when the daily curation ends, for every event the picker offers in
//! each open draft ([`fill_drafts`]), so the preview has them as soon as the
//! admin saves; and right before a carousel is drawn, for any slide still
//! without ([`complete`]). There a call that fails leaves what the event's own
//! facts say, and never fails the post.
//!
//! The rules Claude follows are one file, `instagram_publishing/sticker_rules.md`
//! in the local prompts folder, which the curation prompt renders too, and code
//! holds both to the same facts ([`settled`]). A batch keeps every choice under
//! its event's ID, whether or not the event has a slide; what is stored already
//! always wins over a new choice, and an admin's save never touches it.

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use futures_util::future::BoxFuture;
use futures_util::{FutureExt, StreamExt};
use indexmap::IndexMap;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::drafts::{Candidate, local_date};
use super::job_error;
use crate::api::events::model::Event;
use crate::api::routes::instagram_publishing::batches::{
    self, Batch, KIND_EVENTS, STATUS_EMPTY, STATUS_FAILED, STATUS_PUBLISHED,
    STATUS_READY_FOR_REVIEW,
};
use crate::claude::{self, Agent};
use crate::controlbox::{INGESTION, INSTAGRAM_PUBLISHING};
use crate::launch_agents::claude_code_path;
use crate::prompts;
use crate::text::casefold;
use crate::time_zones::Tz;

/// The sticker call's system prompt in the local prompts folder ([`crate::prompts`]).
const PROMPT: &str = "instagram_publishing/sticker_prompt.md";
const WORKDIR_PREFIX: &str = "wat2do-instagram-stickers-";
/// How much of an event's description Claude reads.
const DESCRIPTION_CHARACTERS: usize = 1500;

/// Which stickers an event gets, one statement for the curation prompt and
/// this module's; read as it is now.
pub(super) fn sticker_rules() -> Result<String> {
    Ok(prompts::read("instagram_publishing/sticker_rules.md")?
        .trim_end()
        .to_owned())
}

/// The sticker prompt with the rules in place, as both are now.
fn prompt() -> Result<String> {
    Ok(prompts::fill(
        &prompts::read(PROMPT)?,
        &[("sticker_rules", sticker_rules()?)],
    ))
}

// ── What an event's facts say ───────────────────────────────────────────────

/// The fixed sticker list for a school language; English when it has none.
pub(super) fn sticker_labels(language: Option<&str>) -> &'static [String] {
    let labels = &INSTAGRAM_PUBLISHING.sticker_labels;
    language
        .and_then(|language| labels.get(language))
        .or_else(|| labels.get("en"))
        .map_or(&[], Vec::as_slice)
}

/// A sticker label code may give by itself, in English and French, with the
/// labels that already say the same thing.
struct FactLabel {
    en: &'static str,
    fr: &'static str,
    alike: &'static [&'static str],
}

impl FactLabel {
    fn is(&self, label: &str) -> bool {
        label == self.en || label == self.fr
    }

    /// Whether `label` already says this.
    fn said_by(&self, label: &str) -> bool {
        self.is(label) || self.alike.contains(&label)
    }
}

const FREE_ENTRY: FactLabel = FactLabel {
    en: "Free Entry",
    fr: "Entrée Gratuite",
    alike: &["Paid Entry", "Entrée Payante"],
};
const PAID_ENTRY: FactLabel = FactLabel {
    en: "Paid Entry",
    fr: "Entrée Payante",
    alike: &["Free Entry", "Entrée Gratuite"],
};
const FREE_PIZZA: FactLabel = FactLabel {
    en: "Free Pizza",
    fr: "Pizza Gratuite",
    alike: &["Free Food", "Nourriture Gratuite"],
};
const FREE_FOOD: FactLabel = FactLabel {
    en: "Free Food",
    fr: "Nourriture Gratuite",
    alike: &[
        "Free Pizza",
        "Pizza Gratuite",
        "Free Snacks",
        "Collations Gratuites",
    ],
};
const REGISTRATION: FactLabel = FactLabel {
    en: "Reg. Required",
    fr: "Inscription Requise",
    alike: &["Limited Spots", "Places Limitées"],
};
/// True of any event, for one whose facts say too little.
const INVITATION: FactLabel = FactLabel {
    en: "Bring A Friend",
    fr: "Amène Tes Amis",
    alike: &[],
};

/// An amount of money beside a word for getting in, such as "Tickets are $5"
/// or "5 $ le billet"; a cash prize or a fundraising goal is neither.
static STATES_A_COST: LazyLock<Regex> = LazyLock::new(|| {
    const MONEY: &str = r"(?:\$\s?\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?\s?\$)";
    Regex::new(&format!(
        r"(?i)\b(?:tickets?|tix|entry|admission|cover|fees?|costs?|price|billets?|entrée|coûts?|frais)\b[^.,;!?\n]{{0,25}}?{MONEY}|{MONEY}[^.,;!?\n]{{0,12}}?\b(?:tickets?|entry|admission|cover|fees?|per person|at the door|members|billets?|entrée)\b"
    ))
    .expect("pattern")
});
static MENTIONS_TICKETS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:tickets?|tix|billets?|billetterie)\b|🎟|🎫").expect("pattern")
});

/// What code knows about an event's stickers without asking anyone.
#[derive(Debug, Clone)]
pub(super) struct Facts {
    price: Option<f64>,
    food: Vec<String>,
    registration: bool,
    text: String,
}

impl Facts {
    fn new(
        title: &str,
        description: Option<&str>,
        price: Option<f64>,
        food: Vec<String>,
        registration: bool,
    ) -> Self {
        Self {
            price,
            food,
            registration,
            text: format!("{title}\n{}", description.unwrap_or_default()),
        }
    }

    /// Whether getting in costs money: its price says so, or its text when no
    /// price is stored. A stored 0 stands, since a free game may still sell
    /// one section of seats.
    fn costs(&self) -> bool {
        match self.price {
            Some(price) => price > 0.0,
            None => STATES_A_COST.is_match(&self.text),
        }
    }

    /// Whether entry counts as free though nothing says so: the default Tony
    /// asked for, except when tickets are sold at a price nobody states.
    fn free_by_default(&self) -> bool {
        !self.costs() && (self.price.is_some() || !MENTIONS_TICKETS.is_match(&self.text))
    }

    /// The labels its price, food and registration prove, in that order.
    fn labels(&self) -> Vec<&'static FactLabel> {
        let mut labels = Vec::new();
        if self.costs() {
            labels.push(&PAID_ENTRY);
        } else if self.price.is_some() {
            labels.push(&FREE_ENTRY);
        }
        if self
            .food
            .iter()
            .any(|item| casefold(item).contains("pizza"))
        {
            labels.push(&FREE_PIZZA);
        } else if !self.food.is_empty() {
            labels.push(&FREE_FOOD);
        }
        if self.registration {
            labels.push(&REGISTRATION);
        }
        labels
    }
}

impl From<&Candidate> for Facts {
    fn from(event: &Candidate) -> Self {
        let food = match &event.food {
            Some(Value::Array(items)) => items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
            Some(Value::String(item)) => vec![item.clone()],
            _ => Vec::new(),
        };
        Self::new(
            &event.title,
            event.description.as_deref(),
            event.price.as_ref().and_then(Value::as_f64),
            food,
            event.registration,
        )
    }
}

impl From<&Event> for Facts {
    fn from(event: &Event) -> Self {
        Self::new(
            &event.title,
            event.description.as_deref(),
            event.price,
            event.food.clone().unwrap_or_default(),
            event.registration,
        )
    }
}

/// Add to `labels`, while they are short of `minimum_stickers_per_event`, each
/// of `more` that `listed` has and that says something they do not.
fn top_up(labels: &mut Vec<String>, more: &[&FactLabel], listed: &[String]) {
    for fact in more {
        if labels.len() >= INSTAGRAM_PUBLISHING.minimum_stickers_per_event {
            return;
        }
        let said = labels.iter().any(|label| fact.said_by(label));
        let name = [fact.en, fact.fr]
            .into_iter()
            .find(|name| listed.iter().any(|label| label == name));
        if let (false, Some(name)) = (said, name) {
            labels.push(name.to_owned());
        }
    }
}

/// Chosen `labels` held to the event's facts: the entry label they rule out
/// comes off (never both stay), and labels short of
/// `minimum_stickers_per_event` are topped up with what the facts prove, from
/// `listed` (the school's list).
pub(super) fn settled(mut labels: Vec<String>, facts: &Facts, listed: &[String]) -> Vec<String> {
    // With no price stored, whoever chose the paid label saw a cost.
    let paid =
        facts.costs() || (facts.price.is_none() && labels.iter().any(|label| PAID_ENTRY.is(label)));
    let ruled_out = if paid { FREE_ENTRY } else { PAID_ENTRY };
    labels.retain(|label| !ruled_out.is(label));
    top_up(&mut labels, &facts.labels(), listed);
    labels
}

/// Stickers for an event nobody will be asked about again: [`settled`], then
/// free entry by default and an invitation while they are still short.
fn finished(labels: Vec<String>, facts: &Facts, listed: &[String]) -> Vec<String> {
    let mut labels = settled(labels, facts, listed);
    if facts.free_by_default() {
        top_up(&mut labels, &[&FREE_ENTRY], listed);
    }
    top_up(&mut labels, &[&INVITATION], listed);
    labels.truncate(INSTAGRAM_PUBLISHING.maximum_stickers_per_event);
    labels
}

// ── Asking Claude ───────────────────────────────────────────────────────────

/// Asks Claude for the stickers of the events in a message, from the labels
/// given; tests answer themselves.
pub type Ask =
    for<'a> fn(message: &'a str, listed: &'a [String]) -> BoxFuture<'a, Result<Map<String, Value>>>;

/// The structured answer Claude must give, with labels only from `listed`.
fn answer_schema(listed: &[String]) -> Value {
    let control = &*INSTAGRAM_PUBLISHING;
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["stickers"],
        "properties": {
            "stickers": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["event_id", "sticker_labels"],
                    "properties": {
                        "event_id": {"type": "integer"},
                        "sticker_labels": {
                            "type": "array",
                            "minItems": control.minimum_stickers_per_event,
                            "maxItems": control.maximum_stickers_per_event,
                            "items": {"type": "string", "enum": listed},
                        },
                    },
                },
            },
        },
    })
}

/// One Claude call without tools.
pub fn ask_claude<'a>(
    message: &'a str,
    listed: &'a [String],
) -> BoxFuture<'a, Result<Map<String, Value>>> {
    async move {
        let system_prompt = prompt()?;
        let schema = answer_schema(listed);
        let workdir = tempfile::Builder::new()
            .prefix(WORKDIR_PREFIX)
            .tempdir()
            .context("could not make the sticker folder")?;
        claude::run_agent(
            message,
            workdir.path(),
            Agent {
                name: "Instagram sticker agent",
                job: "stickers",
                model: &INGESTION.label_model,
                effort: None,
                system_prompt: Some(&system_prompt),
                tools: &[],
                allowed_tools: &[],
                schema: &schema,
                timeout: Duration::from_secs(INSTAGRAM_PUBLISHING.sticker_timeout_seconds),
                // The Publish button's job runs on the API server's PATH, which
                // leaves Claude Code out.
                env: claude::claude_environment()
                    .into_iter()
                    .chain([("PATH".to_owned(), claude_code_path())])
                    .collect(),
            },
        )
        .await
    }
    .boxed()
}

/// An event that needs stickers: what Claude reads about it and what code checks.
struct Unstickered {
    event_id: i64,
    facts: Facts,
    summary: Value,
}

impl Unstickered {
    /// `event` as a carousel posted `now` shows it, in its school's `zone`.
    fn new(event: &Event, zone: Tz, now: DateTime<Utc>) -> Self {
        let starts = batches::promoted_occurrence(event, now).map(|occurrence| {
            let start = occurrence.dtstart_utc.with_timezone(&zone);
            start.format("%A %Y-%m-%d %H:%M").to_string()
        });
        let description: Option<String> = event
            .description
            .as_ref()
            .map(|text| text.chars().take(DESCRIPTION_CHARACTERS).collect());
        Self {
            event_id: event.id,
            facts: event.into(),
            summary: json!({
                "event_id": event.id,
                "title": event.title,
                "club": event.club,
                "category": event.category,
                "description": description,
                "location": event.location,
                "starts": starts,
                "price": event.price,
                "food": event.food,
                "registration": event.registration,
            }),
        }
    }
}

/// Claude's stickers for `events`, by event ID and as a slide may carry them;
/// an event the answer leaves out has none.
async fn choose(
    ask: Ask,
    language: &str,
    events: &[&Unstickered],
) -> Result<HashMap<i64, Vec<String>>> {
    let listed = sticker_labels(Some(language));
    let message = json!({
        "language": language,
        "sticker_labels": listed,
        "events": events.iter().map(|event| &event.summary).collect::<Vec<_>>(),
    });
    let answer = ask(&message.to_string(), listed).await?;
    read_answer(&answer, events, listed)
}

fn read_answer(
    answer: &Map<String, Value>,
    events: &[&Unstickered],
    listed: &[String],
) -> Result<HashMap<i64, Vec<String>>> {
    let entries = answer
        .get("stickers")
        .and_then(Value::as_array)
        .context("the sticker agent gave no stickers")?;
    let mut chosen = HashMap::new();
    for event in events {
        let Some(entry) = entries
            .iter()
            .find(|entry| entry["event_id"].as_i64() == Some(event.event_id))
        else {
            continue;
        };
        let mut labels: Vec<String> = Vec::new();
        for label in entry["sticker_labels"].as_array().into_iter().flatten() {
            if let Some(label) = listed
                .iter()
                .find(|listed| Some(listed.as_str()) == label.as_str())
                && !labels.contains(label)
            {
                labels.push(label.clone());
            }
        }
        chosen.insert(event.event_id, finished(labels, &event.facts, listed));
    }
    Ok(chosen)
}

// ── Giving a batch its stickers ─────────────────────────────────────────────

fn has_stickers(stored: &IndexMap<String, Vec<String>>, event_id: i64) -> bool {
    stored
        .get(&event_id.to_string())
        .is_some_and(|labels| !labels.is_empty())
}

/// Keep `chosen` in the batch and return every choice it then holds: one
/// stored already wins over a new one. A posted batch is history and keeps its own.
async fn store(
    db: &PgPool,
    batch_id: Uuid,
    chosen: &HashMap<i64, Vec<String>>,
) -> Result<IndexMap<String, Vec<String>>> {
    let new: Map<String, Value> = chosen
        .iter()
        .map(|(event_id, labels)| (event_id.to_string(), json!(labels)))
        .collect();
    let stored: Value = sqlx::query_scalar(
        "UPDATE public.instagram_publish_batches SET sticker_selections = $2::jsonb || \
             (SELECT coalesce(jsonb_object_agg(kept.key, kept.value), '{}'::jsonb) \
              FROM jsonb_each(sticker_selections) AS kept WHERE kept.value <> '[]'::jsonb) \
         WHERE id = $1 AND status <> $3 RETURNING sticker_selections",
    )
    .bind(batch_id)
    .bind(Value::Object(new))
    .bind(STATUS_PUBLISHED)
    .fetch_optional(db)
    .await?
    .with_context(|| format!("batch {batch_id} has posted or is gone"))?;
    Ok(serde_json::from_value(stored)?)
}

/// `en` or `fr`, the sticker lists there are.
fn list_language(french: bool) -> &'static str {
    if french { "fr" } else { "en" }
}

/// Choose stickers for every event the picker offers (the slides and the
/// window's other events) in each draft of today an admin may still change,
/// except events that have some. A call that fails leaves its events for the
/// day's next curation run, or for [`complete`].
pub async fn fill_drafts(db: &PgPool, ask: Ask, now: DateTime<Utc>) -> Result<()> {
    let drafts: Vec<Uuid> = sqlx::query_scalar(
        "SELECT b.id FROM public.instagram_publish_batches b \
         JOIN public.schools s ON s.id = b.school_id \
         WHERE b.batch_kind = $1 AND b.local_date = $2 AND b.status = ANY($3) AND NOT s.hidden \
         ORDER BY s.slug",
    )
    .bind(KIND_EVENTS)
    .bind(local_date(now))
    .bind([STATUS_READY_FOR_REVIEW, STATUS_FAILED, STATUS_EMPTY])
    .fetch_all(db)
    .await?;
    let mut waiting: BTreeMap<&str, Vec<(Uuid, Unstickered)>> = BTreeMap::new();
    for batch_id in drafts {
        match unstickered(db, batch_id, now).await {
            Ok((language, events)) => waiting
                .entry(language)
                .or_default()
                .extend(events.into_iter().map(|event| (batch_id, event))),
            Err(error) => {
                tracing::error!("Could not read batch {batch_id} for its stickers: {error:#}");
            }
        }
    }
    let groups: Vec<(&str, &[(Uuid, Unstickered)])> = waiting
        .iter()
        .flat_map(|(language, events)| {
            events
                .chunks(INSTAGRAM_PUBLISHING.sticker_batch_size)
                .map(|group| (*language, group))
        })
        .collect();
    futures_util::stream::iter(groups)
        .for_each_concurrent(
            INSTAGRAM_PUBLISHING.sticker_parallel_calls,
            |(language, group)| async move {
                match fill_group(db, ask, language, group).await {
                    Ok(filled) => {
                        tracing::info!("Stickers for {filled} of {} events", group.len());
                    }
                    Err(error) => {
                        tracing::error!("No stickers yet for {} events: {error:#}", group.len())
                    }
                }
            },
        )
        .await;
    Ok(())
}

/// A draft's list language, and the events the picker offers in it that have
/// no stickers.
async fn unstickered(
    db: &PgPool,
    batch_id: Uuid,
    now: DateTime<Utc>,
) -> Result<(&'static str, Vec<Unstickered>)> {
    let batch = batches::get_batch(db, batch_id).await.map_err(job_error)?;
    let (_, zone, french) = batches::caption_school(db, &batch.row.school)
        .await
        .map_err(job_error)?;
    let stored = batch.row.stored_stickers().map_err(job_error)?;
    let events = batch
        .items
        .iter()
        .filter_map(|item| item.event.as_ref())
        .chain(&batch.other_events)
        .filter(|event| !has_stickers(&stored, event.id))
        .map(|event| Unstickered::new(event, zone, now))
        .collect();
    Ok((list_language(french), events))
}

/// One call's events, each with its batch: choose, then store batch by batch.
async fn fill_group(
    db: &PgPool,
    ask: Ask,
    language: &str,
    group: &[(Uuid, Unstickered)],
) -> Result<usize> {
    let events: Vec<&Unstickered> = group.iter().map(|(_, event)| event).collect();
    let mut chosen = choose(ask, language, &events).await?;
    let filled = chosen.len();
    let mut by_batch: BTreeMap<Uuid, HashMap<i64, Vec<String>>> = BTreeMap::new();
    for (batch_id, event) in group {
        if let Some(labels) = chosen.remove(&event.event_id) {
            by_batch
                .entry(*batch_id)
                .or_default()
                .insert(event.event_id, labels);
        }
    }
    for (batch_id, chosen) in by_batch {
        // One draft posted meanwhile never costs the others theirs.
        if let Err(error) = store(db, batch_id, &chosen).await {
            tracing::warn!("Stickers of batch {batch_id} not kept: {error:#}");
        }
    }
    Ok(filled)
}

/// The stickers of the carousel about to be drawn, every slide with some: the
/// stored ones, and for a slide without any (an event an admin added after
/// [`fill_drafts`]) what Claude chooses now, or what its facts say when the
/// call fails. A missing sticker never fails the post.
pub async fn complete(
    db: &PgPool,
    ask: Ask,
    batch: &Batch,
    now: DateTime<Utc>,
) -> IndexMap<String, Vec<String>> {
    let missing: Vec<&Event> = batch
        .items
        .iter()
        .filter_map(|item| item.event.as_ref())
        .filter(|event| !has_stickers(&batch.sticker_selections, event.id))
        .collect();
    if missing.is_empty() {
        return batch.sticker_selections.clone();
    }
    let (zone, french) = match batches::caption_school(db, &batch.row.school).await {
        Ok((_, zone, french)) => (zone, french),
        Err(error) => {
            tracing::warn!("Stickers in English: {:#}", job_error(error));
            (Tz::AMERICA_TORONTO, false)
        }
    };
    let events: Vec<Unstickered> = missing
        .into_iter()
        .map(|event| Unstickered::new(event, zone, now))
        .collect();
    let events: Vec<&Unstickered> = events.iter().collect();
    let language = list_language(french);
    let answered = choose(ask, language, &events).await;
    let chosen = at_publish(answered, &events, sticker_labels(Some(language)));
    match store(db, batch.row.id, &chosen).await {
        Ok(stored) => stored,
        Err(error) => {
            tracing::warn!("Stickers of batch {} not kept: {error:#}", batch.row.id);
            let mut stickers = batch.sticker_selections.clone();
            stickers.extend(
                chosen
                    .into_iter()
                    .map(|(event_id, labels)| (event_id.to_string(), labels)),
            );
            stickers
        }
    }
}

/// Stickers for every one of `events`: Claude's, else what the facts say.
fn at_publish(
    answered: Result<HashMap<i64, Vec<String>>>,
    events: &[&Unstickered],
    listed: &[String],
) -> HashMap<i64, Vec<String>> {
    let mut chosen = answered.unwrap_or_else(|error| {
        tracing::warn!("Stickers from the events' own facts: {error:#}");
        HashMap::new()
    });
    for event in events {
        chosen
            .entry(event.event_id)
            .or_insert_with(|| finished(Vec::new(), &event.facts, listed));
    }
    chosen
}

/// Stands in for a Claude that cannot answer, so no test ever asks the real one.
#[cfg(test)]
pub(super) fn no_answer<'a>(
    _: &'a str,
    _: &'a [String],
) -> BoxFuture<'a, Result<Map<String, Value>>> {
    async { Err(anyhow::anyhow!("no Claude in tests")) }.boxed()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(price: Option<f64>, text: &str) -> Facts {
        Facts::new("Trivia Night", Some(text), price, Vec::new(), false)
    }

    fn labels(labels: &[&str]) -> Vec<String> {
        labels.iter().map(|label| (*label).to_owned()).collect()
    }

    fn unstickered(event_id: i64, facts: Facts) -> Unstickered {
        Unstickered {
            event_id,
            facts,
            summary: json!({"event_id": event_id}),
        }
    }

    fn answered(stickers: Value) -> Map<String, Value> {
        json!({"stickers": stickers}).as_object().unwrap().clone()
    }

    #[test]
    fn free_entry_comes_off_an_event_that_costs_money() {
        let en = sticker_labels(None);
        let given = || labels(&["Free Entry", "Games", "Prizes"]);
        for costly in [
            facts(Some(5.0), "Bring your team"),
            facts(None, "Tickets are $5 at the door"),
            facts(None, "Early bird tickets on sale now for $12.50"),
            facts(None, "Entry: $3"),
            facts(None, "10$ per person"),
            facts(None, "Une section est à 5\u{a0}$ le billet"),
        ] {
            assert_eq!(
                settled(given(), &costly, en),
                ["Games", "Prizes"],
                "{costly:?}"
            );
        }
        // Free unless the event states a cost (Tony's default); money that is
        // won or raised is no cost, and a stored 0 stands beside paid seats.
        for free in [
            facts(None, "Bring your team"),
            facts(None, "$500 grand prize for the winning team"),
            facts(None, "Help us reach our fundraising goal of $135,000"),
            facts(
                Some(0.0),
                "Entrée gratuite, une section est à 5 $ le billet",
            ),
        ] {
            assert_eq!(settled(given(), &free, en), given(), "{free:?}");
        }
    }

    #[test]
    fn an_event_never_carries_both_entry_labels() {
        let en = sticker_labels(None);
        let both = || labels(&["Free Entry", "Paid Entry", "Games", "Prizes"]);
        let kept = |price| settled(both(), &facts(price, "Trivia"), en);
        assert_eq!(kept(Some(0.0)), ["Free Entry", "Games", "Prizes"]);
        assert_eq!(kept(Some(5.0)), ["Paid Entry", "Games", "Prizes"]);
        // Whoever gave both saw a cost.
        assert_eq!(kept(None), ["Paid Entry", "Games", "Prizes"]);
    }

    #[test]
    fn an_answer_is_held_to_the_list_the_limit_and_the_facts() {
        let paid = unstickered(1, facts(Some(5.0), "Dinner and dancing"));
        let wordy = unstickered(2, facts(None, "Everything at once"));
        let silent = unstickered(3, facts(None, "Come by"));
        let left_out = unstickered(4, facts(None, "Come by"));
        let events = [&paid, &wordy, &silent, &left_out];
        let answer = answered(json!([
            {"event_id": 1, "sticker_labels": ["Free Entry", "Dancing", "Cozy Vibes"]},
            {"event_id": 2, "sticker_labels":
                ["Games", "Games", "Prizes", "Karaoke", "Dancing", "Outdoor"]},
            {"event_id": 3, "sticker_labels": ["free entry"]},
            {"event_id": 99, "sticker_labels": ["Games", "Prizes"]},
        ]));
        let chosen = read_answer(&answer, &events, sticker_labels(None)).unwrap();
        assert_eq!(chosen[&1], ["Dancing", "Paid Entry"]);
        assert_eq!(chosen[&2], ["Games", "Prizes", "Karaoke", "Dancing"]);
        assert_eq!(chosen[&3], ["Free Entry", "Bring A Friend"]);
        assert_eq!(chosen.len(), 3);
        assert!(read_answer(&Map::new(), &events, sticker_labels(None)).is_err());
    }

    #[test]
    fn an_event_added_by_hand_gets_stickers_at_publish() {
        let answered_event = unstickered(1, facts(None, "Loud music all night"));
        let mut fed = facts(Some(0.0), "Slices for everyone");
        fed.food = labels(&["Cheese Pizza"]);
        let fed = unstickered(2, fed);
        let events = [&answered_event, &fed];
        let en = sticker_labels(None);
        // Claude's choice stands, and the event it left out falls back on its facts.
        let claude = HashMap::from([(1, labels(&["Live DJ", "Late Night"]))]);
        let chosen = at_publish(Ok(claude), &events, en);
        assert_eq!(chosen[&1], ["Live DJ", "Late Night"]);
        assert_eq!(chosen[&2], ["Free Entry", "Free Pizza"]);
        // A call that fails costs no slide its stickers.
        let chosen = at_publish(Err(anyhow::anyhow!("timed out")), &events, en);
        assert_eq!(chosen[&1], ["Free Entry", "Bring A Friend"]);
        assert_eq!(chosen[&2], ["Free Entry", "Free Pizza"]);
    }

    #[test]
    fn tickets_at_a_price_nobody_states_get_no_entry_label() {
        let fr = sticker_labels(Some("fr"));
        let game = facts(None, "Billets en vente sur le site des Carabins");
        assert_eq!(finished(Vec::new(), &game, fr), ["Amène Tes Amis"]);
        assert_eq!(
            finished(labels(&["Match Sportif"]), &game, fr),
            ["Match Sportif", "Amène Tes Amis"]
        );
        // With a price, or none and no tickets, the entry label is back.
        let priced = facts(Some(15.0), "Billets en vente sur le site des Carabins");
        assert_eq!(finished(Vec::new(), &priced, fr)[0], "Entrée Payante");
        let plain = facts(None, "Venez nombreux");
        assert_eq!(finished(Vec::new(), &plain, fr)[0], "Entrée Gratuite");
    }

    #[test]
    fn every_label_code_gives_is_on_its_languages_list() {
        for fact in [
            &FREE_ENTRY,
            &PAID_ENTRY,
            &FREE_PIZZA,
            &FREE_FOOD,
            &REGISTRATION,
            &INVITATION,
        ] {
            for (language, name) in [("en", fact.en), ("fr", fact.fr)] {
                assert!(
                    sticker_labels(Some(language))
                        .iter()
                        .any(|label| label == name),
                    "{name}"
                );
            }
        }
        assert_eq!(sticker_labels(None), sticker_labels(Some("en")));
    }

    #[test]
    fn the_prompt_carries_the_rules_and_the_schema_the_list() {
        let prompt = prompt().unwrap();
        assert!(!prompt.contains("{{"));
        assert!(prompt.contains(&format!("sticker_rules: {}", sticker_rules().unwrap())));
        let schema = answer_schema(sticker_labels(Some("fr")));
        let labels = &schema["properties"]["stickers"]["items"]["properties"]["sticker_labels"];
        assert_eq!(labels["items"]["enum"][0], "Entrée Gratuite");
        assert_eq!(labels["minItems"], 2);
        assert_eq!(labels["maxItems"], 4);
    }

    #[test]
    fn an_empty_choice_counts_as_none() {
        let stored = IndexMap::from([
            ("1".to_owned(), labels(&["Games"])),
            ("2".to_owned(), Vec::new()),
        ]);
        assert!(has_stickers(&stored, 1));
        assert!(!has_stickers(&stored, 2));
        assert!(!has_stickers(&stored, 3));
    }
}
