//! Haiku directory agents reading the official school event directories
//! (`services/ingestion/directory_agent.py`).
//!
//! Each source in `public.directory_sources` gets one agent. It reads the
//! downloaded listing, opens event pages itself, skips what was already handled
//! or is already listed, and reports finished event and position details. Those
//! become `ready` rows in the ingestion queue for the processor to reconcile;
//! pages that are not events are remembered as `not_event` so no later run
//! looks at them again. A source that is also read for the campus's own events
//! (`reads`) has those listed by [`campus`] instead.

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::path::Path;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use chrono::{DateTime, NaiveDateTime, NaiveTime, Offset, TimeDelta, TimeZone, Utc};
use fs2::FileExt;
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgPool;

use super::campus::{self, CampusEvent, Host, Organization};
use super::club_directories;
use super::engage;
use super::page_image::{ListingEntry, download, event_page, extract_poster, listing_entries};
use super::robots::Robots;
use super::state_directory;
use super::stated_year::is_another_year;
use super::team_photos;
use crate::claude::{self, Agent, Limited, claude_environment, remove_leftovers};
use crate::controlbox::{INGESTION, TEAM_PHOTOS};
use crate::prompts;
use crate::pyjson::dumps;
use crate::revalidation::revalidate_schools;
use crate::schools::{self, School};
use crate::time_zones::Tz;
use crate::urls::urlsplit;

pub const WORKDIR_PREFIX: &str = "wat2do-directory-";
const PROMPT: &str = "ingestion/directory_prompt.md";
/// The prompt of a source read for the campus's own events too.
const CAMPUS_PROMPT: &str = "ingestion/campus_directory_prompt.md";
const DETAIL_FIELDS: [&str; 6] = ["title", "starts", "ends", "location", "host", "description"];

static REPORT_SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["items"],
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["url", "verdict"],
                    "properties": {
                        "url": {"type": "string"},
                        "verdict": {
                            "enum": ["event", "position", "changed", "already_listed", "not_event"]
                        },
                        "title": {"type": "string"},
                        "starts": {"type": "array", "items": {"type": "string"}},
                        "ends": {"type": "array", "items": {"type": "string"}},
                        "location": {"type": "string"},
                        "host": {"type": "string"},
                        "description": {"type": "string"},
                    },
                },
            }
        },
    })
});

/// What the agent of a source read for the campus's own events answers with: a
/// `campus_event` also has its host's organization, its price and whether it takes sign-ups.
static CAMPUS_REPORT_SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    let mut schema = REPORT_SCHEMA.clone();
    let item = &mut schema["properties"]["items"]["items"]["properties"];
    if let Some(verdicts) = item["verdict"]["enum"].as_array_mut() {
        verdicts.push(json!("campus_event"));
    }
    // Read by people alone, in a dry run's list of what was left out.
    item["reason"] = json!({"type": "string"});
    item["organization_id"] = json!({"type": "integer"});
    item["price"] = json!({"type": "number"});
    item["registration"] = json!({"type": "boolean"});
    schema
});

/// Run totals, printed with sorted keys like the Python script's JSON.
pub type Counts = BTreeMap<String, u64>;

/// Whose events a source is read for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum Reads {
    /// What students run.
    #[default]
    Clubs,
    /// What students run, and what the campus runs.
    Campus,
    /// An athletics schedule's home games.
    Varsity,
}

/// One row of `public.directory_sources`; the columns say what each is for.
#[derive(Debug, Clone, Default, sqlx::FromRow, Deserialize)]
#[serde(default)]
pub struct Source {
    pub id: i64,
    pub school: String,
    pub name: String,
    pub url: String,
    pub default_club: String,
    pub default_club_id: Option<i32>,
    pub reads: Reads,
    pub pages: Vec<String>,
    pub utc_times: bool,
    pub feed_name: String,
    pub home_places: Vec<String>,
    pub notes: String,
}

impl Source {
    /// Who runs a campus event whose own host has no organization here.
    pub fn default_host(&self) -> Option<Host> {
        (!self.default_club.is_empty()).then(|| Host {
            name: self.default_club.clone(),
            organization_id: self.default_club_id,
        })
    }
}

/// Every source, the one read longest ago first.
pub async fn list_sources(pool: &PgPool) -> Result<Vec<Source>> {
    Ok(sqlx::query_as(
        "SELECT source.id, coalesce(school.slug, '') AS school, source.name, source.url::text AS url, \
             source.default_club, source.default_club_id, source.reads, source.pages, \
             source.utc_times, source.feed_name, source.home_places, source.notes \
         FROM public.directory_sources AS source \
         LEFT JOIN public.schools AS school ON school.id = source.school_id \
         ORDER BY source.read_at NULLS FIRST, source.id",
    )
    .fetch_all(pool)
    .await?)
}

/// Run one agent per directory source, a few at a time, then the club
/// directory agents, until Claude's usage limit turns one away; the sources
/// left come first in the next run. With `only` set, run just those sources (by
/// id) and no club directory, to read a newly added source at once.
pub async fn scrape_directories(pool: &PgPool, only: &[i64]) -> Result<Counts> {
    let directory = state_directory();
    std::fs::create_dir_all(&directory)?;
    let lock = File::options()
        .create(true)
        .append(true)
        .open(directory.join("directories.lock"))?;
    if lock.try_lock_exclusive().is_err() {
        return Ok(Counts::from([("busy".to_owned(), 1)]));
    }
    remove_leftovers(WORKDIR_PREFIX);
    let sources: Vec<Source> = list_sources(pool)
        .await?
        .into_iter()
        .filter(|source| only.is_empty() || only.contains(&source.id))
        .collect();
    let limited = AtomicBool::new(false);
    let mut results = stream::iter(sources)
        .map(|source| scrape_safely(pool, source, &limited))
        .buffer_unordered(INGESTION.directory_agents);
    let mut totals = Counts::new();
    while let Some(counts) = results.next().await {
        add(&mut totals, counts);
    }
    if only.is_empty() {
        add(
            &mut totals,
            club_directories::scrape_club_directories(pool, &limited).await,
        );
    }
    Ok(totals)
}

pub(super) fn add(totals: &mut Counts, counts: Counts) {
    for (key, count) in counts {
        *totals.entry(key).or_default() += count;
    }
}

