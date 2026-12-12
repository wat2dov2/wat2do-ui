//! Keeping events' title drawings (`events.title_svg`) complete.
//!
//! The ingestion agent draws an event's title SVG when it reads the event's
//! post. The API server's worker ([`run`]) draws it the same way, from the
//! event's stored poster and the same rules
//! (`ingestion/title_svg_rules.md` in the local prompts folder), for every featured event
//! to come (one a carousel draft picks shows its poster's lettering on its
//! featured card soon after) whose drawing is missing, does not spell its title, or
//! would render badly on a card (`title_svg_rendering`): newly featured events
//! first, then soonest first. Events that are not featured are never drawn
//! again. It writes only `title_svg`, and keeps [`STATUS_FILE`] (the featured
//! events still waiting for a drawing, and since when) for the maintenance
//! watchdog.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use chrono::{DateTime, Utc};
use futures_util::{StreamExt, stream};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::watch;
use unicode_normalization::UnicodeNormalization;

use super::agent::extension;
use super::title_svg_rendering::rendering_problem;
use crate::api::events::store::{featurable_event, featured_events, still_on_at};
use crate::claude::{self, Agent, Limited};
use crate::controlbox::{EVENT_DISCOVERY, INGESTION};
use crate::images::fetch_image;
use crate::instagram_publishing::audit::quality_environment;
use crate::launch_agents::{atomic_write, claude_code_path};
use crate::prompts;
use crate::revalidation::revalidate_schools;

/// The worker's status in the ingestion state folder, which the maintenance
/// watchdog (`backend/services/maintenance/readings.py` `title_svgs`) judges.
pub const STATUS_FILE: &str = "title_svgs.json";
const WORKDIR_PREFIX: &str = "wat2do-title-svg-";
/// The longest SVG the `events_title_svg_shape` check accepts.
const MAX_LENGTH: usize = 20_000;

/// The same shape the database's `events_title_svg_shape` check requires, so a
/// drawing the database would refuse is counted as rejected instead of failing.
static FORBIDDEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<script|<foreignobject|<iframe|<image|javascript:|\son[a-z]+\s*=").unwrap()
});
static OPENS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^<svg[\s>]").unwrap());
static CLOSES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"</svg>\s*$").unwrap());

pub fn is_title_svg(svg: &str) -> bool {
    svg.len() <= MAX_LENGTH
        && OPENS.is_match(svg)
        && CLOSES.is_match(svg)
        && !FORBIDDEN.is_match(svg)
}

/// Short joining words a poster often drops or sets as a symbol.
const JOINING_WORDS: [&str; 22] = [
    "a", "an", "and", "at", "by", "de", "des", "du", "en", "et", "for", "in", "la", "le", "les",
    "of", "on", "the", "to", "vs", "with", "x",
];
static DRAWN_TEXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r">([^<>]*)<").unwrap());
static ENTITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)&#x([0-9a-f]+);|&#(\d+);|&([a-z]+);").unwrap());
static WORD_BREAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\s/:|]+").unwrap());

/// Letters and digits only, lower-cased and without accents, so "B A S K E T" reads as "basket".
fn letters(text: &str) -> String {
    text.chars()
        // Ligatures NFKD leaves whole, spelled out as a poster may set them.
        .flat_map(|c| match c {
            'œ' | 'Œ' => "oe".chars().collect::<Vec<_>>(),
            'æ' | 'Æ' => "ae".chars().collect(),
            'ß' => "ss".chars().collect(),
            other => vec![other],
        })
        .collect::<String>()
        .nfkd()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect()
}

/// Everything the drawing writes, its text and tspan contents run together.
fn drawn_letters(svg: &str) -> String {
    let text = DRAWN_TEXT
        .captures_iter(svg)
        .map(|content| content[1].to_owned())
        .collect::<Vec<_>>()
        .join(" ");
    let decoded = ENTITY.replace_all(&text, |entity: &Captures| {
        let character = if let Some(hex) = entity.get(1) {
            u32::from_str_radix(hex.as_str(), 16)
                .ok()
                .and_then(char::from_u32)
        } else if let Some(decimal) = entity.get(2) {
            decimal.as_str().parse().ok().and_then(char::from_u32)
        } else {
            match entity[3].to_ascii_lowercase().as_str() {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => None,
            }
        };
        character.map_or_else(|| entity[0].to_owned(), String::from)
    });
    letters(&decoded)
}

