//! What a campus runs itself, listed from its own calendars.
//!
//! `directory_sources.reads` says what a source is read for: `clubs`, what
//! students run; `campus`, that and what the campus runs, when it passes the
//! friend test of `ingestion/campus_directory_prompt.md`; or `varsity`, an
//! athletics schedule's home games (`varsity`, no model). A club's event found
//! on any of them goes through the ingestion queue like every club event. The
//! campus's own are written here. One hosted by a `campus` organization is a
//! preview (`all_events.preview`) at a school whose campus events are not open
//! yet; a student union's (`student_gov`) is everyone's to see, like its posts.
//! Their pictures come from their own pages and listings (`page_image`), for a
//! new event and, later, for any of theirs still without one.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime, TimeDelta, TimeZone, Utc};
use image::imageops::{FilterType, overlay};
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use sqlx::PgPool;
use tokio::time::sleep;
use url::Url;

use super::directories::{Counts, Source, extension};
use super::page_image::{
    ListingEntry, declared_pictures, download, event_page, event_pictures, shared_by_titles,
};
use super::robots::Robots;
use super::stated_year::is_another_year;
use super::varsity;
use crate::constants::{BUCKET_EVENT_IMAGES, MAX_EVENT_LOCATION_LENGTH};
use crate::controlbox::INGESTION;
use crate::images::fetch_image;
use crate::schools::School;
use crate::storage::store_image;
use crate::time_zones::Tz;

/// How an event listed here is marked (`all_events.ingestion_source`).
const INGESTION_SOURCE: &str = "campus_calendar";
/// A show with more dates than this is listed for its next ones.
const MAX_DATES: usize = 12;
const MAX_NAME_CHARS: usize = 120;
/// Two listings of one event may give its start a little apart (doors and show).
const SAME_START: TimeDelta = TimeDelta::minutes(30);
/// A picture narrower than this shows nothing of an event on its card.
const MIN_POSTER_WIDTH: u32 = 400;
/// How many of an event's pictures are tried for one that is wide enough.
const MAX_PICTURES: usize = 6;
/// The canvas a wide poster stands on.
const CANVAS: (u32, u32) = (1080, 1440);

/// An organization a campus event can be hosted by.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Organization {
    pub id: i32,
    pub name: String,
    /// `campus` or `student_gov`.
    pub kind: String,
}

/// The school's organizations that are not student clubs.
pub async fn organizations(pool: &PgPool, school_id: i32) -> Result<Vec<Organization>> {
    Ok(sqlx::query_as(
        "SELECT id, club_name::text AS name, organizer_kind::text AS kind FROM public.clubs \
         WHERE school_id = $1 AND organizer_kind IN ('campus', 'student_gov') \
             AND status IN ('approved', 'preview') ORDER BY id",
    )
    .bind(school_id)
    .fetch_all(pool)
    .await?)
}

/// Who a campus event is shown as run by: the name on its card, and the
/// organization whose page it opens.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Host {
    pub name: String,
    pub organization_id: Option<i32>,
}

impl Host {
    pub fn of(organization: &Organization) -> Self {
        Self {
            name: organization.name.clone(),
            organization_id: Some(organization.id),
        }
    }
}

/// A date's start and, when stated, its end.
pub type Occurrence = (DateTime<Utc>, Option<DateTime<Utc>>);

/// A campus event as one page of its calendar gives it.
#[derive(Debug, Clone, Serialize)]
pub struct CampusEvent {
    pub url: String,
    pub title: String,
    pub host: Option<Host>,
    pub location: String,
    pub description: String,
    pub dates: Vec<Occurrence>,
    pub price: Option<f64>,
    pub registration: bool,
}

/// What one run does with a campus event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Listed,
    /// More dates of an event listed here from another page.
    DatesAdded,
    Updated,
    Unchanged,
    /// Another source's listing of it is on wat2do already.
    AlreadyListed,
}

impl Outcome {
    pub fn key(self) -> &'static str {
        match self {
            Self::Listed => "campus_listed",
            Self::DatesAdded => "campus_dates_added",
            Self::Updated => "campus_updated",
            Self::Unchanged => "campus_unchanged",
            Self::AlreadyListed => "campus_already_listed",
        }
    }
}

// ── Reading a calendar ──────────────────────────────────────────────────────

