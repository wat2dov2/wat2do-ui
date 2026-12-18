//! A campus partner's monthly report, `/campus-partner-reports/{token}`: whoever
//! holds the partner's report link reads it, as a page or printed to PDF.
//!
//! It is built only from what the product already records. The partner's clubs
//! are the clubs with an approved claim sent from its page, onboarded when that
//! claim was approved (the first, if a club has several); for each month, in
//! the school's own time, it counts the clubs onboarded, the events those clubs
//! listed or cohosted (`events.added_at`), the RSVPs to their events
//! (`user_going_events.going_at`) and the tickets checked in at their doors
//! (`tickets.checked_in_at`), and compares the month with the one before.

use std::sync::LazyLock;

use axum::Json;
use axum::extract::State;
use chrono::{DateTime, Datelike, Months, NaiveDate, Utc};
use regex::Regex;
use serde::Serialize;
use sqlx::Row;
use sqlx::postgres::PgRow;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{CAMPUS_PARTNER_NOT_FOUND, CampusPartnerResponse};
use crate::api::AppState;
use crate::api::errors::ApiError;
use crate::api::json;
use crate::api::validation::{Length, PathParams, QueryParams, Validator};
use crate::db::read_with_retry;

const MONTH_PATTERN: &str = r"^\d{4}-(0[1-9]|1[0-2])$";
static MONTH: LazyLock<Regex> = LazyLock::new(|| Regex::new(MONTH_PATTERN).expect("pattern"));
const MONTH_NOT_STARTED: &str = "That month has not started yet";

/// One month's numbers for a partner's clubs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, ToSchema)]
pub struct PartnerMonthTotals {
    /// Clubs whose claim from the partner's page was approved this month.
    pub clubs_onboarded: i64,
    /// Events the partner's clubs listed or cohosted.
    pub events_listed: i64,
    /// RSVPs (going) to those clubs' events.
    pub rsvps: i64,
    /// Tickets checked in at those clubs' events.
    pub check_ins: i64,
}

/// One of the partner's clubs and its month.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct PartnerClubActivity {
    pub club_id: i32,
    pub club_name: String,
    pub logo_url: Option<String>,
    /// When its claim from the partner's page was approved.
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub onboarded_at: DateTime<Utc>,
    pub events_listed: i64,
    pub rsvps: i64,
    pub check_ins: i64,
}

/// A partner's month.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CampusPartnerReportResponse {
    pub partner: CampusPartnerResponse,
    /// The month reported, `YYYY-MM`, in the school's time zone.
    pub month: String,
    /// The month the partner was added, the first a report can show.
    pub first_month: String,
    /// The month is still under way, so its numbers are month to date.
    pub month_to_date: bool,
    pub current: PartnerMonthTotals,
    /// The month before, for the change.
    pub previous: PartnerMonthTotals,
    /// The school's clubs on Wat2Do, and how many someone runs now.
    pub school_clubs: i64,
    pub school_clubs_claimed: i64,
    /// Every club the partner onboarded by the month's end, the most active
    /// first: most check-ins, then RSVPs, then events.
    pub clubs: Vec<PartnerClubActivity>,
}

/// The first days of the month before `month`, of `month` and of the month after.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonthWindows {
    pub previous: NaiveDate,
    pub start: NaiveDate,
    pub end: NaiveDate,
}

/// The windows of a `YYYY-MM` month.
pub fn month_windows(month: &str) -> Option<MonthWindows> {
    let start = NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d").ok()?;
    Some(MonthWindows {
        previous: start.checked_sub_months(Months::new(1))?,
        start,
        end: start.checked_add_months(Months::new(1))?,
    })
}

fn month_label(date: NaiveDate) -> String {
    format!("{:04}-{:02}", date.year(), date.month())
}

/// Each club the partner onboarded, as of when its approved claim was decided.
const ONBOARDED: &str = "onboarded AS ( \
     SELECT cc.club_id, min(cc.updated_at) AS onboarded_at FROM public.club_claims cc \
     WHERE cc.partner_id = $1 AND cc.status = 'approved' GROUP BY cc.club_id)";
/// An event `e` hosted or cohosted by the club `{club}`.
macro_rules! hosted_by {
    ($club:literal) => {
        concat!(
            "(e.club_id = ",
            $club,
            " OR ",
            $club,
            " = ANY(e.cohost_club_ids))"
        )
    };
}
/// An event `e` of a club onboarded before the window `w` ends.
const PARTNER_EVENT: &str = concat!(
    "EXISTS (SELECT 1 FROM onboarded o WHERE o.onboarded_at < w.hi AND ",
    hosted_by!("o.club_id"),
    ")"
);

