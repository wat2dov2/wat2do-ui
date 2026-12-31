//! The career label pass: what the career tier (`api/premium`) lists.
//!
//! Claude reads the events still to come and the open positions, `batch` at a
//! time with no tools (system prompt `career_labels/prompt.md` in the local
//! prompts folder), and says which help a student into a profession, what they
//! are about, whether they are online, whom they let in, which companies they
//! name and until when a position can be applied for. That is kept in
//! `career_labels` and nowhere else: this pass never writes an event or a
//! position, and the site's own labels are another pass's (`labels`).
//!
//! Each row of `career_labels` carries the hash of the very text it was decided
//! from, so an event or position is read once, and again only when its text
//! changes. A run reads at most `per_run` of them, events before positions and
//! soonest first; one whose answer could not be used waits a day. Switched on
//! and tuned in `controlbox/premium.json` (`career_labels`). `load` keeps the
//! answers of a run made outside, which filled the table the first time.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result};
use chrono::{NaiveDate, Utc};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::time::Instant;

use super::stop::Stop;
use crate::api::premium::listing::posted_at;
use crate::api::premium::model::{CareerLabels, OPEN_TO, TOPICS};
use crate::api::routes::positions::OpenWindow;
use crate::claude::{self, Agent, Limited};
use crate::controlbox::{INGESTION, PREMIUM};
use crate::prompts;
use crate::pyjson;

/// Inside the agents' prefix, so the processor's start clears what a killed call left.
const WORKDIR_PREFIX: &str = "wat2do-ingestion-career-";
const PROMPT: &str = "career_labels/prompt.md";
/// How long a row waits after an answer that could not be used.
const RETRY: Duration = Duration::from_secs(24 * 60 * 60);
const EXAMS: &[&str] = &["mcat", "lsat"];
const COMPANY_ROLES: &[&str] = &["hosts", "sponsors", "attends"];
/// What Claude sees of a row, in the order the prompt lists it.
const SHOWN: &[&str] = &[
    "kind",
    "school",
    "title",
    "club",
    "location",
    "text",
    "position_type",
    "requirements",
    "compensation",
    POSTED,
];
/// The one field that is not of the text, so not part of `source_hash`.
const POSTED: &str = "posted";

/// `{"name":value,...}` of the columns that hold something. The first fill of
/// `career_labels` hashed the same text, with its names in this order, so
/// neither may change without reading every row again.
fn shown(columns: &[(&str, &str)]) -> String {
    let fields = columns
        .iter()
        .map(|(name, value)| format!("'\"{name}\":' || to_json(nullif({value}, ''))::text"))
        .collect::<Vec<_>>()
        .join(", ");
    format!("'{{' || concat_ws(',', {fields}) || '}}'")
}

/// The events to come and the open positions Claude has not read as they are
/// now, on `$1` and `$2` (an `OpenWindow`), `$3` (hashes to leave alone) and `$4`.
static DUE: LazyLock<String> = LazyLock::new(|| {
    format!(
        "WITH listed AS (\
             SELECT 'event' AS kind, e.id::bigint AS item_id, next.starts AS place, \
                 NULL::date AS posted, {} AS shown \
             FROM public.events e \
             JOIN public.schools s ON s.id = e.school_id AND NOT s.hidden \
             LEFT JOIN public.clubs c ON c.id = e.club_id \
             CROSS JOIN LATERAL (SELECT min(d.dtstart_utc) AS starts FROM public.event_dates d \
                 WHERE d.event_id = e.id AND coalesce(d.dtend_utc, d.dtstart_utc) > now()) next \
             WHERE next.starts IS NOT NULL AND NOT e.cancelled \
                 AND e.sports_game IS DISTINCT FROM true \
             UNION ALL \
             SELECT 'position', p.id, coalesce(p.deadline_at, p.deadline_date, 'infinity'), \
                 ({} AT TIME ZONE s.timezone)::date, {} \
             FROM public.positions p \
             JOIN public.schools s ON s.id = p.school_id AND NOT s.hidden \
             JOIN public.clubs c ON c.id = p.club_id \
             WHERE {}), \
         hashed AS (SELECT kind, item_id, place, posted, shown, \
             encode(sha256(convert_to(shown, 'UTF8')), 'hex') AS source_hash FROM listed) \
         SELECT kind, item_id, posted, shown, hashed.source_hash \
         FROM hashed LEFT JOIN public.career_labels l USING (kind, item_id) \
         WHERE l.source_hash IS DISTINCT FROM hashed.source_hash \
             AND hashed.source_hash <> ALL($3) \
         ORDER BY kind, place, item_id LIMIT $4",
        shown(&[
            ("club", "coalesce(c.club_name, e.club)"),
            ("kind", "'event'"),
            ("location", "e.location"),
            ("school", "s.name"),
            ("text", "e.description"),
            ("title", "e.title"),
        ]),
        posted_at("p"),
        shown(&[
            ("club", "c.club_name"),
            ("compensation", "p.compensation"),
            ("kind", "'position'"),
            ("location", "p.location"),
            ("position_type", "p.position_type"),
            (
                "requirements",
                "(SELECT string_agg(requirement, '; ' ORDER BY place) \
                  FROM jsonb_array_elements_text(p.requirements) \
                  WITH ORDINALITY AS listed (requirement, place))"
            ),
            ("school", "s.name"),
            ("text", "p.description"),
            ("title", "p.title"),
        ]),
        OpenWindow::sql("p", "$1", "$2"),
    )
});