/// The addresses of a listing for a window. In `directory_sources.pages`,
/// `{page:1-5}` stands for each number, `{year}`, `{month}` (`{mm}` with two
/// digits, `{month0}` from zero) for each month the window touches, `{week}` for
/// the unix time of each of its weeks, and `{from}` and `{to}` for its days.
pub fn addresses(source: &Source, from: NaiveDate, to: NaiveDate) -> Vec<String> {
    static PAGES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\{page:(\d+)-(\d+)\}").expect("a valid pattern"));
    if source.pages.is_empty() {
        return vec![source.url.clone()];
    }
    let mut months = vec![from.with_day(1).unwrap_or(from)];
    while let Some(next) = months
        .last()
        .and_then(|month| month.checked_add_months(chrono::Months::new(1)))
        .filter(|next| *next <= to)
    {
        months.push(next);
    }
    let mut addresses = Vec::new();
    for template in &source.pages {
        let template = template
            .replace("{from}", &from.to_string())
            .replace("{to}", &to.to_string());
        let mut dated = Vec::new();
        if template.contains("{week}") {
            let weeks = from.iter_weeks().take_while(|week| *week <= to);
            dated.extend(weeks.filter_map(|week| {
                let noon = week.and_hms_opt(12, 0, 0)?.and_utc().timestamp();
                Some(template.replace("{week}", &noon.to_string()))
            }));
        } else if template.contains("{year}") {
            dated.extend(months.iter().map(|month| {
                template
                    .replace("{year}", &month.year().to_string())
                    .replace("{mm}", &format!("{:02}", month.month()))
                    .replace("{month}", &month.month().to_string())
                    .replace("{month0}", &month.month0().to_string())
            }));
        } else {
            dated.push(template);
        }
        for address in dated {
            let bounds = PAGES.captures(&address).and_then(|found| {
                Some((
                    found[0].to_owned(),
                    found[1].parse::<u32>().ok()?..=found[2].parse().ok()?,
                ))
            });
            match bounds {
                Some((token, pages)) => {
                    addresses.extend(pages.map(|page| address.replace(&token, &page.to_string())))
                }
                None => addresses.push(address),
            }
        }
    }
    addresses
}

/// The seconds between two requests to one of these sites, when its robots.txt
/// asks for no longer.
fn pause() -> Duration {
    Duration::from_secs_f64(INGESTION.club_directory_page_delay_seconds)
}

/// Every page of a listing, each in a file of its own, in the school's local time.
pub async fn listing(
    source: &Source,
    from: NaiveDate,
    to: NaiveDate,
    timezone: &Tz,
    robots: &mut Robots,
) -> Result<Vec<(String, Vec<u8>)>> {
    let addresses = addresses(source, from, to);
    let mut files = Vec::new();
    for (index, address) in addresses.iter().enumerate() {
        let rules = robots.rules(address).await;
        if !rules.allows(address) {
            bail!("robots.txt leaves the listing out");
        }
        if index > 0 {
            sleep(pause().max(rules.crawl_delay)).await;
        }
        let page = download(
            address,
            Duration::from_secs_f64(INGESTION.fetch_timeout_seconds),
            INGESTION.directory_listing_max_bytes,
        )
        .await;
        let page = match page {
            Ok(page) => page,
            // A page past the listing's end.
            Err(_) if index > 0 => break,
            Err(error) => return Err(error).context("listing download failed"),
        };
        let page = if source.utc_times {
            local_times(&String::from_utf8_lossy(&page), timezone).into_bytes()
        } else {
            page
        };
        let name = if addresses.len() == 1 {
            format!("listing{}", extension(&page))
        } else {
            format!("listing-{}{}", index + 1, extension(&page))
        };
        files.push((name, page));
    }
    Ok(files)
}

/// `listing` with its UTC times ("2027-01-09T00:30:00Z", "20270109T003000Z")
/// written in the school's own time, so its reader has nothing to convert.
fn local_times(listing: &str, timezone: &Tz) -> String {
    static UTC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"\b(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:\.\d+)?|\d{8}T\d{6})(?:Z|\+00:?00)\b",
        )
        .expect("a valid pattern")
    });
    UTC.replace_all(listing, |found: &regex::Captures| {
        let written = &found[1];
        let formats: [(&str, &str); 3] = [
            ("%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S"),
            ("%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M"),
            ("%Y%m%dT%H%M%S", "%Y%m%dT%H%M%S"),
        ];
        formats
            .iter()
            .find_map(|(read, write)| {
                let time = NaiveDateTime::parse_from_str(&written.replacen(' ', "T", 1), read);
                Some(
                    time.ok()?
                        .and_utc()
                        .with_timezone(timezone)
                        .format(write)
                        .to_string(),
                )
            })
            .unwrap_or_else(|| found[0].to_owned())
    })
    .into_owned()
}

/// Whether the agent may open event pages itself: not on a site that asks for
/// more time between requests than it would leave.
pub async fn opens_pages(source: &Source, robots: &mut Robots) -> bool {
    robots.rules(&source.url).await.crawl_delay <= pause()
}

/// The campus event an agent reported, or why there is none.
pub fn reported(
    item: &Map<String, Value>,
    source: &Source,
    organizations: &[Organization],
    timezone: &Tz,
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
) -> Result<CampusEvent, &'static str> {
    let text = |field: &str| {
        item.get(field)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_owned()
    };
    let times = |field: &str| -> Vec<Option<DateTime<Utc>>> {
        item.get(field)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|time| local_time(time.as_str()?, timezone))
            .collect()
    };
    let title = htmlize::unescape(text("title")).trim().to_owned();
    if title.is_empty() {
        return Err("campus_without_title");
    }
    let (starts, ends) = (times("starts"), times("ends"));
    if starts.iter().all(Option::is_none) {
        return Err("campus_without_time");
    }
    let mut dates: Vec<_> = starts
        .iter()
        .enumerate()
        .filter_map(|(index, start)| {
            let start = (*start)?;
            let end = ends.get(index).copied().flatten();
            Some((start, end.filter(|end| *end > start)))
        })
        .filter(|(start, _)| *start >= now && *start <= horizon)
        .collect();
    dates.sort();
    dates.dedup_by_key(|(start, _)| *start);
    dates.truncate(MAX_DATES);
    if dates.is_empty() {
        return Err("campus_outside_window");
    }
    let named = item
        .get("organization_id")
        .and_then(Value::as_i64)
        .and_then(|id| {
            organizations
                .iter()
                .find(|organization| i64::from(organization.id) == id)
        })
        .map(Host::of);
    // A department without an organization of its own is named on the card, and
    // the source's organization is the page it opens.
    let host = named.or_else(|| {
        let default = source.default_host()?;
        let published = text("host");
        Some(
            if published.is_empty() || published.chars().count() > MAX_NAME_CHARS {
                default
            } else {
                Host {
                    name: published,
                    ..default
                }
            },
        )
    });
    let Some(host) = host else {
        return Err("campus_without_host");
    };
    let place = text("location");
    Ok(CampusEvent {
        url: text("url"),
        title,
        host: Some(host),
        location: if place.is_empty() {
            "TBA".to_owned()
        } else {
            place.chars().take(MAX_EVENT_LOCATION_LENGTH).collect()
        },
        description: text("description"),
        dates,
        price: item
            .get("price")
            .and_then(Value::as_f64)
            .filter(|price| *price >= 0.0),
        registration: item.get("registration").and_then(Value::as_bool) == Some(true),
    })
}

