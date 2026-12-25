//! Varsity home games from an athletics site's iCalendar schedule.
//!
//! Most athletics sites run on Sidearm, whose schedule names each game
//! "<school> <sport> vs <opponent>" at home and "... at <opponent>" away, with
//! its place, its own page and its start in UTC, so no model reads it. A game
//! counts as home when it is a "vs" game played at one of the source's
//! `home_places`: neutral-site games are "vs" games too.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use regex::Regex;

use super::campus::{CampusEvent, Host, Organization};
use super::directories::{Counts, Source};
use crate::time_zones::Tz;

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// A finished game's result, before its name: "[W] ".
static RESULT: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\[[A-Z]\]\s*"));
/// "Hockey - Women", "Basketball (M)", "Wrestling - W".
static TRAILING_GENDER: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^(.+?)\s*(?:-\s*|\()(men|women|m|w)\)?$"));
/// An opponent that is really the meet's name.
static MEET: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)\b(classic|invite|invitational|open|tournament|championships?|meet|relays?|grand prix|preview|challenge|cup|festival|trials)\b",
    )
});
/// A campus whose own name holds the dash that otherwise starts a game's extras.
static DASHED_CAMPUS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"\b(Texas A&M) - (Commerce|Corpus Christi|International|Kingsville|San Antonio)\b")
});
static UNDECIDED: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\btb[adc]\b"));
static CALLED_OFF: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)\b(cancell?ed|postponed|annul[ée]e?|report[ée]e?)\b"));
/// "Guelph, ON, Gryphon Centre": the place after its city and region.
static CITY_FIRST: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[^,]*, [^,]+, (.+)$"));
/// "Toronto, Ont. (Mattamy Athletic Centre)".
static PLACE_IN_BRACKETS: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[^(]+\(([^(),]+)\)$"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| pattern(r"\s+"));

/// One entry of the schedule.
#[derive(Debug, Default)]
struct Entry {
    summary: String,
    place: String,
    page: String,
    details: String,
    starts: Option<DateTime<Utc>>,
    ends: Option<DateTime<Utc>>,
}

/// The entries of an iCalendar feed; one without a time of day has no start.
fn entries(calendar: &str, timezone: &Tz) -> Vec<Entry> {
    let unfolded = calendar
        .replace("\r\n", "\n")
        .replace("\n ", "")
        .replace("\n\t", "");
    let mut entries = Vec::new();
    let mut entry: Option<Entry> = None;
    for line in unfolded.lines() {
        match line {
            "BEGIN:VEVENT" => entry = Some(Entry::default()),
            "END:VEVENT" => entries.extend(entry.take()),
            _ => {
                let (Some(entry), Some((name, value))) = (entry.as_mut(), line.split_once(':'))
                else {
                    continue;
                };
                let (name, zone) = match name.split_once(';') {
                    Some((name, parameters)) => (
                        name,
                        parameters
                            .split(';')
                            .find_map(|parameter| parameter.strip_prefix("TZID=")),
                    ),
                    None => (name, None),
                };
                match name {
                    "SUMMARY" => entry.summary = text(value),
                    "LOCATION" => entry.place = text(value),
                    "DESCRIPTION" => entry.details = text(value),
                    "URL" => entry.page = text(value).replacen("http://", "https://", 1),
                    "DTSTART" => entry.starts = instant(value, zone, timezone),
                    "DTEND" => entry.ends = instant(value, zone, timezone),
                    _ => {}
                }
            }
        }
    }
    entries
}

/// An iCalendar text value as it reads.
fn text(value: &str) -> String {
    let plain = value
        .replace("\\n", " ")
        .replace("\\N", " ")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\");
    SPACES
        .replace_all(&htmlize::unescape(plain), " ")
        .trim()
        .to_owned()
}

/// A date-time in UTC ("...Z"), its own zone, or the school's.
fn instant(value: &str, zone: Option<&str>, timezone: &Tz) -> Option<DateTime<Utc>> {
    let local = |text: &str| NaiveDateTime::parse_from_str(text, "%Y%m%dT%H%M%S").ok();
    if let Some(utc) = value.strip_suffix('Z') {
        return Some(local(utc)?.and_utc());
    }
    let zone = zone.and_then(|zone| zone.parse().ok()).unwrap_or(*timezone);
    Some(
        zone.from_local_datetime(&local(value)?)
            .earliest()?
            .with_timezone(&Utc),
    )
}

/// "Hockey - Women" as "Women's Hockey".
fn sport_name(sport: &str) -> String {
    match TRAILING_GENDER.captures(sport) {
        Some(parts) => {
            let gender = match &parts[2].to_ascii_lowercase()[..1] {
                "m" => "Men's",
                _ => "Women's",
            };
            format!("{gender} {}", &parts[1])
        }
        None => sport.to_owned(),
    }
}

/// The venue, before or without its city.
fn venue(place: &str) -> String {
    let place = place.trim().trim_start_matches(',').trim();
    [&*CITY_FIRST, &*PLACE_IN_BRACKETS]
        .iter()
        .find_map(|form| form.captures(place))
        .map_or_else(|| place.to_owned(), |parts| parts[1].trim().to_owned())
}

/// Sports whose men's and women's teams train as one and share a page.
const SHARED: [&str; 8] = [
    "cross",
    "fencing",
    "rowing",
    "skiing",
    "squash",
    "swimming",
    "track",
    "wrestling",
];

/// The words of a sport or a team's name that tell teams apart, with the
/// abbreviations teams go by ("WBB", "T&F/XC") and the names some have for
/// their men's and women's teams written out.
pub(super) fn words(name: &str) -> HashSet<String> {
    name.to_lowercase()
        .replace(['\'', '\u{2019}'], "")
        .replace("t&f", "tf")
        .replace("golden bears", "men")
        .split(|letter: char| !letter.is_alphanumeric())
        .flat_map(|word| match word {
            "" | "and" | "ice" => vec![],
            "womens" | "pandas" | "martlets" => vec!["women"],
            "mens" => vec!["men"],
            "bball" => vec!["basketball"],
            "wbb" => vec!["women", "basketball"],
            "mbb" => vec!["men", "basketball"],
            "wvb" => vec!["women", "volleyball"],
            "mvb" => vec!["men", "volleyball"],
            "whky" => vec!["women", "hockey"],
            "mhky" => vec!["men", "hockey"],
            "swim" => vec!["swimming"],
            "dive" => vec!["diving"],
            "tf" => vec!["track", "field"],
            "xc" => vec!["cross", "country"],
            word => vec![word],
        })
        .map(str::to_owned)
        .collect()
}

/// The organization of the team that plays `sport`: the one named for every word
/// of it, or the one named for the sport alone when that can only be this team's:
/// the men's and women's teams share it, the other team has a page of its own, or
/// only this one plays here.
fn team<'a>(
    sport: &str,
    organizations: &'a [Organization],
    one_team: bool,
) -> Option<&'a Organization> {
    let sport = words(sport);
    let bare: HashSet<String> = sport
        .iter()
        .filter(|word| !matches!(word.as_str(), "men" | "women"))
        .cloned()
        .collect();
    // The shortest name: "Football" is the football team, not the sprint football team.
    let named = |wanted: &HashSet<String>, gendered: bool| {
        organizations
            .iter()
            .filter(|organization| organization.kind == "campus")
            .map(|organization| (words(&organization.name), organization))
            .filter(|(name, _)| {
                wanted.is_subset(name)
                    && (gendered || !(name.contains("men") || name.contains("women")))
            })
            .min_by_key(|(name, organization)| (name.len(), organization.id))
            .map(|(_, organization)| organization)
    };
    if bare.is_empty() {
        return None;
    }
    let gendered = bare.len() < sport.len();
    let other: HashSet<String> = sport
        .iter()
        .map(|word| match word.as_str() {
            "men" => "women".to_owned(),
            "women" => "men".to_owned(),
            word => word.to_owned(),
        })
        .collect();
    named(&sport, gendered).or_else(|| {
        let its_own = one_team
            || SHARED.iter().any(|shared| bare.contains(*shared))
            || named(&other, true).is_some();
        (gendered && its_own).then(|| named(&bare, false))?
    })
}