/// An event or position to read.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct Item {
    pub kind: String,
    pub item_id: i64,
    /// The day a position was posted, which gives the dates in its text a year.
    pub posted: Option<NaiveDate>,
    /// What else Claude sees of it, as JSON; `source_hash` is of this.
    pub shown: String,
    pub source_hash: String,
}

/// What Claude said of one item.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(super) struct Decided {
    pub is_career: bool,
    #[serde(flatten)]
    pub labels: CareerLabels,
    /// The deadline a position's text states.
    pub closes_on: Option<NaiveDate>,
}

/// One row of `career_labels`.
#[derive(Debug, Clone, Serialize)]
pub(super) struct Labelled {
    pub kind: String,
    pub item_id: i64,
    #[serde(flatten)]
    pub decided: Decided,
    pub source_hash: String,
}

/// Up to `limit` items to read, leaving out those with a hash in `except`.
pub(super) async fn due(db: &PgPool, except: &[String], limit: usize) -> Result<Vec<Item>> {
    let open = OpenWindow::now();
    Ok(sqlx::query_as(&DUE)
        .bind(open.now)
        .bind(open.cutoff)
        .bind(except)
        .bind(i64::try_from(limit)?)
        .fetch_all(db)
        .await?)
}

/// Which labels win when an item has some already, read in another text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Newer {
    Rows,
    Kept,
}

/// Keep the labels of those `rows` whose event or position is still there; how
/// many were written. Labels of the same text are always replaced.
pub(super) async fn save(db: &PgPool, rows: &[Labelled], newer: Newer) -> Result<usize> {
    let written = sqlx::query(
        "INSERT INTO public.career_labels AS kept (kind, item_id, is_career, topics, exam, \
             online, open_to, companies, company_role, closes_on, source_hash) \
         SELECT kind, item_id, is_career, topics, exam, online, open_to, companies, \
             company_role, CASE WHEN kind = 'position' THEN closes_on END, source_hash \
         FROM jsonb_to_recordset($1) AS given (kind text, item_id bigint, is_career boolean, \
             topics text[], exam text, online boolean, open_to text, companies text[], \
             company_role text, closes_on date, source_hash text) \
         WHERE (kind = 'event' AND EXISTS \
                 (SELECT 1 FROM public.events e WHERE e.id = item_id)) \
             OR (kind = 'position' AND EXISTS \
                 (SELECT 1 FROM public.positions p WHERE p.id = item_id)) \
         ON CONFLICT (kind, item_id) DO UPDATE SET is_career = EXCLUDED.is_career, \
             topics = EXCLUDED.topics, exam = EXCLUDED.exam, online = EXCLUDED.online, \
             open_to = EXCLUDED.open_to, companies = EXCLUDED.companies, \
             company_role = EXCLUDED.company_role, closes_on = EXCLUDED.closes_on, \
             source_hash = EXCLUDED.source_hash, labelled_at = now() \
         WHERE $2 OR kept.source_hash = EXCLUDED.source_hash",
    )
    .bind(serde_json::to_value(rows)?)
    .bind(newer == Newer::Rows)
    .execute(db)
    .await?;
    Ok(usize::try_from(written.rows_affected())?)
}

