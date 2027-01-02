//! What the AI can look up: one school's events, clubs and open roles, as the
//! public site lists them, answered as lines of text. The school is the page's
//! own, never one the AI names. The prompt was tested with this order, these
//! limits and these lines.

use std::collections::HashSet;
use std::fmt;
use std::sync::LazyLock;

use anyhow::Result;
use chrono::{DateTime, NaiveDate, Utc};
use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use utoipa::ToSchema;

use super::answer::in_any_case;
use super::cards::NextEvent;
use super::{address, matching};
use crate::api::events::store::listed_sql;
use crate::api::routes::positions::OpenWindow;
use crate::pyjson;
use crate::schools::School;
use crate::time_zones::Tz;

/// How far below the best match a listing may score and still be shown.
const CLOSE_TO_BEST: f64 = 0.45;
const CLUB_CLOSE_TO_BEST: f64 = 0.5;
/// How many lines a search shows.
const EVENTS_BY_WORDS: usize = 25;
const EVENTS_BY_DATE: usize = 70;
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
        }
    }

    /// Whether it also looks for events that were over before `today`, which the
    /// events page does not list.
    pub fn is_over(&self, today: NaiveDate) -> bool {
        let (_, to) = self.days();
        self.listing == Listing::Events && (self.past || to.is_some_and(|to| to < today))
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

/// Runs `search` over what `school`'s pages list at `now`.
pub async fn run(
    db: &PgPool,
    school: &School,
    search: &Search,
    now: DateTime<Utc>,
) -> Result<Found> {
    let now = now.with_timezone(&school.tz());
    match search.listing {
        Listing::Events => events(db, school, search, now).await,
        Listing::Clubs => clubs(db, school, search, now).await,
        Listing::Roles => roles(db, school, search, now).await,
    }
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
    registration: bool,
    sports_game: bool,
    competition: bool,
    employers_on_campus: bool,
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
    fn is_over(&self, now: DateTime<Tz>) -> bool {
        self.end.unwrap_or(self.start) < now
    }
}

impl ListedEvent {
    fn dates(&self, zone: Tz) -> Vec<Date> {
        self.starts
            .iter()
            .zip(&self.ends)
            .map(|(start, end)| Date {
                start: start.with_timezone(&zone),
                end: end.map(|end| end.with_timezone(&zone)),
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

    fn admitted_by(&self, search: &Search) -> bool {
        let is_of_kind = match search.kind {
            EventKind::Any => true,
            EventKind::Sports => self.sports_game,
            EventKind::Competition => self.competition,
            EventKind::Career => self.employers_on_campus || CAREER_TITLE.is_match(&self.title),
        };
        is_of_kind
            && (!search.free_food || !self.food().is_empty())
            && (!search.free_only || self.price == Some(0.0))
    }
}

/// The events `school`'s pages list, or those that one of `hosts` runs.
async fn listed_events(
    db: &PgPool,
    school: &School,
    hosts: Option<&[i32]>,
) -> sqlx::Result<Vec<ListedEvent>> {
    sqlx::query_as(&format!(
        "SELECT e.id::int8 AS id, e.title, e.club, \
             array_remove(e.club_id || e.cohost_club_ids, NULL) AS host_ids, e.cancelled, \
             e.location, e.price, e.food, e.registration, \
             e.sports_game IS TRUE AS sports_game, e.competition IS TRUE AS competition, \
             e.employers_on_campus IS TRUE AS employers_on_campus, e.category, e.description, \
             e.ingestion_source IN ('directory', 'campus_calendar') AS from_a_page, \
             ARRAY(SELECT d.dtstart_utc FROM public.event_dates d WHERE d.event_id = e.id \
                 ORDER BY d.dtstart_utc, d.id) AS starts, \
             ARRAY(SELECT d.dtend_utc FROM public.event_dates d WHERE d.event_id = e.id \
                 ORDER BY d.dtstart_utc, d.id) AS ends \
         FROM public.events e \
         WHERE e.school_id = $1 \
             AND ($2::int4[] IS NULL OR e.club_id = ANY($2) OR e.cohost_club_ids && $2) \
             AND {} \
         ORDER BY e.id",
        listed_sql()
    ))
    .bind(school.id)
    .bind(hosts)
    .fetch_all(db)
    .await
}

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

async fn events(db: &PgPool, school: &School, search: &Search, now: DateTime<Tz>) -> Result<Found> {
    let (Ok(from), Ok(to)) = (day(&search.from), day(&search.to)) else {
        return Ok(Found::nothing("That search did not work: check the dates."));
    };
    let words = matching::words(&search.words);
    let events = listed_events(db, school, None).await?;
    let mut hits = Vec::new();
    for event in events.iter().filter(|event| event.admitted_by(search)) {
        let score = if words.is_empty() {
            1.0
        } else {
            matching::score(
                &words,
                &lower(&[&event.title, &event.club]),
                &lower(&[
                    event.description.as_deref().unwrap_or_default(),
                    &event.location,
                    event.category.as_deref().unwrap_or_default(),
                ]),
            )
        };
        if score > 0.0 {
            let dates = event.dates(now.timezone());
            for date in asked_dates(&dates, (from, to), !words.is_empty(), search.past, now) {
                hits.push((score, date, event));
            }
        }
    }
    let shown = if words.is_empty() {
        hits.sort_by_key(|(_, date, _)| date.start);
        EVENTS_BY_DATE
    } else {
        let best = hits.iter().map(|hit| hit.0).fold(0.0, f64::max);
        hits.retain(|hit| hit.0 >= best * CLOSE_TO_BEST);
        // The best match first, then what is on soonest, then what was on last.
        hits.sort_by(|a, b| {
            let nearness = |date: &Date| (date.is_over(now), (date.start - now).abs());
            b.0.total_cmp(&a.0)
                .then_with(|| nearness(&a.1).cmp(&nearness(&b.1)))
        });
        EVENTS_BY_WORDS
    };
    if hits.is_empty() {
        return Ok(Found::nothing("Nothing found."));
    }
    // A weekly event is one event, however many of its dates match.
    let count = hits
        .iter()
        .map(|hit| hit.2.id)
        .collect::<HashSet<_>>()
        .len();
    let mut found = Found::listings(count, format!("{} found", hits.len()));
    if hits.len() > shown {
        found.lines += &format!(", showing {shown}: narrow the dates or words for the rest");
        hits.truncate(shown);
    }
    let all_in_full = hits.len() <= EVENTS_IN_FULL;
    for (place, (_, date, event)) in hits.iter().enumerate() {
        let in_full = all_in_full || (!words.is_empty() && place < BEST_EVENTS_IN_FULL);
        found.lines += &format!("\n{}", event_line(event, date, now, in_full));
        found.events.push(event.id);
        found
            .names
            .extend([event.title.clone(), event.club.clone()]);
    }
    Ok(found)
}

fn event_line(event: &ListedEvent, date: &Date, now: DateTime<Tz>, in_full: bool) -> String {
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
    line += if event.registration {
        " | sign-up needed"
    } else {
        " | no sign-up listed"
    };
    for (is_one, kind) in [
        (event.sports_game, "sports game"),
        (event.competition, "competition"),
        (event.employers_on_campus, "employers there"),
    ] {
        if is_one {
            line += &format!(" | {kind}");
        }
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

/// `Tue Nov 17, 2026, 4 PM to 6 PM (today)`.
fn when(date: &Date, now: DateTime<Tz>) -> String {
    let Date { start, end } = *date;
    let mut when = format!("{}, {}", start.format("%a %b %-d, %Y"), time(start));
    if let Some(end) = end.filter(|end| *end != start) {
        when += " to ";
        if end.date_naive() != start.date_naive() {
            when += &format!("{}, ", end.format("%a %b %-d, %Y"));
        }
        when += &time(end);
    }
    let days = (start.date_naive() - now.date_naive()).num_days();
    when += match days {
        _ if date.is_over(now) => " (OVER)",
        0 if start <= now => " (today, under way)",
        _ if start <= now => " (under way)",
        0 => " (today)",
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

#[derive(sqlx::FromRow)]
struct ListedClub {
    id: i32,
    club_name: String,
    ig: String,
    club_type: String,
    is_campus: bool,
}

async fn clubs(db: &PgPool, school: &School, search: &Search, now: DateTime<Tz>) -> Result<Found> {
    let words = matching::words(&search.words);
    let listed: Vec<ListedClub> = sqlx::query_as(
        "SELECT c.id, c.club_name, COALESCE(ltrim(btrim(c.ig), '@'), '') AS ig, c.club_type, \
             c.organizer_kind = 'campus' AS is_campus \
         FROM public.clubs c WHERE c.school_id = $1 AND c.status = 'approved' \
         ORDER BY c.club_name, c.id",
    )
    .bind(school.id)
    .fetch_all(db)
    .await?;
    // As the prompt counts them (`prompt::school_page`): an office is no club.
    let total = listed.iter().filter(|club| !club.is_campus).count();
    let mut hits: Vec<(f64, &ListedClub)> = listed
        .iter()
        .map(|club| {
            let handle = club.ig.replace(['_', '.'], " ");
            let name = lower(&[&club.club_name, &handle]);
            (matching::score(&words, &name, &club.club_type), club)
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
    hits.truncate(CLUBS);
    let ids: Vec<i32> = hits.iter().map(|(_, club)| club.id).collect();
    let events = listed_events(db, school, Some(&ids)).await?;
    for (_, club) in hits {
        let mut dates: Vec<(DateTime<Tz>, &ListedEvent)> = events
            .iter()
            .filter(|event| !event.cancelled && event.host_ids.contains(&club.id))
            .flat_map(|event| {
                event
                    .dates(now.timezone())
                    .into_iter()
                    .map(move |date| (date.start, event))
            })
            .collect();
        dates.sort_by_key(|(start, _)| *start);
        let handle = if club.ig.is_empty() {
            "not known".to_owned()
        } else {
            format!("@{}", tidy(&club.ig, 60))
        };
        found.lines += &format!(
            "\nclub {} | {} | Instagram {handle}",
            club.id,
            tidy(&club.club_name, 200)
        );
        let split = dates.partition_point(|(start, _)| *start <= now);
        found.clubs.push(FoundClub {
            id: club.id.into(),
            next_event: dates.get(split).map(|(start, event)| NextEvent {
                id: event.id,
                title: event.title.clone(),
                dtstart_utc: start.to_utc(),
            }),
        });
        let (label, date) = match (dates.get(split), dates[..split].last()) {
            (Some(next), _) => ("next", Some(next)),
            (None, last) => {
                found.lines += " | nothing coming up";
                ("last", last)
            }
        };
        if let Some((start, event)) = date {
            found.lines += &format!(
                " | {label}: #{} {}, {}",
                event.id,
                tidy(&event.title, 70),
                start.format("%a %b %-d, %Y")
            );
            found.events.push(event.id);
            found.names.push(event.title.clone());
        }
        found.names.push(club.club_name.clone());
    }
    Ok(found)
}

// ── Roles ───────────────────────────────────────────────────────────────

#[derive(sqlx::FromRow)]
struct ListedRole {
    id: i64,
    title: String,
    club: Option<String>,
    position_type: String,
    description: String,
    deadline_date: Option<NaiveDate>,
    is_paid: bool,
    is_open: bool,
}

async fn roles(db: &PgPool, school: &School, search: &Search, now: DateTime<Tz>) -> Result<Found> {
    let words = matching::words(&search.words);
    let open = OpenWindow::at(now.with_timezone(&Utc));
    let role_type = (search.role_type != RoleType::Any).then(|| json!(search.role_type));
    let listed: Vec<ListedRole> = sqlx::query_as(&format!(
        "SELECT * FROM (SELECT p.id, p.title, c.club_name AS club, p.position_type, \
             p.description, p.deadline_date, p.is_paid IS TRUE AS is_paid, \
             ({}) IS TRUE AS is_open, p.added_at \
             FROM public.positions p LEFT JOIN public.clubs c ON c.id = p.club_id \
             WHERE p.school_id = $1 AND ($4::text IS NULL OR p.position_type = $4)) role \
         WHERE role.is_open OR $5 \
         ORDER BY role.deadline_date NULLS LAST, role.added_at, role.id",
        OpenWindow::sql("p", "$2", "$3"),
    ))
    .bind(school.id)
    .bind(open.now)
    .bind(open.cutoff)
    .bind(role_type.as_ref().and_then(Value::as_str))
    .bind(search.past)
    .fetch_all(db)
    .await?;
    let mut hits: Vec<(f64, &ListedRole)> = listed
        .iter()
        .map(|role| {
            let name = lower(&[&role.title, role.club.as_deref().unwrap_or_default()]);
            let score = if words.is_empty() {
                1.0
            } else {
                matching::score(&words, &name, &role.description.to_lowercase())
            };
            (score, role)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    let best = hits.iter().map(|hit| hit.0).fold(0.0, f64::max);
    hits.retain(|hit| hit.0 >= best * CLOSE_TO_BEST);
    if hits.is_empty() {
        return Ok(Found::nothing("Nothing found."));
    }
    hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    let total = hits.len();
    hits.truncate(ROLES);
    let mut found = Found::listings(total, format!("{total} found, showing {}", hits.len()));
    let in_full = hits.len() <= ROLES_IN_FULL;
    for (_, role) in hits {
        found.lines += &format!("\n{}", role_line(role, in_full));
        found.names.push(role.title.clone());
        found.names.extend(role.club.clone());
        found.positions.push(role.id);
    }
    Ok(found)
}

fn role_line(role: &ListedRole, in_full: bool) -> String {
    let deadline = role
        .deadline_date
        .map_or("no deadline given".into(), |day| {
            day.format("%a %b %-d, %Y").to_string()
        });
    let mut line = format!(
        "position {} | {} | {} | {} | {} | apply by {deadline}",
        role.id,
        tidy(&role.title, 90),
        tidy(role.club.as_deref().unwrap_or_default(), 70),
        role.position_type,
        if role.is_open { "open" } else { "CLOSED" },
    );
    if role.is_paid {
        line += " | paid";
    }
    if in_full {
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
            ("2026-12-30T21:00", None, "Wed Dec 30, 2026, 4 PM (OVER)"),
            (
                "2027-01-06T15:00",
                Some("2027-01-06T15:00"),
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
            let answer =
                crate::api::routes::site_messages::answer::tests::searches_json(&[narrowed]);
            let search: Search = serde_json::from_value(answer["searches"][0].clone()).unwrap();
            run(db, &self.school, &search, Utc::now()).await.unwrap()
        }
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
             club {} | Quidditch Club | Instagram @Quidditch.club | next: #",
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
                 executive | CLOSED | apply by Fri Jan 9, 2026\n   \
                 from the club's post: Plan our year",
                own.role
            )
        );
        let volunteers = json!({"in": "roles", "past": true, "role_type": "volunteer"});
        assert_eq!(own.find(&db, volunteers).await.lines, "Nothing found.");
    }
}
