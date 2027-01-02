//! The day or days of an event whose hour nobody gave.
//!
//! The database has no mark for it: such a date starts at local midnight and has no end, or
//! one at the end of a day (11:59 PM, or the midnight after it). Whatever tells a reader when
//! an event is asks here first, and then names the day alone: "12 AM" would be an hour nobody
//! gave. The website's twin is `daysWithoutHour` (`frontend/src/shared/utils/date.ts`), and
//! the change emails' is `_days_without_hour` (`backend/services/notifications/rendering.py`).

use chrono::{DateTime, NaiveDate, NaiveTime, Timelike};

use crate::time_zones::Tz;

/// The days a date without an hour is on, the last one included.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Days {
    pub first: NaiveDate,
    pub last: NaiveDate,
}

/// Whether nobody gave the hour a date starts at, read in its school's zone.
pub fn starts_without_hour(start: DateTime<Tz>) -> bool {
    start.time() == NaiveTime::MIN
}

/// The days of a date that has no hour, or `None` when its start or its end names one.
pub fn days_without_hour(start: DateTime<Tz>, end: Option<DateTime<Tz>>) -> Option<Days> {
    if !starts_without_hour(start) {
        return None;
    }
    let first = start.date_naive();
    let last = match end.filter(|end| *end > start) {
        None => first,
        Some(end) => match (end.hour(), end.minute()) {
            // Midnight ends the day before it.
            (0, 0) => end.date_naive().pred_opt()?,
            (23, 59) => end.date_naive(),
            _ => return None,
        },
    };
    Some(Days { first, last })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str, zone: &str) -> DateTime<Tz> {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .with_timezone(&zone.parse().unwrap())
    }

    fn days(start: &str, end: Option<&str>, zone: &str) -> Option<(String, String)> {
        days_without_hour(at(start, zone), end.map(|end| at(end, zone)))
            .map(|days| (days.first.to_string(), days.last.to_string()))
    }

    #[test]
    fn a_date_from_midnight_without_an_end_hour_is_its_days_alone() {
        let toronto = |start, end| days(start, end, "America/Toronto");
        let one = Some(("2027-01-15".to_owned(), "2027-01-15".to_owned()));
        assert_eq!(toronto("2027-01-15T05:00:00Z", None), one);
        // An end at the start, at 11:59 PM, or at the midnight that follows says no more.
        assert_eq!(
            toronto("2027-01-15T05:00:00Z", Some("2027-01-15T05:00:00Z")),
            one
        );
        assert_eq!(
            toronto("2027-01-15T05:00:00Z", Some("2027-01-16T04:59:00Z")),
            one
        );
        assert_eq!(
            toronto("2027-01-15T05:00:00Z", Some("2027-01-16T05:00:00Z")),
            one
        );
        assert_eq!(
            toronto("2027-01-27T05:00:00Z", Some("2027-02-03T05:00:00Z")),
            Some(("2027-01-27".to_owned(), "2027-02-02".to_owned()))
        );
    }

    #[test]
    fn a_given_hour_is_kept() {
        let toronto = |start, end| days(start, end, "America/Toronto");
        assert_eq!(toronto("2027-01-15T14:00:00Z", None), None);
        // Midnight to 3 AM, a party; and 11:59 PM, a deadline.
        assert_eq!(
            toronto("2027-01-15T05:00:00Z", Some("2027-01-15T08:00:00Z")),
            None
        );
        assert_eq!(toronto("2027-01-16T04:59:00Z", None), None);
        // Midnight in Toronto is the evening before in Vancouver.
        assert_eq!(
            days("2027-01-15T05:00:00Z", None, "America/Vancouver"),
            None
        );
    }
}