/// What `load` did with a file's lines.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Loaded {
    pub lines: usize,
    /// Lines whose labels contradict themselves, which the pass will read again.
    pub unusable: usize,
    /// Items written; the others are gone, or were read again since.
    pub written: usize,
}

/// Keep the labels in a file of one JSON object a line: an answer's fields with
/// `kind`, `item_id` and `source_hash`. Loading it again changes nothing, and
/// labels the pass has read in a newer text stay.
pub async fn load(db: &PgPool, file: &Path) -> Result<Loaded> {
    let text = std::fs::read_to_string(file)
        .with_context(|| format!("could not read {}", file.display()))?;
    let mut lines = 0;
    let mut unusable = 0;
    // An item labelled twice in one file keeps the last.
    let mut rows = BTreeMap::new();
    for (number, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        lines += 1;
        let row = || -> Option<(Value, String, i64, String)> {
            let entry: Value = serde_json::from_str(line).ok()?;
            let kind = entry["kind"].as_str()?.to_owned();
            let item_id = entry["item_id"].as_i64()?;
            let source_hash = entry["source_hash"].as_str()?.to_owned();
            Some((entry, kind, item_id, source_hash))
        };
        let (entry, kind, item_id, source_hash) =
            row().with_context(|| format!("line {} is not a labelled item", number + 1))?;
        match read_labels(&entry) {
            Some(decided) => {
                rows.insert(
                    (kind.clone(), item_id),
                    Labelled {
                        kind,
                        item_id,
                        decided,
                        source_hash,
                    },
                );
            }
            None => unusable += 1,
        }
    }
    let rows: Vec<Labelled> = rows.into_values().collect();
    Ok(Loaded {
        lines,
        unusable,
        written: save(db, &rows, Newer::Kept).await?,
    })
}

/// Keep the labels up to date while the processor runs.
pub async fn run(db: PgPool, stopping: Stop) {
    let mut pass = Pass::default();
    while !stopping.is_set() {
        let mut pause = Duration::from_secs(PREMIUM.career_labels.minutes_between_runs * 60);
        if let Err(error) = pass.run(&db, &stopping).await {
            match error.downcast::<Limited>() {
                Ok(limited) => {
                    tracing::warn!("Career labels wait for Claude: {}", limited.message);
                    pause = limited
                        .resets_at
                        .and_then(|resets_at| (resets_at - Utc::now()).to_std().ok())
                        .unwrap_or(Duration::from_secs(INGESTION.agent_pause_seconds));
                }
                Err(error) => tracing::warn!("Career labels failed: {error:#}"),
            }
        }
        stopping.sleep(pause).await;
    }
}

/// One run by hand; how many items were labelled. None while it is switched off.
pub async fn run_once(db: &PgPool) -> Result<usize> {
    if !PREMIUM.career_labels.enabled {
        return Ok(0);
    }
    Pass::default().run(db, &Stop::default()).await
}

/// What the next batch would get, without writing it, switched on or off.
pub async fn dry_run(db: &PgPool) -> Result<Vec<Value>> {
    let items = due(db, &[], PREMIUM.career_labels.batch).await?;
    let decided = label(&items).await?;
    Ok(items
        .iter()
        .zip(decided)
        .map(|(item, decided)| {
            json!({
                "kind": item.kind,
                "item_id": item.item_id,
                "shown": serde_json::from_str::<Value>(&item.shown).unwrap_or_default(),
                "decided": decided,
            })
        })
        .collect())
}

/// When each text last got an answer that could not be used, by its hash.
#[derive(Default)]
struct Pass {
    failed: HashMap<String, Instant>,
}

impl Pass {
    /// Read what is due, up to `per_run`; how many items were labelled.
    async fn run(&mut self, db: &PgPool, stopping: &Stop) -> Result<usize> {
        let control = &PREMIUM.career_labels;
        self.failed.retain(|_, at| at.elapsed() < RETRY);
        let except: Vec<String> = self.failed.keys().cloned().collect();
        let items = due(db, &except, control.per_run).await?;
        let mut labelled = 0;
        for batch in items.chunks(control.batch) {
            if stopping.is_set() {
                break;
            }
            let mut rows = Vec::new();
            for (item, decided) in batch.iter().zip(label(batch).await?) {
                match decided {
                    Some(decided) => rows.push(Labelled {
                        kind: item.kind.clone(),
                        item_id: item.item_id,
                        decided,
                        source_hash: item.source_hash.clone(),
                    }),
                    None => {
                        self.failed.insert(item.source_hash.clone(), Instant::now());
                    }
                }
            }
            labelled += save(db, &rows, Newer::Rows).await?;
        }
        Ok(labelled)
    }
}

