//! The company data: facts about career events and positions, for a company's
//! own programs. Never a caption, a description, a picture or an address: every
//! column a record is made of is named here, and an email address in one of
//! them is taken out.

use chrono::{DateTime, Utc};
use sqlx::postgres::PgRow;
use sqlx::{PgPool, Row};

use super::listing::{
    LABEL_COLUMNS, LISTED_UNDER, career_events, career_positions, narrowed_school,
};
use super::model::{
    CareerDataDate, CareerDataEvent, CareerDataEventsResponse, CareerDataPosition,
    CareerDataPositionsResponse, CareerLabels, CareerSchool, OPEN_TO, TOPIC_FILTERS,
};
use crate::api::errors::ApiError;
use crate::api::events::store::still_on_at;
use crate::api::routes::positions::OpenWindow;
use crate::api::routes::site_messages::address;
use crate::api::validation::{Length, Limits, QueryParams, Validator};
use crate::constants::{MAX_SCHOOL_LENGTH, MAX_SEARCH_QUERY_LENGTH};
use crate::controlbox::PREMIUM;
use crate::db::read_with_retry;
use crate::schools::frontend_url;

/// What stands where a club wrote an email address into a title or a place.
const NO_ADDRESS: &str = "(email address)";

/// What a request is narrowed to.
#[derive(Debug, Default)]
pub struct DataQuery {
    topic: Option<String>,
    school: Option<String>,
    online: Option<bool>,
    open_to: Option<String>,
    company: Option<String>,
    starts_after: Option<DateTime<Utc>>,
    starts_before: Option<DateTime<Utc>>,
    updated_after: Option<DateTime<Utc>>,
    /// The last id of the page before.
    cursor: i64,
}

impl DataQuery {
    pub fn events(query: &QueryParams) -> Result<Self, ApiError> {
        let mut check = Validator::default();
        let mut read = Self::shared(&mut check, query);
        read.starts_after = time(&mut check, query, "starts_after");
        read.starts_before = time(&mut check, query, "starts_before");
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
            online: check.query(query, "online").optional_bool(),
            open_to: check.query(query, "open_to").optional_choice(OPEN_TO),
            company: check
                .query(query, "company")
                .optional_string(Length::default().max(MAX_SEARCH_QUERY_LENGTH))
                .map(|company| company.trim().to_owned())
                .filter(|company| !company.is_empty()),
            updated_after: time(check, query, "updated_after"),
            cursor: check
                .query(query, "cursor")
                .int_or(0, Limits::default().ge(0)),
            ..Self::default()
        }
    }
}

fn time(check: &mut Validator, query: &QueryParams, name: &str) -> Option<DateTime<Utc>> {
    check
        .query(query, name)
        .optional_aware_datetime()
        .map(|time| time.to_utc())
}

/// The `WHERE` of a request, on placeholders `$1` to `$7`: the cursor, the
/// topic, the school, online, open_to, the company and `updated_after`.
fn narrowed(item: &str) -> String {
    format!(
        "{item}.id > $1 \
         AND ($2::text IS NULL OR $2 = ANY({LISTED_UNDER})) \
         AND ($3::bigint IS NULL OR {item}.school_id = $3) \
         AND ($4::boolean IS NULL OR l.online = $4) \
         AND ($5::text IS NULL OR l.open_to = $5) \
         AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM unnest(l.companies) company \
             WHERE strpos(lower(company), lower($6)) > 0)) \
         AND ($7::timestamptz IS NULL OR {} > $7)",
        updated_at(item)
    )
}

/// When a record last changed: the event or position, or its labels.
fn updated_at(item: &str) -> &'static str {
    if item == "e" {
        "greatest(e.added_at, e.last_source_changed_at, l.labelled_at)"
    } else {
        "greatest(p.updated_at, l.labelled_at)"
    }
}