async fn scrape_safely(pool: &PgPool, source: Source, limited: &AtomicBool) -> Counts {
    if limited.load(Ordering::Relaxed) {
        return Counts::from([("skipped_sources".to_owned(), 1)]);
    }
    let counts = match scrape_source(pool, &source).await {
        Ok(counts) => counts,
        Err(error) => {
            tracing::warn!("Directory source {} failed ({error})", source.id);
            let failed = Counts::from([("failed_sources".to_owned(), 1)]);
            // One unreachable directory never stops the others; the usage limit stops them all.
            if error.is::<Limited>() {
                limited.store(true, Ordering::Relaxed);
                return failed;
            }
            failed
        }
    };
    if let Err(error) = mark_read(pool, source.id).await {
        tracing::warn!(
            "Directory source {} not marked as read ({error})",
            source.id
        );
    }
    counts
}

/// Put a source behind those not read since, also when it could not be reached.
pub(super) async fn mark_read(pool: &PgPool, source_id: i64) -> Result<()> {
    sqlx::query("UPDATE public.directory_sources SET read_at = now() WHERE id = $1")
        .bind(source_id)
        .execute(pool)
        .await?;
    Ok(())
}

async fn scrape_source(pool: &PgPool, source: &Source) -> Result<Counts> {
    let now = Utc::now();
    if source.reads == Reads::Varsity {
        return scrape_schedule(pool, source, now).await;
    }
    let mut prepared = prepare(pool, source, now).await?;
    let reported = one_per_address(read_listing(&prepared).await?);
    let mut counts = save(pool, source, &mut prepared, &reported).await?;
    fill_pictures(pool, source, &mut prepared, now, &mut counts).await?;
    add(&mut counts, prepared.skipped.clone());
    Ok(counts)
}

/// Give the institutional events this source listed in earlier runs, and that
/// still have no picture, the one their page or its listing now offers.
async fn fill_pictures(
    pool: &PgPool,
    source: &Source,
    prepared: &mut Prepared,
    run_started: DateTime<Utc>,
    counts: &mut Counts,
) -> Result<()> {
    let entries = prepared.entries(source);
    let filled = campus::fill_pictures(
        pool,
        prepared.school.id,
        source.id,
        run_started,
        &entries,
        &mut prepared.robots,
    )
    .await?;
    if filled > 0 {
        revalidate_schools(std::slice::from_ref(&prepared.school.slug), &["events"]).await;
        counts.insert("pictures_filled".to_owned(), filled);
    }
    Ok(())
}

/// List a schedule's home games, with no agent, and give those without a picture
/// one of their team's photos.
async fn scrape_schedule(pool: &PgPool, source: &Source, now: DateTime<Utc>) -> Result<Counts> {
    let (school, _, horizon) = school_window(pool, source, now).await?;
    let (games, mut counts) = campus::home_games(pool, &school, source, now, horizon).await?;
    add(
        &mut counts,
        list_campus_events(pool, &school, source, &games, &HashMap::new()).await?,
    );
    let given = team_photos::give(pool, &school, &games, &TEAM_PHOTOS.teams).await?;
    if given > 0 {
        revalidate_schools(std::slice::from_ref(&school.slug), &["events"]).await;
        counts.insert("team_photos_given".to_owned(), given);
    }
    Ok(counts)
}

/// List the campus events, take back the previews a club has listed since, and
/// have the site read the school's feed again when what everyone sees changed.
async fn list_campus_events(
    pool: &PgPool,
    school: &School,
    source: &Source,
    events: &[CampusEvent],
    pictures: &campus::Pictures,
) -> Result<Counts> {
    let mut counts = Counts::new();
    let mut changed = Vec::new();
    for event in events {
        let pictures = pictures.get(&event.url).map_or(&[][..], Vec::as_slice);
        let outcome = campus::list(pool, school, source, event, pictures).await?;
        if !matches!(
            outcome,
            campus::Outcome::Unchanged | campus::Outcome::AlreadyListed
        ) {
            changed.push(event.url.clone());
        }
        *counts.entry(outcome.key().to_owned()).or_default() += 1;
    }
    let doubles = campus::drop_doubles(pool, school.id).await?;
    if doubles > 0 {
        counts.insert("campus_doubles_dropped".to_owned(), doubles);
    }
    if campus::seen(pool, school.id, &changed).await? {
        revalidate_schools(std::slice::from_ref(&school.slug), &["events"]).await;
    }
    Ok(counts)
}

/// Run the source's agent over its prepared folder and return what it reported.
pub async fn read_listing(prepared: &Prepared) -> Result<Vec<Map<String, Value>>> {
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    prepared.write_files(workdir.path())?;
    run(prepared, workdir.path()).await
}

/// Read one source the way a scrape does, registered (by its URL) or not, and
/// return what it would list, queue or leave out, writing nothing. `folder`
/// keeps the agent's files.
pub async fn dry_run(pool: &PgPool, source: Source, folder: &Path) -> Result<Value> {
    let now = Utc::now();
    let source = list_sources(pool)
        .await?
        .into_iter()
        .find(|registered| registered.url == source.url)
        .unwrap_or(source);
    if source.reads == Reads::Varsity {
        let (school, _, horizon) = school_window(pool, &source, now).await?;
        let (games, skipped) = campus::home_games(pool, &school, &source, now, horizon).await?;
        let mut items = Vec::new();
        for game in &games {
            let outcome = campus::outcome(pool, school.id, &source, game).await?;
            items.push(json!({"decision": outcome.key(), "event": game}));
        }
        return Ok(json!({"source_id": source.id, "skipped": skipped, "items": items}));
    }
    let mut prepared = prepare(pool, &source, now).await?;
    std::fs::create_dir_all(folder)?;
    prepared.write_files(folder)?;
    std::fs::write(folder.join("prompt.md"), &prepared.prompt)?;
    let reported = one_per_address(read_listing(&prepared).await?);
    let mut robots = std::mem::take(&mut prepared.robots);
    let statuses = prepared.statuses();
    let page = prepared.page();
    let host = listing_host(&source);
    let timezone = prepared.school.tz();
    let entries = prepared.entries(&source);
    let mut items = Vec::new();
    for item in reported.iter().take(INGESTION.directory_items_per_run) {
        let (url, decision) = decide(item, &statuses, &page, &host);
        let mut shown = item.clone();
        shown.insert("decision".into(), json!(format!("{decision:?}")));
        match decision {
            Decision::Campus => match prepared.campus_event(item, &source, now) {
                Ok(event) => {
                    let (kept, pictures) =
                        campus::read_pages(vec![event], &timezone, &entries, &mut robots).await;
                    let outcome = match kept.first() {
                        Some(event) => campus::outcome(pool, prepared.school.id, &source, event)
                            .await?
                            .key(),
                        None => "campus_another_year",
                    };
                    shown.insert("decision".into(), json!(outcome));
                    shown.insert("event".into(), json!(kept.first()));
                    let found = pictures.get(&url).into_iter().flatten();
                    let addresses: Vec<&String> = found.map(|(address, _)| address).collect();
                    shown.insert("pictures".into(), json!(addresses));
                }
                Err(reason) => {
                    shown.insert("decision".into(), json!(reason));
                }
            },
            Decision::Queue | Decision::Changed => {
                let page = event_page(&url).await.unwrap_or_default();
                if let Some(reason) =
                    wrong_time(item, &url, &page, &timezone, now, prepared.horizon)
                {
                    shown.insert("decision".into(), json!(reason));
                }
            }
            _ => {}
        }
        items.push(Value::Object(shown));
    }
    Ok(json!({"source_id": source.id, "skipped": prepared.skipped, "items": items}))
}