/// Whether a drawing spells every word of its event's title, the check the
/// events page (`titleSvgSpellsTitle` in `frontend/src/features/events/lib/titleSvg.ts`)
/// makes before it shows a drawing in the title's place. A drawing that left a
/// word out (a sponsor set as a logo) or drew other lettering (a "WEEK AHEAD"
/// header) would show the wrong title, so it is drawn again instead.
pub fn spells_title(svg: &str, title: &str) -> bool {
    missing_words(svg, title).is_empty()
}

/// The words of the title a drawing does not spell.
fn missing_words<'a>(svg: &str, title: &'a str) -> Vec<&'a str> {
    let drawn = drawn_letters(svg);
    WORD_BREAK
        .split(title)
        .filter(|word| {
            let letters = letters(word);
            letters.len() > 1
                && !JOINING_WORDS.contains(&letters.as_str())
                && !drawn.contains(&letters)
        })
        .collect()
}

pub(super) struct Waiting {
    pub id: i64,
    school: String,
    title: String,
    poster: String,
    /// Not featured, but one of the events that top up its school's featured row,
    /// which joins the row only once drawn (so the watchdog never waits on it).
    pub fill: bool,
}

enum Drawn {
    Svg(String),
    Plain,
    /// Why the drawing was not kept, which the next attempt is told.
    Rejected(String),
}

/// Keep every featured event to come drawn ([`featured_to_draw`]), `title_svg_lanes` at
/// a time, newly featured events first. An event none of whose drawings was kept
/// is drawn again after `title_svg_retry_minutes`, a wait that doubles each time up
/// to `title_svg_retry_hours`. Events are looked for every `title_svg_poll_seconds`
/// (at once while more are due), and Claude's usage limit pauses the drawings
/// until it lifts.
pub async fn run(db: PgPool, mut stopping: watch::Receiver<bool>) {
    let mut tried = Tried::default();
    let mut checked = Checked::default();
    let mut status = Status::load(&status_path());
    while !*stopping.borrow() {
        let pause = match draw_due(&db, &mut tried, &mut checked, &mut status, &stopping).await {
            Ok(Pass::Done) => Duration::from_secs(INGESTION.title_svg_poll_seconds),
            Ok(Pass::More) => Duration::ZERO,
            Ok(Pass::Limited(limited)) => {
                tracing::warn!("Title drawings wait for Claude: {}", limited.message);
                status.limited = Some(limited.message.clone());
                status.save(&status_path());
                limited
                    .resets_at
                    .and_then(|resets_at| (resets_at - Utc::now()).to_std().ok())
                    .unwrap_or(Duration::from_secs(INGESTION.agent_pause_seconds))
            }
            Err(error) => {
                tracing::error!("Title drawings failed: {error:#}");
                Duration::from_secs(INGESTION.title_svg_poll_seconds)
            }
        };
        let _ = tokio::time::timeout(pause, stopping.wait_for(|stop| *stop)).await;
    }
}

fn status_path() -> std::path::PathBuf {
    super::state_directory().join(STATUS_FILE)
}

/// How a pass ended.
enum Pass {
    /// Nothing more is due before the next look.
    Done,
    /// More events were due than lanes; look again at once.
    More,
    /// Claude's usage limit cut it short.
    Limited(Limited),
}

/// When each event's drawings last all failed, and how many times in a row.
#[derive(Default)]
struct Tried(HashMap<i64, (Instant, u32)>);

impl Tried {
    /// `title_svg_retry_minutes` after the first failed round, doubling each round
    /// up to `title_svg_retry_hours`.
    fn wait(rounds: u32) -> Duration {
        let first = Duration::from_secs(INGESTION.title_svg_retry_minutes * 60);
        let longest = Duration::from_secs(INGESTION.title_svg_retry_hours * 3600);
        first
            .saturating_mul(2u32.saturating_pow(rounds.saturating_sub(1)))
            .min(longest)
    }