fn local_time(text: &str, timezone: &Tz) -> Option<DateTime<Utc>> {
    let text = text.trim();
    let time = ["%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M:%S"]
        .iter()
        .find_map(|format| NaiveDateTime::parse_from_str(text, format).ok())?;
    Some(
        timezone
            .from_local_datetime(&time)
            .earliest()?
            .with_timezone(&Utc),
    )
}

// ── Listing an event ────────────────────────────────────────────────────────

/// An event on wat2do that starts when a campus event does.
#[derive(Debug, sqlx::FromRow)]
struct Neighbour {
    /// The campus event's start.
    starts: DateTime<Utc>,
    title: String,
    club_id: Option<i32>,
    /// Whether it came from a campus calendar too.
    campus: bool,
}

/// Whether two titles that start together name one event: they share at least
/// half the words of the shorter one, and neither is the other team's game.
fn same_title(one: &str, other: &str) -> bool {
    let words = |title: &str| -> HashSet<String> {
        title
            .to_lowercase()
            .replace(['\'', '\u{2019}'], "")
            .split(|letter: char| !letter.is_alphanumeric())
            .filter(|word| word.chars().count() > 3 || matches!(*word, "men" | "mens"))
            .map(|word| match word {
                "mens" => "men".to_owned(),
                "womens" => "women".to_owned(),
                word => word.to_owned(),
            })
            .collect()
    };
    let (one, other) = (words(one), words(other));
    let plays = |title: &HashSet<String>, team: &str| title.contains(team);
    if (plays(&one, "men") && plays(&other, "women"))
        || (plays(&one, "women") && plays(&other, "men"))
    {
        return false;
    }
    let shared = one.intersection(&other).count();
    shared > 0 && 2 * shared >= one.len().min(other.len())
}

/// The dates of `event` wat2do does not list from somewhere else yet: at the
/// others, an event of the school starts with its title, or one its team posted.
async fn new_dates(
    pool: &PgPool,
    school_id: i32,
    source: &Source,
    event: &CampusEvent,
) -> Result<Vec<Occurrence>> {
    let starts: Vec<DateTime<Utc>> = event.dates.iter().map(|(start, _)| *start).collect();
    let neighbours: Vec<Neighbour> = sqlx::query_as(
        "SELECT DISTINCT own.starts, e.title::text AS title, e.club_id, \
             coalesce(e.ingestion_source = $4, false) AS campus FROM public.all_events e \
         JOIN public.event_dates d ON d.event_id = e.id \
         JOIN unnest($2::timestamptz[]) AS own(starts) \
             ON d.dtstart_utc BETWEEN own.starts - $3 AND own.starts + $3 \
         WHERE e.school_id = $1 AND NOT e.cancelled",
    )
    .bind(school_id)
    .bind(&starts)
    .bind(SAME_START)
    .bind(INGESTION_SOURCE)
    .fetch_all(pool)
    .await?;
    let team = event
        .host
        .as_ref()
        .and_then(|host| host.organization_id)
        .filter(|id| Some(*id) != source.default_club_id);
    let listed: HashSet<DateTime<Utc>> = neighbours
        .into_iter()
        .filter(|neighbour| {
            same_title(&event.title, &neighbour.title)
                || (team.is_some() && neighbour.club_id == team && !neighbour.campus)
        })
        .map(|neighbour| neighbour.starts)
        .collect();
    let mut dates = event.dates.clone();
    dates.retain(|(start, _)| !listed.contains(start));
    Ok(dates)
}

/// The event listed here from a page, with the dates to come the page gives it.
#[derive(Debug, sqlx::FromRow)]
struct Known {
    id: i32,
    title: String,
    location: String,
    /// Whether other pages give it dates to come too.
    shared: bool,
    starts: Vec<DateTime<Utc>>,
    ends: Vec<Option<DateTime<Utc>>>,
}

impl Known {
    fn names(&self, event: &CampusEvent) -> bool {
        self.title == event.title && self.location == event.location
    }

    fn shows(&self, event: &CampusEvent) -> bool {
        let dates: Vec<_> = self
            .starts
            .iter()
            .copied()
            .zip(self.ends.iter().copied())
            .collect();
        self.names(event) && dates == event.dates
    }
}

