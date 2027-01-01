//! The career lists: every labelled career event and position a student can go
//! to or apply for, at every school: their own campus first, then what is
//! online or open to them elsewhere, then the rest, each soonest first.
//!
//! Left out are past, closed and cancelled ones, those of fraternities and
//! sororities, and those another school keeps for itself. Everything reads
//! the labels first, which are few, and only then the events and positions.

use axum::Json;
use axum::response::Response;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::{PgPool, Row};

use super::model::{
    CareerEvent, CareerEventsResponse, CareerLabels, CareerPosition, CareerPositionsResponse,
    OPEN_TO_OTHER_SCHOOLS, PremiumCounts, TOPIC_FILTERS,
};
use crate::api::cache_control;
use crate::api::errors::ApiError;
use crate::api::events::store::{events_by_ids, school_id, still_on_at, unlisted_event};
use crate::api::pagination::{Paginated, Pagination};
use crate::api::routes::positions::{
    OpenWindow, POSITION_COLUMNS, POSITION_JOINS, PositionResponse,
};
use crate::api::validation::{Length, Limits, QueryParams, Validator};
use crate::constants::{MAX_PAGE_NUMBER, MAX_SCHOOL_LENGTH, MAX_SEARCH_QUERY_LENGTH};
use crate::controlbox::PREMIUM;
use crate::db::read_with_retry;
use crate::ingestion::fetch::MEDIA_ID_EPOCH_MS;

/// The `career_labels.open_to` words that keep other schools' students out.
const KEPT_TO_ONE_SCHOOL: &[&str] = &["own_school", "members"];

const GREEK_LETTER: &str = r"\m(alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega)\M";

/// Societies one is elected to for good marks, which are no fraternities
/// although their names look the same.
const HONOUR_SOCIETY: &str = r"honou?rs? societ|\m(beta alpha psi|psi chi|tau beta pi|eta kappa nu|beta gamma sigma|phi beta kappa|phi kappa phi)\M";

/// Whether a club's name is that of a fraternity or sorority, professional ones
/// included: two Greek letters spelled out or written, or a council of them,
/// and no honour society.
fn fraternity(name: &str) -> String {
    format!(
        r"(({name} ~* '{GREEK_LETTER}.*{GREEK_LETTER}|fraternit|sororit|panhellenic|greek (life|council)|\mifc\M' OR {name} ~ '(^|[^Α-Ω])[Α-Ω]{{2,4}}($|[^Α-Ω])') AND {name} !~* '{HONOUR_SOCIETY}')"
    )
}

/// Career events `e` listed as still on or ahead, as a `FROM` and `WHERE`, with their
/// labels `l`, school `s`, club `c` and next start `next.starts`.
pub(super) fn career_events() -> String {
    format!(
        "public.career_labels l \
         JOIN public.events e ON e.id = l.item_id \
         JOIN public.schools s ON s.id = e.school_id AND NOT s.hidden \
         LEFT JOIN public.clubs c ON c.id = e.club_id \
         CROSS JOIN LATERAL (SELECT min(d.dtstart_utc) AS starts FROM public.event_dates d \
             WHERE d.event_id = e.id AND {}) next \
         WHERE l.kind = 'event' AND l.is_career AND NOT e.cancelled \
             AND next.starts IS NOT NULL AND NOT {} AND NOT {}",
        still_on_at("now()"),
        unlisted_event!("e"),
        fraternity("coalesce(c.club_name, e.club)"),
    )
}

/// When position `item` was posted: its Instagram post's shortcode is an id that
/// starts with the time (`MEDIA_ID_EPOCH_MS`). Anything else, when it was added.
pub fn posted_at(item: &str) -> String {
    format!(
        "coalesce(to_timestamp((((\
             'x' || encode(substring(decode(translate(substring({item}.source_url \
                 FROM 'instagram\\.com/(?:p|reel|tv)/([A-Za-z0-9_-]{{11}})'), '-_', '+/') || 'A', \
                 'base64') FROM 1 FOR 6), 'hex'))::bit(48)::bigint >> 5) \
             + {MEDIA_ID_EPOCH_MS}) / 1000.0), {item}.added_at)"
    )
}

