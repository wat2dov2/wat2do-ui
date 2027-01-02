//! What the AI can look up: one school's events, clubs and open roles, as the
//! public site lists them, answered as lines of text. The school is the page's
//! own, never one the AI names. What the site counts, marks or puts in a row is
//! read where the site reads it, so the two never differ. The prompt was tested
//! with this order, these limits and these lines.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::LazyLock;

use anyhow::{Result, anyhow};
use chrono::{DateTime, Duration, NaiveDate, Timelike, Utc};
use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Row};
use utoipa::ToSchema;

use super::answer::in_any_case;
use super::cards::NextEvent;
use super::{address, matching};
use crate::api::AppState;
use crate::api::errors::ApiError;
use crate::api::events::store::{
    self, campus_event_kept_out, claimed_club, featured_events, listed_sql, source_gone,
};
use crate::api::routes::clubs::{
    CLUB_JOINS, ClubResponse, Computed, club_columns, open_position_count,
};
use crate::api::routes::positions::{
    OpenWindow, POSITION_COLUMNS, POSITION_JOINS, PositionResponse, click_counts,
};
use crate::api::tickets::model::EventTicketingResponse;
use crate::api::tickets::ticketing;
use crate::constants::MAX_LIST_LIMIT;
use crate::controlbox::EVENT_DISCOVERY;
use crate::event_days::{listed_until, starts_without_hour};
use crate::pyjson;
use crate::schools::School;
use crate::time_zones::Tz;

/// How far below the best match a listing may score and still be shown.
const CLOSE_TO_BEST: f64 = 0.45;
const CLUB_CLOSE_TO_BEST: f64 = 0.5;
/// How many lines a search shows.
const EVENTS_BY_WORDS: usize = 25;
const EVENTS_BY_DATE: usize = 70;
const EVENTS_BY_CLICKS: usize = 10;
const CLUBS: usize = 20;
const ROLES: usize = 20;
/// Up to this many events are all shown with their own text; past it, the best few are.
const EVENTS_IN_FULL: usize = 8;
const BEST_EVENTS_IN_FULL: usize = 4;
const ROLES_IN_FULL: usize = 6;

static CAREER_TITLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("(?i)career|network|recruit|resume|employer|info session|office tour")
        .expect("a valid regex")
});

// One search, as the AI asks for it. An empty string or `any` narrows nothing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
#[schema(as = SiteMessageSearch)]
pub struct Search {
    #[serde(rename = "in", deserialize_with = "in_any_case")]
    listing: Listing,
    words: String,
    from: String,
    to: String,
    past: bool,
    free_food: bool,
    free_only: bool,
    #[serde(deserialize_with = "in_any_case")]
    kind: EventKind,
    #[serde(deserialize_with = "in_any_case")]
    role_type: RoleType,
    #[serde(deserialize_with = "in_any_case")]
    show: Show,
    #[serde(deserialize_with = "in_any_case")]
    hosts: Hosts,
}

impl Search {
    /// The search that narrows nothing.
    pub fn everything(listing: Listing) -> Self {
        Self {
            listing,
            words: String::new(),
            from: String::new(),
            to: String::new(),
            past: false,
            free_food: false,
            free_only: false,
            kind: EventKind::Any,
            role_type: RoleType::Any,
            show: Show::All,
            hosts: Hosts::Any,
        }
    }

    /// Whether a page of the site lists what it looks for: none lists events
    /// that were over before `today`, roles by their deadline, or claimed clubs
    /// alone.
    pub fn has_page(&self, today: NaiveDate) -> bool {
        let (from, to) = self.days();
        let is_unlisted = match self.listing {
            Listing::Events => self.past || to.is_some_and(|to| to < today),
            Listing::Clubs => false,
            Listing::Roles => from.is_some() || to.is_some(),
        };
        !is_unlisted && self.show != Show::Claimed
    }

    /// Whether what the campus runs (`by_university`), or what a club does, is asked for.
    fn is_hosted(&self, by_university: bool) -> bool {
        match self.hosts {
            Hosts::Any => true,
            Hosts::Clubs => !by_university,
            Hosts::University => by_university,
        }
    }

    pub fn listing(&self) -> Listing {
        self.listing
    }

    pub fn words(&self) -> &str {
        &self.words
    }

    /// The first and last day it asks for, where it names one.
    pub fn days(&self) -> (Option<NaiveDate>, Option<NaiveDate>) {
        let named = |text| day(text).ok().flatten();
        (named(&self.from), named(&self.to))
    }
}

// What a search looks through.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
#[schema(as = SiteMessageListing)]
pub enum Listing {
    Events,
    Clubs,
    Roles,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
#[schema(as = SiteMessageEventKind)]
enum EventKind {
    Any,
    Sports,
    Competition,
    Career,
}

// The role types of `positions.position_type`, or any.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
#[schema(as = SiteMessageRoleType)]
enum RoleType {
    Any,
    Executive,
    Committee,
    Volunteer,
    Staff,
    Internship,
    General,
}

// Which of them, in which order: a row of the events page, what is new, by
// clicks (clubs by their events), or what claimed clubs run.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
#[schema(as = SiteMessageShow)]
enum Show {
    All,
    Featured,
    New,
    Popular,
    Claimed,
}

// Who runs them, as the pages' host choice has it: a student union is a club.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
#[schema(as = SiteMessageHosts)]
enum Hosts {
    Any,
    Clubs,
    University,
}

/// `{"words": "chess", "past": true} in events`: only what narrows the search.
impl fmt::Display for Search {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut asked = Map::new();
        asked.insert("words".into(), json!(self.words));
        for (name, value, widest) in [
            ("from", json!(self.from), json!("")),
            ("to", json!(self.to), json!("")),
            ("past", json!(self.past), json!(false)),
            ("free_food", json!(self.free_food), json!(false)),
            ("free_only", json!(self.free_only), json!(false)),
            ("kind", json!(self.kind), json!("any")),
            ("role_type", json!(self.role_type), json!("any")),
            ("show", json!(self.show), json!("all")),
            ("hosts", json!(self.hosts), json!("any")),
        ] {
            if value != widest {
                asked.insert(name.into(), value);
            }
        }
        let listing = match self.listing {
            Listing::Events => "events",
            Listing::Clubs => "clubs",
            Listing::Roles => "roles",
        };
        let asked = pyjson::dumps_unicode(&Value::Object(asked), None);
        write!(f, "{asked} in {listing}")
    }
}

/// What a search found: the lines the AI reads and the listings they number.
#[derive(Debug, Default)]
pub struct Found {
    /// How many listings of the kind it looked for match, also past the lines.
    pub count: usize,
    pub lines: String,
    pub events: Vec<i64>,
    pub positions: Vec<i64>,
    pub clubs: Vec<FoundClub>,
    /// The titles and clubs in the lines, which can look like a link ("WAT.ai").
    pub names: Vec<String>,
}

/// A club in the lines, with what is next there.
#[derive(Debug)]
pub struct FoundClub {
    pub id: i64,
    pub next_event: Option<NextEvent>,
}

impl Found {
    pub fn club(&self, id: i64) -> Option<&FoundClub> {
        self.clubs.iter().find(|club| club.id == id)
    }

    /// Whether the lines number the `listing` `id`.
    pub fn holds(&self, listing: Listing, id: i64) -> bool {
        match listing {
            Listing::Events => self.events.contains(&id),
            Listing::Clubs => self.club(id).is_some(),
            Listing::Roles => self.positions.contains(&id),
        }
    }

    fn nothing(why: impl Into<String>) -> Self {
        Self::listings(0, why)
    }

    /// `count` listings, before their lines.
    fn listings(count: usize, headline: impl Into<String>) -> Self {
        Self {
            count,
            lines: headline.into(),
            ..Self::default()
        }
    }
}

/// What the page a message comes from shows, as it says itself. A visitor can
/// make up any id, so one counts only as a listing of the page's own school.
#[derive(Debug, Default, PartialEq)]
pub struct Page {
    /// The event or club whose own page it is.
    of: Option<(Listing, i64)>,
    /// The Featured and New rows of the events page, in their order, as
    /// `buildEventHighlights` cuts them there; `None` from a page that does not say.
    featured: Option<Vec<i64>>,
    new: Option<Vec<i64>>,
}