async fn known(pool: &PgPool, school_id: i32, url: &str) -> Result<Option<Known>> {
    Ok(sqlx::query_as(
        "SELECT e.id, e.title::text AS title, e.location::text AS location, \
             EXISTS (SELECT 1 FROM public.event_dates other WHERE other.event_id = e.id \
                 AND other.source_url <> $2 AND other.dtstart_utc >= now()) AS shared, \
             coalesce(array_agg(d.dtstart_utc ORDER BY d.dtstart_utc) \
                 FILTER (WHERE d.dtstart_utc >= now()), '{}') AS starts, \
             coalesce(array_agg(d.dtend_utc ORDER BY d.dtstart_utc) \
                 FILTER (WHERE d.dtstart_utc >= now()), '{}') AS ends \
         FROM public.all_events e JOIN public.event_dates d ON d.event_id = e.id \
         WHERE e.school_id = $1 AND d.source_url = $2 AND e.ingestion_source = $3 \
         GROUP BY e.id ORDER BY e.id DESC LIMIT 1",
    )
    .bind(school_id)
    .bind(url)
    .bind(INGESTION_SOURCE)
    .fetch_optional(pool)
    .await?)
}

/// The event to come listed here from another page with `event`'s title, place
/// and host: a calendar that gives each night of a show a page of its own.
async fn same_show(pool: &PgPool, school_id: i32, event: &CampusEvent) -> Result<Option<i32>> {
    Ok(sqlx::query_scalar(
        "SELECT e.id FROM public.all_events e \
         WHERE e.school_id = $1 AND e.ingestion_source = $2 AND NOT e.cancelled \
             AND lower(e.title) = lower($3) AND lower(e.location) = lower($4) AND e.club_id = $5 \
             AND EXISTS (SELECT 1 FROM public.event_dates d \
                 WHERE d.event_id = e.id AND d.dtstart_utc >= now()) \
         ORDER BY e.id LIMIT 1",
    )
    .bind(school_id)
    .bind(INGESTION_SOURCE)
    .bind(&event.title)
    .bind(&event.location)
    .bind(event.host.as_ref().and_then(|host| host.organization_id))
    .fetch_optional(pool)
    .await?)
}

/// What a run does with a campus event: to the event `id` here, or to a new one.
struct Plan {
    outcome: Outcome,
    id: Option<i32>,
    /// The event whose dates from this page the new one takes along.
    leaves: Option<i32>,
    dates: Vec<Occurrence>,
}

async fn plan(pool: &PgPool, school_id: i32, source: &Source, event: &CampusEvent) -> Result<Plan> {
    let mut plan = Plan {
        outcome: Outcome::Updated,
        id: None,
        leaves: None,
        dates: event.dates.clone(),
    };
    if let Some(known) = known(pool, school_id, &event.url).await? {
        if known.shows(event) {
            plan.outcome = Outcome::Unchanged;
        }
        // A page that no longer says what the event's other pages do is an event of its own.
        if known.shared && !known.names(event) {
            plan.leaves = Some(known.id);
        } else {
            plan.id = Some(known.id);
        }
        return Ok(plan);
    }
    plan.dates = new_dates(pool, school_id, source, event).await?;
    if plan.dates.is_empty() {
        plan.outcome = Outcome::AlreadyListed;
        return Ok(plan);
    }
    plan.id = same_show(pool, school_id, event).await?;
    plan.outcome = match plan.id {
        Some(_) => Outcome::DatesAdded,
        None => Outcome::Listed,
    };
    Ok(plan)
}

/// What a run would do with `event`, reading only.
pub async fn outcome(
    pool: &PgPool,
    school_id: i32,
    source: &Source,
    event: &CampusEvent,
) -> Result<Outcome> {
    Ok(plan(pool, school_id, source, event).await?.outcome)
}

/// Whether the event on `url` is one of the campus events listed here.
pub async fn lists(pool: &PgPool, school_id: i32, url: &str) -> Result<bool> {
    Ok(known(pool, school_id, url).await?.is_some())
}

/// List `event`, or bring the listing it already has up to date. `pictures` are
/// only read for a new event.
pub async fn list(
    pool: &PgPool,
    school: &School,
    source: &Source,
    event: &CampusEvent,
    pictures: &[(String, Duration)],
) -> Result<Outcome> {
    let Some((host, organization_id)) = event
        .host
        .as_ref()
        .and_then(|host| Some((&host.name, host.organization_id?)))
    else {
        bail!("a campus event needs an organization to host it");
    };
    let plan = plan(pool, school.id, source, event).await?;
    if matches!(plan.outcome, Outcome::Unchanged | Outcome::AlreadyListed) {
        return Ok(plan.outcome);
    }
    let image = match plan.id {
        None => poster_image(pictures).await,
        Some(_) => None,
    };
    let mut transaction = pool.begin().await?;
    let id = match plan.id {
        Some(id) => {
            if plan.outcome == Outcome::Updated {
                sqlx::query("UPDATE public.all_events SET title = $2, location = $3 WHERE id = $1")
                    .bind(id)
                    .bind(&event.title)
                    .bind(&event.location)
                    .execute(&mut *transaction)
                    .await?;
            }
            id
        }
        None => {
            sqlx::query_scalar(
                "INSERT INTO public.all_events (title, description, location, club, club_id, \
                     school_id, price, registration, source_url, source_image_url, \
                     ingestion_source, preview) \
                 SELECT $2, $3, $4, $5, host.id, s.id, $7, $8, $9, $10, $11, \
                     host.organizer_kind = 'campus' AND NOT s.campus_events_open \
                 FROM public.schools s JOIN public.clubs host ON host.id = $6 \
                 WHERE s.id = $1 RETURNING id",
            )
            .bind(school.id)
            .bind(&event.title)
            .bind(&event.description)
            .bind(&event.location)
            .bind(host)
            .bind(organization_id)
            .bind(event.price)
            .bind(event.registration)
            .bind(&event.url)
            .bind(image)
            .bind(INGESTION_SOURCE)
            .fetch_one(&mut *transaction)
            .await?
        }
    };
    if let Some(former) = plan.leaves {
        move_dates(&mut transaction, former, id, &event.url).await?;
    }
    write_dates(
        &mut transaction,
        id,
        &event.url,
        &plan.dates,
        &school.timezone,
    )
    .await?;
    transaction.commit().await?;
    Ok(plan.outcome)
}