/// Everything an agent is given for one source, gathered before it starts.
pub struct Prepared {
    pub school: School,
    /// The listing's pages: each file's name and what is in it.
    pub listing: Vec<(String, Vec<u8>)>,
    /// URLs already handled from this source, with their status and details.
    pub handled: Vec<Value>,
    /// Events and positions already on wat2do for the school in the window.
    pub listed: Value,
    /// Who can host a campus event, for a source read for those.
    organizations: Vec<Organization>,
    pub prompt: String,
    /// Whether the agent answers for the campus's own events too.
    campus: bool,
    /// Whether the agent may open event pages itself.
    opens_pages: bool,
    robots: Robots,
    horizon: DateTime<Utc>,
    /// Events code left out before the agent, by reason (Engage).
    pub skipped: Counts,
}

impl Prepared {
    /// The agent's folder: the listing, `handled.json`, `listed.json` and, for a
    /// campus source, `organizations.json`.
    pub fn write_files(&self, folder: &Path) -> Result<()> {
        for (name, page) in &self.listing {
            std::fs::write(folder.join(name), page)?;
        }
        if self.campus {
            std::fs::write(
                folder.join("organizations.json"),
                dumps(&json!(self.organizations), Some(1)),
            )?;
        }
        std::fs::write(
            folder.join("handled.json"),
            dumps(&Value::Array(self.handled.clone()), Some(1)),
        )?;
        std::fs::write(folder.join("listed.json"), dumps(&self.listed, Some(1)))?;
        Ok(())
    }

    /// The listing's entries that carry a picture.
    fn entries(&self, source: &Source) -> Vec<ListingEntry> {
        self.listing
            .iter()
            .flat_map(|(_, page)| listing_entries(&String::from_utf8_lossy(page), &source.url))
            .collect()
    }

    /// The listing's text, for looking a reported URL up in.
    fn page(&self) -> String {
        self.listing
            .iter()
            .map(|(_, page)| listing_text(&String::from_utf8_lossy(page)))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The campus event `item` reports, or why it is none.
    fn campus_event(
        &self,
        item: &Map<String, Value>,
        source: &Source,
        now: DateTime<Utc>,
    ) -> Result<CampusEvent, &'static str> {
        campus::reported(
            item,
            source,
            &self.organizations,
            &self.school.tz(),
            now,
            self.horizon,
        )
    }

    fn statuses(&self) -> HashMap<&str, &str> {
        self.handled
            .iter()
            .map(|row| {
                (
                    row["url"].as_str().unwrap_or_default(),
                    row["status"].as_str().unwrap_or_default(),
                )
            })
            .collect()
    }
}

const LAST_SECOND: NaiveTime = NaiveTime::from_hms_opt(23, 59, 59).expect("a valid time");

/// The source's school, the time there, and the end of the window it is read for.
async fn school_window(
    pool: &PgPool,
    source: &Source,
    now: DateTime<Utc>,
) -> Result<(School, DateTime<Tz>, DateTime<Utc>)> {
    let Some(school) = schools::by_slug(pool, &source.school).await? else {
        bail!("School is not registered");
    };
    let timezone: Tz = school
        .timezone
        .parse()
        .map_err(|_| anyhow!("Unknown timezone"))?;
    let local_now = now.with_timezone(&timezone);
    // The agent is told the window's last day, so the whole of it counts.
    let day_end = local_now.date_naive().and_time(LAST_SECOND);
    let horizon = add_wall_days(&timezone, day_end, INGESTION.directory_horizon_days);
    Ok((school, local_now, horizon.with_timezone(&Utc)))
}

/// Read the school, what this source already handled, the listing and what is
/// listed, and render the agent's prompt.
pub async fn prepare(pool: &PgPool, source: &Source, now: DateTime<Utc>) -> Result<Prepared> {
    let (school, local_now, horizon) = school_window(pool, source, now).await?;
    let timezone = school.tz();
    let last_day = horizon.with_timezone(&timezone);
    let campus = source.reads == Reads::Campus;
    let handled = handled(pool, source.id).await?;
    let mut robots = Robots::default();
    let mut skipped = Counts::new();
    let listing = if engage::is_engage(&source.url) {
        let engage = engage::listing(&source.url, now, horizon, &timezone)
            .await
            .context("Engage listing failed")?;
        skipped = engage.skipped;
        vec![(format!("listing{}", extension(&engage.json)), engage.json)]
    } else if campus || !source.pages.is_empty() {
        let (from, to) = (local_now.date_naive(), last_day.date_naive());
        campus::listing(source, from, to, &timezone, &mut robots).await?
    } else {
        let listing = download(
            &source.url,
            Duration::from_secs_f64(INGESTION.fetch_timeout_seconds),
            INGESTION.directory_listing_max_bytes,
        )
        .await
        .context("listing download failed")?;
        vec![(format!("listing{}", extension(&listing)), listing)]
    };
    // The prompt names the file as `./{{listing_file}}`; several read as a list of such names.
    let listing_file = listing
        .iter()
        .map(|(name, _)| name.as_str())
        .collect::<Vec<_>>()
        .join("`, `./");
    let listed = listed(pool, school.id, horizon, &timezone, campus).await?;
    let (organizations, opens_pages) = if campus {
        (
            campus::organizations(pool, school.id).await?,
            campus::opens_pages(source, &mut robots).await,
        )
    } else {
        (Vec::new(), true)
    };
    let prompt = prompts::fill(
        &prompts::read(if campus { CAMPUS_PROMPT } else { PROMPT })?,
        &[
            ("name", source.name.clone()),
            ("school", source.school.clone()),
            ("school_name", school.name.clone()),
            (
                "lists_university_events",
                schools::lists_university_events(&source.school).to_owned(),
            ),
            ("listing_url", source.url.clone()),
            ("listing_file", listing_file),
            ("today", local_now.format("%A %Y-%m-%d").to_string()),
            ("timezone", school.timezone.clone()),
            ("horizon_end", last_day.format("%A %Y-%m-%d").to_string()),
            ("max_items", INGESTION.directory_items_per_run.to_string()),
            ("notes", source.notes.clone()),
            (
                "opens_pages",
                if opens_pages { "yes" } else { "no" }.to_owned(),
            ),
        ],
    );
    Ok(Prepared {
        school,
        listing,
        handled,
        listed,
        organizations,
        prompt,
        campus,
        opens_pages,
        robots,
        horizon,
        skipped,
    })
}