fn events_sql(conditions: &str, order: &str) -> String {
    let ahead = still_on_at("now()");
    format!(
        "SELECT e.id::bigint AS id, e.title, e.location AS place, s.slug, s.name AS school, \
             s.timezone, coalesce(c.club_name, e.club) AS club, e.source_url, \
             {} AS updated_at, {LABEL_COLUMNS}, \
             ARRAY(SELECT d.dtstart_utc FROM public.event_dates d \
                 WHERE d.event_id = e.id AND {ahead} ORDER BY d.dtstart_utc, d.id) AS starts, \
             ARRAY(SELECT d.dtend_utc FROM public.event_dates d \
                 WHERE d.event_id = e.id AND {ahead} ORDER BY d.dtstart_utc, d.id) AS ends \
         FROM {} {conditions} ORDER BY {order}",
        updated_at("e"),
        career_events(),
    )
}

/// One page of career events, in the order they were listed.
pub async fn events(
    db: &PgPool,
    frontend: &str,
    query: &DataQuery,
) -> Result<CareerDataEventsResponse, ApiError> {
    let sql = events_sql(
        &format!(
            "AND {} AND (($8::timestamptz IS NULL AND $9::timestamptz IS NULL) OR EXISTS (\
                 SELECT 1 FROM public.event_dates d WHERE d.event_id = e.id AND {} \
                 AND ($8 IS NULL OR d.dtstart_utc >= $8) \
                 AND ($9 IS NULL OR d.dtstart_utc <= $9)))",
            narrowed("e"),
            still_on_at("now()"),
        ),
        "e.id LIMIT $10",
    );
    let school_id = narrowed_school(db, query.school.as_deref()).await?;
    let page_size = PREMIUM.data_api.page_size;
    let rows = read_with_retry(|| {
        sqlx::query(&sql)
            .bind(query.cursor)
            .bind(&query.topic)
            .bind(school_id)
            .bind(query.online)
            .bind(&query.open_to)
            .bind(&query.company)
            .bind(query.updated_after)
            .bind(query.starts_after)
            .bind(query.starts_before)
            .bind(page_size + 1)
            .fetch_all(db)
    })
    .await?;
    let mut data = rows
        .iter()
        .map(|row| event(row, frontend))
        .collect::<Result<Vec<_>, _>>()?;
    let next_cursor = cut_to_page(&mut data, page_size, |event| event.id);
    Ok(CareerDataEventsResponse { data, next_cursor })
}

/// One upcoming event, as filled in as there is, to show what a record looks like:
/// on one day, with an end, so the record stays short enough to read.
pub async fn sample(db: &PgPool, frontend: &str) -> Result<Option<CareerDataEvent>, ApiError> {
    let sql = events_sql(
        "",
        &format!(
            "(cardinality(l.companies) > 0)::int + (l.open_to <> 'unknown')::int \
                 + (e.source_url IS NOT NULL)::int + (btrim(e.location) <> '')::int \
                 + (SELECT (count(*) = 1 AND bool_and(d.dtend_utc IS NOT NULL))::int \
                     FROM public.event_dates d WHERE d.event_id = e.id AND {}) DESC, \
             next.starts, e.id LIMIT 1",
            still_on_at("now()"),
        ),
    );
    read_with_retry(|| sqlx::query(&sql).fetch_optional(db))
        .await?
        .map(|row| event(&row, frontend))
        .transpose()
}

/// One page of open career positions, in the order they were listed.
pub async fn positions(
    db: &PgPool,
    frontend: &str,
    query: &DataQuery,
) -> Result<CareerDataPositionsResponse, ApiError> {
    let sql = format!(
        "SELECT p.id, p.title, p.position_type, p.is_paid, p.deadline_date, p.deadline_at, l.closes_on, \
             p.location AS place, s.slug, s.name AS school, p.club_id, c.club_name AS club, \
             p.source_url, {} AS updated_at, {LABEL_COLUMNS} \
         FROM {} AND {} ORDER BY p.id LIMIT $10",
        updated_at("p"),
        career_positions("$8", "$9"),
        narrowed("p"),
    );
    let school_id = narrowed_school(db, query.school.as_deref()).await?;
    let open = OpenWindow::now();
    let page_size = PREMIUM.data_api.page_size;
    let rows = read_with_retry(|| {
        sqlx::query(&sql)
            .bind(query.cursor)
            .bind(&query.topic)
            .bind(school_id)
            .bind(query.online)
            .bind(&query.open_to)
            .bind(&query.company)
            .bind(query.updated_after)
            .bind(open.now)
            .bind(open.cutoff)
            .bind(page_size + 1)
            .fetch_all(db)
    })
    .await?;
    let mut data = rows
        .iter()
        .map(|row| position(row, frontend))
        .collect::<Result<Vec<_>, _>>()?;
    let next_cursor = cut_to_page(&mut data, page_size, |position| position.id);
    Ok(CareerDataPositionsResponse { data, next_cursor })
}