/// Take the dates `page` gives from one event to another, with who goes to them.
async fn move_dates(
    transaction: &mut sqlx::PgConnection,
    from: i32,
    to: i32,
    page: &str,
) -> Result<()> {
    // One statement: a date and the people going to it name the same event at its end.
    sqlx::query(
        "WITH going AS (UPDATE public.user_going_events g SET event_id = $2 \
             FROM public.event_dates d \
             WHERE d.id = g.event_date_id AND d.event_id = $1 AND d.source_url = $3) \
         UPDATE public.event_dates SET event_id = $2 WHERE event_id = $1 AND source_url = $3",
    )
    .bind(from)
    .bind(to)
    .bind(page)
    .execute(&mut *transaction)
    .await?;
    // The event left behind opens a page that still gives it a date.
    sqlx::query(
        "UPDATE public.all_events e SET source_url = d.source_url FROM public.event_dates d \
         WHERE e.id = $1 AND e.source_url = $2 AND d.id = (SELECT id FROM public.event_dates \
             WHERE event_id = $1 ORDER BY dtstart_utc DESC LIMIT 1)",
    )
    .bind(from)
    .bind(page)
    .execute(&mut *transaction)
    .await?;
    Ok(())
}

/// Make `dates` the event's dates to come from `page`. A date it already has
/// keeps its row and a moved one takes it along, so that people going to it
/// stay; dates past or from other pages are left alone.
async fn write_dates(
    transaction: &mut sqlx::PgConnection,
    event_id: i32,
    page: &str,
    dates: &[Occurrence],
    timezone: &str,
) -> Result<()> {
    let rows: Vec<(uuid::Uuid, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, dtstart_utc FROM public.event_dates \
         WHERE event_id = $1 AND source_url = $2 AND dtstart_utc >= now() ORDER BY dtstart_utc",
    )
    .bind(event_id)
    .bind(page)
    .fetch_all(&mut *transaction)
    .await?;
    let (staying, mut left): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .partition(|(_, had)| dates.iter().any(|(start, _)| start == had));
    left.reverse();
    for (start, end) in dates {
        let row = staying
            .iter()
            .find(|(_, had)| had == start)
            .copied()
            .or_else(|| left.pop());
        match row {
            Some((row, _)) => {
                sqlx::query(
                    "UPDATE public.event_dates SET dtstart_utc = $2, dtend_utc = $3 WHERE id = $1",
                )
                .bind(row)
                .bind(start)
                .bind(end)
                .execute(&mut *transaction)
                .await?;
            }
            None => {
                sqlx::query(
                    "INSERT INTO public.event_dates \
                         (event_id, dtstart_utc, dtend_utc, tz, source_url) \
                     VALUES ($1, $2, $3, $4, $5)",
                )
                .bind(event_id)
                .bind(start)
                .bind(end)
                .bind(timezone)
                .bind(page)
                .execute(&mut *transaction)
                .await?;
            }
        }
    }
    let gone: Vec<uuid::Uuid> = left.into_iter().map(|(row, _)| row).collect();
    sqlx::query("DELETE FROM public.event_dates WHERE id = ANY($1)")
        .bind(gone)
        .execute(&mut *transaction)
        .await?;
    Ok(())
}

/// Whether everyone sees any of the events these pages give dates of.
pub async fn seen(pool: &PgPool, school_id: i32, pages: &[String]) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM public.events e JOIN public.event_dates d ON d.event_id = e.id \
         WHERE e.school_id = $1 AND d.source_url = ANY($2))",
    )
    .bind(school_id)
    .bind(pages)
    .fetch_one(pool)
    .await?)
}

