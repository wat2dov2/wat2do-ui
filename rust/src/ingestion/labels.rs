//! The event labeler: Sonnet decides the labels of the events Haiku lists.
//!
//! The ingestion agent (Haiku) decides whether a post is an event and writes its
//! title, dates and place, with a first guess at its labels so it never shows
//! unlabelled. This worker (Tony, 2026-11-29: "I want Haiku to still filter out
//! events vs non-event posts, but Sonnet to decide the labels") then sends events
//! still to come that carry no Sonnet labels (`events.labelled_at` is null),
//! `label_batch_size` at a time and soonest first, to one Claude call with no tools
//! (`label_model`, system prompt `ingestion/label_prompt.md` in the local prompts
//! folder). It writes back `category`, `competition`, `employers_on_campus`,
//! `free_food_on_campus`, `sports_game`, `campus_season_ids`, `promotable` and
//! `food`, stamps `labelled_at`, and refreshes the changed events' school feeds.
//!
//! A database trigger clears `labelled_at` whenever the agent writes the event
//! again, so a later post about it is labelled afresh. A label is written only
//! over the very text it was decided from, so an event the agent changed while
//! Sonnet read it waits for the next pass. A batch goes once it is full or one
//! of its events has waited `label_wait_seconds`; an event a call failed on, or
//! that its answer left out, waits `label_retry_minutes`; Claude's usage limit
//! pauses the labeler until it lifts. Only listings ingestion wrote are labelled,
//! never a submitted or ticketed one.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use anyhow::{Context, Result};
use chrono::Utc;
use serde::Serialize;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::time::Instant;

use super::prompt::DISCOVERY_RULES;
use super::stop::Stop;
use crate::claude::{self, Agent, Limited};
use crate::constants::EVENT_CATEGORIES;
use crate::controlbox::{EVENT_DISCOVERY, INGESTION};
use crate::instagram_publishing::curation::promotion_rules;
use crate::prompts;
use crate::revalidation::revalidate_schools;
use crate::schools::campus_season_prompt;

/// Inside the agents' prefix, so the processor's start clears what a killed call left.
const WORKDIR_PREFIX: &str = "wat2do-ingestion-label-";
const PROMPT: &str = "ingestion/label_prompt.md";
/// How much of a post's text, and of the agent's summary, Sonnet reads.
const TEXT_CHARACTERS: usize = 2000;
/// Upcoming dates shown per event; a longer series says how many more it has.
const DATES_SHOWN: usize = 6;
/// The most food items kept for one event.
const FOOD_ITEMS: usize = 12;

/// What a label is decided from, as one md5: a label is written only while it still matches.
const INPUTS: &str = "md5(row(e.title, e.club, e.description, e.price, e.registration, \
    e.location, e.map_location, e.food, e.source_url)::text)";

/// The labels this worker owns, as the event has them or as Sonnet decided them.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Labels {
    pub category: Option<String>,
    pub competition: Option<bool>,
    pub employers_on_campus: Option<bool>,
    pub free_food_on_campus: Option<bool>,
    pub sports_game: Option<bool>,
    pub campus_season_ids: Option<Vec<String>>,
    pub promotable: Option<bool>,
    pub food: Value,
}

/// An event to label, with what Sonnet reads and the labels it has now.
#[derive(Debug, sqlx::FromRow)]
pub struct Event {
    pub id: i32,
    pub school: String,
    school_name: String,
    pub title: String,
    club: String,
    description: String,
    caption: String,
    price: Option<f64>,
    registration: bool,
    location: String,
    map_location: Option<String>,
    food: Option<Value>,
    category: Option<String>,
    competition: Option<bool>,
    employers_on_campus: Option<bool>,
    free_food_on_campus: Option<bool>,
    sports_game: Option<bool>,
    campus_season_ids: Option<Vec<String>>,
    promotable: Option<bool>,
    dates: Vec<String>,
    inputs: String,
}

impl Event {
    pub fn labels(&self) -> Labels {
        Labels {
            category: self.category.clone(),
            competition: self.competition,
            employers_on_campus: self.employers_on_campus,
            free_food_on_campus: self.free_food_on_campus,
            sports_game: self.sports_game,
            campus_season_ids: self.campus_season_ids.clone(),
            promotable: self.promotable,
            food: self.food.clone().unwrap_or_else(|| json!([])),
        }
    }
}