/// Open career positions `p`, the same way: those the positions page has open
/// (`$now` and `$cutoff` are the placeholders of its `OpenWindow`), less those
/// whose text names a deadline that passed, or none in a post that is old.
pub(super) fn career_positions(now: &str, cutoff: &str) -> String {
    format!(
        "public.career_labels l \
         JOIN public.positions p ON p.id = l.item_id \
         JOIN public.schools s ON s.id = p.school_id AND NOT s.hidden \
         JOIN public.clubs c ON c.id = p.club_id \
         WHERE l.kind = 'position' AND l.is_career AND {} \
             AND (l.closes_on IS NULL OR l.closes_on >= ({now} AT TIME ZONE s.timezone)::date) \
             AND (coalesce(p.deadline_date, l.closes_on) IS NOT NULL \
                 OR {} > {now} - make_interval(days => {})) \
             AND NOT {}",
        OpenWindow::sql("p", now, cutoff),
        posted_at("p"),
        PREMIUM.undated_position_days,
        fraternity("c.club_name"),
    )
}

/// The label columns a row's `CareerLabels` is read from.
pub(super) const LABEL_COLUMNS: &str =
    "l.topics, l.exam, l.online, l.open_to, l.companies, l.company_role";

impl CareerLabels {
    pub(super) fn from_row(row: &sqlx::postgres::PgRow) -> Result<Self, ApiError> {
        Ok(Self {
            topics: row.try_get("topics")?,
            exam: row.try_get("exam")?,
            online: row.try_get("online")?,
            open_to: row.try_get("open_to")?,
            companies: row.try_get("companies")?,
            company_role: row.try_get("company_role")?,
        })
    }
}

/// The topics an event or position is listed under, some twice: its own and the
/// admission test it prepares for, with quant under finance too, the MCAT under
/// medicine and the LSAT under law.
pub(super) const LISTED_UNDER: &str = "(l.topics || l.exam \
    || CASE WHEN 'quant' = ANY(l.topics) THEN 'finance' END \
    || CASE l.exam WHEN 'mcat' THEN 'medicine' WHEN 'lsat' THEN 'law' END)";

/// Whose list it is.
#[derive(Debug, Clone, Copy)]
pub struct Reader {
    pub school_id: Option<i32>,
    pub is_member: bool,
}

/// What a list is narrowed to, and which page of it.
#[derive(Debug, Default)]
pub struct ListQuery {
    topic: Option<String>,
    online: bool,
    open: bool,
    school: Option<String>,
    search: Option<String>,
    page: i64,
}

impl ListQuery {
    pub fn events(query: &QueryParams) -> Result<Self, ApiError> {
        let mut check = Validator::default();
        let mut read = Self::shared(&mut check, query);
        read.online = check.query(query, "online").bool_or(false);
        read.open = check.query(query, "open").bool_or(false);
        check.finish()?;
        Ok(read)
    }

    pub fn positions(query: &QueryParams) -> Result<Self, ApiError> {
        let mut check = Validator::default();
        let read = Self::shared(&mut check, query);
        check.finish()?;
        Ok(read)
    }

    fn shared(check: &mut Validator, query: &QueryParams) -> Self {
        Self {
            topic: check.query(query, "topic").optional_choice(TOPIC_FILTERS),
            school: check
                .query(query, "school")
                .optional_string(Length::default().max(MAX_SCHOOL_LENGTH))
                .filter(|school| !school.trim().is_empty()),
            search: check
                .query(query, "q")
                .optional_string(Length::default().max(MAX_SEARCH_QUERY_LENGTH))
                .map(|search| search.trim().to_owned())
                .filter(|search| !search.is_empty()),
            page: check
                .query(query, "page")
                .int_or(1, Limits::default().ge(1).le(MAX_PAGE_NUMBER)),
            ..Self::default()
        }
    }

    fn pagination(&self) -> Pagination {
        Pagination {
            page: self.page,
            page_size: PREMIUM.page_size,
        }
    }

    /// How many of a page's items the reader gets. Without a membership: the
    /// first few of a list, and none of a search or of one school's, which
    /// would give away the whole list a few at a time.
    fn shown(&self, reader: Reader) -> i64 {
        if reader.is_member {
            PREMIUM.page_size
        } else if self.page == 1 && self.search.is_none() && self.school.is_none() {
            PREMIUM.free_items
        } else {
            0
        }
    }
}

/// The id of the school a list is narrowed to; no school has id 0.
pub(super) async fn narrowed_school(
    db: &PgPool,
    school: Option<&str>,
) -> Result<Option<i64>, ApiError> {
    match school {
        Some(school) => Ok(Some(school_id(db, school).await?.unwrap_or(0))),
        None => Ok(None),
    }
}