/// Take back the dates of the school's previews that a club, a union or a team
/// has listed since, and the previews left without one; how many dates.
pub async fn drop_doubles(pool: &PgPool, school_id: i32) -> Result<u64> {
    #[derive(sqlx::FromRow)]
    struct Pair {
        date: uuid::Uuid,
        title: String,
        public_title: String,
    }
    let pairs: Vec<Pair> = sqlx::query_as(
        "SELECT pd.id AS date, p.title::text AS title, e.title::text AS public_title \
         FROM public.all_events p JOIN public.event_dates pd ON pd.event_id = p.id \
         JOIN public.events e ON e.school_id = p.school_id AND NOT e.cancelled \
         JOIN public.event_dates d ON d.event_id = e.id \
             AND d.dtstart_utc BETWEEN pd.dtstart_utc - $3 AND pd.dtstart_utc + $3 \
         WHERE p.school_id = $1 AND p.preview AND p.ingestion_source = $2 \
             AND pd.dtstart_utc >= now()",
    )
    .bind(school_id)
    .bind(INGESTION_SOURCE)
    .bind(SAME_START)
    .fetch_all(pool)
    .await?;
    let doubles: Vec<uuid::Uuid> = pairs
        .into_iter()
        .filter(|pair| same_title(&pair.title, &pair.public_title))
        .map(|pair| pair.date)
        .collect();
    let mut transaction = pool.begin().await?;
    let events: Vec<i32> =
        sqlx::query_scalar("DELETE FROM public.event_dates WHERE id = ANY($1) RETURNING event_id")
            .bind(doubles)
            .fetch_all(&mut *transaction)
            .await?;
    sqlx::query(
        "DELETE FROM public.all_events e WHERE e.id = ANY($1) AND e.preview \
             AND NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id)",
    )
    .bind(&events)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(events.len() as u64)
}

// ── Posters ─────────────────────────────────────────────────────────────────

/// The pictures that may show each event, by the address of its page: the
/// likeliest first, each with the wait its site asks for before it is read.
pub type Pictures = HashMap<String, Vec<(String, Duration)>>;

/// The page at `url`, empty when its robots.txt leaves it out or it cannot be read.
async fn page_at(url: &str, robots: &mut Robots) -> String {
    let rules = robots.rules(url).await;
    if !rules.allows(url) {
        return String::new();
    }
    sleep(pause().max(rules.crawl_delay)).await;
    event_page(url).await.unwrap_or_default()
}

/// Read each event's own page: the events left once those it dates in another
/// year are out, and the pictures of each from its page and `listing`.
pub async fn read_pages(
    events: Vec<CampusEvent>,
    timezone: &Tz,
    listing: &[ListingEntry],
    robots: &mut Robots,
) -> (Vec<CampusEvent>, Pictures) {
    let mut kept = Vec::new();
    let mut offered = Vec::new();
    for event in events {
        let page = page_at(&event.url, robots).await;
        let another_year = event.dates.iter().any(|(start, _)| {
            let day = start.with_timezone(timezone).date_naive();
            is_another_year(&event.url, &page, day)
        });
        if another_year {
            continue;
        }
        offered.push((
            event.title.clone(),
            event.url.clone(),
            event_pictures(&page, &event.url, listing),
        ));
        kept.push(event);
    }
    (kept, own_pictures(offered, listing, robots).await)
}

/// Of the pictures offered for events, each with its title and page, those that
/// are the event's own and that robots.txt lets us read. A site's own picture is
/// what its home page states, or one that differently titled events or listing
/// entries share.
async fn own_pictures(
    offered: Vec<(String, String, Vec<String>)>,
    listing: &[ListingEntry],
    robots: &mut Robots,
) -> Pictures {
    let mut shared = shared_by_titles(
        offered
            .iter()
            .map(|(title, _, pictures)| (title.as_str(), pictures.as_slice())),
    );
    shared.extend(shared_by_titles(listing.iter().filter_map(|entry| {
        Some((entry.title.as_deref()?, entry.pictures.as_slice()))
    })));
    // What each site's home page states, read once.
    let mut home_pages: HashMap<String, Vec<String>> = HashMap::new();
    let mut own = Pictures::new();
    for (_, url, mut pictures) in offered {
        pictures.retain(|picture| !shared.contains(picture));
        if pictures.is_empty() {
            continue;
        }
        let Some(home) = Url::parse(&url).ok().and_then(|url| url.join("/").ok()) else {
            continue;
        };
        let stated = match home_pages.entry(home.to_string()) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(unknown) => {
                let page = page_at(home.as_str(), robots).await;
                unknown.insert(declared_pictures(&page, home.as_str()))
            }
        };
        let mut found = Vec::new();
        for picture in pictures {
            if found.len() == MAX_PICTURES || stated.contains(&picture) {
                continue;
            }
            let rules = robots.rules(&picture).await;
            if rules.allows(&picture) {
                found.push((picture, pause().max(rules.crawl_delay)));
            }
        }
        if !found.is_empty() {
            own.insert(url, found);
        }
    }
    own
}

/// An institutional event with no picture, and the page its source gave it.
#[derive(Debug, sqlx::FromRow)]
pub struct Unpictured {
    pub id: i32,
    pub title: String,
    pub url: String,
}