/// Sonnet's labels for one event, with its few words of evidence.
#[derive(Debug, Clone)]
pub struct Decided {
    pub labels: Labels,
    pub why: String,
}

/// Which events a read picks.
pub(super) enum Pick<'a> {
    /// Unlabelled events to come, soonest first, except those waiting for a retry.
    Due { except: &'a [i32] },
    /// The most recently listed events to come, labelled or not (a dry run).
    Recent,
}

/// Up to `limit` events to come that ingestion listed, with what Sonnet reads.
pub(super) async fn read_events(db: &PgPool, pick: Pick<'_>, limit: usize) -> Result<Vec<Event>> {
    let (filter, order) = match pick {
        Pick::Due { .. } => (
            "AND e.labelled_at IS NULL AND NOT (e.id = ANY($2))",
            "upcoming.starts, e.id",
        ),
        Pick::Recent => ("", "e.added_at DESC, e.id DESC"),
    };
    let statement = format!(
        "WITH upcoming AS (\
             SELECT d.event_id, min(d.dtstart_utc) AS starts FROM public.event_dates d \
             WHERE coalesce(d.dtend_utc, d.dtstart_utc) >= now() GROUP BY d.event_id), \
         picked AS (\
             SELECT e.id, row_number() OVER (ORDER BY {order}) AS rank \
             FROM upcoming JOIN public.events e ON e.id = upcoming.event_id \
             WHERE e.ingestion_source IN ('instagram_scraper', 'directory') AND NOT e.cancelled \
                 AND NOT public.is_ticketed_event(e.id) {filter} \
             ORDER BY {order} LIMIT $1) \
         SELECT e.id, s.slug AS school, s.name AS school_name, e.title::text AS title, \
             e.club::text AS club, left(coalesce(e.description, ''), {TEXT_CHARACTERS}) AS description, \
             left(coalesce(i.post->>'caption', i.post->>'text', ''), {TEXT_CHARACTERS}) AS caption, \
             e.price, e.registration, e.location::text AS location, \
             e.map_location::text AS map_location, e.food, e.category::text AS category, \
             e.competition, e.employers_on_campus, e.free_food_on_campus, e.sports_game, \
             e.campus_season_ids, e.promotable, \
             ARRAY(SELECT to_char(public.utc_to_local(d.dtstart_utc, s.timezone), \
                     'Dy YYYY-MM-DD HH24:MI') \
                 FROM public.event_dates d \
                 WHERE d.event_id = e.id AND coalesce(d.dtend_utc, d.dtstart_utc) >= now() \
                 ORDER BY d.dtstart_utc) AS dates, \
             {INPUTS} AS inputs \
         FROM picked JOIN public.events e ON e.id = picked.id \
         JOIN public.schools s ON s.id = e.school_id \
         LEFT JOIN public.ingestion_items i ON i.source_url = e.source_url \
         ORDER BY picked.rank"
    );
    let limit = i64::try_from(limit)?;
    let query = sqlx::query_as::<_, Event>(&statement).bind(limit);
    let query = match pick {
        Pick::Due { except } => query.bind(except),
        Pick::Recent => query,
    };
    Ok(query.fetch_all(db).await?)
}

/// Keep the labels of every event to come up to date while the processor runs.
pub async fn run(db: PgPool, stopping: Stop) {
    let mut labeler = Labeler::default();
    while !stopping.is_set() {
        let poll = Duration::from_secs(INGESTION.label_poll_seconds);
        let pause = match labeler.pass(&db).await {
            Ok(Pass::Labelled) => continue,
            Ok(Pass::Idle) => poll,
            Ok(Pass::Limited(limited)) => {
                tracing::warn!("Event labels wait for Claude: {}", limited.message);
                limited
                    .resets_at
                    .and_then(|resets_at| (resets_at - Utc::now()).to_std().ok())
                    .unwrap_or(Duration::from_secs(INGESTION.agent_pause_seconds))
            }
            Err(error) => {
                tracing::warn!("Event labels failed: {error:#}");
                poll
            }
        };
        stopping.sleep(pause).await;
    }
}

enum Pass {
    /// A batch went; look for the next at once.
    Labelled,
    /// Nothing is due yet.
    Idle,
    Limited(Limited),
}