impl Page {
    pub fn new(path: &str, featured: Option<Vec<i64>>, new: Option<Vec<i64>>) -> Self {
        let named = |start: &str| path.strip_prefix(start)?.trim_end_matches('/').parse().ok();
        let of = named("/events/")
            .map(|id| (Listing::Events, id))
            .or_else(|| Some((Listing::Clubs, named("/clubs/")?)));
        Self { of, featured, new }
    }

    fn row_of(&self, event: i64) -> Option<Show> {
        let holds = |row: &Option<Vec<i64>>| row.as_ref().is_some_and(|row| row.contains(&event));
        if holds(&self.featured) {
            Some(Show::Featured)
        } else {
            holds(&self.new).then_some(Show::New)
        }
    }
}

/// Where the AI looks: what the pages of one school list at `now`.
pub struct Site<'a> {
    pub state: &'a AppState,
    pub school: &'a School,
    pub page: &'a Page,
    pub now: DateTime<Utc>,
}

impl Site<'_> {
    pub async fn search(&self, search: &Search) -> Result<Found> {
        match search.listing {
            Listing::Events => events(self, search).await,
            Listing::Clubs => clubs(self, search).await,
            Listing::Roles => roles(self, search).await,
        }
    }

    /// The event or club whose own page the visitor is on, as a search finds it.
    pub async fn here(&self) -> Result<Option<Found>> {
        let found = match self.page.of {
            Some((Listing::Events, id)) => event_here(self, id).await?,
            Some((_, id)) => club_here(self, id).await?,
            None => return Ok(None),
        };
        Ok(Some(found).filter(|found| found.count > 0))
    }

    /// The time at the school.
    pub fn local_now(&self) -> DateTime<Tz> {
        self.now.with_timezone(&self.school.tz())
    }

    fn db(&self) -> &PgPool {
        &self.state.db
    }

    /// Whether `at` is in the window that the site calls new.
    fn is_new(&self, at: Option<DateTime<Utc>>) -> bool {
        let window = Duration::hours(EVENT_DISCOVERY.new_event_window_hours);
        at.is_some_and(|at| at <= self.now && self.now - at <= window)
    }
}

/// Why something the site reads too could not be read.
fn unread(error: ApiError) -> anyhow::Error {
    anyhow!("the site's own numbers could not be read: {error:?}")
}

// ── Events ──────────────────────────────────────────────────────────────

/// What a search reads of an event, with its dates in order.
#[derive(sqlx::FromRow)]
struct ListedEvent {
    id: i64,
    title: String,
    club: String,
    host_ids: Vec<i32>,
    cancelled: bool,
    location: String,
    price: Option<f64>,
    food: Option<Value>,
    companies: Vec<String>,
    registration: bool,
    sports_game: bool,
    competition: bool,
    employers_on_campus: bool,
    free_food_on_campus: bool,
    campus_season_ids: Vec<String>,
    by_university: bool,
    by_claimed_club: bool,
    category: Option<String>,
    description: Option<String>,
    from_a_page: bool,
    starts: Vec<DateTime<Utc>>,
    ends: Vec<Option<DateTime<Utc>>>,
}

/// One date of an event, in its school's time.
#[derive(Clone, Copy, PartialEq)]
struct Date {
    start: DateTime<Tz>,
    end: Option<DateTime<Tz>>,
}

impl Date {
    /// Whether the site has stopped listing it.
    fn is_over(&self, now: DateTime<Tz>) -> bool {
        listed_until(self.start, self.end) < now
    }

    fn has_start_time(&self) -> bool {
        !starts_without_hour(self.start)
    }
}

impl ListedEvent {
    fn dates(&self, zone: Tz) -> Vec<Date> {
        self.starts
            .iter()
            .zip(&self.ends)
            .map(|(start, end)| Date {
                start: start.with_timezone(&zone),
                end: end
                    .filter(|end| end != start)
                    .map(|end| end.with_timezone(&zone)),
            })
            .collect()
    }

    /// What its poster says there is to eat.
    fn food(&self) -> Vec<&str> {
        let food = self.food.as_ref().and_then(Value::as_array);
        food.into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect()
    }

    /// The campus seasons it belongs to, as the page's filters name them.
    fn seasons(&self) -> Vec<&str> {
        let seasons = &EVENT_DISCOVERY.campus_seasons.definitions;
        let ids = self.campus_season_ids.iter();
        ids.filter_map(|id| seasons.get(id)?.labels.get("en"))
            .map(String::as_str)
            .collect()
    }

    fn admitted_by(&self, search: &Search) -> bool {
        let is_of_kind = match search.kind {
            EventKind::Any => true,
            EventKind::Sports => self.sports_game,
            EventKind::Competition => self.competition,
            EventKind::Career => self.employers_on_campus || CAREER_TITLE.is_match(&self.title),
        };
        is_of_kind
            && (!search.free_food || self.free_food_on_campus)
            && (!search.free_only || self.price == Some(0.0))
            && (search.show != Show::Claimed || self.by_claimed_club)
            && search.is_hosted(self.by_university)
    }
}

/// The events the site's pages list, or of those `only` one, or the ones `hosts` run.
async fn listed_events(
    site: &Site<'_>,
    only: Option<i64>,
    hosts: Option<&[i32]>,
) -> sqlx::Result<Vec<ListedEvent>> {
    sqlx::query_as(&format!(
        "SELECT e.id::int8 AS id, e.title, e.club, \
             array_remove(e.club_id || e.cohost_club_ids, NULL) AS host_ids, e.cancelled, \
             e.location, e.price, e.food, e.companies, e.registration, \
             e.sports_game IS TRUE AS sports_game, e.competition IS TRUE AS competition, \
             e.employers_on_campus IS TRUE AS employers_on_campus, \
             e.free_food_on_campus IS TRUE AS free_food_on_campus, \
             COALESCE(e.campus_season_ids, '{{}}') AS campus_season_ids, \
             {by_university} AS by_university, \
             COALESCE(e.club_id IN (SELECT c.id FROM public.clubs c \
                 WHERE c.school_id = $1 AND {claimed}), false) AS by_claimed_club, \
             e.category, e.description, \
             e.ingestion_source IN ('directory', 'campus_calendar') AS from_a_page, \
             ARRAY(SELECT d.dtstart_utc FROM public.event_dates d WHERE d.event_id = e.id \
                 ORDER BY d.dtstart_utc, d.id) AS starts, \
             ARRAY(SELECT d.dtend_utc FROM public.event_dates d WHERE d.event_id = e.id \
                 ORDER BY d.dtstart_utc, d.id) AS ends \
         FROM public.events e \
         WHERE e.school_id = $1 \
             AND ($2::int4[] IS NULL OR e.club_id = ANY($2) OR e.cohost_club_ids && $2) \
             AND ($3::int8 IS NULL OR e.id = $3) \
             AND {listed} \
         ORDER BY e.id",
        by_university = campus_event_kept_out!("e"),
        claimed = claimed_club!("c"),
        listed = listed_sql(),
    ))
    .bind(site.school.id)
    .bind(hosts)
    .bind(only)
    .fetch_all(site.db())
    .await
}

/// What an event's own page shows beyond its line here.
#[derive(sqlx::FromRow)]
struct EventFacts {
    id: i64,
    cohosts: Vec<String>,
    /// Featured itself, not only there to fill the row.
    is_featured: bool,
    added_at: DateTime<Utc>,
    source_gone: bool,
    has_tickets: bool,
    /// Its clicks and how many are going, which the site counts until it is over.
    #[sqlx(skip)]
    counts: Option<(i64, i64)>,
    #[sqlx(skip)]
    tickets: Option<EventTicketingResponse>,
}

async fn event_facts(site: &Site<'_>, ids: &[i64], counts: &Counts) -> Result<Vec<EventFacts>> {
    let mut facts: Vec<EventFacts> = sqlx::query_as(concat!(
        "SELECT e.id::int8 AS id, \
             ARRAY(SELECT c.club_name FROM public.clubs c WHERE c.id = ANY(e.cohost_club_ids) \
                 ORDER BY c.id) AS cohosts, \
             e.id IN (",
        featured_events!("$1::int8[]::int4[]"),
        ") AS is_featured, e.added_at, ",
        source_gone!("e"),
        " AS source_gone, \
             EXISTS (SELECT 1 FROM public.event_ticketing t WHERE t.event_id = e.id) AS has_tickets \
         FROM public.events e WHERE e.id = ANY($1)"
    ))
    .bind(ids)
    .fetch_all(site.db())
    .await?;
    for event in &mut facts {
        event.counts = counts.get(&event.id).copied();
        if event.has_tickets {
            event.tickets = ticketing::current(site.state, event.id)
                .await
                .map_err(unread)?;
        }
    }
    Ok(facts)
}