/// `now + timedelta(days=n)` on an aware Python datetime: the wall clock moves
/// by whole days, so the window ends at the same local time across a DST change.
fn add_wall_days(timezone: &Tz, local: NaiveDateTime, days: u32) -> DateTime<Tz> {
    let wall = local + TimeDelta::days(i64::from(days));
    match timezone.from_local_datetime(&wall) {
        chrono::LocalResult::Single(time) => time,
        // fold=0: the earlier of the two readings of a repeated hour.
        chrono::LocalResult::Ambiguous(earlier, _) => earlier,
        // fold=0 in a skipped hour keeps the offset from before the change.
        chrono::LocalResult::None => {
            let before = timezone
                .offset_from_utc_datetime(&(wall - TimeDelta::days(1)))
                .fix();
            timezone.from_utc_datetime(&(wall - before))
        }
    }
}

/// The listing's file extension, from its first bytes.
pub fn extension(listing: &[u8]) -> &'static str {
    let head = &listing[..listing.len().min(512)];
    // bytes.lstrip(): ASCII whitespace including vertical tab.
    let start = head
        .iter()
        .position(|byte| !matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c))
        .unwrap_or(head.len());
    let head = &head[start..];
    if head.starts_with(b"BEGIN:VCALENDAR") {
        ".ics"
    } else if matches!(head.first(), Some(b'{' | b'[')) {
        ".json"
    } else {
        ".html"
    }
}