    fn rounds(&self, event: i64) -> u32 {
        self.0.get(&event).map_or(0, |(_, rounds)| *rounds)
    }

    fn due(&self, event: i64) -> bool {
        self.0
            .get(&event)
            .is_none_or(|(at, rounds)| at.elapsed() >= Self::wait(*rounds))
    }

    fn failed(&mut self, event: i64) {
        let rounds = self.rounds(event) + 1;
        self.0.insert(event, (Instant::now(), rounds));
    }
}

/// The featured events still waiting for a drawing the site can show, since when
/// each has waited (kept across restarts), and why its last drawing was not kept.
#[derive(Default, Serialize, Deserialize)]
pub struct Status {
    pub checked_at: Option<DateTime<Utc>>,
    /// Claude's usage-limit message while drawings wait for it.
    pub limited: Option<String>,
    pub waiting: Vec<WaitingStatus>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WaitingStatus {
    pub id: i64,
    pub school: String,
    pub title: String,
    pub since: DateTime<Utc>,
    pub problem: Option<String>,
}

impl Status {
    fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, path: &Path) {
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| {
                atomic_write(
                    path,
                    &serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?,
                )
            });
        if let Err(error) = written {
            tracing::warn!("Title drawings status not saved: {error:#}");
        }
    }

    /// The events waiting now, each keeping the time it was first seen waiting.
    fn seen(&mut self, events: &[(Waiting, Option<String>)], now: DateTime<Utc>) {
        let before: HashMap<i64, WaitingStatus> = self
            .waiting
            .drain(..)
            .map(|event| (event.id, event))
            .collect();
        self.waiting = events
            .iter()
            .filter(|(event, _)| !event.fill)
            .map(|(event, _)| {
                let earlier = before.get(&event.id);
                WaitingStatus {
                    id: event.id,
                    school: event.school.clone(),
                    title: event.title.clone(),
                    since: earlier.map_or(now, |earlier| earlier.since),
                    problem: earlier.and_then(|earlier| earlier.problem.clone()),
                }
            })
            .collect();
        self.checked_at = Some(now);
        self.limited = None;
    }

    fn drawn(&mut self, event: i64) {
        self.waiting.retain(|waiting| waiting.id != event);
    }

    fn rejected(&mut self, event: i64, problem: String) {
        if let Some(waiting) = self.waiting.iter_mut().find(|waiting| waiting.id == event) {
            waiting.problem = Some(problem);
        }
    }
}

/// One pass: up to `title_svg_lanes` of the events due, never-tried ones first.
async fn draw_due(
    db: &PgPool,
    tried: &mut Tried,
    checked: &mut Checked,
    status: &mut Status,
    stopping: &watch::Receiver<bool>,
) -> Result<Pass> {
    let waiting = featured_to_draw(db, checked).await?;
    status.seen(&waiting, Utc::now());
    status.save(&status_path());
    let mut due: Vec<(Waiting, Option<String>)> = waiting
        .into_iter()
        .filter(|(event, _)| tried.due(event.id))
        .collect();
    // Stable: each group keeps its soonest-first order.
    due.sort_by_key(|(event, _)| tried.rounds(event.id) > 0);
    let lanes = INGESTION.title_svg_lanes.max(1);
    let more = due.len() > lanes;
    due.truncate(lanes);
    let mut results = stream::iter(due)
        .map(|(event, drawing)| async move {
            let drawn = draw(&event).await;
            (event, drawing, drawn)
        })
        .buffer_unordered(lanes);
    let mut drawn_events: Vec<i64> = Vec::new();
    let mut limited = None;
    while let Some((event, drawing, drawn)) = results.next().await {
        match drawn {
            Ok(Drawn::Svg(svg)) => {
                // Only over the drawing this pass read, so a newer one is never replaced.
                sqlx::query(
                    "UPDATE public.events SET title_svg = $1 \
                     WHERE id = $2 AND md5(title_svg) IS NOT DISTINCT FROM $3",
                )
                .bind(&svg)
                .bind(event.id)
                .bind(&drawing)
                .execute(db)
                .await?;
                drawn_events.push(event.id);
                status.drawn(event.id);
            }
            Ok(Drawn::Plain) => {
                tried.failed(event.id);
                status.rejected(event.id, "the model drew no title".to_owned());
            }
            Ok(Drawn::Rejected(problem)) => {
                tried.failed(event.id);
                status.rejected(event.id, problem);
            }
            Err(error) => match error.downcast::<Limited>() {
                Ok(error) => {
                    limited = Some(error);
                    break;
                }
                Err(error) => {
                    tracing::warn!(event = event.id, "Title SVG not drawn: {error:#}");
                    tried.failed(event.id);
                    status.rejected(event.id, format!("{error:#}"));
                }
            },
        }
        status.save(&status_path());
        if *stopping.borrow() {
            break;
        }
    }
    drop(results);
    refresh_feeds(db, &drawn_events).await?;
    Ok(match limited {
        Some(limited) => Pass::Limited(limited),
        None if more => Pass::More,
        None => Pass::Done,
    })
}