/// When each unlabelled event was first seen, and when a call last failed on it.
#[derive(Default)]
struct Labeler {
    seen: HashMap<i32, Instant>,
    failed: HashMap<i32, Instant>,
}

impl Labeler {
    async fn pass(&mut self, db: &PgPool) -> Result<Pass> {
        let now = Instant::now();
        let retry = Duration::from_secs(INGESTION.label_retry_minutes * 60);
        self.failed.retain(|_, at| now.duration_since(*at) < retry);
        let except: Vec<i32> = self.failed.keys().copied().collect();
        let batch_size = INGESTION.label_batch_size;
        let events = read_events(db, Pick::Due { except: &except }, batch_size).await?;
        let listed: HashSet<i32> = events.iter().map(|event| event.id).collect();
        self.seen.retain(|id, _| listed.contains(id));
        for event in &events {
            self.seen.entry(event.id).or_insert(now);
        }
        let wait = Duration::from_secs(INGESTION.label_wait_seconds);
        let due = events.len() >= batch_size
            || self
                .seen
                .values()
                .any(|seen| now.duration_since(*seen) >= wait);
        if events.is_empty() || !due {
            return Ok(Pass::Idle);
        }
        let decided = match label(&events).await {
            Ok(decided) => decided,
            Err(error) => {
                return match error.downcast::<Limited>() {
                    Ok(limited) => Ok(Pass::Limited(limited)),
                    Err(error) => {
                        self.failed
                            .extend(events.iter().map(|event| (event.id, now)));
                        Err(error)
                    }
                };
            }
        };
        let mut changed_schools = Vec::new();
        for (event, decided) in events.iter().zip(decided) {
            let Some(decided) = decided else {
                self.failed.insert(event.id, now);
                continue;
            };
            if save(db, event, &decided.labels).await? && decided.labels != event.labels() {
                changed_schools.push(event.school.clone());
            }
        }
        revalidate_schools(&changed_schools, &["events"]).await;
        Ok(Pass::Labelled)
    }
}

/// Write Sonnet's labels and stamp the event labelled, unless the agent changed
/// what they were decided from meanwhile; whether they were written.
pub(super) async fn save(db: &PgPool, event: &Event, labels: &Labels) -> Result<bool> {
    let statement = format!(
        "UPDATE public.events e SET category = $2, competition = $3, employers_on_campus = $4, \
             free_food_on_campus = $5, sports_game = $6, campus_season_ids = $7, \
             promotable = $8, food = $9, labelled_at = now() \
         WHERE e.id = $1 AND e.labelled_at IS NULL AND {INPUTS} = $10"
    );
    let written = sqlx::query(&statement)
        .bind(event.id)
        .bind(&labels.category)
        .bind(labels.competition)
        .bind(labels.employers_on_campus)
        .bind(labels.free_food_on_campus)
        .bind(labels.sports_game)
        .bind(&labels.campus_season_ids)
        .bind(labels.promotable)
        .bind(&labels.food)
        .bind(&event.inputs)
        .execute(db)
        .await?;
    Ok(written.rows_affected() == 1)
}

/// Sonnet's labels for each event, in order; `None` where its answer had none
/// that could be used. An error means no event was labelled.
pub async fn label(events: &[Event]) -> Result<Vec<Option<Decided>>> {
    let answer = ask(&batch_input(events, Utc::now().date_naive())).await?;
    read_answer(&answer, events)
}

/// The labeler's system prompt, from the prompt files as they are now.
fn system_prompt() -> Result<String> {
    let categories = EVENT_CATEGORIES
        .iter()
        .map(|category| format!("'{category}'"))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(prompts::fill(
        &prompts::read(PROMPT)?,
        &[
            ("categories", categories),
            ("discovery_rules", DISCOVERY_RULES.clone()),
            ("promotion_rules", promotion_rules()?),
        ],
    ))
}

/// The season IDs a school lists.
fn season_ids(school: &str) -> Vec<&'static str> {
    EVENT_DISCOVERY
        .campus_seasons
        .schools
        .get(school)
        .map(|configured| {
            configured
                .seasons
                .iter()
                .map(|season| season.id.as_str())
                .collect()
        })
        .unwrap_or_default()
}