/// Take the one row past the page off, which says that another page follows
/// from the last one kept.
fn cut_to_page<T>(rows: &mut Vec<T>, page_size: i64, id: impl Fn(&T) -> i64) -> Option<String> {
    let page_size = usize::try_from(page_size).unwrap_or(usize::MAX);
    let more = rows.len() > page_size;
    rows.truncate(page_size);
    rows.last()
        .filter(|_| more)
        .map(|last| id(last).to_string())
}

fn without_addresses(text: &str) -> String {
    address::mask(text, NO_ADDRESS)
}

/// A text column without email addresses; none when there is nothing in it.
fn text(row: &PgRow, column: &str) -> Result<Option<String>, ApiError> {
    Ok(row
        .try_get::<Option<String>, _>(column)?
        .map(|text| without_addresses(text.trim()))
        .filter(|text| !text.is_empty()))
}

fn labels(row: &PgRow) -> Result<CareerLabels, ApiError> {
    let mut labels = CareerLabels::from_row(row)?;
    for company in &mut labels.companies {
        *company = without_addresses(company);
    }
    Ok(labels)
}

fn school(row: &PgRow) -> Result<CareerSchool, ApiError> {
    Ok(CareerSchool {
        slug: row.try_get("slug")?,
        name: row.try_get("school")?,
    })
}

fn event(row: &PgRow, frontend: &str) -> Result<CareerDataEvent, ApiError> {
    let id: i64 = row.try_get("id")?;
    let school = school(row)?;
    let starts: Vec<DateTime<Utc>> = row.try_get("starts")?;
    let ends: Vec<Option<DateTime<Utc>>> = row.try_get("ends")?;
    Ok(CareerDataEvent {
        id,
        title: text(row, "title")?.unwrap_or_default(),
        dates: starts
            .into_iter()
            .zip(ends)
            .map(|(starts_at, ends_at)| CareerDataDate { starts_at, ends_at })
            .collect(),
        timezone: row.try_get("timezone")?,
        place: text(row, "place")?,
        club: text(row, "club")?,
        labels: labels(row)?,
        url: format!(
            "{}/events/{id}",
            frontend_url(frontend, Some(&school.slug))?
        ),
        source_url: row.try_get("source_url")?,
        updated_at: row.try_get("updated_at")?,
        school,
    })
}

fn position(row: &PgRow, frontend: &str) -> Result<CareerDataPosition, ApiError> {
    let school = school(row)?;
    let club_id: i32 = row.try_get("club_id")?;
    Ok(CareerDataPosition {
        id: row.try_get("id")?,
        title: text(row, "title")?.unwrap_or_default(),
        position_type: row.try_get("position_type")?,
        is_paid: row.try_get("is_paid")?,
        deadline_date: row.try_get("deadline_date")?,
        deadline_at: row.try_get("deadline_at")?,
        closes_on: row.try_get("closes_on")?,
        place: text(row, "place")?,
        club: text(row, "club")?.unwrap_or_default(),
        labels: labels(row)?,
        url: format!(
            "{}/clubs/{club_id}",
            frontend_url(frontend, Some(&school.slug))?
        ),
        source_url: row.try_get("source_url")?,
        updated_at: row.try_get("updated_at")?,
        school,
    })
}