/// Each event's clicks and how many are going, by id.
type Counts = HashMap<i64, (i64, i64)>;

/// The numbers under the events page's cards (`GET /events/stats`).
async fn event_counts(site: &Site<'_>) -> Result<Counts> {
    let today = store::today_start_utc(&site.school.timezone, site.now).map_err(unread)?;
    let stats = store::event_stats(site.db(), today, site.school.id.into(), MAX_LIST_LIMIT)
        .await
        .map_err(unread)?;
    // A failed count reads as zero, which would be no answer.
    let counts = stats.counts.into_iter().filter(|_| stats.complete);
    Ok(counts
        .map(|(id, clicks, going)| (id, (clicks, going)))
        .collect())
}

/// What to say of a day that is none.
const WRONG_DATES: &str = "That search did not work: check the dates.";

/// `YYYY-MM-DD`, or none for an empty string.
fn day(text: &str) -> Result<Option<NaiveDate>, chrono::ParseError> {
    match text.trim() {
        "" => Ok(None),
        text => text.parse().map(Some),
    }
}

/// The dates of an event that a search is about.
fn asked_dates(
    dates: &[Date],
    (from, to): (Option<NaiveDate>, Option<NaiveDate>),
    by_words: bool,
    past: bool,
    now: DateTime<Tz>,
) -> Vec<Date> {
    if from.is_none() && to.is_none() {
        // The next date, or the last one of an event that words name.
        let next = dates.iter().find(|date| !date.is_over(now));
        let last = dates.last().filter(|_| by_words);
        return next.or(last).copied().into_iter().collect();
    }
    let with_past = past || to.is_some_and(|to| to < now.date_naive());
    dates
        .iter()
        .filter(|date| {
            let last_day = date.end.unwrap_or(date.start).date_naive();
            from.is_none_or(|from| last_day >= from)
                && to.is_none_or(|to| date.start.date_naive() <= to)
                && (with_past || !date.is_over(now))
        })
        .copied()
        .collect()
}

/// The events of the page's row that `show` asks for, in their order, or what
/// to say of a row that shows none. `None` when it asks for no row.
fn asked_row(page: &Page, show: Show) -> Option<Result<&[i64], &'static str>> {
    let (row, none) = match show {
        Show::Featured => (
            &page.featured,
            "The Featured row is empty right now: nothing is featured.",
        ),
        Show::New => (
            &page.new,
            "The New row is empty right now: nothing new in the last 24 hours, unless an event \
             in the Featured row was added since then (its line says when).",
        ),
        _ => return None,
    };
    Some(match row.as_deref() {
        None => Err("What is in that row is not known here: it is at the top of the events page."),
        Some([]) => Err(none),
        Some(row) => Ok(row),
    })
}

async fn events(site: &Site<'_>, search: &Search) -> Result<Found> {
    let now = site.local_now();
    let (Ok(from), Ok(to)) = (day(&search.from), day(&search.to)) else {
        return Ok(Found::nothing(WRONG_DATES));
    };
    let row = match asked_row(site.page, search.show).transpose() {
        Ok(row) => row,
        Err(none) => return Ok(Found::nothing(none)),
    };
    // A row and the most popular name each event once, with its next date.
    let once = row.is_some() || search.show == Show::Popular;
    let words = matching::words(&search.words);
    let events = listed_events(site, None, None).await?;
    let mut hits = Vec::new();
    for event in events
        .iter()
        .filter(|event| event.admitted_by(search) && row.is_none_or(|row| row.contains(&event.id)))
    {
        let score = if words.is_empty() {
            1.0
        } else {
            // Who comes names an event as much as its title does.
            matching::score(
                &words,
                &lower(&[&event.title, &event.club, &event.companies.join(" ")]),
                &lower(&[
                    event.description.as_deref().unwrap_or_default(),
                    &event.location,
                    event.category.as_deref().unwrap_or_default(),
                    &event.food().join(" "),
                    &event.seasons().join(" "),
                ]),
            )
        };
        if score > 0.0 {
            let dates = event.dates(now.timezone());
            let asked = asked_dates(&dates, (from, to), !words.is_empty(), search.past, now);
            for date in asked.into_iter().take(if once { 1 } else { usize::MAX }) {
                hits.push((score, date, event));
            }
        }
    }
    if !words.is_empty() {
        let best = hits.iter().map(|hit| hit.0).fold(0.0, f64::max);
        hits.retain(|hit| hit.0 >= best * CLOSE_TO_BEST);
    }
    if hits.is_empty() {
        return Ok(Found::nothing(match row {
            Some(row) => format!("None of the {} events in that row fits.", row.len()),
            None => "Nothing found.".to_owned(),
        }));
    }
    let counts = event_counts(site).await?;
    let shown = if let Some(row) = row {
        hits.sort_by_key(|(_, _, event)| row.iter().position(|id| *id == event.id));
        EVENTS_BY_WORDS
    } else if search.show == Show::Popular {
        hits.sort_by_key(|(_, date, event)| {
            let counts = counts.get(&event.id).copied().unwrap_or_default();
            (Reverse(counts), date.start)
        });
        EVENTS_BY_CLICKS
    } else if words.is_empty() {
        hits.sort_by_key(|(_, date, _)| date.start);
        EVENTS_BY_DATE
    } else {
        // The best match first, then what is on soonest, then what was on last.
        hits.sort_by(|a, b| {
            let nearness = |date: &Date| (date.is_over(now), (date.start - now).abs());
            b.0.total_cmp(&a.0)
                .then_with(|| nearness(&a.1).cmp(&nearness(&b.1)))
        });
        EVENTS_BY_WORDS
    };
    // A weekly event is one event, however many of its dates match.
    let count = hits
        .iter()
        .map(|hit| hit.2.id)
        .collect::<HashSet<_>>()
        .len();
    let mut found = Found::listings(count, format!("{} found", hits.len()));
    found.lines += match search.show {
        Show::Featured => " in the Featured row, in its order",
        Show::New => " in the New row, the newest first",
        Show::Popular => ", the most clicks first",
        Show::All | Show::Claimed => "",
    };
    if hits.len() > shown {
        found.lines += &format!(", showing {shown}: narrow the dates or words for the rest");
        hits.truncate(shown);
    }
    let all_in_full = hits.len() <= EVENTS_IN_FULL;
    let in_full =
        |place: usize| !once && (all_in_full || (!words.is_empty() && place < BEST_EVENTS_IN_FULL));
    let with_facts: Vec<i64> = (0..)
        .zip(&hits)
        .filter(|(place, _)| once || in_full(*place))
        .map(|(_, hit)| hit.2.id)
        .collect();
    let facts = event_facts(site, &with_facts, &counts).await?;
    for (place, (_, date, event)) in hits.iter().enumerate() {
        found.add_event(site, event, date, &facts, in_full(place));
    }
    Ok(found)
}

/// The event `id` with its next date, or its last one.
async fn event_here(site: &Site<'_>, id: i64) -> Result<Found> {
    let now = site.local_now();
    let events = listed_events(site, Some(id), None).await?;
    let mut found = Found::default();
    for event in &events {
        let dates = event.dates(now.timezone());
        let facts = event_facts(site, &[id], &event_counts(site).await?).await?;
        for date in asked_dates(&dates, (None, None), true, false, now) {
            found.count += 1;
            found.add_event(site, event, &date, &facts, true);
        }
    }
    Ok(found)
}

impl Found {
    /// The line of `event` on `date`, with what `facts` has of it and its own
    /// text when `in_full`.
    fn add_event(
        &mut self,
        site: &Site<'_>,
        event: &ListedEvent,
        date: &Date,
        facts: &[EventFacts],
        in_full: bool,
    ) {
        let facts = facts.iter().find(|facts| facts.id == event.id);
        self.lines += "\n";
        self.lines += &event_line(event, date, site, facts, in_full);
        self.events.push(event.id);
        self.names.extend([event.title.clone(), event.club.clone()]);
        self.names.extend(event.companies.clone());
        self.names
            .extend(facts.iter().flat_map(|facts| facts.cohosts.clone()));
    }
}