/// The events to come that `source_id` listed before `since` and that are hosted
/// by the campus or a student union, with no club beside it and no picture.
/// Games are left out: theirs are their teams'.
pub async fn unpictured(
    pool: &PgPool,
    school_id: i32,
    source_id: i64,
    since: DateTime<Utc>,
) -> Result<Vec<Unpictured>> {
    // A date the queue listed carries no page of its own: the event's is it.
    Ok(sqlx::query_as(
        "SELECT DISTINCT ON (e.id) e.id, e.title::text AS title, i.source_url::text AS url \
         FROM public.all_events e \
         JOIN public.clubs host ON host.id = e.club_id \
             AND host.organizer_kind IN ('campus', 'student_gov') \
         JOIN public.event_dates d ON d.event_id = e.id AND d.dtstart_utc >= now() \
         JOIN public.ingestion_items i ON i.source_url = coalesce(d.source_url, e.source_url) \
             AND i.directory_source_id = $2 \
         WHERE e.school_id = $1 AND e.source_image_url IS NULL AND e.added_at < $3 \
             AND e.sports_game IS NOT TRUE AND NOT e.cancelled \
             AND NOT EXISTS (SELECT 1 FROM public.clubs cohost \
                 WHERE cohost.id = ANY(e.cohost_club_ids) \
                     AND cohost.organizer_kind = 'student_club') \
         ORDER BY e.id, d.dtstart_utc",
    )
    .bind(school_id)
    .bind(source_id)
    .bind(since)
    .fetch_all(pool)
    .await?)
}

/// Give an event the picture at `picture` when it has none: a picture is never
/// replaced. Whether it was written.
pub async fn give_picture(pool: &PgPool, event_id: i32, picture: &str) -> Result<bool> {
    let written = sqlx::query(
        "UPDATE public.all_events SET source_image_url = $2 \
         WHERE id = $1 AND source_image_url IS NULL",
    )
    .bind(event_id)
    .bind(picture)
    .execute(pool)
    .await?;
    Ok(written.rows_affected() > 0)
}

/// Read the pages of [`unpictured`] events again and give each the picture its
/// page or `listing` now offers. The pages of the events that got one.
pub async fn fill_pictures(
    pool: &PgPool,
    school_id: i32,
    source_id: i64,
    since: DateTime<Utc>,
    listing: &[ListingEntry],
    robots: &mut Robots,
) -> Result<Vec<String>> {
    let events = unpictured(pool, school_id, source_id, since).await?;
    let mut offered = Vec::new();
    for event in &events {
        let page = page_at(&event.url, robots).await;
        offered.push((
            event.title.clone(),
            event.url.clone(),
            event_pictures(&page, &event.url, listing),
        ));
    }
    let pictures = own_pictures(offered, listing, robots).await;
    let mut filled = Vec::new();
    for event in events {
        let Some(found) = pictures.get(&event.url) else {
            continue;
        };
        if let Some(image) = poster_image(found).await
            && give_picture(pool, event.id, &image).await?
        {
            filled.push(event.url);
        }
    }
    Ok(filled)
}

/// Our own copy of the first of `pictures` wide enough to show an event,
/// standing: event cards are 3:4.
async fn poster_image(pictures: &[(String, Duration)]) -> Option<String> {
    for (url, wait) in pictures {
        sleep(*wait).await;
        let Some((data, content_type)) = fetch_image(url, true).await else {
            continue;
        };
        let Ok(picture) = image::load_from_memory(&data) else {
            continue;
        };
        if picture.width() < MIN_POSTER_WIDTH {
            continue;
        }
        if picture.width() * 5 <= picture.height() * 6 {
            return store_image(data, &content_type, BUCKET_EVENT_IMAGES).await;
        }
        let mut standing = Cursor::new(Vec::new());
        stand(&picture)
            .write_to(&mut standing, image::ImageFormat::Jpeg)
            .ok()?;
        return store_image(standing.into_inner(), "image/jpeg", BUCKET_EVENT_IMAGES).await;
    }
    None
}

/// A wide picture whole across a 3:4 canvas, over its own colours, blurred.
fn stand(picture: &image::DynamicImage) -> image::RgbImage {
    let (width, height) = CANVAS;
    // Shrunk to a few pixels and drawn large again, a picture is its own blur.
    let mut canvas = picture
        .resize_to_fill(6, 8, FilterType::Triangle)
        .resize_exact(width, height, FilterType::CatmullRom)
        .to_rgb8();
    let whole = picture
        .resize(width, height, FilterType::Lanczos3)
        .to_rgb8();
    let top = i64::from(height - whole.height()) / 2;
    overlay(&mut canvas, &whole, 0, top);
    canvas
}

// ── Varsity schedules ───────────────────────────────────────────────────────