/// Claude's labels for each item, in order; `None` where its answer had none
/// that could be used.
async fn label(items: &[Item]) -> Result<Vec<Option<Decided>>> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let answer = ask(&batch_input(items)?).await?;
    read_answer(&answer, items.len())
}

/// The rows as the prompt was tested with them: one JSON list, numbered.
fn batch_input(items: &[Item]) -> Result<String> {
    let mut rows = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let mut fields: Map<String, Value> = serde_json::from_str(&item.shown)?;
        let mut row = Map::new();
        row.insert("i".to_owned(), json!(index));
        if let Some(posted) = item.posted {
            fields.insert(POSTED.to_owned(), json!(posted));
        }
        for name in SHOWN {
            if let Some(value) = fields.remove(*name) {
                row.insert((*name).to_owned(), value);
            }
        }
        rows.push(Value::Object(row));
    }
    Ok(format!(
        "Rows, as JSON data:\n{}",
        pyjson::dumps_unicode(&Value::Array(rows), None)
    ))
}

fn schema() -> Value {
    let or_null = |choices: &[&str]| {
        let mut choices: Vec<Value> = choices.iter().map(|choice| json!(choice)).collect();
        choices.push(Value::Null);
        json!({ "enum": choices })
    };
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
                        "i", "is_career", "topics", "exam", "online", "open_to", "companies",
                        "company_role", "closes_on"
                    ],
                    "properties": {
                        "i": {"type": "integer"},
                        "is_career": {"type": "boolean"},
                        "topics": {"type": "array", "items": {"enum": TOPICS}},
                        "exam": or_null(EXAMS),
                        "online": {"type": "boolean"},
                        "open_to": {"enum": OPEN_TO},
                        "companies": {"type": "array", "items": {"type": "string"}},
                        "company_role": or_null(COMPANY_ROLES),
                        "closes_on": {"type": ["string", "null"]},
                    },
                },
            },
        },
    })
}

async fn ask(input: &str) -> Result<Map<String, Value>> {
    let control = &PREMIUM.career_labels;
    let system_prompt = prompts::read(PROMPT)?;
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    claude::run_agent(
        input,
        workdir.path(),
        Agent {
            name: "Career labeler",
            job: "career-labels",
            model: &control.model,
            effort: None,
            system_prompt: Some(&system_prompt),
            tools: &[],
            allowed_tools: &[],
            schema: &schema(),
            timeout: Duration::from_secs(control.timeout_seconds),
            env: claude::claude_environment(),
        },
    )
    .await
}

/// Each row's labels from the answer; a row it leaves out, labels twice or
/// labels against the prompt's own rules gets none.
fn read_answer(answer: &Map<String, Value>, rows: usize) -> Result<Vec<Option<Decided>>> {
    let entries = answer
        .get("labels")
        .and_then(Value::as_array)
        .context("Career labeler gave no labels")?;
    Ok((0..rows)
        .map(|row| {
            let mut named = entries.iter().filter(|entry| entry["i"] == row);
            match (named.next(), named.next()) {
                (Some(entry), None) => read_labels(entry),
                _ => None,
            }
        })
        .collect())
}