fn event_line(
    event: &ListedEvent,
    date: &Date,
    site: &Site<'_>,
    facts: Option<&EventFacts>,
    in_full: bool,
) -> String {
    let now = site.local_now();
    let mut line = format!("#{} {}", event.id, when(date, now));
    if event.cancelled {
        line += " | CANCELLED";
    }
    let place = tidy(&event.location, 100);
    line += &format!(
        " | {} | {} | at {} | {}",
        tidy(&event.title, 120),
        tidy(&event.club, 80),
        if place.is_empty() {
            "place not given"
        } else {
            &place
        },
        match event.price {
            None => "price not given".to_owned(),
            Some(0.0) => "free".to_owned(),
            Some(price) => format!("${price}"),
        },
    );
    let food = event.food();
    if !food.is_empty() {
        line += &format!(" | food: {}", tidy(&food.join(", "), 60));
    }
    if !event.companies.is_empty() {
        line += &format!(
            " | companies named in its post: {}",
            tidy(&event.companies.join(", "), 200)
        );
    }
    line += if event.registration {
        " | sign-up needed"
    } else {
        " | no sign-up listed"
    };
    for (is_one, kind) in [
        (event.sports_game, "sports game"),
        (event.competition, "competition"),
        (event.employers_on_campus, "employers there"),
        (event.by_university, "run by the university"),
    ] {
        if is_one {
            line += &format!(" | {kind}");
        }
    }
    for season in event.seasons() {
        line += &format!(" | {season}");
    }
    let dates = event.dates(now.timezone());
    let later: Vec<&Date> = dates
        .iter()
        .filter(|other| other.start > now && *other != date)
        .collect();
    if let Some(next) = later.first() {
        line += &format!(
            " | {} more dates, next {}",
            later.len(),
            next.start.format("%a %b %-d")
        );
    }
    let why_featured = facts.map_or("", |facts| {
        match (facts.is_featured, event.by_claimed_club) {
            (true, true) => ": its club is claimed",
            (true, false) => ": picked by Wat2Do",
            (false, _) => ": fills a free place",
        }
    });
    match site.page.row_of(event.id) {
        Some(Show::Featured) => line += &format!(" | in the Featured row{why_featured}"),
        Some(_) => line += " | in the New row",
        None => {}
    }
    if let Some(facts) = facts {
        line += &facts_of(event, facts, date, now);
    }
    let text = post_text(event.description.as_deref().unwrap_or_default(), 420);
    if in_full && !text.is_empty() {
        let source = if event.from_a_page {
            "the event's page"
        } else {
            "the club's post"
        };
        line += &format!("\n   from {source}: {text}");
    }
    line
}

/// ` | 12 clicks, 4 going | with Chess Club | added Thu Dec 31`.
fn facts_of(event: &ListedEvent, facts: &EventFacts, date: &Date, now: DateTime<Tz>) -> String {
    let mut line = String::new();
    if let Some((clicks, going)) = facts.counts {
        line += &format!(" | {clicks} clicks, {going} going");
    }
    if let Some(tickets) = &facts.tickets {
        line += &format!(" | tickets on Wat2Do: {}", tickets_left(tickets, date, now));
    }
    if !facts.cohosts.is_empty() {
        line += &format!(" | with {}", tidy(&facts.cohosts.join(", "), 120));
    }
    if event.by_claimed_club {
        line += " | claimed club";
    }
    let added = facts.added_at.with_timezone(&now.timezone());
    line += &format!(" | added {}", added.format("%a %b %-d"));
    if facts.source_gone {
        line += " | the club took its post down";
    }
    line
}

/// What the ticket card of the event's page says of `date`.
fn tickets_left(tickets: &EventTicketingResponse, date: &Date, now: DateTime<Tz>) -> String {
    let offer = tickets
        .dates
        .iter()
        .find(|offer| offer.dtstart_utc == date.start);
    match offer {
        None => "none for this date".to_owned(),
        Some(_) if tickets.paused => "paused, nobody can get one now".to_owned(),
        Some(offer) => match (offer.on_sale_at, offer.remaining) {
            (Some(at), _) => {
                let at = at.with_timezone(&now.timezone());
                format!("not yet, from {}, {}", at.format("%a %b %-d"), time(at))
            }
            (None, Some(0)) => "sold out".to_owned(),
            (None, _) if !tickets.available || !offer.open => "closed".to_owned(),
            (None, Some(left)) => format!("{left} left"),
            (None, None) => "still available".to_owned(),
        },
    }
}

/// `Tue Nov 17, 2026, 4 PM to 6 PM (today)`.
fn when(date: &Date, now: DateTime<Tz>) -> String {
    let Date { start, end } = *date;
    let has_start_time = date.has_start_time();
    let mut when = start.format("%a %b %-d, %Y, ").to_string();
    when += &if has_start_time {
        time(start)
    } else {
        "start time not given".to_owned()
    };
    if let Some(end) = end {
        let is_same_day = end.date_naive() == start.date_naive();
        // One whose end nobody gave is kept at the last minute of its day.
        let end_time = ((end.hour(), end.minute()) != (23, 59)).then(|| time(end));
        let day = (!is_same_day).then(|| end.format("%a %b %-d, %Y").to_string());
        let parts: Vec<String> = day.into_iter().chain(end_time).collect();
        if !parts.is_empty() {
            when += if has_start_time { " to " } else { ", ends " };
            when += &parts.join(", ");
        }
    }
    let days = (start.date_naive() - now.date_naive()).num_days();
    when += match days {
        _ if date.is_over(now) => " (OVER)",
        0 if start <= now && has_start_time => " (today, under way)",
        0 => " (today)",
        _ if start <= now => " (under way)",
        1 => " (tomorrow)",
        _ => "",
    };
    when
}

/// `4 PM` or `4:30 PM`.
fn time(at: DateTime<Tz>) -> String {
    at.format("%-I:%M %p").to_string().replace(":00", "")
}

// ── Clubs ───────────────────────────────────────────────────────────────

struct ListedClub {
    club: ClubResponse,
    is_campus: bool,
}

/// The clubs of the site's directory, or of those `only` one.
async fn listed_clubs(site: &Site<'_>, only: Option<i64>) -> Result<Vec<ListedClub>> {
    let open = OpenWindow::at(site.now);
    let rows = sqlx::query(&format!(
        "SELECT {}, {} AS position_count, c.organizer_kind = 'campus' AS is_campus \
         FROM public.clubs c {CLUB_JOINS} \
         WHERE c.school_id = $1 AND c.status = 'approved' AND ($4::int8 IS NULL OR c.id = $4) \
         ORDER BY c.club_name, c.id",
        club_columns(Computed::PUBLIC),
        open_position_count("c.id", "$2", "$3"),
    ))
    .bind(site.school.id)
    .bind(open.now)
    .bind(open.cutoff)
    .bind(only)
    .fetch_all(site.db())
    .await?;
    let clubs = rows.iter().map(|row| {
        Ok(ListedClub {
            club: ClubResponse::from_row(row)?,
            is_campus: row.try_get("is_campus")?,
        })
    });
    clubs.collect()
}