/// The source's home games to come, and the entries left out by reason.
pub async fn home_games(
    pool: &PgPool,
    school: &School,
    source: &Source,
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
) -> Result<(Vec<CampusEvent>, Counts)> {
    let timezone = school.tz();
    let day = |time: DateTime<Utc>| time.with_timezone(&timezone).date_naive();
    let mut robots = Robots::default();
    let files = listing(source, day(now), day(horizon), &timezone, &mut robots).await?;
    let organizations = organizations(pool, school.id).await?;
    let calendar = String::from_utf8_lossy(&files[0].1);
    if !calendar.trim_start().starts_with("BEGIN:VCALENDAR") {
        bail!("the schedule is not a calendar feed");
    }
    Ok(varsity::home_games(
        &calendar,
        source,
        &organizations,
        &timezone,
        now,
        horizon,
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn a_listing_is_every_page_its_window_touches() {
        let addresses = |pages: &[&str]| {
            let source = Source {
                url: "https://campus.example.edu/events".into(),
                pages: pages.iter().map(|page| (*page).to_owned()).collect(),
                ..Source::default()
            };
            addresses(&source, day("2026-12-24"), day("2027-01-23"))
        };
        assert_eq!(addresses(&[]), ["https://campus.example.edu/events"]);
        assert_eq!(
            addresses(&["https://a.edu/?p={page:0-1}", "https://b.edu/{from}/{to}"]),
            [
                "https://a.edu/?p=0",
                "https://a.edu/?p=1",
                "https://b.edu/2026-12-24/2027-01-23"
            ]
        );
        assert_eq!(
            addresses(&["https://a.edu/{year}-{mm}/{month}/{month0}"]),
            ["https://a.edu/2026-12/12/11", "https://a.edu/2027-01/1/0"]
        );
        assert_eq!(addresses(&["https://a.edu/?ts={week}"]).len(), 5);
    }

    #[test]
    fn a_calendar_in_utc_is_read_in_the_schools_time() {
        let listing = r#"{"a":"2027-01-09T00:30:00Z","b":"2027-07-09T00:30:00.000Z","c":"2027-01-09T19:30:00-05:00"}
DTSTART:20270109T003000Z DTSTAMP:20270109T0030 <d>2027-01-09 00:30:00+00:00</d>"#;
        assert_eq!(
            local_times(listing, &Tz::AMERICA_TORONTO),
            r#"{"a":"2027-01-08T19:30:00","b":"2027-07-08T20:30:00","c":"2027-01-09T19:30:00-05:00"}
DTSTART:20270108T193000 DTSTAMP:20270109T0030 <d>2027-01-08T19:30:00</d>"#
        );
    }

    fn report(changes: Value) -> Result<CampusEvent, &'static str> {
        let mut item = json!({
            "url": "https://campus.example.edu/events/fair", "verdict": "campus_event",
            "title": "Winter Fair &amp; Market", "starts": ["2027-01-09T19:30"],
            "ends": ["2027-01-09T21:00"], "location": "Great Hall", "host": "Student Life",
            "description": "Games and food.", "organization_id": 7, "price": 0, "registration": true,
        });
        for (field, value) in changes.as_object().unwrap() {
            item[field] = value.clone();
        }
        let source = Source {
            default_club: "Example University".into(),
            default_club_id: Some(1),
            ..Source::default()
        };
        let organizations = [Organization {
            id: 7,
            name: "Student Life Office".into(),
            kind: "campus".into(),
        }];
        reported(
            item.as_object().unwrap(),
            &source,
            &organizations,
            &Tz::AMERICA_TORONTO,
            at("2026-12-24T05:00:00Z"),
            at("2027-01-23T05:00:00Z"),
        )
    }

    #[test]
    fn a_reported_event_has_its_host_and_its_times_in_utc() {
        let event = report(json!({})).unwrap();
        assert_eq!(event.title, "Winter Fair & Market");
        assert_eq!(
            event.host,
            Some(Host {
                name: "Student Life Office".into(),
                organization_id: Some(7)
            })
        );
        assert_eq!(
            event.dates,
            [(at("2027-01-10T00:30:00Z"), Some(at("2027-01-10T02:00:00Z")))]
        );
        assert_eq!((event.price, event.registration), (Some(0.0), true));
        // An organization the school does not have is no host: the calendar's is, under the name published.
        let event =
            report(json!({"organization_id": 99, "host": "Physics", "ends": ["2027-01-09T19:30"]}));
        let event = event.unwrap();
        assert_eq!(
            event.host,
            Some(Host {
                name: "Physics".into(),
                organization_id: Some(1)
            })
        );
        assert_eq!(event.dates[0].1, None);
        assert_eq!(report(json!({"location": ""})).unwrap().location, "TBA");
    }

    #[test]
    fn an_event_without_a_time_in_the_window_is_not_listed() {
        let refused = |changes| report(changes).unwrap_err();
        assert_eq!(refused(json!({"starts": []})), "campus_without_time");
        assert_eq!(
            refused(json!({"starts": ["2027-01-09"]})),
            "campus_without_time"
        );
        assert_eq!(
            refused(json!({"starts": ["2027-03-09T19:30"]})),
            "campus_outside_window"
        );
        assert_eq!(refused(json!({"title": " "})), "campus_without_title");
    }

    #[test]
    fn two_listings_of_one_event_share_its_words() {
        for (one, other, same) in [
            (
                "Women's Hockey vs York Lions",
                "Hockey: York @ Guelph",
                true,
            ),
            (
                "Women's Basketball vs York",
                "Men's Basketball vs York",
                false,
            ),
            ("Winter Carnival", "Winter Carnival on the Green", true),
            ("Winter Carnival", "Career Fair", false),
            (
                "UMS: Danish String Quartet",
                "Danish String Quartet in concert",
                true,
            ),
        ] {
            assert_eq!(same_title(one, other), same, "{one} / {other}");
            assert_eq!(same_title(other, one), same, "{other} / {one}");
        }
    }

    #[test]
    fn a_wide_picture_stands_whole_on_a_canvas() {
        let red = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            1600,
            800,
            image::Rgb([200, 20, 20]),
        ));
        let standing = stand(&red);
        assert_eq!(standing.dimensions(), CANVAS);
        for y in [0, 720, 1439] {
            let pixel = standing.get_pixel(540, y);
            assert!(pixel[0] > 180 && pixel[1] < 40, "{pixel:?} at {y}");
        }
    }
}