/// The `WHERE` of one reader's list, on placeholders `$1` to `$5`: their
/// school, `KEPT_TO_ONE_SCHOOL`, the topic, the school and the search. The place
/// is searched only when it is a real one: every "Google Meet" and "Microsoft
/// Teams" would answer a search for the company.
fn narrowed(item: &str, searched: &str) -> String {
    format!(
        "({item}.school_id = $1 OR l.open_to <> ALL($2)) \
         AND ($3::text IS NULL OR $3 = ANY({LISTED_UNDER})) \
         AND ($4::bigint IS NULL OR {item}.school_id = $4) \
         AND ($5::text IS NULL OR strpos(lower(concat_ws(' ', {searched}, \
             CASE WHEN l.online THEN NULL ELSE {item}.location END, s.name, s.slug, \
             array_to_string(l.companies, ' '))), lower($5)) > 0)"
    )
}

/// How far it is from the reader, on `$1` and `$6` (`OPEN_TO_OTHER_SCHOOLS`):
/// on their campus, somewhere they can come or apply to, or a school that does
/// not say whether they can.
fn distance(item: &str) -> String {
    format!(
        "CASE WHEN {item}.school_id = $1 THEN 0 \
         WHEN l.online OR l.open_to = ANY($6) THEN 1 ELSE 2 END"
    )
}

pub async fn events(db: &PgPool, reader: Reader, query: &ListQuery) -> Result<Response, ApiError> {
    let sql = format!(
        "WITH listed AS (SELECT e.id::bigint AS id, next.starts, {} AS distance, {LABEL_COLUMNS} \
             FROM {} AND {} AND (NOT $7 OR l.online) AND (NOT $8 OR l.open_to = ANY($6))), \
         page AS (SELECT listed.*, row_number() OVER (ORDER BY distance, starts, id) AS place \
             FROM listed ORDER BY distance, starts, id LIMIT $9 OFFSET $10) \
         SELECT (SELECT count(*) FROM listed) AS total, page.* \
         FROM (SELECT 1) one LEFT JOIN page ON true ORDER BY page.place",
        distance("e"),
        career_events(),
        narrowed("e", "e.title, coalesce(c.club_name, e.club)"),
    );
    let school_id = narrowed_school(db, query.school.as_deref()).await?;
    let pagination = query.pagination();
    let rows = read_with_retry(|| {
        sqlx::query(&sql)
            .bind(reader.school_id)
            .bind(KEPT_TO_ONE_SCHOOL)
            .bind(&query.topic)
            .bind(school_id)
            .bind(&query.search)
            .bind(OPEN_TO_OTHER_SCHOOLS)
            .bind(query.online)
            .bind(query.open)
            .bind(query.shown(reader))
            .bind(pagination.offset())
            .fetch_all(db)
    })
    .await?;
    let mut total = 0;
    let mut labelled = Vec::new();
    for row in &rows {
        total = row.try_get("total")?;
        if let Some(id) = row.try_get::<Option<i64>, _>("id")? {
            labelled.push((id, CareerLabels::from_row(row)?));
        }
    }
    let ids: Vec<i64> = labelled.iter().map(|(id, _)| *id).collect();
    let events = events_by_ids(db, &ids).await?;
    let items: Vec<CareerEvent<'_>> = labelled
        .into_iter()
        // One taken down between the two reads is left out.
        .filter_map(|(id, labels)| {
            Some(CareerEvent {
                event: events.get(&id)?.summary(),
                labels,
            })
        })
        .collect();
    let page = Paginated::new(items, total, pagination);
    Ok(cache_control::never(Json(CareerEventsResponse {
        items: page.items,
        total: page.total,
        page: page.page,
        total_pages: page.total_pages,
        locked: !reader.is_member,
    })))
}