/// A window's counts, for the windows `w` (`lo`, `hi`).
fn totals_columns() -> String {
    format!(
        "(SELECT count(*) FROM onboarded o WHERE o.onboarded_at >= w.lo AND o.onboarded_at < w.hi) \
             AS clubs_onboarded, \
         (SELECT count(*) FROM public.events e \
          WHERE e.added_at >= w.lo AND e.added_at < w.hi AND {PARTNER_EVENT}) AS events_listed, \
         (SELECT count(*) FROM public.user_going_events g JOIN public.events e ON e.id = g.event_id \
          WHERE g.going_at >= w.lo AND g.going_at < w.hi AND {PARTNER_EVENT}) AS rsvps, \
         (SELECT count(*) FROM public.tickets t JOIN public.events e ON e.id = t.event_id \
          WHERE t.checked_in_at >= w.lo AND t.checked_in_at < w.hi AND {PARTNER_EVENT}) AS check_ins"
    )
}

/// A club `c`'s counts in the window `w`.
const CLUB_COLUMNS: &str = concat!(
    "(SELECT count(*) FROM public.events e WHERE ",
    hosted_by!("c.id"),
    " AND e.added_at >= w.lo AND e.added_at < w.hi) AS events_listed, ",
    "(SELECT count(*) FROM public.user_going_events g JOIN public.events e ON e.id = g.event_id WHERE ",
    hosted_by!("c.id"),
    " AND g.going_at >= w.lo AND g.going_at < w.hi) AS rsvps, ",
    "(SELECT count(*) FROM public.tickets t JOIN public.events e ON e.id = t.event_id WHERE ",
    hosted_by!("c.id"),
    " AND t.checked_in_at >= w.lo AND t.checked_in_at < w.hi) AS check_ins"
);

impl PartnerMonthTotals {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            clubs_onboarded: row.try_get("clubs_onboarded")?,
            events_listed: row.try_get("events_listed")?,
            rsvps: row.try_get("rsvps")?,
            check_ins: row.try_get("check_ins")?,
        })
    }
}

impl PartnerClubActivity {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            club_id: row.try_get("club_id")?,
            club_name: row.try_get("club_name")?,
            logo_url: row.try_get("logo_url")?,
            onboarded_at: row.try_get("onboarded_at")?,
            events_listed: row.try_get("events_listed")?,
            rsvps: row.try_get("rsvps")?,
            check_ins: row.try_get("check_ins")?,
        })
    }
}

/// The partner a report token opens, with its school's time zone and id, the
/// month it was added and the school's current month.
struct ReportPartner {
    id: Uuid,
    partner: CampusPartnerResponse,
    school_id: i32,
    timezone: String,
    first_month: String,
    current_month: String,
}

async fn report_partner(db: &sqlx::PgPool, token: Uuid) -> Result<ReportPartner, ApiError> {
    let row = read_with_retry(|| {
        sqlx::query(
            "SELECT p.id, p.slug, p.name, p.kind, s.slug::text AS school, s.id AS school_id, \
                    s.timezone::text AS timezone, \
                    to_char(p.created_at AT TIME ZONE s.timezone, 'YYYY-MM') AS first_month, \
                    to_char(now() AT TIME ZONE s.timezone, 'YYYY-MM') AS current_month \
             FROM public.campus_partners p JOIN public.schools s ON s.id = p.school_id \
             WHERE p.report_token = $1",
        )
        .bind(token)
        .fetch_optional(db)
    })
    .await?
    .ok_or_else(|| ApiError::not_found(CAMPUS_PARTNER_NOT_FOUND))?;
    Ok(ReportPartner {
        id: row.try_get("id")?,
        partner: CampusPartnerResponse::from_row(&row)?,
        school_id: row.try_get("school_id")?,
        timezone: row.try_get("timezone")?,
        first_month: row.try_get("first_month")?,
        current_month: row.try_get("current_month")?,
    })
}

#[utoipa::path(
    get,
    path = "/campus-partner-reports/{token}",
    tag = "campus-partners",
    operation_id = "get_campus_partner_report_campus_partner_reports__token__get",
    summary = "Get Campus Partner Report",
    description = "Public to whoever holds the partner's report link: one month of its clubs, \
                   by default the school's current month.",
    params(
        ("token" = String, Path, format = Uuid),
        ("month" = Option<String>, Query, nullable, pattern = r"^\d{4}-(0[1-9]|1[0-2])$"),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CampusPartnerReportResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn get_campus_partner_report(
    State(state): State<AppState>,
    path: PathParams,
    query: QueryParams,
) -> Result<Json<CampusPartnerReportResponse>, ApiError> {
    let mut check = Validator::default();
    let token = check.path(&path, "token").uuid();
    let month =
        check
            .query(&query, "month")
            .optional_pattern(Length::default(), MONTH_PATTERN, &MONTH);
    check.finish()?;
    let partner = report_partner(&state.db, token).await?;
    let month = month.unwrap_or_else(|| partner.current_month.clone());
    // `YYYY-MM` compares as text in month order.
    if month > partner.current_month {
        return Err(ApiError::validation(MONTH_NOT_STARTED));
    }
    let windows = month_windows(&month)
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("month {month} has no windows")))?;
    Ok(Json(report(&state.db, partner, windows).await?))
}