/// The home games of `calendar` that start between `now` and `horizon`, and how
/// many entries were left out, by reason.
pub fn home_games(
    calendar: &str,
    source: &Source,
    organizations: &[Organization],
    timezone: &Tz,
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
) -> (Vec<CampusEvent>, Counts) {
    let mut skipped = Counts::new();
    let mut skip = |reason: &str| *skipped.entry(reason.to_owned()).or_default() += 1;
    let feed_name = SPACES.replace_all(source.feed_name.trim(), " ");
    let mut games = Vec::new();
    for entry in entries(calendar, timezone) {
        let summary = RESULT.replace(&entry.summary, "");
        let summary = summary
            .strip_prefix(feed_name.as_ref())
            .unwrap_or(&summary)
            .trim();
        let Some((sport, rest)) = summary.split_once(" vs ") else {
            skip("away");
            continue;
        };
        // Sidearm's heading for what is no team's game.
        if sport.trim() == "General" {
            skip("no_sport");
            continue;
        }
        let Some(starts) = entry.starts else {
            skip("without_time");
            continue;
        };
        if starts < now || starts > horizon {
            skip("outside_window");
            continue;
        }
        if !source
            .home_places
            .iter()
            .any(|home| entry.place.contains(home.as_str()))
        {
            skip("not_at_home");
            continue;
        }
        if CALLED_OFF.is_match(&entry.summary) || CALLED_OFF.is_match(&entry.details) {
            skip("called_off");
            continue;
        }
        let rest = DASHED_CAMPUS.replace(rest, "$1-$2");
        let (opponent, extra) = rest.split_once(" - ").unwrap_or((&rest, ""));
        let opponent = opponent
            .trim_start_matches("X-")
            .trim_matches(|letter: char| letter == '*' || letter.is_whitespace());
        if opponent.is_empty() || UNDECIDED.is_match(opponent) {
            skip("opponent_undecided");
            continue;
        }
        // A meet's games between its guests: "Women's Water Polo vs Chapman vs. CSU Monterey Bay".
        if opponent.contains(" vs. ") {
            skip("two_other_teams");
            continue;
        }
        let sport = sport_name(sport.trim());
        let title = if MEET.is_match(opponent) {
            format!("{sport}: {opponent}")
        } else {
            format!("{sport} vs {opponent}")
        };
        let extra = extra
            .replace('*', "")
            .replace(" -- ", ", ")
            .trim()
            .to_owned();
        games.push((
            sport,
            extra,
            CampusEvent {
                url: entry.page,
                title,
                host: None,
                location: venue(&entry.place),
                description: String::new(),
                dates: vec![(starts, entry.ends.filter(|ends| *ends > starts))],
                price: None,
                registration: false,
            },
        ));
    }
    // Which of a sport's teams play here, to tell whose "Volleyball" page it is.
    let mut teams: HashMap<Vec<String>, HashSet<String>> = HashMap::new();
    let bare = |sport: &str| {
        let mut bare: Vec<String> = words(sport)
            .into_iter()
            .filter(|word| !matches!(word.as_str(), "men" | "women"))
            .collect();
        bare.sort();
        bare
    };
    for (sport, _, _) in &games {
        teams
            .entry(bare(sport))
            .or_default()
            .insert(sport.to_lowercase());
    }
    let games = games
        .into_iter()
        .map(|(sport, extra, mut game)| {
            let one_team = teams[&bare(&sport)].len() == 1;
            game.host = team(&sport, organizations, one_team)
                .map(Host::of)
                .or_else(|| source.default_host());
            let host = game.host.as_ref().map_or("The team", |host| &host.name);
            game.description = format!("{host} at home: {}.", game.title);
            if !extra.is_empty() {
                game.description.push_str(&format!(" {extra}."));
            }
            game
        })
        .collect();
    (games, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEDULE: &str = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20270109T003000Z\r\nDTEND:20270109T033000Z\r\n\
LOCATION:Guelph\\, ON, Gryphon Centre\r\nSUMMARY:University of Guelph Hockey - Women vs York Lions - * Agg\r\n ies Night *\r\n\
DESCRIPTION:Streaming\\nVideo\r\nURL:http://gryphons.example.ca/calendar.aspx?game_id=1&amp;sport_id=18\r\nEND:VEVENT\r\n";

    fn entry(starts: &str, place: &str, summary: &str) -> String {
        format!(
            "BEGIN:VEVENT\r\n{starts}\r\nLOCATION:{place}\r\nSUMMARY:{summary}\r\n\
URL:http://gryphons.example.ca/{}\r\nEND:VEVENT\r\n",
            summary.len()
        )
    }

    fn organization(id: i32, name: &str, kind: &str) -> Organization {
        Organization {
            id,
            name: name.to_owned(),
            kind: kind.to_owned(),
        }
    }

    fn read(calendar: &str) -> (Vec<CampusEvent>, Counts) {
        let source = Source {
            default_club: "Gryphon Athletics".into(),
            default_club_id: Some(1),
            feed_name: "University of Guelph".into(),
            home_places: vec!["Guelph".into()],
            ..Source::default()
        };
        let organizations = [
            organization(1, "Gryphon Athletics", "campus"),
            organization(2, "Guelph Gryphons Women\u{2019}s Hockey", "campus"),
            organization(3, "Guelph Gryphons Volleyball", "campus"),
            organization(4, "Gryphon Football", "campus"),
            organization(5, "Gryphon Sprint Football", "campus"),
            organization(6, "Basketball Men's Student Union", "student_gov"),
            organization(7, "Guelph Gryphons WBB", "campus"),
            organization(8, "Gryphons T&F/XC", "campus"),
            organization(9, "Gryphon Hockey", "campus"),
            organization(10, "Guelph Swim & Dive", "campus"),
        ];
        let at = |text: &str| text.parse::<DateTime<Utc>>().unwrap();
        home_games(
            calendar,
            &source,
            &organizations,
            &Tz::AMERICA_TORONTO,
            at("2026-12-24T05:00:00Z"),
            at("2027-01-23T05:00:00Z"),
        )
    }

    #[test]
    fn a_home_game_has_its_team_its_place_and_its_time() {
        let (games, skipped) = read(SCHEDULE);
        assert!(skipped.is_empty());
        let game = &games[0];
        assert_eq!(game.title, "Women's Hockey vs York Lions");
        assert_eq!(game.host.as_ref().unwrap().organization_id, Some(2));
        assert_eq!(game.location, "Gryphon Centre");
        assert_eq!(
            game.url,
            "https://gryphons.example.ca/calendar.aspx?game_id=1&sport_id=18"
        );
        assert!(game.description.ends_with("York Lions. Aggies Night."));
        let (starts, ends) = game.dates[0];
        assert_eq!(starts.to_rfc3339(), "2027-01-09T00:30:00+00:00");
        assert_eq!(ends.unwrap().to_rfc3339(), "2027-01-09T03:30:00+00:00");
    }

    #[test]
    fn only_games_played_at_home_with_a_time_and_an_opponent_count() {
        let game = |place, summary| entry("DTSTART:20270110T000000Z", place, summary);
        let calendar = [
            game(
                "London, ON, Alumni Hall",
                "University of Guelph Hockey - Men at Western",
            ),
            game(
                "Tempe, Ariz.",
                "University of Guelph Hockey - Men vs Boston - Desert Cup",
            ),
            game("Guelph, ON", "University of Guelph Hockey - Men vs TBD"),
            game(
                "Guelph, ON",
                "University of Guelph Water Polo - Women vs Chapman vs. CSU Monterey Bay",
            ),
            game(
                "Guelph, ON",
                "University of Guelph Hockey - Men vs Brock - POSTPONED",
            ),
            entry(
                "DTSTART;VALUE=DATE:20270110",
                "Guelph, ON",
                "University of Guelph Curling vs Brock",
            ),
            entry(
                "DTSTART:20270301T000000Z",
                "Guelph, ON",
                "University of Guelph Curling vs Trent",
            ),
        ]
        .concat();
        let (games, skipped) = read(&calendar);
        assert!(games.is_empty(), "{games:?}");
        let expected = [
            "away",
            "called_off",
            "not_at_home",
            "opponent_undecided",
            "outside_window",
            "two_other_teams",
            "without_time",
        ];
        assert_eq!(skipped.keys().collect::<Vec<_>>(), expected);
    }

    #[test]
    fn a_dash_starts_the_extras_unless_it_is_in_the_campuss_name() {
        let game = |rest: &str| {
            let summary = format!("University of Guelph Hockey - Men vs {rest}");
            let calendar = entry("DTSTART:20270110T000000Z", "Guelph, ON", &summary);
            let (mut games, _) = read(&calendar);
            let game = games.remove(0);
            (game.title, game.description)
        };
        let (title, _) = game("Texas A&M - Corpus Christi");
        assert_eq!(title, "Men's Hockey vs Texas A&M-Corpus Christi");
        let (title, description) = game("Tulsa - Small Business Night / Coaches vs. Cancer");
        assert_eq!(title, "Men's Hockey vs Tulsa");
        assert!(description.ends_with("Tulsa. Small Business Night / Coaches vs. Cancer."));
    }

    #[test]
    fn a_game_without_its_teams_page_is_the_athletics_departments() {
        let hosts = |summaries: &[&str]| -> Vec<Option<i32>> {
            let calendar: String = summaries
                .iter()
                .map(|summary| {
                    let summary = format!("University of Guelph {summary} vs Brock");
                    entry("DTSTART:20270110T000000Z", "Guelph, ON", &summary)
                })
                .collect();
            let games = read(&calendar).0;
            games
                .iter()
                .map(|game| game.host.as_ref().unwrap().organization_id)
                .collect()
        };
        // The union is no team; "Volleyball" is one team's page only when just one team plays here.
        assert_eq!(hosts(&["Basketball (M)", "Football"]), [Some(1), Some(4)]);
        assert_eq!(hosts(&["Women's Volleyball"]), [Some(3)]);
        assert_eq!(
            hosts(&["Basketball - Women", "Track and Field"]),
            [Some(7), Some(8)]
        );
        assert_eq!(
            hosts(&["Women's Volleyball", "Men's Volleyball"]),
            [Some(1), Some(1)]
        );
        // The women's hockey team has its own page, so the other one is the men's.
        assert_eq!(
            hosts(&["Hockey - Women", "Hockey - Men"]),
            [Some(2), Some(9)]
        );
        assert_eq!(
            hosts(&["Men's Swimming and Diving", "Women's Swimming & Diving"]),
            [Some(10), Some(10)]
        );
        assert_eq!(
            hosts(&["Martlets Basketball", "Golden Bears Volleyball"]),
            [Some(7), Some(3)]
        );
        assert_eq!(hosts(&["General"]), []);
    }

    #[test]
    fn names_and_places_read_the_way_people_say_them() {
        for (written, said) in [
            ("Hockey - Women", "Women's Hockey"),
            ("Basketball (M)", "Men's Basketball"),
            ("Wrestling - W", "Women's Wrestling"),
            ("Women's Ice Hockey", "Women's Ice Hockey"),
            ("Track and Field", "Track and Field"),
        ] {
            assert_eq!(sport_name(written), said);
        }
        for (written, said) in [
            (
                "Toronto, Ont. (Mattamy Athletic Centre)",
                "Mattamy Athletic Centre",
            ),
            (
                "Love Competition Hall (Montreal, QC)",
                "Love Competition Hall (Montreal, QC)",
            ),
            (", Haas Pavilion", "Haas Pavilion"),
            (
                "Vancouver, B.C., War Memorial Gymnasium",
                "War Memorial Gymnasium",
            ),
            ("Ann Arbor, Mich.", "Ann Arbor, Mich."),
        ] {
            assert_eq!(venue(written), said);
        }
        let meet = "University of Guelph Track and Field vs Can Am Classic";
        let (games, _) = read(&entry("DTSTART:20270110T000000Z", "Guelph, ON", meet));
        assert_eq!(games[0].title, "Track and Field: Can Am Classic");
    }
}