/// One row's labels, if they hold together: a topic exactly when it is career,
/// a company's role exactly when it names one, and nothing of the sort on a row
/// that is not career. The table checks the same.
pub(super) fn read_labels(entry: &Value) -> Option<Decided> {
    let is_career = entry["is_career"].as_bool()?;
    let words = |name: &str| {
        Some(
            entry[name]
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|word| !word.is_empty())
                .collect::<Vec<_>>(),
        )
    };
    let one_of = |name: &str, choices: &[&str]| match &entry[name] {
        Value::Null => Some(None),
        Value::String(word) if choices.contains(&word.as_str()) => Some(Some(word.clone())),
        _ => None,
    };
    let said = words("topics")?;
    let topics: Vec<String> = TOPICS
        .iter()
        .filter(|topic| said.contains(topic))
        .map(|topic| (*topic).to_owned())
        .collect();
    let mut companies: Vec<String> = Vec::new();
    for company in words("companies")? {
        if !companies.iter().any(|kept| kept == company) {
            companies.push(company.to_owned());
        }
    }
    let exam = one_of("exam", EXAMS)?;
    let company_role = one_of("company_role", COMPANY_ROLES)?;
    let closes_on = match &entry["closes_on"] {
        Value::Null => None,
        date => Some(date.as_str()?.parse::<NaiveDate>().ok()?),
    };
    let holds_together = is_career != topics.is_empty()
        && companies.is_empty() == company_role.is_none()
        && (is_career || (exam.is_none() && companies.is_empty()));
    holds_together.then_some(Decided {
        is_career,
        labels: CareerLabels {
            topics,
            exam,
            online: entry["online"].as_bool()?,
            open_to: one_of("open_to", OPEN_TO)??,
            companies,
            company_role,
        },
        closes_on: closes_on.filter(|_| is_career),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(shown: &str) -> Item {
        Item {
            kind: "event".into(),
            item_id: 1,
            posted: None,
            shown: shown.into(),
            source_hash: "hash".into(),
        }
    }

    #[test]
    fn claude_reads_the_rows_as_the_prompt_was_tested_with_them() {
        let input = batch_input(&[
            item(r#"{"club":"UW Finance","kind":"event","school":"Université Laval","text":"Say \"hi\"\nnow","title":"Résumé night"}"#),
            Item {
                posted: NaiveDate::from_ymd_opt(2026, 11, 3),
                ..item(r#"{"club":"Robotics","kind":"position","requirements":"Rust; C++","title":"Lead"}"#)
            },
        ])
        .unwrap();
        assert_eq!(
            input,
            "Rows, as JSON data:\n\
             [{\"i\": 0, \"kind\": \"event\", \"school\": \"Université Laval\", \
             \"title\": \"Résumé night\", \"club\": \"UW Finance\", \"text\": \"Say \\\"hi\\\"\\nnow\"}, \
             {\"i\": 1, \"kind\": \"position\", \"title\": \"Lead\", \"club\": \"Robotics\", \
             \"requirements\": \"Rust; C++\", \"posted\": \"2026-11-03\"}]"
        );
    }

    fn answer(rows: Value) -> Vec<Option<Decided>> {
        let mut answer = Map::new();
        answer.insert("labels".to_owned(), rows);
        read_answer(&answer, 1).unwrap()
    }

    fn row(changes: Value) -> Value {
        let mut row = json!({
            "i": 0, "is_career": true, "topics": ["networking", "finance"], "exam": null,
            "online": false, "open_to": "unknown", "companies": ["RBC", " RBC ", "EY"],
            "company_role": "hosts", "closes_on": "2026-11-14",
        });
        for (name, value) in changes.as_object().unwrap() {
            row[name] = value.clone();
        }
        row
    }

    #[test]
    fn a_row_is_kept_in_our_words_and_order() {
        let decided = answer(json!([row(json!({}))])).remove(0).unwrap();
        assert!(decided.is_career);
        assert_eq!(decided.labels.topics, ["finance", "networking"]);
        assert_eq!(decided.labels.companies, ["RBC", "EY"]);
        assert_eq!(decided.labels.company_role.as_deref(), Some("hosts"));
        assert_eq!(decided.closes_on, NaiveDate::from_ymd_opt(2026, 11, 14));
        let open = answer(json!([row(json!({"closes_on": null}))])).remove(0);
        assert_eq!(open.unwrap().closes_on, None);
    }

    #[test]
    fn labels_that_contradict_themselves_are_not_kept() {
        for changes in [
            json!({"topics": []}),
            json!({"is_career": false}),
            json!({"is_career": false, "topics": []}),
            json!({"is_career": false, "topics": [], "companies": [], "company_role": null, "exam": "mcat"}),
            json!({"companies": []}),
            json!({"company_role": null}),
            json!({"company_role": "attended"}),
            json!({"open_to": "anyone"}),
            json!({"open_to": null}),
            json!({"online": "yes"}),
            json!({"closes_on": "Nov 14"}),
        ] {
            assert_eq!(answer(json!([row(changes.clone())])), [None], "{changes}");
        }
        let plain =
            json!({"is_career": false, "topics": [], "companies": [], "company_role": null});
        assert!(answer(json!([row(plain)]))[0].is_some());
    }

    #[test]
    fn a_row_left_out_or_labelled_twice_gets_nothing() {
        assert_eq!(answer(json!([row(json!({"i": 7}))])), [None]);
        assert_eq!(answer(json!([row(json!({})), row(json!({}))])), [None]);
    }
}