pub async fn positions(
    db: &PgPool,
    reader: Reader,
    query: &ListQuery,
) -> Result<Response, ApiError> {
    const ORDER: &str =
        "distance, coalesce(closes_on, deadline_date), deadline_at, added_at DESC, id DESC";
    let sql = format!(
        "WITH listed AS (SELECT p.id, p.deadline_date, p.deadline_at, p.added_at, {} AS distance, \
                 l.closes_on, {LABEL_COLUMNS} \
             FROM {} AND {}), \
         page AS (SELECT listed.*, row_number() OVER (ORDER BY {ORDER}) AS place \
             FROM listed ORDER BY {ORDER} LIMIT $9 OFFSET $10) \
         SELECT (SELECT count(*) FROM listed) AS total, shown.* \
         FROM (SELECT 1) one LEFT JOIN (\
             SELECT l.place, l.closes_on, {LABEL_COLUMNS}, {POSITION_COLUMNS} \
             FROM page l JOIN public.positions p ON p.id = l.id {POSITION_JOINS}) shown ON true \
         ORDER BY shown.place",
        distance("p"),
        career_positions("$7", "$8"),
        narrowed("p", "p.title, c.club_name"),
    );
    let school_id = narrowed_school(db, query.school.as_deref()).await?;
    let pagination = query.pagination();
    let open = OpenWindow::now();
    let rows = read_with_retry(|| {
        sqlx::query(&sql)
            .bind(reader.school_id)
            .bind(KEPT_TO_ONE_SCHOOL)
            .bind(&query.topic)
            .bind(school_id)
            .bind(&query.search)
            .bind(OPEN_TO_OTHER_SCHOOLS)
            .bind(open.now)
            .bind(open.cutoff)
            .bind(query.shown(reader))
            .bind(pagination.offset())
            .fetch_all(db)
    })
    .await?;
    let mut total = 0;
    let mut items = Vec::new();
    for row in &rows {
        total = row.try_get("total")?;
        if row.try_get::<Option<i64>, _>("id")?.is_some() {
            items.push(CareerPosition {
                position: PositionResponse::from_row(row)?,
                closes_on: row.try_get("closes_on")?,
                labels: CareerLabels::from_row(row)?,
            });
        }
    }
    let page = Paginated::new(items, total, pagination);
    Ok(cache_control::never(Json(CareerPositionsResponse {
        items: page.items,
        total: page.total,
        page: page.page,
        total_pages: page.total_pages,
        locked: !reader.is_member,
    })))
}

#[derive(Deserialize)]
struct Counted {
    schools: i64,
    #[serde(flatten)]
    counts: PremiumCounts,
}

/// How many schools the lists cover, and what they hold for one student.
pub async fn counts(
    db: &PgPool,
    school_id: Option<i32>,
    now: DateTime<Utc>,
) -> Result<(i64, PremiumCounts), ApiError> {
    /// A `CareerEventCounts` of rows with `at_school`, `online` and `open`.
    const EVENT_COUNTS: &str = "json_build_object('total', count(*), \
        'at_school', count(*) FILTER (WHERE at_school), \
        'online', count(*) FILTER (WHERE NOT at_school AND online), \
        'open', count(*) FILTER (WHERE NOT at_school AND NOT online AND open))";
    let by_topic = |listed: &str, counts: &str| {
        format!(
            "(SELECT coalesce(json_object_agg(topic, listed), '{{}}') FROM (\
                 SELECT topic, {counts} AS listed FROM {listed}, \
                     LATERAL (SELECT DISTINCT unnest(topics) AS topic) under \
                 WHERE topic IS NOT NULL GROUP BY topic) topics)"
        )
    };
    let open = OpenWindow::at(now);
    let sql = format!(
        "WITH events AS MATERIALIZED (SELECT {LISTED_UNDER} AS topics, l.companies, l.online, \
                 l.open_to = ANY($3) AS open, e.school_id IS NOT DISTINCT FROM $1 AS at_school \
                 FROM {} AND (e.school_id = $1 OR l.open_to <> ALL($2))), \
             positions AS MATERIALIZED (SELECT {LISTED_UNDER} AS topics, l.companies FROM {} \
                 AND (p.school_id = $1 OR l.open_to <> ALL($2))) \
         SELECT json_build_object(\
             'schools', (SELECT count(*) FROM public.schools WHERE NOT hidden), \
             'events', (SELECT {EVENT_COUNTS} FROM events), \
             'events_by_topic', {}, \
             'positions', (SELECT count(*) FROM positions), \
             'positions_by_topic', {}, \
             'companies', (SELECT count(DISTINCT lower(company)) FROM \
                 (SELECT companies FROM events UNION ALL SELECT companies FROM positions) named, \
                 unnest(companies) company))",
        career_events(),
        career_positions("$4", "$5"),
        by_topic("events", EVENT_COUNTS),
        by_topic("positions", "count(*)"),
    );
    let sqlx::types::Json(counted): sqlx::types::Json<Counted> = read_with_retry(|| {
        sqlx::query_scalar(&sql)
            .bind(school_id)
            .bind(KEPT_TO_ONE_SCHOOL)
            .bind(OPEN_TO_OTHER_SCHOOLS)
            .bind(open.now)
            .bind(open.cutoff)
            .fetch_one(db)
    })
    .await?;
    Ok((counted.schools, counted.counts))
}