async fn report(
    db: &sqlx::PgPool,
    partner: ReportPartner,
    windows: MonthWindows,
) -> Result<CampusPartnerReportResponse, ApiError> {
    // The windows' bounds are local midnights in the school's time zone.
    let totals_sql = format!(
        "WITH {ONBOARDED}, windows AS ( \
             SELECT w.name, w.lo::timestamp AT TIME ZONE $5 AS lo, w.hi::timestamp AT TIME ZONE $5 AS hi \
             FROM (VALUES ('previous', $2::date, $3::date), ('current', $3::date, $4::date)) \
                 AS w(name, lo, hi)) \
         SELECT w.name, {} FROM windows w",
        totals_columns()
    );
    let rows = read_with_retry(|| {
        sqlx::query(&totals_sql)
            .bind(partner.id)
            .bind(windows.previous)
            .bind(windows.start)
            .bind(windows.end)
            .bind(&partner.timezone)
            .fetch_all(db)
    })
    .await?;
    let (mut current, mut previous) =
        (PartnerMonthTotals::default(), PartnerMonthTotals::default());
    for row in &rows {
        let totals = PartnerMonthTotals::from_row(row)?;
        if row.try_get::<String, _>("name")? == "current" {
            current = totals;
        } else {
            previous = totals;
        }
    }
    let clubs_sql = format!(
        "WITH {ONBOARDED}, w AS ( \
             SELECT $2::date::timestamp AT TIME ZONE $4 AS lo, $3::date::timestamp AT TIME ZONE $4 AS hi) \
         SELECT c.id AS club_id, c.club_name::text AS club_name, c.logo_url::text AS logo_url, \
                o.onboarded_at, {CLUB_COLUMNS} \
         FROM onboarded o JOIN public.clubs c ON c.id = o.club_id CROSS JOIN w \
         WHERE o.onboarded_at < w.hi \
         ORDER BY check_ins DESC, rsvps DESC, events_listed DESC, c.club_name, c.id"
    );
    let club_rows = read_with_retry(|| {
        sqlx::query(&clubs_sql)
            .bind(partner.id)
            .bind(windows.start)
            .bind(windows.end)
            .bind(&partner.timezone)
            .fetch_all(db)
    })
    .await?;
    let clubs = club_rows
        .iter()
        .map(PartnerClubActivity::from_row)
        .collect::<Result<_, _>>()?;
    let school_sql = format!(
        "SELECT count(*) AS clubs, count(*) FILTER (WHERE {}) AS claimed \
         FROM public.clubs c WHERE c.school_id = $1 AND c.status = 'approved'",
        crate::api::events::store::claimed_club!("c")
    );
    let school = read_with_retry(|| {
        sqlx::query(&school_sql)
            .bind(partner.school_id)
            .fetch_one(db)
    })
    .await?;
    let month = month_label(windows.start);
    Ok(CampusPartnerReportResponse {
        month_to_date: month == partner.current_month,
        month,
        first_month: partner.first_month,
        partner: partner.partner,
        current,
        previous,
        school_clubs: school.try_get("clubs")?,
        school_clubs_claimed: school.try_get("claimed")?,
        clubs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn a_month_is_compared_with_the_one_before_across_years() {
        assert_eq!(
            month_windows("2026-12"),
            Some(MonthWindows {
                previous: day("2026-11-01"),
                start: day("2026-12-01"),
                end: day("2027-01-01"),
            })
        );
        assert_eq!(
            month_windows("2027-01").unwrap().previous,
            day("2026-12-01")
        );
        assert_eq!(month_label(day("2027-01-01")), "2027-01");
        assert_eq!(month_windows("2026-13"), None);
    }

    #[test]
    fn only_real_months_are_asked_for() {
        for month in ["2026-12", "2027-01", "1999-10"] {
            assert!(MONTH.is_match(month), "{month}");
        }
        for month in ["2026-1", "2026-00", "2026-13", "26-12", "2026-12-01", ""] {
            assert!(!MONTH.is_match(month), "{month}");
        }
    }

    #[test]
    fn every_count_is_scoped_to_its_window_and_the_partners_clubs() {
        let totals = totals_columns();
        for column in ["e.added_at", "g.going_at", "t.checked_in_at"] {
            assert!(totals.contains(&format!("{column} >= w.lo AND {column} < w.hi")));
            assert!(CLUB_COLUMNS.contains(&format!("{column} >= w.lo AND {column} < w.hi")));
        }
        assert_eq!(totals.matches(PARTNER_EVENT).count(), 3);
        assert!(PARTNER_EVENT.contains("o.onboarded_at < w.hi"));
        assert!(ONBOARDED.contains("cc.partner_id = $1 AND cc.status = 'approved'"));
    }
}