/// Whether each drawing seen spells its title and renders cleanly, by its
/// md5 and the title, so a pass reads and lays out only drawings it has not seen.
#[derive(Default)]
pub(super) struct Checked(HashMap<u64, bool>);

fn drawing_key(drawing: &str, title: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    (drawing, title).hash(&mut hasher);
    hasher.finish()
}

/// [`featured_to_draw`]'s query: `$1` the featured row's window in days, `$2` its
/// length, `$3` how many events past its free places are drawn as well. A top-up
/// must pass [`featurable_event`], the gate the events feed carries a drawing
/// under, so one that stops passing it leaves the row though its drawing stays.
fn to_draw_sql() -> String {
    format!(
        "WITH upcoming AS (SELECT e.id, s.slug, s.hidden, e.title, e.source_image_url, \
         md5(e.title_svg) AS drawing, next.starts, \
         coalesce('id:' || e.club_id, 'name:' || e.club, 'event:' || e.id) AS club_key, \
         2 * coalesce(e.employers_on_campus, false)::int + coalesce(e.competition, false)::int \
         + coalesce(e.sports_game, false)::int + least(cardinality(e.cohost_club_ids), 2) AS score \
         FROM public.events e \
         JOIN public.schools s ON s.id = e.school_id \
         JOIN LATERAL (SELECT min(d.dtstart_utc) AS starts FROM public.event_dates d \
         WHERE d.event_id = e.id AND {on}) next ON true \
         WHERE next.starts IS NOT NULL AND NOT e.cancelled AND e.source_image_url LIKE 'https://%'), \
         featured AS (SELECT id, slug FROM upcoming WHERE id IN ({featured})), \
         candidates AS (SELECT DISTINCT ON (u.slug, u.club_key) u.id, u.slug, u.score, u.starts \
         FROM upcoming u JOIN public.events fe ON fe.id = u.id \
         WHERE NOT u.hidden AND u.id NOT IN (SELECT id FROM featured) \
         AND u.starts <= now() + make_interval(days => $1::int) \
         AND {featurable} \
         ORDER BY u.slug, u.club_key, u.score DESC, u.starts, u.id), \
         ranked AS (SELECT id, slug, row_number() OVER (PARTITION BY slug ORDER BY score DESC, starts, id) AS place \
         FROM candidates), \
         fill AS (SELECT r.id FROM ranked r \
         WHERE r.place <= $2 - (SELECT count(*) FROM featured f WHERE f.slug = r.slug) + $3 \
         AND (SELECT count(*) FROM featured f WHERE f.slug = r.slug) < $2) \
         SELECT id::bigint, slug, title, source_image_url, drawing, id NOT IN (SELECT id FROM featured) AS fill \
         FROM upcoming WHERE id IN (SELECT id FROM featured) OR id IN (SELECT id FROM fill) \
         ORDER BY fill, starts, id",
        on = still_on_at("now()"),
        featured = featured_events!("ARRAY(SELECT id FROM upcoming)"),
        featurable = featurable_event!("fe"),
    )
}