async fn handled(pool: &PgPool, source_id: i64) -> Result<Vec<Value>> {
    let rows: Vec<(String, String, Option<Value>)> = sqlx::query_as(
        "SELECT source_url::text, status, post FROM public.ingestion_items \
         WHERE directory_source_id = $1 ORDER BY created_at, source_url",
    )
    .bind(source_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(url, status, post)| {
            let mut row = Map::new();
            row.insert("url".into(), Value::String(url));
            row.insert("status".into(), Value::String(status));
            if let Some(Value::Object(details)) = post.as_ref().and_then(|post| post.get("details"))
            {
                for (key, value) in details {
                    row.insert(key.clone(), value.clone());
                }
            }
            Value::Object(row)
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct ListedDate {
    dtstart_utc: DateTime<Utc>,
    id: i32,
    title: Option<String>,
    location: Option<String>,
    club: Option<String>,
    source_url: Option<String>,
    school_id: Option<i32>,
}

#[derive(sqlx::FromRow)]
struct ListedPosition {
    id: i64,
    title: Option<String>,
    source_url: Option<String>,
    club_id: Option<i32>,
}

async fn listed(
    pool: &PgPool,
    school_id: i32,
    horizon: DateTime<Utc>,
    timezone: &Tz,
    previews: bool,
) -> Result<Value> {
    // Only a campus source is told of the campus events not everyone sees yet.
    let events = if previews { "all_events" } else { "events" };
    let dates: Vec<ListedDate> = sqlx::query_as(&format!(
        "SELECT date.dtstart_utc, event.id, event.title::text, event.location::text, \
                event.club::text, event.source_url::text, event.school_id \
         FROM public.event_dates AS date JOIN public.{events} AS event ON event.id = date.event_id \
         WHERE event.school_id = $1 AND date.dtstart_utc >= now() AND date.dtstart_utc <= $2 \
         ORDER BY date.dtstart_utc, event.id, date.id",
    ))
    .bind(school_id)
    .bind(horizon)
    .fetch_all(pool)
    .await?;
    let positions: Vec<ListedPosition> = sqlx::query_as(
        "SELECT id, title::text, source_url::text, club_id FROM public.positions \
         WHERE school_id = $1 AND is_active ORDER BY id",
    )
    .bind(school_id)
    .fetch_all(pool)
    .await?;
    let events: Vec<Value> = dates
        .into_iter()
        .map(|date| {
            // In the order PostgREST gave Python's embedded event (jsonb's key order),
            // so the agent's file is unchanged.
            json!({
                "id": date.id,
                "club": date.club,
                "title": date.title,
                "location": date.location,
                "school_id": date.school_id,
                "source_url": date.source_url,
                "start": date.dtstart_utc.with_timezone(timezone).format("%Y-%m-%dT%H:%M").to_string(),
            })
        })
        .collect();
    let positions: Vec<Value> = positions
        .into_iter()
        .map(|position| {
            json!({
                "id": position.id,
                "title": position.title,
                "source_url": position.source_url,
                "club_id": position.club_id,
            })
        })
        .collect();
    Ok(json!({"events": events, "positions": positions}))
}

async fn run(prepared: &Prepared, workdir: &Path) -> Result<Vec<Map<String, Value>>> {
    let (tools, allowed_tools): (&[&str], &[&str]) = if prepared.opens_pages {
        (
            &["Read", "Grep", "WebFetch"],
            &["Read(./**)", "Grep(./**)", "WebFetch"],
        )
    } else {
        (&["Read", "Grep"], &["Read(./**)", "Grep(./**)"])
    };
    let answer = claude::run_agent(
        &prepared.prompt,
        workdir,
        Agent {
            name: "Directory agent",
            job: "directory",
            model: &INGESTION.model,
            effort: None,
            system_prompt: None,
            tools,
            allowed_tools,
            schema: if prepared.campus {
                &CAMPUS_REPORT_SCHEMA
            } else {
                &REPORT_SCHEMA
            },
            timeout: Duration::from_secs(INGESTION.directory_model_timeout_seconds),
            env: claude_environment(),
        },
    )
    .await?;
    report_items(&answer)
}

fn report_items(answer: &Map<String, Value>) -> Result<Vec<Map<String, Value>>> {
    let Some(Value::Array(items)) = answer.get("items") else {
        bail!("Directory agent gave no report");
    };
    Ok(items
        .iter()
        .filter_map(|item| item.as_object().cloned())
        .collect())
}

/// The reported items, one for each address: an event reported once for each of
/// its days is one item with all of them, and a page with an event in each of
/// several places keeps them apart, the second one's address ending in `#2`.
fn one_per_address(reported: Vec<Map<String, Value>>) -> Vec<Map<String, Value>> {
    let text = |item: &Map<String, Value>, field: &str| {
        let text = item.get(field).and_then(Value::as_str).unwrap_or_default();
        text.trim().to_lowercase()
    };
    let times = |item: &Map<String, Value>, field: &str| {
        let times = item.get(field).and_then(Value::as_array);
        times.cloned().unwrap_or_default()
    };
    // Each address's items, and in how many places it has one.
    let mut items: Vec<(String, Map<String, Value>)> = Vec::new();
    for mut item in reported {
        let url = item.get("url").and_then(Value::as_str).unwrap_or_default();
        let url = url.trim().to_owned();
        let places = items.iter().filter(|(of, _)| *of == url).count();
        let same = items.iter_mut().find(|(of, had)| {
            *of == url
                && ["title", "location"]
                    .iter()
                    .all(|field| text(had, field) == text(&item, field))
        });
        if let Some((_, had)) = same {
            let (mut starts, mut ends) = (times(had, "starts"), times(had, "ends"));
            ends.resize(starts.len(), Value::from(""));
            starts.extend(times(&item, "starts"));
            ends.extend(times(&item, "ends"));
            had.insert("starts".into(), Value::Array(starts));
            had.insert("ends".into(), Value::Array(ends));
            continue;
        }
        if places > 0 {
            let mark = if url.contains('#') { '-' } else { '#' };
            item.insert("url".into(), json!(format!("{url}{mark}{}", places + 1)));
        }
        items.push((url, item));
    }
    items.into_iter().map(|(_, item)| item).collect()
}

/// What `save` does with one reported item.
#[derive(Debug, PartialEq)]
enum Decision {
    Invented,
    Skip,
    Changed,
    Queue,
    /// Listed here, as the campus's own event.
    Campus,
    AlreadyListed,
    NotEvent,
}

fn decide(
    item: &Map<String, Value>,
    statuses: &HashMap<&str, &str>,
    page: &str,
    host: &str,
) -> (String, Decision) {
    let url = item
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let verdict = item.get("verdict").and_then(Value::as_str);
    let decision = if !plausible(&url, page, host) {
        Decision::Invented
    } else if verdict == Some("changed") {
        if statuses.get(url.as_str()) == Some(&"done") {
            Decision::Changed
        } else {
            Decision::Skip
        }
    } else if statuses.contains_key(url.as_str()) {
        Decision::Skip
    } else {
        match verdict {
            Some("event" | "position") => Decision::Queue,
            Some("campus_event") => Decision::Campus,
            Some("already_listed") => Decision::AlreadyListed,
            _ => Decision::NotEvent,
        }
    };
    (url, decision)
}

/// Why an event's reported dates cannot be its own: all of them outside the
/// window it was looked for in, where a date just past lands when it is moved to
/// next year, or one in another year than its address or page states. It is not
/// remembered, so the listing can still correct itself.
fn wrong_time(
    item: &Map<String, Value>,
    url: &str,
    page: &str,
    timezone: &Tz,
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
) -> Option<&'static str> {
    let days: Vec<_> = item
        .get("starts")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(|start| start.as_str()?.get(..10)?.parse::<chrono::NaiveDate>().ok())
        .collect();
    let day = |time: DateTime<Utc>| time.with_timezone(timezone).date_naive();
    if !days.is_empty()
        && !days
            .iter()
            .any(|date| (day(now)..=day(horizon)).contains(date))
    {
        return Some("outside_window");
    }
    days.iter()
        .any(|date| is_another_year(url, page, *date))
        .then_some("another_year")
}

/// The host a source's listing is on.
fn listing_host(source: &Source) -> String {
    urlsplit(&source.url, "")
        .ok()
        .and_then(|split| split.hostname())
        .unwrap_or_default()
}

/// Queue what the agent found, list the campus's own events, and remember
/// everything it decided about; a campus event not listed yet for want of a
/// time or a host is asked about again.
async fn save(
    pool: &PgPool,
    source: &Source,
    prepared: &mut Prepared,
    reported: &[Map<String, Value>],
) -> Result<Counts> {
    let mut counts = Counts::new();
    let now = Utc::now();
    let statuses = prepared.statuses();
    let page = prepared.page();
    let host = listing_host(source);
    let mut campus_events = Vec::new();
    for item in reported.iter().take(INGESTION.directory_items_per_run) {
        let (url, decision) = decide(item, &statuses, &page, &host);
        let remember = |status: &'static str, post: Option<Value>| {
            insert(pool, &url, prepared.school.id, source.id, status, post)
        };
        let counted = match decision {
            Decision::Invented => {
                tracing::warn!(
                    "Directory source {} reported {url}, which its listing does not hold",
                    source.id
                );
                "invented_urls"
            }
            Decision::Skip => continue,
            Decision::Campus => {
                match prepared.campus_event(item, source, now) {
                    Ok(event) => campus_events.push((event, post(&url, item, None))),
                    Err(reason) => *counts.entry(reason.to_owned()).or_default() += 1,
                }
                continue;
            }
            Decision::Changed if campus::lists(pool, prepared.school.id, &url).await? => {
                match prepared.campus_event(item, source, now) {
                    Ok(event) => campus_events.push((event, post(&url, item, None))),
                    Err(reason) => *counts.entry(reason.to_owned()).or_default() += 1,
                }
                continue;
            }
            Decision::Changed | Decision::Queue => {
                let page = event_page(&url).await.unwrap_or_default();
                match wrong_time(
                    item,
                    &url,
                    &page,
                    &prepared.school.tz(),
                    now,
                    prepared.horizon,
                ) {
                    Some(reason) => reason,
                    None => {
                        let post = post(&url, item, extract_poster(&page, &url));
                        if decision == Decision::Changed {
                            update_ready(pool, &url, &post).await?;
                            "changed"
                        } else {
                            remember("ready", Some(post)).await?;
                            "queued"
                        }
                    }
                }
            }
            Decision::AlreadyListed => {
                remember("done", Some(post(&url, item, None))).await?;
                "already_listed"
            }
            Decision::NotEvent => {
                remember("not_event", None).await?;
                "not_events"
            }
        };
        *counts.entry(counted.to_owned()).or_default() += 1;
    }
    if campus_events.is_empty() {
        return Ok(counts);
    }
    let (events, posts): (Vec<_>, Vec<_>) = campus_events.into_iter().unzip();
    let read = events.len();
    let entries = prepared.entries(source);
    let (events, pictures) = campus::read_pages(
        events,
        &prepared.school.tz(),
        &entries,
        &mut prepared.robots,
    )
    .await;
    if events.len() < read {
        counts.insert(
            "campus_another_year".to_owned(),
            (read - events.len()) as u64,
        );
    }
    add(
        &mut counts,
        list_campus_events(pool, &prepared.school, source, &events, &pictures).await?,
    );
    for post in posts {
        let url = post["url"].as_str().unwrap_or_default().to_owned();
        if events.iter().any(|event| event.url == url) {
            // With the details of a change, so that it is not reported again.
            sqlx::query(
                "INSERT INTO public.ingestion_items \
                     (source_url, school_id, source, directory_source_id, status, post) \
                 VALUES ($1, $2, 'directory', $3, 'done', $4) \
                 ON CONFLICT (source_url) DO UPDATE SET post = excluded.post, updated_at = now() \
                     WHERE ingestion_items.status = 'done'",
            )
            .bind(&url)
            .bind(prepared.school.id)
            .bind(source.id)
            .bind(post)
            .execute(pool)
            .await?;
        }
    }
    Ok(counts)
}

/// A listing as its reader sees its URLs: an HTML page's entities decoded, a JSON
/// feed's slashes unescaped (`https:\/\/`) and an iCalendar feed's lines unfolded.
fn listing_text(listing: &str) -> String {
    let text = htmlize::unescape(listing).replace("\\/", "/");
    if text.trim_start().starts_with("BEGIN:VCALENDAR") {
        text.replace("\r\n ", "").replace("\n ", "")
    } else {
        text
    }
}

/// A reported URL must appear in the listing or live on the directory's own site.
pub(super) fn plausible(url: &str, page: &str, listing_host: &str) -> bool {
    let Ok(parts) = urlsplit(url, "") else {
        return false;
    };
    let Some(hostname) = parts.hostname() else {
        return false;
    };
    if parts.scheme != "https" {
        return false;
    }
    // An event without a page of its own has its listing's address and a fragment.
    let url = url.split('#').next().unwrap_or(url);
    if page.contains(url) || page.contains(url.trim_end_matches('/')) {
        return true;
    }
    let labels: Vec<&str> = listing_host.split('.').collect();
    let site = labels[labels.len().saturating_sub(2)..].join(".");
    hostname == site || hostname.ends_with(&format!(".{site}"))
}

/// Python's truthiness for a JSON value.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

/// How Python's f-strings print a JSON value.
fn display(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// The processor's view of a directory page: finished text plus its poster.
fn post(url: &str, item: &Map<String, Value>, poster: Option<String>) -> Value {
    let details: Map<String, Value> = DETAIL_FIELDS
        .iter()
        .filter_map(|field| {
            item.get(*field)
                .filter(|value| truthy(value))
                .map(|value| ((*field).to_owned(), value.clone()))
        })
        .collect();
    let list = |field: &str| -> Vec<Value> {
        details
            .get(field)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let (starts, ends) = (list("starts"), list("ends"));
    let when = starts
        .iter()
        .enumerate()
        .map(|(index, start)| match ends.get(index) {
            Some(end) => format!("{} to {}", display(start), display(end)),
            None => display(start),
        })
        .collect::<Vec<_>>()
        .join("; ");
    let field = |name: &str| details.get(name).map(display).unwrap_or_default();
    let kind = match item.get("verdict") {
        Some(Value::String(verdict)) if verdict == "changed" => "event".to_owned(),
        Some(verdict) => display(verdict),
        None => "None".to_owned(),
    };
    let text = [
        format!("Kind: {kind}"),
        format!("Title: {}", field("title")),
        format!("When: {when}"),
        format!("Where: {}", field("location")),
        format!("Host: {}", field("host")),
        format!("Description: {}", field("description")),
    ]
    .join("\n");
    json!({
        "url": url,
        "text": text,
        "images": poster.into_iter().collect::<Vec<_>>(),
        "details": details,
    })
}

async fn insert(
    pool: &PgPool,
    url: &str,
    school_id: i32,
    source_id: i64,
    status: &str,
    post: Option<Value>,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO public.ingestion_items \
         (source_url, school_id, source, directory_source_id, status, post) \
         VALUES ($1, $2, 'directory', $3, $4, $5) ON CONFLICT (source_url) DO NOTHING",
    )
    .bind(url)
    .bind(school_id)
    .bind(source_id)
    .bind(status)
    .bind(post)
    .execute(pool)
    .await?;
    Ok(())
}

async fn update_ready(pool: &PgPool, url: &str, post: &Value) -> Result<()> {
    sqlx::query(
        "UPDATE public.ingestion_items SET status = 'ready', post = $2, attempts = 0, \
         claimed_until = NULL, updated_at = now() WHERE source_url = $1 AND status = 'done'",
    )
    .bind(url)
    .bind(post)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LISTING_URL: &str = "https://clubs.example.edu/events";
    const LISTING: &str = r#"<html><a href="https://clubs.example.edu/events/jam">Jam</a>
<a href="https://clubs.example.edu/events/office-hours">Office hours</a>
<a href="https://clubs.example.edu/events/gala">Gala</a>
<a href="https://clubs.example.edu/events/old">Old</a></html>"#;

    fn item(value: Value) -> Map<String, Value> {
        value.as_object().cloned().expect("an object")
    }

    #[test]
    fn an_address_reported_for_several_days_or_places_loses_none() {
        let night = |place: &str, day: &str, ends: Value| {
            item(json!({
                "url": "https://clubs.example.edu/events/gala", "title": "Gala", "location": place,
                "starts": [format!("2027-01-{day}T19:00")], "ends": ends, "verdict": "campus_event",
            }))
        };
        let items = one_per_address(vec![
            night("Great Hall", "14", json!([])),
            night("great hall ", "15", json!(["2027-01-15T21:00"])),
            night("Church", "16", json!([])),
            night("Church", "17", json!([])),
        ]);
        let shown: Vec<_> = items
            .iter()
            .map(|item| {
                (
                    item["url"].as_str().unwrap(),
                    &item["starts"],
                    &item["ends"],
                )
            })
            .collect();
        let days = |days: [&str; 2]| json!(days.map(|day| format!("2027-01-{day}T19:00")));
        assert_eq!(
            shown,
            [
                (
                    "https://clubs.example.edu/events/gala",
                    &days(["14", "15"]),
                    &json!(["", "2027-01-15T21:00"])
                ),
                (
                    "https://clubs.example.edu/events/gala#2",
                    &days(["16", "17"]),
                    &json!([""])
                ),
            ]
        );
        // Both are on the listing, also when it links to another site.
        for item in &items {
            let url = item["url"].as_str().unwrap();
            assert!(plausible(url, LISTING, "calendar.other.org"), "{url}");
        }
    }

    fn decisions(handled: &[(&str, &str)], reported: &[Value]) -> Vec<Decision> {
        let statuses: HashMap<&str, &str> = handled.iter().copied().collect();
        let host = urlsplit(LISTING_URL, "").unwrap().hostname().unwrap();
        reported
            .iter()
            .map(|reported| decide(&item(reported.clone()), &statuses, LISTING, &host).1)
            .collect()
    }

    #[test]
    fn agent_findings_become_queue_decisions() {
        let reported = [
            json!({"url": "https://clubs.example.edu/events/jam", "verdict": "event", "title": "Jam"}),
            json!({"url": "https://clubs.example.edu/events/office-hours", "verdict": "not_event"}),
            json!({"url": "https://clubs.example.edu/events/gala", "verdict": "already_listed"}),
            json!({"url": "https://clubs.example.edu/events/old", "verdict": "changed", "title": "Old"}),
            // Invented: neither in the listing nor on the directory's site.
            json!({"url": "https://elsewhere.example.com/x", "verdict": "event", "title": "X"}),
            // Already handled and unchanged: never queued again.
            json!({"url": "https://clubs.example.edu/events/old", "verdict": "event", "title": "Old"}),
        ];
        assert_eq!(
            decisions(
                &[("https://clubs.example.edu/events/old", "done")],
                &reported
            ),
            [
                Decision::Queue,
                Decision::NotEvent,
                Decision::AlreadyListed,
                Decision::Changed,
                Decision::Invented,
                Decision::Skip,
            ]
        );
    }

    #[test]
    fn a_date_just_past_is_never_moved_to_next_year() {
        let at = |text: &str| text.parse::<DateTime<Utc>>().unwrap();
        let reason = |url: &str, page: &str, start: &str| {
            wrong_time(
                &item(json!({"starts": [start]})),
                url,
                page,
                &Tz::AMERICA_TORONTO,
                at("2026-12-24T05:00:00Z"),
                at("2027-01-23T05:00:00Z"),
            )
        };
        let page = "https://clubs.example.edu/events/jam";
        // "December 20", read on December 24.
        assert_eq!(reason(page, "", "2027-12-20T19:00"), Some("outside_window"));
        // "January 9", from last January.
        let stated = "Friday, January 9, 2026";
        assert_eq!(
            reason(page, stated, "2027-01-09T19:00"),
            Some("another_year")
        );
        let dated = "https://clubs.example.edu/calendar/2026-01-09";
        assert_eq!(reason(dated, "", "2027-01-09T19:00"), Some("another_year"));
        assert_eq!(reason(page, "January 9", "2027-01-09T19:00"), None);
        // A position has no dates to be wrong.
        let position = wrong_time(
            &item(json!({"title": "Treasurer"})),
            page,
            stated,
            &Tz::AMERICA_TORONTO,
            at("2026-12-24T05:00:00Z"),
            at("2027-01-23T05:00:00Z"),
        );
        assert_eq!(position, None);
    }

    #[test]
    fn a_change_is_only_queued_for_a_finished_row() {
        let reported = [
            json!({"url": "https://clubs.example.edu/events/jam", "verdict": "changed"}),
            json!({"url": "https://clubs.example.edu/events/gala", "verdict": "changed"}),
            // A change to a URL never handled is not queued either.
            json!({"url": "https://clubs.example.edu/events/new", "verdict": "changed"}),
        ];
        assert_eq!(
            decisions(
                &[
                    ("https://clubs.example.edu/events/jam", "ready"),
                    ("https://clubs.example.edu/events/gala", "not_event"),
                ],
                &reported
            ),
            [Decision::Skip, Decision::Skip, Decision::Skip]
        );
    }

    #[test]
    fn an_unknown_or_missing_verdict_is_remembered_as_not_an_event() {
        let reported = [
            json!({"url": " https://clubs.example.edu/events/jam ", "verdict": "maybe"}),
            json!({"url": "https://clubs.example.edu/events/gala"}),
        ];
        assert_eq!(
            decisions(&[], &reported),
            [Decision::NotEvent, Decision::NotEvent]
        );
    }

    #[test]
    fn plausible_urls_are_in_the_listing_or_on_its_site() {
        let host = "clubs.example.edu";
        // On the directory's own site (its last two labels), listed or not.
        assert!(plausible("https://example.edu/x", "", host));
        assert!(plausible("https://www.Example.edu/x", "", host));
        assert!(!plausible("https://notexample.edu/x", "", host));
        // Elsewhere, only when the listing shows it, with or without a trailing slash.
        assert!(plausible(
            "https://partner.org/e/1/",
            "see https://partner.org/e/1",
            host
        ));
        assert!(!plausible(
            "https://partner.org/e/2",
            "see https://partner.org/e/1",
            host
        ));
        // Only https URLs with a host.
        assert!(!plausible(
            "http://clubs.example.edu/x",
            "http://clubs.example.edu/x",
            host
        ));
        assert!(!plausible("https:///x", "https:///x", host));
        assert!(!plausible("", "", host));
        assert!(!plausible("https://[::1/x", "https://[::1/x", host));
    }

    #[test]
    fn a_url_is_found_however_the_listing_writes_it() {
        let url = "https://tickets.example.com/e/spring-gala-1?a=1&b=2";
        for listing in [
            r#"[{"url":"https:\/\/tickets.example.com\/e\/spring-gala-1?a=1&b=2"}]"#,
            r#"<a href="https://tickets.example.com/e/spring-gala-1?a=1&amp;b=2">Gala</a>"#,
            "BEGIN:VCALENDAR\r\nURL:https://tickets.example.com/e/spring-ga\r\n la-1?a=1&b=2\r\n",
        ] {
            assert!(
                plausible(url, &listing_text(listing), "clubs.example.edu"),
                "{listing}"
            );
        }
    }

    #[test]
    fn a_post_lists_the_details_the_agent_gave() {
        let reported = item(json!({
            "url": "https://clubs.example.edu/events/jam",
            "verdict": "event",
            "title": "Jam",
            "starts": ["2026-10-21T19:00", "2026-10-28T19:00"],
            "ends": ["2026-10-21T21:00"],
            "location": "Houston Hall 201",
            "host": "Penn Jazz",
            "description": "",
        }));
        let built = post(
            "https://clubs.example.edu/events/jam",
            &reported,
            Some("https://clubs.example.edu/jam.png".into()),
        );
        assert_eq!(
            built["text"],
            "Kind: event\nTitle: Jam\nWhen: 2026-10-21T19:00 to 2026-10-21T21:00; 2026-10-28T19:00\n\
             Where: Houston Hall 201\nHost: Penn Jazz\nDescription: "
        );
        assert_eq!(
            built["images"],
            json!(["https://clubs.example.edu/jam.png"])
        );
        // Empty fields are left out of the details.
        assert_eq!(
            built["details"]
                .as_object()
                .unwrap()
                .keys()
                .collect::<Vec<_>>(),
            ["title", "starts", "ends", "location", "host"]
        );
        let changed = post(
            "https://clubs.example.edu/events/old",
            &item(json!({"url": "x", "verdict": "changed"})),
            None,
        );
        assert!(
            changed["text"]
                .as_str()
                .unwrap()
                .starts_with("Kind: event\nTitle: \nWhen: \n")
        );
        assert_eq!(changed["images"], json!([]));
        let listed = post("x", &item(json!({"verdict": "already_listed"})), None);
        assert!(
            listed["text"]
                .as_str()
                .unwrap()
                .starts_with("Kind: already_listed\n")
        );
    }

    #[test]
    fn listing_file_is_named_for_its_format() {
        for (listing, expected) in [
            (&b"BEGIN:VCALENDAR\nEND:VCALENDAR"[..], ".ics"),
            (b"  {\"events\": []}", ".json"),
            (b"\x0b\x0c\r\n[]", ".json"),
            (b"[]", ".json"),
            (b"<!doctype html><html></html>", ".html"),
            (b"", ".html"),
        ] {
            assert_eq!(extension(listing), expected);
        }
    }

    #[test]
    fn the_prompt_fills_every_placeholder() {
        let prompt = prompts::fill(
            &prompts::read(PROMPT).unwrap(),
            &[
                ("name", "Penn Clubs".to_owned()),
                ("school", "upenn".into()),
                ("lists_university_events", "no".into()),
                ("listing_url", LISTING_URL.into()),
                ("listing_file", "listing.html".into()),
                ("today", "Monday 2026-11-02".into()),
                ("timezone", "America/New_York".into()),
                ("horizon_end", "Wednesday 2026-12-02".into()),
                ("max_items", "40".into()),
            ],
        );
        assert!(prompt.contains("listing_url: https://clubs.example.edu/events"));
        assert!(prompt.contains("listing_file: listing.html"));
        assert!(!prompt.contains("{{"));
    }

    #[test]
    fn the_campus_prompt_fills_every_placeholder() {
        let prompt = prompts::fill(
            &prompts::read(CAMPUS_PROMPT).unwrap(),
            &[
                ("name", "Campus calendar"),
                ("school", "upenn"),
                ("school_name", "University of Pennsylvania"),
                ("listing_url", LISTING_URL),
                ("listing_file", "listing-1.json`, `./listing-2.json"),
                ("today", "Monday 2026-11-02"),
                ("timezone", "America/New_York"),
                ("horizon_end", "Wednesday 2026-12-02"),
                ("max_items", "40"),
                ("notes", "Drop the academic dates."),
                ("opens_pages", "no"),
            ],
        );
        assert!(prompt.contains("opens_pages: no"));
        assert!(!prompt.contains("{{"));
    }

    #[test]
    fn the_window_ends_at_the_same_wall_time_across_a_dst_change() {
        let toronto: Tz = "America/Toronto".parse().unwrap();
        // 2026-10-20 12:00 EDT + 30 days is 2026-11-19 12:00 EST.
        let start = NaiveDateTime::parse_from_str("2026-10-20 12:00", "%Y-%m-%d %H:%M").unwrap();
        let end = add_wall_days(&toronto, start, 30);
        assert_eq!(
            end.with_timezone(&Utc).to_rfc3339(),
            "2026-11-19T17:00:00+00:00"
        );
        // A repeated hour reads as its first (daylight) occurrence, like fold=0.
        let repeated = NaiveDateTime::parse_from_str("2026-10-02 01:30", "%Y-%m-%d %H:%M").unwrap();
        assert_eq!(
            add_wall_days(&toronto, repeated, 30)
                .with_timezone(&Utc)
                .to_rfc3339(),
            "2026-11-01T05:30:00+00:00"
        );
        // A skipped hour keeps the offset from before the change, like fold=0.
        let skipped = NaiveDateTime::parse_from_str("2026-02-06 02:30", "%Y-%m-%d %H:%M").unwrap();
        assert_eq!(
            add_wall_days(&toronto, skipped, 30)
                .with_timezone(&Utc)
                .to_rfc3339(),
            "2026-03-08T07:30:00+00:00"
        );
    }

    #[test]
    fn a_report_needs_an_items_list() {
        assert!(report_items(&item(json!({"items": "oops"}))).is_err());
        assert!(report_items(&Map::new()).is_err());
        assert_eq!(
            report_items(&item(
                json!({"items": [{"url": "a", "verdict": "event"}, "junk"]})
            ))
            .unwrap()
            .len(),
            1
        );
    }

    #[test]
    fn the_agent_gets_only_read_tools() {
        // The schema the agent must answer with, and nothing that runs commands.
        assert_eq!(REPORT_SCHEMA["required"], json!(["items"]));
        let verdicts =
            &REPORT_SCHEMA["properties"]["items"]["items"]["properties"]["verdict"]["enum"];
        assert_eq!(verdicts.as_array().unwrap().len(), 5);
        // Only a campus source's agent can report the campus's own event.
        assert!(
            !verdicts
                .as_array()
                .unwrap()
                .contains(&json!("campus_event"))
        );
        let campus = &CAMPUS_REPORT_SCHEMA["properties"]["items"]["items"]["properties"];
        assert!(
            campus["verdict"]["enum"]
                .as_array()
                .unwrap()
                .contains(&json!("campus_event"))
        );
        assert_eq!(campus["organization_id"], json!({"type": "integer"}));
        let environment = claude_environment();
        assert!(environment.keys().all(|name| !name.starts_with("PG")));
        assert!(!environment.contains_key("DATA_API_KEY"));
        assert!(!environment.contains_key("DATABASE_URL"));
    }

    #[test]
    fn totals_add_up_across_sources() {
        let mut totals = Counts::new();
        add(&mut totals, Counts::from([("queued".to_owned(), 3)]));
        add(
            &mut totals,
            Counts::from([("failed_sources".to_owned(), 1), ("queued".to_owned(), 2)]),
        );
        assert_eq!(
            serde_json::to_string(&totals).unwrap(),
            r#"{"failed_sources":1,"queued":5}"#
        );
    }
}