async fn clubs(site: &Site<'_>, search: &Search) -> Result<Found> {
    if search.show == Show::Featured {
        return Ok(Found::nothing("Only events are featured, never clubs."));
    }
    let words = matching::words(&search.words);
    let listed = listed_clubs(site, None).await?;
    // As the prompt counts them (`prompt::school_page`): an office is no club.
    let total = listed.iter().filter(|club| !club.is_campus).count();
    let mut hits: Vec<(f64, &ListedClub)> = listed
        .iter()
        .filter(|ListedClub { club, is_campus }| {
            search.is_hosted(*is_campus)
                && match search.show {
                    Show::New => site.is_new(club.created_at),
                    Show::Claimed => club.verified,
                    _ => true,
                }
        })
        .map(|listed| {
            let club = &listed.club;
            let handle = handle(club).replace(['_', '.'], " ");
            let name = lower(&[&club.club_name, &handle]);
            let kind = lower(&[&club.club_type, &categories(club).join(" ")]);
            let score = if words.is_empty() {
                1.0
            } else {
                matching::score(&words, &name, &kind)
            };
            (score, listed)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    let Some(best) = hits.first().map(|hit| hit.0) else {
        return Ok(Found::nothing(format!(
            "No club matches ({total} clubs listed)."
        )));
    };
    hits.retain(|hit| hit.0 >= best * CLUB_CLOSE_TO_BEST);
    let mut found = Found::listings(hits.len(), format!("{} of {total} clubs match", hits.len()));
    if words.is_empty() || search.show == Show::Popular {
        // The order of the clubs page.
        hits.sort_by_key(|(_, listed)| Reverse(listed.club.event_count));
        found.lines += ", the most events first";
    }
    if hits.len() > CLUBS {
        found.lines += &format!(", showing {CLUBS}");
        hits.truncate(CLUBS);
    }
    let hits: Vec<&ListedClub> = hits.into_iter().map(|(_, club)| club).collect();
    found.add_clubs(site, &hits).await?;
    Ok(found)
}

/// The club `id`, as a search finds it.
async fn club_here(site: &Site<'_>, id: i64) -> Result<Found> {
    let listed = listed_clubs(site, Some(id)).await?;
    let mut found = Found::listings(listed.len(), "");
    found
        .add_clubs(site, &listed.iter().collect::<Vec<_>>())
        .await?;
    Ok(found)
}

/// A club's Instagram handle without its "@", or nothing.
fn handle(club: &ClubResponse) -> String {
    let handle = club.ig.as_deref().unwrap_or_default().trim();
    handle.trim_start_matches('@').to_owned()
}

fn categories(club: &ClubResponse) -> Vec<&str> {
    let categories = club.categories.as_ref().and_then(Value::as_array);
    categories
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

/// `club 12 | Chess Club | Instagram @chess | Games | 14 events listed, 1 open roles | claimed`.
fn club_line(ListedClub { club, is_campus }: &ListedClub) -> String {
    let handle = match handle(club) {
        handle if handle.is_empty() => "not known".to_owned(),
        handle => format!("@{}", tidy(&handle, 60)),
    };
    let mut line = format!(
        "club {} | {} | Instagram {handle}",
        club.id,
        tidy(&club.club_name, 200)
    );
    let categories = categories(club);
    if !categories.is_empty() {
        line += &format!(" | {}", tidy(&categories.join(", "), 60));
    }
    line += &format!(
        " | {} events listed, {} open roles",
        club.event_count, club.position_count
    );
    if club.verified {
        line += " | claimed";
    }
    if *is_campus {
        line += " | run by the university";
    }
    let links: Vec<&str> = [
        ("website", "club_page", &club.club_page),
        ("Discord", "discord", &club.discord),
    ]
    .into_iter()
    .filter(|(_, field, link)| {
        link.as_ref().is_some_and(|link| !link.is_empty())
            && !club.gone_links.iter().any(|gone| gone == field)
    })
    .map(|(name, ..)| name)
    .collect();
    if !links.is_empty() {
        line += &format!(" | {} linked on its page", links.join(" and "));
    }
    line
}

impl Found {
    /// The lines of `clubs`, each with what is next there.
    async fn add_clubs(&mut self, site: &Site<'_>, clubs: &[&ListedClub]) -> Result<()> {
        let now = site.local_now();
        let ids: Vec<i32> = clubs.iter().map(|listed| listed.club.id).collect();
        let events = listed_events(site, None, Some(&ids)).await?;
        for listed in clubs {
            let club = &listed.club;
            let mut dates: Vec<(Date, &ListedEvent)> = events
                .iter()
                .filter(|event| !event.cancelled && event.host_ids.contains(&club.id))
                .flat_map(|event| {
                    event
                        .dates(now.timezone())
                        .into_iter()
                        .map(move |date| (date, event))
                })
                .collect();
            dates.sort_by_key(|(date, _)| date.start);
            self.lines += &format!("\n{}", club_line(listed));
            let split = dates.partition_point(|(date, _)| date.start <= now);
            self.clubs.push(FoundClub {
                id: club.id.into(),
                next_event: dates.get(split).map(|(date, event)| NextEvent {
                    id: event.id,
                    title: event.title.clone(),
                    dtstart_utc: date.start.to_utc(),
                }),
            });
            let (label, date) = match (dates.get(split), dates[..split].last()) {
                (Some(next), _) => ("next", Some(next)),
                (None, last) => {
                    self.lines += " | nothing coming up";
                    ("last", last)
                }
            };
            if let Some((date, event)) = date {
                self.lines += &format!(
                    " | {label}: #{} {}, {}",
                    event.id,
                    tidy(&event.title, 70),
                    date.start.format("%a %b %-d, %Y")
                );
                self.events.push(event.id);
                self.names.push(event.title.clone());
            }
            self.names.push(club.club_name.clone());
        }
        Ok(())
    }
}

// ── Roles ───────────────────────────────────────────────────────────────

struct ListedRole {
    role: PositionResponse,
    is_open: bool,
}

async fn roles(site: &Site<'_>, search: &Search) -> Result<Found> {
    if search.show == Show::Featured {
        return Ok(Found::nothing("Only events are featured, never roles."));
    }
    let (Ok(from), Ok(to)) = (day(&search.from), day(&search.to)) else {
        return Ok(Found::nothing(WRONG_DATES));
    };
    let words = matching::words(&search.words);
    let open = OpenWindow::at(site.now);
    let role_type = (search.role_type != RoleType::Any).then(|| json!(search.role_type));
    let rows = sqlx::query(&format!(
        "SELECT * FROM (SELECT {POSITION_COLUMNS}, ({is_open}) IS TRUE AS is_open, \
                 {claimed} AS by_claimed_club \
             FROM public.positions p {POSITION_JOINS} \
             WHERE p.school_id = $1 AND ($4::text IS NULL OR p.position_type = $4)) role \
         WHERE (role.is_open OR $5) AND (role.by_claimed_club OR NOT $6) \
         ORDER BY role.deadline_date NULLS LAST, role.added_at, role.id",
        is_open = OpenWindow::sql("p", "$2", "$3"),
        claimed = claimed_club!("c"),
    ))
    .bind(site.school.id)
    .bind(open.now)
    .bind(open.cutoff)
    .bind(role_type.as_ref().and_then(Value::as_str))
    .bind(search.past)
    .bind(search.show == Show::Claimed)
    .fetch_all(site.db())
    .await?;
    let mut hits: Vec<(f64, ListedRole)> = Vec::new();
    for row in &rows {
        let role = PositionResponse::from_row(row).map_err(unread)?;
        if search.show == Show::New && !site.is_new(role.announced_at) {
            continue;
        }
        // A role's dates are its deadline, which one without a deadline never meets.
        let closes = role.deadline_date;
        if from.is_some_and(|from| closes.is_none_or(|day| day < from))
            || to.is_some_and(|to| closes.is_none_or(|day| day > to))
        {
            continue;
        }
        let score = if words.is_empty() {
            1.0
        } else {
            let name = lower(&[&role.title, &role.club_name]);
            matching::score(&words, &name, &role.description.to_lowercase())
        };
        if score > 0.0 {
            let is_open = row.try_get("is_open")?;
            hits.push((score, ListedRole { role, is_open }));
        }
    }
    let best = hits.iter().map(|hit| hit.0).fold(0.0, f64::max);
    hits.retain(|hit| hit.0 >= best * CLOSE_TO_BEST);
    if hits.is_empty() {
        return Ok(Found::nothing("Nothing found."));
    }
    let ids: Vec<i32> = hits
        .iter()
        .filter_map(|(_, listed)| listed.role.id.try_into().ok())
        .collect();
    let clicks: HashMap<i64, i64> = click_counts(site.db(), &ids)
        .await
        .into_iter()
        .map(|(id, clicks)| (id.into(), clicks))
        .collect();
    let clicks_of = |listed: &ListedRole| clicks.get(&listed.role.id).copied().unwrap_or(0);
    if search.show == Show::Popular {
        hits.sort_by_key(|(_, listed)| Reverse(clicks_of(listed)));
    } else {
        hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    }
    let total = hits.len();
    hits.truncate(ROLES);
    let mut found = Found::listings(total, format!("{total} found, showing {}", hits.len()));
    if search.show == Show::Popular {
        found.lines += ", the most clicks first";
    }
    let in_full = hits.len() <= ROLES_IN_FULL;
    for (_, listed) in &hits {
        found.lines += &format!("\n{}", role_line(listed, site, clicks_of(listed), in_full));
        found.names.push(listed.role.title.clone());
        found.names.push(listed.role.club_name.clone());
        found.positions.push(listed.role.id);
    }
    Ok(found)
}

fn role_line(listed: &ListedRole, site: &Site<'_>, clicks: i64, in_full: bool) -> String {
    let ListedRole { role, is_open } = listed;
    let deadline = match (role.deadline_at, role.deadline_date) {
        (Some(at), _) => {
            let at = at.with_timezone(&site.school.tz());
            format!("{}, {}", at.format("%a %b %-d, %Y"), time(at))
        }
        (None, Some(day)) => day.format("%a %b %-d, %Y").to_string(),
        (None, None) => "no deadline given".to_owned(),
    };
    let mut line = format!(
        "position {} | {} | {} | {} | {} | apply by {deadline} | {clicks} clicks",
        role.id,
        tidy(&role.title, 90),
        tidy(&role.club_name, 70),
        role.position_type,
        if *is_open { "open" } else { "CLOSED" },
    );
    if role.is_paid == Some(true) {
        line += " | paid";
    }
    if site.is_new(role.announced_at) {
        line += " | new in the last 24 hours";
    }
    if in_full {
        for (name, told) in [
            ("time it takes", role.commitment.as_deref()),
            ("pay", role.compensation.as_deref()),
            ("place", role.location.as_deref()),
            ("asks for", Some(role.requirements.join("; ").as_str())),
        ] {
            let told = post_text(told.unwrap_or_default(), 160);
            if !told.is_empty() {
                line += &format!(" | {name}: {told}");
            }
        }
        if role.source_gone {
            line += " | the club took its post down";
        }
        line += &format!(
            "\n   from the club's post: {}",
            post_text(&role.description, 260)
        );
    }
    line
}

// ── Text ────────────────────────────────────────────────────────────────

/// The first `length` characters of `text` on one line, without the bar that
/// separates a line's parts.
fn tidy(text: &str, length: usize) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let line = words.join(" ").replace('|', "/");
    line.trim().chars().take(length).collect()
}

/// The start of a listing's own text, without the addresses in it: the AI may
/// not pass them on.
fn post_text(text: &str, length: usize) -> String {
    tidy(&address::mask(text, address::IN_THE_POST), length)
}

fn lower(texts: &[&str]) -> String {
    texts.join(" ").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Tz> {
        let time: DateTime<Utc> = format!("{text}:00Z").parse().unwrap();
        time.with_timezone(&Tz::AMERICA_TORONTO)
    }

    fn date(start: &str, end: Option<&str>) -> Date {
        Date {
            start: at(start),
            end: end.map(at),
        }
    }

    #[test]
    fn a_date_is_written_with_how_near_it_is() {
        let now = at("2026-12-30T22:40");
        for (start, end, expected) in [
            (
                "2026-12-31T21:00",
                Some("2026-12-31T23:30"),
                "Thu Dec 31, 2026, 4 PM to 6:30 PM (tomorrow)",
            ),
            ("2026-12-31T00:00", None, "Wed Dec 30, 2026, 7 PM (today)"),
            (
                "2026-12-30T22:00",
                Some("2026-12-31T00:00"),
                "Wed Dec 30, 2026, 5 PM to 7 PM (today, under way)",
            ),
            (
                "2026-12-01T15:00",
                Some("2027-01-15T22:00"),
                "Tue Dec 1, 2026, 10 AM to Fri Jan 15, 2027, 5 PM (under way)",
            ),
            // One without an end is listed for three hours.
            (
                "2026-12-30T21:00",
                None,
                "Wed Dec 30, 2026, 4 PM (today, under way)",
            ),
            ("2026-12-30T19:00", None, "Wed Dec 30, 2026, 2 PM (OVER)"),
            // At midnight nobody gave a start time, nor at 11:59 PM an end.
            (
                "2026-12-30T05:00",
                None,
                "Wed Dec 30, 2026, start time not given (today)",
            ),
            (
                "2026-12-29T05:00",
                None,
                "Tue Dec 29, 2026, start time not given (OVER)",
            ),
            (
                "2027-01-06T05:00",
                Some("2027-01-09T04:59"),
                "Wed Jan 6, 2027, start time not given, ends Fri Jan 8, 2027",
            ),
            (
                "2027-01-06T15:00",
                Some("2027-01-07T04:59"),
                "Wed Jan 6, 2027, 10 AM",
            ),
        ] {
            assert_eq!(when(&date(start, end), now), expected);
        }
    }

    #[test]
    fn a_search_is_about_the_dates_it_asks_for() {
        let now = at("2026-12-30T22:40");
        let past = date("2026-12-28T22:00", None);
        let [soon, later] = [
            date("2027-01-04T22:00", None),
            date("2027-01-11T22:00", None),
        ];
        let dates = [past, soon, later];
        let day = |text: &str| Some(text.parse::<NaiveDate>().unwrap());
        for (window, by_words, with_past, expected) in [
            ((None, None), false, false, vec![soon]),
            ((day("2026-12-27"), None), false, false, vec![soon, later]),
            (
                (day("2026-12-27"), day("2027-01-05")),
                true,
                true,
                vec![past, soon],
            ),
            // Days that are over are asked about as such.
            (
                (day("2026-12-27"), day("2026-12-29")),
                false,
                false,
                vec![past],
            ),
        ] {
            let asked = asked_dates(&dates, window, by_words, with_past, now);
            assert!(asked == expected, "{window:?}");
        }
        assert!(asked_dates(&[past], (None, None), true, false, now) == [past]);
        assert!(asked_dates(&[past], (None, None), false, false, now).is_empty());
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
pub mod database_tests {
    use uuid::Uuid;

    use super::*;
    use crate::api::test_database::database;

    /// The API over the test's database.
    pub fn state(db: &PgPool) -> AppState {
        let settings = Box::leak(Box::new(crate::settings::test_settings(&[])));
        AppState::new(settings, db.clone(), None).unwrap()
    }

    /// A school of the test's own, with a club, an event and a role called `word`.
    pub struct TestSchool {
        pub school: School,
        pub club: i32,
        pub event: i64,
        pub role: i64,
    }

    impl TestSchool {
        pub async fn new(db: &PgPool, word: &str) -> Self {
            let slug = format!("s{}", Uuid::new_v4().simple());
            let id: i32 = sqlx::query_scalar(
                "INSERT INTO public.schools (slug, name, timezone, primary_color, secondary_color, \
                     url_with_semester_dates) \
                 VALUES ($1, $1, 'America/Toronto', '#000000', '#ffffff', 'https://example.com') \
                 RETURNING id",
            )
            .bind(&slug)
            .fetch_one(db)
            .await
            .unwrap();
            let school = crate::schools::by_slug(db, &slug).await.unwrap().unwrap();
            let club = sqlx::query_scalar(
                "INSERT INTO public.clubs (club_name, ig, school_id) VALUES ($1, $2, $3) RETURNING id",
            )
            .bind(format!("{word} Club"))
            .bind(format!("@{word}.club"))
            .bind(id)
            .fetch_one(db)
            .await
            .unwrap();
            let role = sqlx::query_scalar(
                "INSERT INTO public.positions (club_id, school_id, title, description, \
                     position_type, source_url) \
                 VALUES ($1, $2, $3, 'Plan our year', 'executive', $4) RETURNING id",
            )
            .bind(club)
            .bind(id)
            .bind(format!("{word} President"))
            .bind(format!("https://www.instagram.com/p/{slug}/"))
            .fetch_one(db)
            .await
            .unwrap();
            let mut listed = Self {
                school,
                club,
                event: 0,
                role,
            };
            listed.event = listed.event(db, &format!("{word} Night"), "+2 days").await;
            listed
        }

        /// An event of the club, two hours long, `away` from now.
        pub async fn event(&self, db: &PgPool, title: &str, away: &str) -> i64 {
            let id: i32 = sqlx::query_scalar(
                "WITH event AS (INSERT INTO public.events \
                     (title, location, club, club_id, school_id, description, price) \
                     SELECT $1, 'SLC 2135', club_name, id, school_id, 'Bring a friend', 0 \
                     FROM public.clubs WHERE id = $2 RETURNING id) \
                 INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) \
                 SELECT id, now() + $3::interval, now() + $3::interval + interval '2 hours' \
                 FROM event RETURNING event_id",
            )
            .bind(title)
            .bind(self.club)
            .bind(away)
            .fetch_one(db)
            .await
            .unwrap();
            i64::from(id)
        }

        async fn find(&self, db: &PgPool, narrowed: Value) -> Found {
            self.find_on(db, &Page::default(), narrowed).await
        }

        /// What a search finds for a visitor whose page shows `page`.
        async fn find_on(&self, db: &PgPool, page: &Page, narrowed: Value) -> Found {
            let answer =
                crate::api::routes::site_messages::answer::tests::searches_json(&[narrowed]);
            let search: Search = serde_json::from_value(answer["searches"][0].clone()).unwrap();
            self.site(&state(db), page).search(&search).await.unwrap()
        }

        fn site<'a>(&'a self, state: &'a AppState, page: &'a Page) -> Site<'a> {
            Site {
                state,
                school: &self.school,
                page,
                now: Utc::now(),
            }
        }
    }

    async fn run(db: &PgPool, sql: &str, id: i64) {
        sqlx::query(sql).bind(id).execute(db).await.unwrap();
    }

    /// `clicks` on the event `id`, and one person going to it.
    async fn visited(db: &PgPool, id: i64, clicks: i32) {
        let user = Uuid::new_v4();
        sqlx::query("INSERT INTO public.users (id, email, auth_id) VALUES ($1, $2, $2)")
            .bind(user)
            .bind(format!("{}@example.com", user.simple()))
            .execute(db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO public.user_interactions (event_id, interaction_type, session_id) \
             SELECT $1, 'click', gen_random_uuid() FROM generate_series(1, $2)",
        )
        .bind(id)
        .bind(clicks)
        .execute(db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO public.user_going_events (user_id, event_id, event_date_id) \
             SELECT $1, event_id, id FROM public.event_dates WHERE event_id = $2",
        )
        .bind(user)
        .bind(id)
        .execute(db)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_search_finds_only_what_its_own_school_lists() {
        let Some(db) = database() else { return };
        let word = "Quidditch";
        let own = TestSchool::new(&db, word).await;
        let other = TestSchool::new(&db, word).await;
        for words in ["quidditch", ""] {
            let events = own.find(&db, json!({"words": words})).await;
            assert_eq!(events.events, [own.event], "{}", events.lines);
            let roles = own.find(&db, json!({"in": "roles", "words": words})).await;
            assert_eq!(roles.positions, [own.role], "{}", roles.lines);
        }
        let clubs = own
            .find(&db, json!({"in": "clubs", "words": "quiditch"}))
            .await;
        assert_eq!(clubs.events, [own.event], "{}", clubs.lines);
        assert!(clubs.lines.starts_with(&format!(
            "1 of 1 clubs match\n\
             club {} | Quidditch Club | Instagram @Quidditch.club \
             | 1 events listed, 1 open roles | next: #",
            own.club
        )));
        let next = clubs.clubs[0].next_event.as_ref().unwrap();
        assert_eq!(clubs.clubs[0].id, i64::from(own.club));
        assert_eq!(next.title, "Quidditch Night");

        // Naming the other school finds nothing of it either.
        for listing in ["events", "clubs", "roles"] {
            let named = own
                .find(&db, json!({"in": listing, "words": other.school.slug}))
                .await;
            assert!(named.events.is_empty() && named.positions.is_empty());
            assert_eq!(named.count, 0);
        }
    }

    #[tokio::test]
    async fn an_event_is_found_as_the_site_shows_it() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let over = own.event(&db, "Broom making", "-9 days").await;
        sqlx::query("UPDATE public.events SET description = $2 WHERE id = $1")
            .bind(over)
            .bind("Bring a friend\n| or write to broom@example.com")
            .execute(&db)
            .await
            .unwrap();
        let off = own.event(&db, "Snitch hunt", "+3 days").await;
        let hidden = own.event(&db, "Snitch preview", "+3 days").await;
        sqlx::query("UPDATE public.events SET cancelled = true, price = 7.5 WHERE id = $1")
            .bind(off)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE public.all_events SET preview = true WHERE id = $1")
            .bind(hidden)
            .execute(&db)
            .await
            .unwrap();

        let found = own.find(&db, json!({"words": "broom"})).await;
        assert_eq!(found.events, [over]);
        assert!(
            found
                .lines
                .contains(" (OVER) | Broom making | Quidditch Club | at SLC 2135 | free")
        );
        assert!(
            found
                .lines
                .ends_with("post: Bring a friend / or write to (email address in the post)")
        );

        let found = own.find(&db, json!({"words": "snitch"})).await;
        assert_eq!(found.events, [off], "a preview event is nobody's to see");
        assert!(
            found.lines.contains(" | CANCELLED | Snitch hunt |"),
            "{}",
            found.lines
        );
        assert!(found.lines.contains(" | $7.5 | no sign-up listed"));

        // Without words, what is coming by date, and only the free of it when asked.
        assert_eq!(own.find(&db, json!({})).await.events, [own.event, off]);
        let free = own.find(&db, json!({"free_only": true})).await;
        assert_eq!(free.events, [own.event]);
        let wrong = own.find(&db, json!({"from": "tomorrow"})).await;
        assert_eq!(wrong.lines, "That search did not work: check the dates.");
    }

    #[tokio::test]
    async fn a_row_of_the_page_is_found_as_the_page_shows_it() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let other = TestSchool::new(&db, "Quidditch").await;
        let later = own.event(&db, "Snitch hunt", "+5 days").await;
        let fresh = own.event(&db, "Broom making", "+4 days").await;
        let hidden = own.event(&db, "Snitch preview", "+3 days").await;
        run(
            &db,
            "UPDATE public.all_events SET preview = true WHERE id = $1",
            hidden,
        )
        .await;
        let page = Page::new(
            "/events",
            Some(vec![later, hidden, own.event, other.event]),
            Some(vec![fresh]),
        );

        let row = own.find_on(&db, &page, json!({"show": "featured"})).await;
        assert_eq!(row.events, [later, own.event], "{}", row.lines);
        assert!(
            row.lines
                .starts_with("2 found in the Featured row, in its order\n#"),
            "{}",
            row.lines
        );
        assert!(
            row.lines.contains(
                " | in the Featured row: fills a free place | 0 clicks, 0 going | added "
            )
        );
        let words = json!({"show": "featured", "words": "broom"});
        let none = own.find_on(&db, &page, words).await;
        assert_eq!(none.lines, "None of the 4 events in that row fits.");
        let new = own.find_on(&db, &page, json!({"show": "new"})).await;
        assert_eq!(new.events, [fresh], "{}", new.lines);
        assert!(new.lines.contains(" | in the New row | "));
        // Any other search says it too.
        let hunt = own.find_on(&db, &page, json!({"words": "snitch"})).await;
        assert!(hunt.lines.contains(" | in the Featured row: fills"));

        // A page with nothing in its rows is not one that does not say.
        let empty = Page::new("/events", Some(vec![]), Some(vec![]));
        for (show, started) in [
            ("featured", "The Featured row is empty"),
            ("new", "The New row is empty"),
        ] {
            let found = own.find_on(&db, &empty, json!({"show": show})).await;
            assert!(found.lines.starts_with(started), "{}", found.lines);
            let found = own.find(&db, json!({"show": show})).await;
            assert!(found.lines.contains("not known here"), "{}", found.lines);
        }
    }

    #[tokio::test]
    async fn an_event_has_the_numbers_and_the_hosts_its_page_shows() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let busy = own.event(&db, "Snitch hunt", "+5 days").await;
        visited(&db, busy, 3).await;
        visited(&db, own.event, 1).await;
        let popular = own.find(&db, json!({"show": "popular"})).await;
        assert_eq!(popular.events, [busy, own.event], "{}", popular.lines);
        assert!(popular.lines.starts_with("2 found, the most clicks first"));
        assert!(popular.lines.contains(" | 3 clicks, 1 going | added "));

        let partner: i32 = sqlx::query_scalar(
            "INSERT INTO public.clubs (club_name, school_id, organizer_kind) \
             VALUES ('Athletics', $1, 'campus') RETURNING id",
        )
        .bind(own.school.id)
        .fetch_one(&db)
        .await
        .unwrap();
        sqlx::query("UPDATE public.events SET cohost_club_ids = ARRAY[$2] WHERE id = $1")
            .bind(busy)
            .bind(partner)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO public.club_members (club_id, user_id) \
             SELECT $1, user_id FROM public.user_going_events LIMIT 1",
        )
        .bind(own.club)
        .execute(&db)
        .await
        .unwrap();
        let hunt = own.find(&db, json!({"words": "snitch"})).await;
        assert!(
            hunt.lines.contains(" | with Athletics | claimed club | "),
            "{}",
            hunt.lines
        );
        assert!(hunt.names.contains(&"Athletics".to_owned()));

        // Only what the campus runs alone is the university's, once it is open.
        run(
            &db,
            "UPDATE public.schools SET campus_events_open = true WHERE id = $1",
            own.school.id.into(),
        )
        .await;
        sqlx::query("UPDATE public.events SET club_id = $2 WHERE id = $1")
            .bind(own.event)
            .bind(partner)
            .execute(&db)
            .await
            .unwrap();
        let university = own.find(&db, json!({"hosts": "university"})).await;
        assert_eq!(university.events, [own.event], "{}", university.lines);
        assert!(university.lines.contains(" | run by the university"));
        let clubs = own.find(&db, json!({"hosts": "clubs"})).await;
        assert_eq!(clubs.events, [busy], "{}", clubs.lines);
        let claimed = own.find(&db, json!({"show": "claimed"})).await;
        assert_eq!(claimed.events, [busy], "{}", claimed.lines);
    }

    #[tokio::test]
    async fn free_food_is_what_the_page_lists_as_such_and_food_is_searched() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let sold = own.event(&db, "Bake sale", "+1 day").await;
        run(
            &db,
            "UPDATE public.events SET food = '[\"samosas\"]', \
                 free_food_on_campus = false, campus_season_ids = '{exam_destress}' \
             WHERE id = $1",
            sold,
        )
        .await;
        run(
            &db,
            "UPDATE public.events SET free_food_on_campus = true WHERE id = $1",
            own.event,
        )
        .await;
        let free = own.find(&db, json!({"free_food": true})).await;
        assert_eq!(free.events, [own.event], "{}", free.lines);
        for words in ["samosa", "de-stress"] {
            let found = own.find(&db, json!({"words": words})).await;
            assert_eq!(found.events, [sold], "{words}: {}", found.lines);
        }
    }

    #[tokio::test]
    async fn a_company_named_on_the_poster_alone_finds_its_event_too() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let titled = own.event(&db, "Barclays info session", "-3 days").await;
        run(
            &db,
            "UPDATE public.events SET companies = ARRAY['Goldman Sachs', 'Barclays', 'Chess.com'] \
             WHERE id = $1",
            own.event,
        )
        .await;
        let found = own.find(&db, json!({"words": "goldman sachs"})).await;
        assert_eq!(found.events, [own.event], "{}", found.lines);
        let line = " | companies named in its post: Goldman Sachs, Barclays, Chess.com | ";
        assert!(found.lines.contains(line), "{}", found.lines);
        assert!(found.names.contains(&"Chess.com".to_owned()));
        // The one to come is first, though a past one has the name in its title.
        let both = own.find(&db, json!({"words": "barclays"})).await;
        assert_eq!(both.events, [own.event, titled], "{}", both.lines);
    }

    #[tokio::test]
    async fn an_event_says_how_many_tickets_are_left() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        for sql in [
            "INSERT INTO public.event_ticketing (event_id) VALUES ($1)",
            "INSERT INTO public.event_ticket_releases (event_id, on_sale_at, quantity, price_cents) \
             VALUES ($1, now() - interval '1 day', 40, 0)",
            "INSERT INTO public.event_ticketing_dates (event_id, event_date_id) \
             SELECT event_id, id FROM public.event_dates WHERE event_id = $1",
        ] {
            run(&db, sql, own.event).await;
        }
        let left = own.find(&db, json!({"words": "quidditch"})).await;
        assert!(
            left.lines.contains(" | tickets on Wat2Do: 40 left"),
            "{}",
            left.lines
        );
        run(
            &db,
            "UPDATE public.event_ticketing SET paused = true WHERE event_id = $1",
            own.event,
        )
        .await;
        let paused = own.find(&db, json!({"words": "quidditch"})).await;
        assert!(paused.lines.contains(" | tickets on Wat2Do: paused"));
    }

    #[tokio::test]
    async fn clubs_are_listed_without_words_as_their_page_orders_them() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let quiet: i32 = sqlx::query_scalar(
            "INSERT INTO public.clubs (club_name, school_id, categories, club_page, discord, \
                 created_at) \
             VALUES ('Archery', $1, '[\"Sports & Fitness\"]', 'https://example.com', \
                 'https://discord.gg/x', now() - interval '3 days') RETURNING id",
        )
        .bind(own.school.id)
        .fetch_one(&db)
        .await
        .unwrap();
        let all = own.find(&db, json!({"in": "clubs"})).await;
        let ids: Vec<i64> = all.clubs.iter().map(|club| club.id).collect();
        assert_eq!(ids, [own.club.into(), i64::from(quiet)], "{}", all.lines);
        assert!(
            all.lines
                .starts_with("2 of 2 clubs match, the most events first\n")
        );
        assert!(all.lines.contains(
            "| Archery | Instagram not known | Sports & Fitness | 0 events listed, 0 open roles \
             | website and Discord linked on its page | nothing coming up"
        ));
        let sports = own
            .find(&db, json!({"in": "clubs", "words": "fitness"}))
            .await;
        assert_eq!(sports.clubs[0].id, i64::from(quiet), "{}", sports.lines);
        let new = own.find(&db, json!({"in": "clubs", "show": "new"})).await;
        assert_eq!(new.clubs.len(), 1, "{}", new.lines);
        for narrowed in [json!({"show": "claimed"}), json!({"hosts": "university"})] {
            let mut search = narrowed;
            search["in"] = json!("clubs");
            assert_eq!(own.find(&db, search).await.count, 0);
        }
    }

    #[tokio::test]
    async fn the_event_or_club_whose_page_is_open_is_known_without_a_search() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let other = TestSchool::new(&db, "Quidditch").await;
        let state = state(&db);
        let here = async |path: String| {
            let page = Page::new(&path, None, None);
            own.site(&state, &page).here().await.unwrap()
        };
        let event = here(format!("/events/{}", own.event)).await.unwrap();
        assert_eq!(event.events, [own.event]);
        assert!(
            event
                .lines
                .contains(" | Quidditch Night | Quidditch Club | ")
        );
        let club = here(format!("/clubs/{}", own.club)).await.unwrap();
        assert!(club.club(own.club.into()).is_some(), "{}", club.lines);
        for elsewhere in [
            "/events".to_owned(),
            "/events/submit".to_owned(),
            format!("/events/{}", other.event),
            format!("/clubs/{}", other.club),
        ] {
            assert!(here(elsewhere.clone()).await.is_none(), "{elsewhere}");
        }
    }

    #[tokio::test]
    async fn a_closed_role_is_found_only_when_asked_for() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        sqlx::query("UPDATE public.positions SET deadline_date = '2026-01-09' WHERE id = $1")
            .bind(own.role)
            .execute(&db)
            .await
            .unwrap();
        let open = own.find(&db, json!({"in": "roles"})).await;
        assert_eq!(open.lines, "Nothing found.");
        let search = json!({"in": "roles", "past": true, "role_type": "executive"});
        let closed = own.find(&db, search).await;
        assert_eq!(
            closed.lines,
            format!(
                "1 found, showing 1\nposition {} | Quidditch President | Quidditch Club | \
                 executive | CLOSED | apply by Fri Jan 9, 2026 | 0 clicks | \
                 new in the last 24 hours\n   \
                 from the club's post: Plan our year",
                own.role
            )
        );
        let volunteers = json!({"in": "roles", "past": true, "role_type": "volunteer"});
        assert_eq!(own.find(&db, volunteers).await.lines, "Nothing found.");
    }

    #[tokio::test]
    async fn the_dates_of_a_role_are_its_deadline() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let closing = json!({"in": "roles", "from": "2030-01-03", "to": "2030-01-09"});
        let undated = own.find(&db, closing.clone()).await;
        assert_eq!(undated.count, 0, "nobody said when it closes");
        sqlx::query("UPDATE public.positions SET deadline_date = '2030-01-09' WHERE id = $1")
            .bind(own.role)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(own.find(&db, closing).await.positions, [own.role]);
        for elsewhere in [
            json!({"in": "roles", "to": "2030-01-08"}),
            json!({"in": "roles", "from": "2030-01-10"}),
        ] {
            assert_eq!(own.find(&db, elsewhere).await.count, 0);
        }
    }
}