/// The events grouped by school, each school with its campus seasons, then one
/// JSON line per event numbered by its place in `events`.
fn batch_input(events: &[Event], today: chrono::NaiveDate) -> String {
    let mut schools: Vec<&str> = Vec::new();
    for event in events {
        if !schools.contains(&event.school.as_str()) {
            schools.push(&event.school);
        }
    }
    let mut sections = vec![format!("Today: {}", today.format("%A %Y-%m-%d"))];
    for school in schools {
        let mut lines = Vec::new();
        for (index, event) in events.iter().enumerate() {
            if event.school != school {
                continue;
            }
            if lines.is_empty() {
                lines.push(format!("## School {school} ({})", event.school_name));
                lines.push(campus_season_prompt(school));
                lines.push("Events (one JSON per line):".to_owned());
            }
            lines.push(event_line(index, event).to_string());
        }
        sections.push(lines.join("\n"));
    }
    sections.join("\n\n")
}

fn event_line(index: usize, event: &Event) -> Value {
    let text = if event.caption.trim().is_empty() {
        &event.description
    } else {
        &event.caption
    };
    let mut dates: Vec<String> = event.dates.iter().take(DATES_SHOWN).cloned().collect();
    if event.dates.len() > DATES_SHOWN {
        dates.push(format!("and {} more", event.dates.len() - DATES_SHOWN));
    }
    let mut line = json!({
        "i": index,
        "title": event.title,
        "club": event.club,
        "text": text.trim(),
        "price": event.price,
        "registration": event.registration,
        "location": event.location,
        "map_location": event.map_location,
        "dates": dates,
        "food_seen": event.food.clone().unwrap_or_else(|| json!([])),
    });
    if text.trim() != event.description.trim() && !event.description.trim().is_empty() {
        line["summary"] = json!(event.description.trim());
    }
    line
}

fn schema() -> Value {
    let flag = json!({"type": ["boolean", "null"]});
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["labels"],
        "properties": {
            "labels": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": [
                        "i", "why", "category", "competition", "employers_on_campus",
                        "free_food_on_campus", "sports_game", "campus_season_ids",
                        "promotable", "food"
                    ],
                    "properties": {
                        "i": {"type": "integer"},
                        "why": {"type": "string"},
                        "category": {"enum": EVENT_CATEGORIES},
                        "competition": flag,
                        "employers_on_campus": flag,
                        "free_food_on_campus": flag,
                        "sports_game": flag,
                        "campus_season_ids": {
                            "type": ["array", "null"],
                            "items": {"type": "string"},
                        },
                        "promotable": {"type": "boolean"},
                        "food": {"type": "array", "items": {"type": "string"}},
                    },
                },
            },
        },
    })
}

async fn ask(input: &str) -> Result<Map<String, Value>> {
    let system_prompt = system_prompt()?;
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    claude::run_agent(
        input,
        workdir.path(),
        Agent {
            name: "Event labeler",
            job: "ingestion-label",
            model: &INGESTION.label_model,
            effort: None,
            system_prompt: Some(&system_prompt),
            tools: &[],
            allowed_tools: &[],
            schema: &schema(),
            timeout: Duration::from_secs(INGESTION.label_timeout_seconds),
            env: claude::claude_environment(),
        },
    )
    .await
}

/// Each event's labels from the answer; an event the answer leaves out, labels
/// twice or gives a category we do not have gets none. Season IDs its school
/// does not list are dropped, and food items are trimmed.
fn read_answer(answer: &Map<String, Value>, events: &[Event]) -> Result<Vec<Option<Decided>>> {
    let entries = answer
        .get("labels")
        .and_then(Value::as_array)
        .context("Event labeler gave no labels")?;
    let mut decided: Vec<Option<Decided>> = vec![None; events.len()];
    let mut answered = vec![0usize; events.len()];
    for entry in entries {
        let Some(index) = entry
            .get("i")
            .and_then(Value::as_u64)
            .and_then(|index| usize::try_from(index).ok())
            .filter(|&index| index < events.len())
        else {
            continue;
        };
        answered[index] += 1;
        decided[index] = read_labels(entry, &events[index].school);
    }
    Ok(decided
        .into_iter()
        .zip(answered)
        .map(|(decided, times)| decided.filter(|_| times == 1))
        .collect())
}

