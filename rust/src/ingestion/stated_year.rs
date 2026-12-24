//! The year an event's own page or address states.
//!
//! Listings often leave the year out, and a reader that takes "January 9" for the
//! next one to come lists last January's event a year late. A year stated for that
//! day wins: the event is then over, and is not listed.

use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate, TimeDelta};
use regex::Regex;
use url::Url;

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// "2027-01-09", "2027/1/9" and "20270109T1930".
static NUMBERS: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"\b(20\d\d)(?:[-/](\d{1,2})[-/](\d{1,2})|(\d\d)(\d\d)T\d{4})"));
/// "January 9th, 2027" and "Jan. 9 2027".
static MONTH_FIRST: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)\b(\p{L}{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b"));
/// "9 January 2027", "9 janvier 2027" and "1er février 2027".
static DAY_FIRST: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)\b(\d{1,2})(?:st|nd|rd|th|er)?\s+(\p{L}{3,9})\.?,?\s+(20\d\d)\b")
});
/// A date in an address, its day or not: "/2026/09/08", "2026-09". A year alone can be
/// a season's, a prize's or a class's, and says nothing about the day.
static ADDRESS: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"\b(20[2-9]\d)[-/](\d{1,2})\b(?:[-/](\d{1,2})\b)?"));
/// An address dated this long before its event can be the day it was announced.
const ANNOUNCED: TimeDelta = TimeDelta::days(180);

/// The month an English or French name, or its abbreviation, stands for.
fn month(name: &str) -> Option<u32> {
    const MONTHS: [&[&str]; 12] = [
        &["jan"],
        &["feb", "fév", "fev"],
        &["mar"],
        &["apr", "avr"],
        &["may", "mai"],
        &["jun", "juin"],
        &["jul", "juil"],
        &["aug", "aoû", "aou"],
        &["sep"],
        &["oct"],
        &["nov"],
        &["dec", "déc"],
    ];
    let name = name.to_lowercase();
    MONTHS
        .iter()
        .position(|starts| starts.iter().any(|start| name.starts_with(start)))
        .map(|index| index as u32 + 1)
}

/// The years `page` states for the day and month of `date`.
fn years_of_that_day(page: &str, date: NaiveDate) -> Vec<i32> {
    let number = |text: &str| text.parse::<u32>().ok();
    let numbers = NUMBERS.captures_iter(page).filter_map(|found| {
        let part = |one: usize, other: usize| found.get(one).or(found.get(other));
        Some((
            number(&found[1])?,
            number(part(2, 4)?.as_str())?,
            number(part(3, 5)?.as_str())?,
        ))
    });
    let month_first = MONTH_FIRST
        .captures_iter(page)
        .filter_map(|found| Some((number(&found[3])?, month(&found[1])?, number(&found[2])?)));
    let day_first = DAY_FIRST
        .captures_iter(page)
        .filter_map(|found| Some((number(&found[3])?, month(&found[2])?, number(&found[1])?)));
    numbers
        .chain(month_first)
        .chain(day_first)
        .filter(|(_, month, day)| (*month, *day) == (date.month(), date.day()))
        .map(|(year, _, _)| year as i32)
        .collect()
}

/// Whether each date in the address is of the year of `date`. A day not long before
/// it says nothing: many sites file an event under the day they announced it.
fn address_years(url: &str, date: NaiveDate) -> Vec<bool> {
    let Ok(url) = Url::parse(url) else {
        return Vec::new();
    };
    let address = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    ADDRESS
        .captures_iter(&address)
        .filter_map(|found| {
            let year: i32 = found[1].parse().ok()?;
            let part = |index: usize| found.get(index)?.as_str().parse::<u32>().ok();
            let day = NaiveDate::from_ymd_opt(year, part(2)?, part(3).unwrap_or(1))?;
            let announced = day <= date && date - day <= ANNOUNCED;
            (year == date.year() || !announced).then_some(year == date.year())
        })
        .collect()
}

/// Whether the event's address or its page puts `date` in another year.
pub fn is_another_year(url: &str, page: &str, date: NaiveDate) -> bool {
    let differ = |agree: Vec<bool>| !agree.is_empty() && !agree.contains(&true);
    let on_page = years_of_that_day(page, date)
        .into_iter()
        .map(|year| year == date.year())
        .collect();
    differ(address_years(url, date)) || differ(on_page)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn another(url: &str, page: &str, date: &str) -> bool {
        is_another_year(url, page, date.parse().unwrap())
    }

    #[test]
    fn a_date_in_the_address_wins() {
        for (path, date, is_another) in [
            // Both were listed a year late in 2026.
            (
                "su.ucalgary.example/calendar/2026-09-08",
                "2027-09-08",
                true,
            ),
            ("ssmu.example/events/2026-09-15?limit", "2027-09-15", true),
            (
                "su.ucalgary.example/calendar/2026-09-08",
                "2026-09-08",
                false,
            ),
            (
                "a.example/events/2026/01/05/winter-fair",
                "2027-01-09",
                true,
            ),
            // Announced in December for January.
            ("a.example/2026/12/15/winter-fair", "2027-01-09", false),
            ("a.example/2026/12/winter-fair", "2027-01-09", false),
            // Not a date.
            (
                "a.example/featuring-2026-nobel-laureate",
                "2027-01-22",
                false,
            ),
            ("a.example/class-of-2026-reunion", "2027-01-09", false),
            ("a.example/2026-2027-season/show", "2027-01-09", false),
            ("a.example/2026-27-season/show", "2027-01-09", false),
            ("a.example/events/6072", "2027-01-09", false),
        ] {
            assert_eq!(
                another(&format!("https://{path}"), "", date),
                is_another,
                "{path}"
            );
        }
    }

    #[test]
    fn a_year_the_page_states_for_that_day_wins() {
        let url = "https://a.example/winter-fair";
        for (page, is_another) in [
            ("Friday, January 9, 2026 at 7 pm. Copyright 2027", true),
            ("Jan. 9th 2026", true),
            ("9 janvier 2026", true),
            (r#"{"startDate":"2026-01-09T19:00"}"#, true),
            ("DTSTART:20260109T190000", true),
            ("January 9, 2027. Last held January 9, 2026", false),
            ("Tickets from December 1, 2026", false),
            ("Friday, January 9 at 7 pm", false),
        ] {
            assert_eq!(another(url, page, "2027-01-09"), is_another, "{page}");
        }
    }
}