/// How many events past a school's featured row's free places are drawn as well,
/// so the row stays full when a drawing fails or an event drops out of it.
const FILL_SPARE: i64 = 2;

/// The featured events still on (picked for a carousel draft or hosted by a claimed
/// club, exactly as the events feed marks them, [`featured_events`], and still on
/// by the rule the site lists by, [`still_on_at`]) with a poster but no drawing that
/// spells their title and renders cleanly, soonest first, each with its school and
/// its drawing's md5; then, the same way, the events that top up the featured row
/// of each visible school with fewer than `featured_count` featured events
/// (Tony, 2026-12-10: every card in the row shows its drawn title, drawn before
/// it shows). Those are ranked as the site ranks them (`pickFeaturedEvents` in
/// `frontend/src/features/events/lib/eventHighlights.ts`): events that may be
/// featured ([`featurable_event`]: promotable, one-off or two-day, with a showable
/// poster), starting within `featured_window_days`,
/// employers on campus counting two, a competition, a varsity game and each of up
/// to two co-hosts one, then soonest first, one per club, as many as the row's
/// free places and [`FILL_SPARE`] more. The site tops the row up only with events
/// the feed gives a drawing, and the feed gives one only while the event may be
/// featured, so a ranking that differs a little leaves a place empty, never
/// undrawn, and an event drawn before it stopped being promotable never shows.
pub(super) async fn featured_to_draw(
    db: &PgPool,
    checked: &mut Checked,
) -> Result<Vec<(Waiting, Option<String>)>> {
    let highlights = &EVENT_DISCOVERY.highlights;
    let events: Vec<(i64, String, String, String, Option<String>, bool)> =
        sqlx::query_as(&to_draw_sql())
            .bind(i32::try_from(highlights.featured_window_days)?)
            .bind(highlights.featured_count)
            .bind(FILL_SPARE)
            .fetch_all(db)
            .await?;
    // Read and lay out only the drawings not seen before, off the async threads.
    let unseen: Vec<i64> = events
        .iter()
        .filter(|(_, _, title, _, drawing, _)| {
            drawing
                .as_deref()
                .is_some_and(|drawing| !checked.0.contains_key(&drawing_key(drawing, title)))
        })
        .map(|(id, ..)| *id)
        .collect();
    if !unseen.is_empty() {
        let drawings: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT md5(title_svg), title, title_svg FROM public.events \
             WHERE id::bigint = ANY($1) AND title_svg IS NOT NULL",
        )
        .bind(&unseen)
        .fetch_all(db)
        .await?;
        let verdicts = tokio::task::spawn_blocking(move || {
            drawings
                .into_iter()
                .map(|(drawing, title, svg)| {
                    let kept = spells_title(&svg, &title) && rendering_problem(&svg).is_none();
                    (drawing_key(&drawing, &title), kept)
                })
                .collect::<Vec<_>>()
        })
        .await?;
        checked.0.extend(verdicts);
    }
    Ok(events
        .into_iter()
        .filter(|(_, _, title, _, drawing, _)| {
            !drawing.as_deref().is_some_and(|drawing| {
                checked
                    .0
                    .get(&drawing_key(drawing, title))
                    .copied()
                    .unwrap_or(false)
            })
        })
        .map(|(id, school, title, poster, drawing, fill)| {
            (
                Waiting {
                    id,
                    school,
                    title,
                    poster,
                    fill,
                },
                drawing,
            )
        })
        .collect())
}

/// The title is written straight to the event, so its schools' cached event
/// feeds are refreshed the way ingestion's own writes refresh them.
async fn refresh_feeds(pool: &PgPool, events: &[i64]) -> Result<()> {
    if events.is_empty() {
        return Ok(());
    }
    let schools: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT s.slug FROM public.events e JOIN public.schools s ON s.id = e.school_id \
         WHERE e.id::bigint = ANY($1)",
    )
    .bind(events)
    .fetch_all(pool)
    .await?;
    revalidate_schools(&schools, &["events"]).await;
    Ok(())
}