fn read_labels(entry: &Value, school: &str) -> Option<Decided> {
    let flag = |name: &str| match entry.get(name) {
        Some(Value::Bool(value)) => Some(Some(*value)),
        Some(Value::Null) => Some(None),
        _ => None,
    };
    let category = entry
        .get("category")
        .and_then(Value::as_str)
        .filter(|category| EVENT_CATEGORIES.contains(category))?;
    let listed = season_ids(school);
    let campus_season_ids = match entry.get("campus_season_ids")? {
        Value::Null => None,
        Value::Array(ids) => {
            let mut kept: Vec<String> = Vec::new();
            for id in ids.iter().filter_map(Value::as_str) {
                if listed.contains(&id) && !kept.iter().any(|kept| kept == id) {
                    kept.push(id.to_owned());
                }
            }
            Some(kept)
        }
        _ => return None,
    };
    let mut food: Vec<String> = Vec::new();
    for item in entry
        .get("food")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
    {
        let item = item.trim();
        if !item.is_empty() && food.len() < FOOD_ITEMS && !food.iter().any(|kept| kept == item) {
            food.push(item.to_owned());
        }
    }
    Some(Decided {
        labels: Labels {
            category: Some(category.to_owned()),
            competition: flag("competition")?,
            employers_on_campus: flag("employers_on_campus")?,
            free_food_on_campus: flag("free_food_on_campus")?,
            sports_game: flag("sports_game")?,
            campus_season_ids,
            promotable: Some(entry.get("promotable")?.as_bool()?),
            food: json!(food),
        },
        why: entry
            .get("why")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned(),
    })
}

/// A dry run: label the `limit` most recently listed events to come without
/// writing anything; each event with its labels now and Sonnet's.
pub async fn dry_run(db: &PgPool, limit: usize) -> Result<Vec<Value>> {
    let events = read_events(db, Pick::Recent, limit).await?;
    let mut compared = Vec::new();
    for batch in events.chunks(INGESTION.label_batch_size.max(1)) {
        let decided = label(batch).await?;
        for (event, decided) in batch.iter().zip(decided) {
            compared.push(json!({
                "id": event.id,
                "school": event.school,
                "title": event.title,
                "club": event.club,
                "text": event_line(0, event)["text"],
                "price": event.price,
                "location": event.location,
                "dates": event.dates.iter().take(DATES_SHOWN).collect::<Vec<_>>(),
                "now": event.labels(),
                "sonnet": decided.as_ref().map(|decided| &decided.labels),
                "why": decided.as_ref().map(|decided| decided.why.as_str()),
            }));
        }
    }
    Ok(compared)
}

#[cfg(test)]
pub(super) fn test_event(id: i32, school: &str, inputs: &str) -> Event {
    Event {
        id,
        school: school.into(),
        school_name: "University of Waterloo".into(),
        title: "Games Night".into(),
        club: "Games Club".into(),
        description: "Board games and pizza.".into(),
        caption: "Games night Friday 7pm in SLC, free pizza!".into(),
        price: Some(0.0),
        registration: false,
        location: "SLC 3223".into(),
        map_location: Some("Student Life Centre, Waterloo, ON".into()),
        food: Some(json!(["Pizza"])),
        category: Some("Games & Recreation".into()),
        competition: Some(true),
        employers_on_campus: None,
        free_food_on_campus: Some(true),
        sports_game: None,
        campus_season_ids: None,
        promotable: Some(true),
        dates: vec!["Fri 2026-12-04 19:00".into()],
        inputs: inputs.into(),
    }
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;
    use serde_json::{Value, json};

    use super::{batch_input, read_answer, schema, system_prompt, test_event};
    use crate::controlbox::INGESTION;

    fn entry(index: usize) -> Value {
        json!({
            "i": index,
            "why": "Free pizza in caption, SLC.",
            "category": "Games & Recreation",
            "competition": false,
            "employers_on_campus": false,
            "free_food_on_campus": true,
            "sports_game": null,
            "campus_season_ids": ["holidays", "not-a-season", "holidays"],
            "promotable": true,
            "food": [" Pizza ", "", "Pizza", "Pop"],
        })
    }

    #[test]
    fn the_control_box_labels_with_sonnet_in_batches() {
        assert!(INGESTION.labeler_enabled);
        assert_eq!(INGESTION.label_model, "claude-sonnet-5-5");
        assert_eq!(INGESTION.label_batch_size, 15);
    }

    #[test]
    fn the_system_prompt_fills_every_placeholder() {
        let prompt = system_prompt().unwrap();
        assert!(!prompt.contains("{{"), "unfilled placeholder");
        assert!(prompt.contains("'Games & Recreation'"));
        assert!(prompt.contains("- competition:"));
        assert!(prompt.contains("promotion_rules: Test fixture"));
        assert!(
            schema()["properties"]["labels"]["items"]["properties"]["category"]["enum"]
                .as_array()
                .unwrap()
                .contains(&json!("Arts & Culture"))
        );
    }

    #[test]
    fn events_are_grouped_by_school_with_its_seasons_and_keep_their_numbers() {
        let mut other = test_event(2, "mcgill", "b");
        other.school_name = "McGill University".into();
        other.caption = String::new();
        other.dates = (1..=8)
            .map(|day| format!("Mon 2026-12-0{day} 18:00"))
            .collect();
        let events = [
            test_event(1, "uwaterloo", "a"),
            other,
            test_event(3, "uwaterloo", "c"),
        ];
        let input = batch_input(&events, NaiveDate::from_ymd_opt(2026, 11, 29).unwrap());
        let lines: Vec<&str> = input.lines().collect();
        assert_eq!(lines[0], "Today: Sunday 2026-11-29");
        let waterloo = input
            .find("## School uwaterloo (University of Waterloo)")
            .unwrap();
        let mcgill = input.find("## School mcgill (McGill University)").unwrap();
        assert!(waterloo < mcgill);
        assert!(input.contains("CAMPUS SEASONS FOR uwaterloo:"));
        let json_lines: Vec<Value> = lines
            .iter()
            .filter(|line| line.starts_with('{'))
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let numbers: Vec<u64> = json_lines
            .iter()
            .map(|line| line["i"].as_u64().unwrap())
            .collect();
        assert_eq!(numbers, vec![0, 2, 1]);
        assert_eq!(
            json_lines[0]["text"],
            "Games night Friday 7pm in SLC, free pizza!"
        );
        assert_eq!(json_lines[0]["summary"], "Board games and pizza.");
        assert_eq!(json_lines[0]["food_seen"], json!(["Pizza"]));
        // With no caption the summary is the text, so it is not repeated.
        assert_eq!(json_lines[2]["text"], "Board games and pizza.");
        assert!(json_lines[2].get("summary").is_none());
        assert_eq!(json_lines[2]["dates"].as_array().unwrap().len(), 7);
        assert_eq!(json_lines[2]["dates"][6], "and 2 more");
    }

    #[test]
    fn answers_are_checked_event_by_event() {
        let events = [
            test_event(1, "uwaterloo", "a"),
            test_event(2, "uwaterloo", "b"),
            test_event(3, "uwaterloo", "c"),
            test_event(4, "uwaterloo", "d"),
        ];
        let mut unknown_category = entry(2);
        unknown_category["category"] = json!("Parties");
        let answer = json!({"labels": [entry(0), entry(1), entry(1), unknown_category, entry(9)]});
        let decided = read_answer(answer.as_object().unwrap(), &events).unwrap();
        // Event 1 was answered twice, event 2's category is not ours, event 3 was left out.
        assert!(decided[1].is_none() && decided[2].is_none() && decided[3].is_none());
        let first = decided[0].as_ref().unwrap();
        assert_eq!(first.labels.category.as_deref(), Some("Games & Recreation"));
        assert_eq!(first.labels.competition, Some(false));
        assert_eq!(first.labels.sports_game, None);
        assert_eq!(first.labels.promotable, Some(true));
        assert_eq!(
            first.labels.campus_season_ids,
            Some(vec!["holidays".to_owned()])
        );
        assert_eq!(first.labels.food, json!(["Pizza", "Pop"]));
        assert_eq!(first.why, "Free pizza in caption, SLC.");
    }

    #[test]
    fn an_answer_without_labels_is_an_error() {
        let events = [test_event(1, "uwaterloo", "a")];
        for answer in [json!({}), json!({"labels": "none"})] {
            assert!(read_answer(answer.as_object().unwrap(), &events).is_err());
        }
    }
}