/// Up to `title_svg_attempts` drawings of the event's title, until one is kept,
/// each told why the one before it was not.
async fn draw(event: &Waiting) -> Result<Drawn> {
    let mut drawn = Drawn::Plain;
    for _ in 0..INGESTION.title_svg_attempts.max(1) {
        let feedback = match &drawn {
            Drawn::Rejected(reason) => Some(reason.clone()),
            _ => None,
        };
        drawn = draw_once(event, feedback.as_deref()).await?;
        if !matches!(drawn, Drawn::Rejected(_)) {
            break;
        }
    }
    Ok(drawn)
}

async fn draw_once(event: &Waiting, feedback: Option<&str>) -> Result<Drawn> {
    let Some((data, content_type)) = fetch_image(&event.poster, true).await else {
        bail!("poster could not be fetched");
    };
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    let file = format!("poster{}", extension(&content_type));
    tokio::fs::write(workdir.path().join(&file), &data).await?;
    let schema = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["title_svg"],
        "properties": {"title_svg": {"type": ["string", "null"]}},
    });
    let answer = claude::run_agent(
        &prompt(&file, &event.title, feedback)?,
        workdir.path(),
        Agent {
            name: "Title SVG agent",
            job: "title-svg",
            model: &INGESTION.title_svg_model,
            effort: Some(&INGESTION.title_svg_effort),
            system_prompt: None,
            tools: &["Read"],
            allowed_tools: &["Read(./**)"],
            schema: &schema,
            timeout: Duration::from_secs(INGESTION.title_svg_timeout_seconds),
            // On the quality login, never ingestion's; the API server's PATH leaves
            // Claude Code out.
            env: quality_environment()
                .into_iter()
                .chain([("PATH".to_owned(), claude_code_path())])
                .collect(),
        },
    )
    .await?;
    let svg = match answer.get("title_svg") {
        Some(Value::String(svg)) if !svg.trim().is_empty() => svg.trim(),
        _ => return Ok(Drawn::Plain),
    };
    let problem = if !is_title_svg(svg) {
        Some("it held a script, image, frame, javascript: link or event handler, or ran past 20000 characters".to_owned())
    } else {
        let missing = missing_words(svg, &event.title);
        if missing.is_empty() {
            rendering_problem(svg)
        } else {
            Some(format!("it left out {}", missing.join(", ")))
        }
    };
    if let Some(problem) = problem {
        tracing::info!(event = event.id, "Title SVG drawn again: {problem}");
        return Ok(Drawn::Rejected(problem));
    }
    Ok(Drawn::Svg(svg.to_owned()))
}

/// How to draw an event's `title_svg` from its poster, read as it is now.
fn title_svg_rules() -> Result<String> {
    Ok(prompts::read("ingestion/title_svg_rules.md")?
        .trim_end()
        .to_owned())
}

fn prompt(file: &str, title: &str, feedback: Option<&str>) -> Result<String> {
    let again = feedback
        .map(|reason| {
            format!("\n\nYour last drawing of this title could not be used: {reason}. Draw it again without that.")
        })
        .unwrap_or_default();
    Ok(format!(
        "./{file} is the poster of a campus event listed as \"{title}\". Read it, then answer with \
         `title_svg`: {rules}\n\nAnswer `title_svg` with the SVG text, or null.{again}",
        rules = title_svg_rules()?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_svg_matches_the_database_shape_rule() {
        let title = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 80"><text x="200" y="60" fill="#ffd400">Fall Formal</text></svg>"##;
        assert!(is_title_svg(title));
        assert!(is_title_svg(&format!("{title}\n")));
        assert!(!is_title_svg("<svgx></svgx>"));
        assert!(!is_title_svg("<p>Fall Formal</p>"));
        assert!(!is_title_svg(r#"<svg><script>alert(1)</script></svg>"#));
        assert!(!is_title_svg(r#"<svg><image href="x.png"/></svg>"#));
        assert!(!is_title_svg(r#"<svg><text onclick="x()">Hi</text></svg>"#));
        assert!(!is_title_svg(
            r#"<svg><a href="javascript:x()">Hi</a></svg>"#
        ));
        assert!(!is_title_svg(&format!(
            "<svg>{}</svg>",
            "a".repeat(MAX_LENGTH)
        )));
    }

    fn svg(lines: &[&str]) -> String {
        let texts: String = lines
            .iter()
            .map(|line| format!("<text>{line}</text>"))
            .collect();
        format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 120">{texts}</svg>"#)
    }

    #[test]
    fn a_drawing_that_spells_the_whole_title_is_kept() {
        let kpmg = "Join us for Networking with KPMG";
        assert!(spells_title(
            &svg(&["JOIN US FOR", "NETWORKING WITH KPMG"]),
            kpmg
        ));
        // Letter-spaced lettering, stacked shadows, curly apostrophes and accents all still spell it.
        assert!(spells_title(
            &svg(&["RUSH CUP", "B A S K E T B A L L"]),
            "Rush Cup Basketball"
        ));
        assert!(spells_title(
            &svg(&["BROTHERS’ GAMING", "BROTHERS’ GAMING", "NIGHT"]),
            "Brothers' Gaming Night"
        ));
        assert!(spells_title(
            &svg(&["RANDO- REFUGE DE L’AÉGUL"]),
            "Rando-Refuge de l'Aégul"
        ));
        assert!(spells_title(
            &svg(&["Mac &amp; Cheese Night"]),
            "Mac & Cheese Night"
        ));
        assert!(spells_title(&svg(&["CAF&#xC9; &#67;HAT"]), "Café Chat"));
        // Joining words the poster drops or sets as a symbol do not count.
        assert!(spells_title(
            &svg(&["NouLa x Le Gym 3v3", "BASKETBALL TOURNAMENT"]),
            "NouLa x Le Gym 3v3 Basketball Tournament"
        ));
    }

    #[test]
    fn a_drawing_that_leaves_a_word_out_or_draws_other_lettering_is_drawn_again() {
        // A sponsor set as a logo, left out of the drawing.
        let kpmg = "Join us for Networking with KPMG";
        assert!(!spells_title(
            &svg(&["JOIN US FOR", "NETWORKING WITH"]),
            kpmg
        ));
        assert!(!spells_title(
            &svg(&["Innov 8"]),
            "Innov8 with KPMG Case Competition"
        ));
        // The poster's header, not the event's title.
        assert!(!spells_title(
            &svg(&["WEEK AHEAD"]),
            "Brock Men's Hockey vs Guelph"
        ));
        assert!(!spells_title(&svg(&["TGIF"]), "TGIF Free Waffles"));
    }

    #[test]
    fn the_prompt_carries_the_shared_rules_and_the_title() {
        let first = prompt("poster.jpg", "Fall Formal", None).unwrap();
        assert!(first.contains("./poster.jpg"));
        assert!(first.contains("\"Fall Formal\""));
        assert!(first.contains("ingestion/title_svg_rules.md"));
        assert!(!first.contains("{{"));
        assert!(!first.contains("could not be used"));
        // A drawing again is told why the last one was not kept.
        let again = prompt("poster.jpg", "Fall Formal", Some("it left out Formal")).unwrap();
        assert!(
            again.ends_with("could not be used: it left out Formal. Draw it again without that.")
        );
    }

    #[test]
    fn a_drawing_names_the_words_it_left_out() {
        let svg = |text: &str| format!("<svg viewBox=\"0 0 400 80\"><text>{text}</text></svg>");
        assert_eq!(
            missing_words(&svg("ODYSSEY"), "Odyssey: Fall 2026 Concert"),
            ["Fall", "2026", "Concert"]
        );
        // Ligatures match their spelled-out letters either way round.
        assert!(spells_title(
            &svg("MUAY THAI ENTRE SOEURS"),
            "Muay Thai Entre Sœurs"
        ));
        assert!(spells_title(
            &svg("MUAY THAI ENTRE SŒURS"),
            "Muay Thai Entre Soeurs"
        ));
    }
}
