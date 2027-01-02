//! The filtered feed's in-memory steps (`event_query._dedup_candidates_keeping_earliest`,
//! `_filter_candidates`, `_sort_candidates`): Postgres hands over the first
//! occurrence rows in feed order, and these steps decide membership and order
//! exactly as Python did.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, Utc, Weekday};

use crate::text::{casefold, python_strip, python_word};
use crate::time_zones::Tz;

/// The event fields the in-memory filters and sorts read.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
pub struct CandidateEvent {
    pub id: i64,
    pub title: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub club: Option<String>,
    pub ig_handle: Option<String>,
    /// The host club's Instagram handle.
    #[serde(default)]
    pub club_ig: Option<String>,
    /// The cohosting clubs, which the search reads as the site does.
    #[serde(default)]
    pub cohosts: Vec<SearchCohost>,
    pub food: Option<serde_json::Value>,
    /// The companies its post or poster names.
    #[serde(default)]
    pub companies: Vec<String>,
    pub price: Option<f64>,
    /// Microseconds since the epoch.
    pub added_at: Option<i64>,
    /// The event's school's IANA zone.
    pub timezone: Option<String>,
}

/// A cohosting club's searchable name and handle.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
pub struct SearchCohost {
    pub club_name: Option<String>,
    pub ig: Option<String>,
}

/// One scanned occurrence row: the event and its start.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScannedRow {
    pub event_id: i64,
    pub dtstart_utc: DateTime<Utc>,
}

/// `_EventCandidate`: an event, its earliest scanned start and the weekdays it falls on.
#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    pub event: CandidateEvent,
    pub earliest_dtstart: Option<DateTime<Utc>>,
    pub weekdays: HashSet<&'static str>,
}

/// `strftime("%A")` in the school's zone; an unknown zone stays in UTC.
pub fn weekday(value: DateTime<Utc>, timezone: Option<&str>) -> &'static str {
    let day = match timezone
        .filter(|zone| !zone.is_empty())
        .and_then(|zone| zone.parse::<Tz>().ok())
    {
        Some(zone) => value.with_timezone(&zone).weekday(),
        None => value.weekday(),
    };
    match day {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}

/// `_dedup_candidates_keeping_earliest`: one candidate per event in first-seen
/// order with its earliest scanned start, stopping at `cap` events (later rows
/// then add no weekdays). A newest-first scan sees an event's latest start
/// first, so the earliest is the smallest start seen, not the first.
pub fn dedup(
    rows: &[ScannedRow],
    events: &HashMap<i64, CandidateEvent>,
    cap: usize,
) -> Vec<Candidate> {
    let mut index: HashMap<i64, usize> = HashMap::new();
    let mut ordered: Vec<Candidate> = Vec::new();
    for row in rows {
        let Some(event) = events.get(&row.event_id) else {
            continue;
        };
        let day = weekday(row.dtstart_utc, event.timezone.as_deref());
        if let Some(&position) = index.get(&row.event_id) {
            let candidate = &mut ordered[position];
            candidate.weekdays.insert(day);
            candidate.earliest_dtstart = candidate.earliest_dtstart.min(Some(row.dtstart_utc));
            continue;
        }
        index.insert(row.event_id, ordered.len());
        ordered.push(Candidate {
            event: event.clone(),
            earliest_dtstart: Some(row.dtstart_utc),
            weekdays: HashSet::from([day]),
        });
        if ordered.len() >= cap {
            break;
        }
    }
    ordered
}

/// The in-memory filters (`_filter_candidates`).
#[derive(Debug, Default)]
pub struct Filters<'a> {
    /// Already sanitized (`sanitize_postgrest_value`); empty means none.
    pub search: &'a str,
    pub locations: &'a [String],
    pub foods: &'a [String],
    pub days: &'a [String],
    pub has_food: bool,
}

/// The text the search reads, the fields the site's search reads
/// (`searchService.eventSearchNames`): title, host club and its handles,
/// cohosts and theirs, description, location, the food named in text and the
/// companies its post or poster names.
/// `store::ascii_search_document` reads the same fields in Postgres.
fn search_fields(event: &CandidateEvent) -> Vec<String> {
    let food: Vec<String> = match &event.food {
        Some(serde_json::Value::String(text)) => vec![text.clone()],
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    };
    [
        &event.title,
        &event.club,
        &event.ig_handle,
        &event.club_ig,
        &event.description,
        &event.location,
    ]
    .into_iter()
    .flatten()
    .cloned()
    .chain(
        event
            .cohosts
            .iter()
            .flat_map(|cohost| [&cohost.club_name, &cohost.ig])
            .flatten()
            .cloned(),
    )
    .chain(food)
    .chain(event.companies.iter().cloned())
    .collect()
}

/// Python's `str(value)` for a JSON value inside `food`.
fn python_str(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Null => "None".to_owned(),
        serde_json::Value::Bool(flag) => if *flag { "True" } else { "False" }.to_owned(),
        other => other.to_string(),
    }
}

fn truthy_food(food: &Option<serde_json::Value>) -> bool {
    match food {
        None | Some(serde_json::Value::Null) => false,
        Some(serde_json::Value::Array(items)) => !items.is_empty(),
        Some(serde_json::Value::String(text)) => !text.is_empty(),
        Some(serde_json::Value::Object(map)) => !map.is_empty(),
        Some(serde_json::Value::Bool(flag)) => *flag,
        Some(serde_json::Value::Number(number)) => number.as_f64() != Some(0.0),
    }
}

/// `re.sub(r"[\W_]", "", text)`: letters and digits only.
fn compact(text: &str) -> String {
    text.chars()
        .filter(|character| *character != '_' && python_word(*character))
        .collect()
}

/// Whether `text` holds `letters` inside one word, or across several from where one starts:
/// "Workshop if you can" holds "shop" and "workshopif", but not "shopif".
/// The website's twin is `holdsLetters` (`frontend/src/shared/utils/textSearch.ts`).
fn holds_letters(text: &str, letters: &str) -> bool {
    let joined = compact(text);
    let mut rest = joined.as_str();
    joined.contains(letters)
        && text
            .split(|character| character == '_' || !python_word(character))
            .any(|word| {
                let starts_here = rest.starts_with(letters);
                rest = &rest[word.len()..];
                starts_here || word.contains(letters)
            })
}

fn matches_search(event: &CandidateEvent, search: &str) -> bool {
    if search.is_empty() {
        return true;
    }
    let letters = compact(search);
    search_fields(event).into_iter().any(|value| {
        let folded = casefold(&value);
        if letters.is_empty() {
            folded.contains(search)
        } else {
            holds_letters(&folded, &letters)
        }
    })
}

/// [`matches_search`] for the admin lists, as the regular expressions `search_text` must all
/// match (`~*`): first the letters and digits of `search` in order, whatever punctuation or
/// spaces stand between them, then the same inside one word or from the start of one. The
/// second one is slower, so Postgres asks it only about what the first one finds.
/// A search of punctuation alone is looked for as it was typed.
pub fn search_patterns(search: &str) -> Option<Vec<String>> {
    let search = python_strip(search);
    let letters = compact(search);
    if letters.is_empty() {
        let typed: String = search
            .chars()
            .map(|character| format!("\\{character}"))
            .collect();
        return (!typed.is_empty()).then(|| vec![typed]);
    }
    let apart: Vec<String> = letters.chars().map(String::from).collect();
    let apart = apart.join(r"[\W_]*");
    let from_a_start = format!(r"{letters}|(?:^|[\W_]){apart}");
    Some(vec![apart, from_a_start])
}

/// The non-ASCII characters whose case folding leaves ASCII letters or digits
/// in the compact search text, and those letters. Every other non-ASCII
/// character adds no ASCII to it, which `ascii_search_text` relies on.
pub const CASEFOLDS_TO_ASCII: [(char, &str); 19] = [
    ('ß', "ss"),
    ('İ', "i"),
    ('ŉ', "n"),
    ('ſ', "s"),
    ('ǰ', "j"),
    ('ẖ', "h"),
    ('ẗ', "t"),
    ('ẘ', "w"),
    ('ẙ', "y"),
    ('ẚ', "a"),
    ('ẞ', "ss"),
    ('\u{212A}', "k"), // KELVIN SIGN
    ('ﬀ', "ff"),
    ('ﬁ', "fi"),
    ('ﬂ', "fl"),
    ('ﬃ', "ffi"),
    ('ﬄ', "ffl"),
    ('ﬅ', "st"),
    ('ﬆ', "st"),
];

/// What Postgres can check before the in-memory search: the ASCII letters and
/// digits of the compact folded search, or `None` when it has none.
///
/// Any event `matches_search` keeps has these characters, in this order and
/// side by side, in the ASCII letters and digits of its folded text (a match
/// on the folded text is also a match on its compact form, and dropping the
/// non-ASCII characters on both sides keeps the match whole). So narrowing the
/// scan by them never loses a match, and the scan's row limit then counts only
/// candidates instead of every occurrence in the window.
pub fn ascii_search_text(search: &str) -> Option<String> {
    let text: String = compact(&casefold(search))
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    (!text.is_empty()).then_some(text)
}

/// `_filter_candidates`.
pub fn filter(candidates: Vec<Candidate>, filters: &Filters<'_>) -> Vec<Candidate> {
    let search = casefold(filters.search);
    let locations: Vec<String> = filters
        .locations
        .iter()
        .map(|location| casefold(python_strip(location)))
        .filter(|location| !location.is_empty())
        .collect();
    let foods: HashSet<String> = filters
        .foods
        .iter()
        .map(|food| casefold(python_strip(food)))
        .filter(|food| !food.is_empty())
        .collect();
    let days: HashSet<String> = filters
        .days
        .iter()
        .filter(|day| !python_strip(day).is_empty())
        .map(|day| casefold(day))
        .collect();
    candidates
        .into_iter()
        .filter(|candidate| {
            let event = &candidate.event;
            matches_search(event, &search)
                && (locations.is_empty() || {
                    let value = casefold(event.location.as_deref().unwrap_or_default());
                    locations
                        .iter()
                        .all(|location| value.contains(location.as_str()))
                })
                && (foods.is_empty() || {
                    let items: Vec<String> = match &event.food {
                        Some(serde_json::Value::String(text)) => vec![casefold(text)],
                        Some(serde_json::Value::Array(items)) => items
                            .iter()
                            .map(|item| casefold(&python_str(item)))
                            .collect(),
                        _ => Vec::new(),
                    };
                    foods
                        .iter()
                        .all(|query| items.iter().any(|item| item.contains(query.as_str())))
                })
                && (days.is_empty() || {
                    let weekdays: HashSet<String> =
                        candidate.weekdays.iter().map(|day| casefold(day)).collect();
                    days.is_subset(&weekdays)
                })
                && (!filters.has_food || truthy_food(&event.food))
        })
        .collect()
}

/// A sort key: the primary value, then the event id.
#[derive(Debug, PartialEq, PartialOrd)]
enum Primary {
    Text(String),
    Number(f64),
    Instant(i64),
}

/// `_sort_candidates`: Python's stable sort (reversed for `desc`) by
/// `(value, id)`; a missing date sorts last ascending and first descending.
pub fn sort(candidates: &mut [Candidate], sort_by: &str, descending: bool) {
    let missing = if descending { i64::MIN } else { i64::MAX };
    let key = |candidate: &Candidate| -> (Primary, i64) {
        let event = &candidate.event;
        let primary = match sort_by {
            "title" => Primary::Text(casefold(event.title.as_deref().unwrap_or_default())),
            "location" => Primary::Text(casefold(event.location.as_deref().unwrap_or_default())),
            "price" => Primary::Number(event.price.unwrap_or(0.0)),
            "added_at" => Primary::Instant(event.added_at.unwrap_or(missing)),
            _ => Primary::Instant(
                candidate
                    .earliest_dtstart
                    .map_or(missing, |start| start.timestamp_micros()),
            ),
        };
        (primary, event.id)
    };
    candidates.sort_by(|left, right| {
        let (left, right) = (key(left), key(right));
        let order = left
            .partial_cmp(&right)
            .unwrap_or(std::cmp::Ordering::Equal);
        if descending { order.reverse() } else { order }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;

    fn event(id: i64) -> CandidateEvent {
        CandidateEvent {
            id,
            ..CandidateEvent::default()
        }
    }

    fn candidate(event: CandidateEvent, weekdays: &[&'static str]) -> Candidate {
        Candidate {
            event,
            earliest_dtstart: None,
            weekdays: weekdays.iter().copied().collect(),
        }
    }

    #[test]
    fn weekday_uses_the_school_zone() {
        // test_weekday_filter_uses_school_timezone_not_occurrence_hint
        let start = Utc.with_ymd_and_hms(2026, 9, 15, 5, 30, 0).unwrap();
        assert_eq!(weekday(start, Some("America/Edmonton")), "Monday");
        assert_eq!(weekday(start, Some("Not/AZone")), "Tuesday");
        assert_eq!(weekday(start, None), "Tuesday");
    }

    #[test]
    fn dedup_keeps_first_seen_order_and_collects_weekdays_until_the_cap() {
        let at = |day| Utc.with_ymd_and_hms(2026, 9, day, 18, 0, 0).unwrap();
        let events: HashMap<i64, CandidateEvent> =
            [(1, event(1)), (2, event(2)), (3, event(3))].into();
        let rows = [
            ScannedRow {
                event_id: 2,
                dtstart_utc: at(14),
            },
            ScannedRow {
                event_id: 1,
                dtstart_utc: at(15),
            },
            ScannedRow {
                event_id: 2,
                dtstart_utc: at(16),
            },
            ScannedRow {
                event_id: 3,
                dtstart_utc: at(17),
            },
            ScannedRow {
                event_id: 1,
                dtstart_utc: at(18),
            },
        ];
        let all = dedup(&rows, &events, 10);
        assert_eq!(
            all.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [2, 1, 3]
        );
        assert_eq!(all[0].earliest_dtstart, Some(at(14)));
        assert_eq!(all[0].weekdays, HashSet::from(["Monday", "Wednesday"]));
        assert_eq!(all[1].weekdays, HashSet::from(["Tuesday", "Friday"]));
        let capped = dedup(&rows, &events, 2);
        assert_eq!(capped.len(), 2);
        // The loop stops at the cap, so event 2 never sees its Wednesday.
        assert_eq!(capped[0].weekdays, HashSet::from(["Monday"]));
    }

    #[test]
    fn dedup_keeps_the_earliest_start_of_a_newest_first_scan() {
        let at = |day| Utc.with_ymd_and_hms(2026, 9, day, 18, 0, 0).unwrap();
        let events: HashMap<i64, CandidateEvent> = [(1, event(1)), (2, event(2))].into();
        let rows = [(1, 18), (2, 17), (1, 15), (2, 14)].map(|(event_id, day)| ScannedRow {
            event_id,
            dtstart_utc: at(day),
        });
        let all = dedup(&rows, &events, 10);
        assert_eq!(all.iter().map(|c| c.event.id).collect::<Vec<_>>(), [1, 2]);
        assert_eq!(all[0].earliest_dtstart, Some(at(15)));
        assert_eq!(all[1].earliest_dtstart, Some(at(14)));
    }

    #[test]
    fn casefolds_to_ascii_lists_every_non_ascii_character_that_folds_to_ascii() {
        let found: Vec<(char, String)> = ('\u{80}'..=char::MAX)
            .filter_map(|character| {
                let letters: String = compact(&casefold(&character.to_string()))
                    .chars()
                    .filter(char::is_ascii_alphanumeric)
                    .collect();
                (!letters.is_empty()).then_some((character, letters))
            })
            .collect();
        let listed: Vec<(char, String)> = CASEFOLDS_TO_ASCII
            .iter()
            .map(|(character, letters)| (*character, (*letters).to_owned()))
            .collect();
        assert_eq!(found, listed);
    }

    #[test]
    fn ascii_search_text_keeps_the_folded_ascii_letters_and_digits() {
        assert_eq!(
            ascii_search_text("Hack-a-Thon 2026").as_deref(),
            Some("hackathon2026")
        );
        assert_eq!(
            ascii_search_text("@UW_Blue.Print").as_deref(),
            Some("uwblueprint")
        );
        assert_eq!(ascii_search_text("STRAẞE").as_deref(), Some("strasse"));
        assert_eq!(ascii_search_text("Café Night").as_deref(), Some("cafnight"));
        assert_eq!(ascii_search_text("中文"), None);
        assert_eq!(ascii_search_text("  - '' "), None);
    }

    #[test]
    fn the_admin_lists_search_letters_and_digits_whatever_stands_between_them() {
        let patterns = |search| search_patterns(search).unwrap_or_default();
        assert_eq!(
            patterns(" K-12_é "),
            [
                r"K[\W_]*1[\W_]*2[\W_]*é",
                r"K12é|(?:^|[\W_])K[\W_]*1[\W_]*2[\W_]*é"
            ]
        );
        assert_eq!(patterns("+ ."), [r"\+\ \."]);
        assert_eq!(search_patterns("  "), None);
    }

    /// What `store::ascii_search_document` computes in Postgres.
    fn ascii_document(event: &CandidateEvent) -> String {
        let mut text = search_fields(event).join(" ");
        for (character, letters) in CASEFOLDS_TO_ASCII {
            text = text.replace(character, letters);
        }
        text.chars()
            .map(|character| character.to_ascii_lowercase())
            .filter(char::is_ascii_alphanumeric)
            .collect()
    }

    #[test]
    fn the_ascii_search_text_never_narrows_away_a_match() {
        let events = [
            CandidateEvent {
                title: Some("Straße Fest: Hack-a-thon".into()),
                description: Some("Café ﬁlm night, ŉight owls, 中文 club".into()),
                club: Some("UW Blueprint".into()),
                ig_handle: Some("@uw_blue.print".into()),
                club_ig: Some("uwblueprint.club".into()),
                food: Some(json!(["Bubble Tea", 3, null, {"kind": "snack"}])),
                companies: vec!["J.P. Morgan".into(), "Ernst & Young".into()],
                ..event(1)
            },
            CandidateEvent {
                location: Some("İstanbul Hall, K-12 Room".into()),
                cohosts: vec![
                    SearchCohost {
                        club_name: Some("Kitchen Collective".into()),
                        ig: Some("@ksoc.uw".into()),
                    },
                    SearchCohost {
                        club_name: None,
                        ig: Some("@chess_uw".into()),
                    },
                ],
                ..event(2)
            },
        ];
        let searches = [
            "strasse",
            "STRAẞE",
            "hackathon",
            "hack-a-thon",
            "café film",
            "film",
            "night",
            "film night",
            "中文 club",
            "uwblueprint",
            "@uw_blue.print",
            "bubble tea",
            "uwblueprintclub",
            "istanbul",
            "k12",
            "k-12 room",
            "fest: hack",
            "kitchen collective",
            "kitchencollective",
            "@ksoc.uw",
            "chess_uw",
            "jp morgan",
            "ernst young",
        ];
        let mut matches = 0;
        for event in &events {
            let document = ascii_document(event);
            for search in searches {
                let search = crate::text::sanitize_postgrest_value(search);
                let kept = filter(
                    vec![candidate(event.clone(), &[])],
                    &Filters {
                        search: &search,
                        ..Filters::default()
                    },
                );
                if kept.is_empty() {
                    continue;
                }
                matches += 1;
                if let Some(text) = ascii_search_text(&search) {
                    assert!(
                        document.contains(&text),
                        "{search:?} matches event {} but {text:?} is not in {document:?}",
                        event.id
                    );
                }
            }
        }
        // Every search above matches one of the two events.
        assert_eq!(matches, searches.len());
    }

    #[test]
    fn a_search_across_words_starts_where_a_word_starts() {
        let finds = |title: &str, search: &str| {
            let event = CandidateEvent {
                title: Some(title.into()),
                ..event(1)
            };
            let filters = Filters {
                search,
                ..Filters::default()
            };
            !filter(vec![candidate(event, &[])], &filters).is_empty()
        };
        for (title, search) in [
            ("Mending Workshop: if you can sew", "shopify"),
            ("Mending Workshop: if you can sew", "shop if y"),
            ("Bus Trip Evening", "stripe"),
            ("Women's Basketball", "mens basketball"),
            ("Banana Ana", "anaana"),
        ] {
            assert!(!finds(title, search), "{title:?} {search:?}");
        }
        for (title, search) in [
            ("Shopify Info Session", "shopify"),
            ("Mending Workshop: if you can sew", "shop"),
            ("Mending Workshop: if you can sew", "workshop if y"),
            ("Hack the North", "hackthenorth"),
            ("Hack the North", "hack the n"),
            ("UW DataScience Night", "science"),
            ("@uw_datascience.club", "datascienceclub"),
            ("L'École de musique", "école de mus"),
            ("K-12 Tutoring", "k12"),
            // Not at the end of "Banana", but at the word after it.
            ("Banana Ana Ana", "anaana"),
        ] {
            assert!(finds(title, search), "{title:?} {search:?}");
        }
    }

    #[test]
    fn search_reads_cohosts_and_club_handles_but_not_food_that_is_not_text() {
        let row = CandidateEvent {
            title: Some("Games Night".into()),
            club_ig: Some("uw.games".into()),
            cohosts: vec![SearchCohost {
                club_name: Some("Board Game Society".into()),
                ig: Some("@uwbgs".into()),
            }],
            food: Some(json!(["Pizza", 3, null, true, {"kind": "snack"}])),
            companies: vec!["Goldman Sachs".into(), "Barclays".into()],
            ..event(1)
        };
        let finds = |search: &str| {
            !filter(
                vec![candidate(row.clone(), &[])],
                &Filters {
                    search,
                    ..Filters::default()
                },
            )
            .is_empty()
        };
        assert!(finds("board game society"));
        assert!(finds("uwbgs"));
        assert!(finds("uwgames"));
        assert!(finds("pizza"));
        assert!(finds("goldman sachs"));
        assert!(finds("barclays"));
        for search in ["3", "none", "true", "snack", "sachs barclays"] {
            assert!(!finds(search), "{search:?}");
        }
    }

    #[test]
    fn food_filter_is_independent_of_price() {
        let with = |food: serde_json::Value, price| CandidateEvent {
            food: Some(food),
            price: Some(price),
            ..event(1)
        };
        let run = |event, has_food| {
            filter(
                vec![candidate(event, &[])],
                &Filters {
                    has_food,
                    ..Filters::default()
                },
            )
            .len()
                == 1
        };
        assert!(run(with(json!(["Pizza"]), 20.0), true));
        assert!(run(with(json!(["Pizza"]), 0.0), true));
        assert!(!run(with(json!([]), 0.0), true));
        assert!(run(with(json!([]), 20.0), false));
    }

    #[test]
    fn non_category_selections_must_all_match() {
        let row = CandidateEvent {
            food: Some(json!(["Pizza", "Cookies"])),
            location: Some("SLC Great Hall".into()),
            ..event(1)
        };
        let keeps = |filters: Filters<'_>, weekdays: &[&'static str]| {
            filter(vec![candidate(row.clone(), weekdays)], &filters).len() == 1
        };
        let strings = |values: &[&str]| values.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        let (piz, soup, slc, library) = (
            strings(&["piz", "cookies"]),
            strings(&["pizza", "soup"]),
            strings(&["slc", "hall"]),
            strings(&["slc", "library"]),
        );
        assert!(keeps(
            Filters {
                foods: &piz,
                ..Filters::default()
            },
            &[]
        ));
        assert!(!keeps(
            Filters {
                foods: &soup,
                ..Filters::default()
            },
            &[]
        ));
        assert!(keeps(
            Filters {
                locations: &slc,
                ..Filters::default()
            },
            &[]
        ));
        assert!(!keeps(
            Filters {
                locations: &library,
                ..Filters::default()
            },
            &[]
        ));
        let (monday_tuesday, monday_friday) = (
            strings(&["monday", "tuesday"]),
            strings(&["monday", "friday"]),
        );
        assert!(keeps(
            Filters {
                days: &monday_tuesday,
                ..Filters::default()
            },
            &["Monday", "Tuesday"]
        ));
        assert!(!keeps(
            Filters {
                days: &monday_friday,
                ..Filters::default()
            },
            &["Monday", "Tuesday"]
        ));
        // Whitespace-only selections select nothing.
        let blank = strings(&["  "]);
        assert!(keeps(
            Filters {
                foods: &blank,
                days: &blank,
                locations: &blank,
                ..Filters::default()
            },
            &[]
        ));
    }

    #[test]
    fn filter_groups_intersect() {
        // test_filter_groups_intersect
        let social = |food: &str| CandidateEvent {
            title: Some("Social".into()),
            food: Some(json!([food])),
            location: Some("SLC".into()),
            ..event(1)
        };
        let matching = candidate(social("Pizza"), &["Monday", "Tuesday"]);
        let wrong_food = candidate(social("Soup"), &["Monday", "Tuesday"]);
        let wrong_day = candidate(social("Pizza"), &["Monday"]);
        let locations = vec!["slc".to_owned()];
        let foods = vec![" PIZ ".to_owned()];
        let days = vec!["Monday".to_owned(), "Tuesday".to_owned()];
        let result = filter(
            vec![matching.clone(), wrong_food, wrong_day],
            &Filters {
                search: "",
                locations: &locations,
                foods: &foods,
                days: &days,
                has_food: true,
            },
        );
        assert_eq!(result, vec![matching]);
    }

    #[test]
    fn search_matches_copy_food_and_compact_names() {
        // test_event_search_matches_description_and_food and
        // test_event_search_matches_compact_club_names_and_handles
        let row = CandidateEvent {
            title: Some("Games Night".into()),
            description: Some("Advanced watercolor techniques".into()),
            club: Some("UW Blueprint".into()),
            ig_handle: Some("@uw_blue.print".into()),
            food: Some(json!(["Bubble Tea"])),
            ..event(1)
        };
        let finds = |search: &str| {
            filter(
                vec![candidate(row.clone(), &[])],
                &Filters {
                    search,
                    ..Filters::default()
                },
            )
            .len()
                == 1
        };
        assert!(finds("watercolor"));
        assert!(finds("bubble tea"));
        assert!(finds("uwblueprint"));
        assert!(finds("UWBLUE print"));
        assert!(finds("STRASSE") == finds("strasse"));
        assert!(!finds("karaoke"));
        let german = CandidateEvent {
            title: Some("Straße Fest".into()),
            ..event(2)
        };
        assert_eq!(
            filter(
                vec![candidate(german, &[])],
                &Filters {
                    search: "STRASSE",
                    ..Filters::default()
                }
            )
            .len(),
            1,
            "casefold maps ß to ss"
        );
    }

    #[test]
    fn date_sort_keeps_missing_dates_last_ascending_and_first_descending() {
        // test_candidate_date_sort_keeps_missing_dates_last
        let at = |day| Some(Utc.with_ymd_and_hms(2026, 9, day, 18, 0, 0).unwrap());
        let make = |id, start| Candidate {
            event: event(id),
            earliest_dtstart: start,
            weekdays: HashSet::new(),
        };
        let mut candidates = vec![make(1, None), make(2, at(2)), make(3, at(1))];
        sort(&mut candidates, "date", false);
        assert_eq!(
            candidates.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [3, 2, 1]
        );
        sort(&mut candidates, "date", true);
        assert_eq!(
            candidates.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [2, 3, 1]
        );
    }

    #[test]
    fn text_and_price_sorts_break_ties_by_id() {
        let named = |id, title: &str, price| Candidate {
            event: CandidateEvent {
                title: Some(title.into()),
                price,
                ..event(id)
            },
            earliest_dtstart: None,
            weekdays: HashSet::new(),
        };
        let mut candidates = vec![
            named(3, "beta", Some(5.0)),
            named(1, "Alpha", None),
            named(2, "alpha", Some(0.0)),
        ];
        sort(&mut candidates, "title", false);
        assert_eq!(
            candidates.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [1, 2, 3]
        );
        sort(&mut candidates, "title", true);
        assert_eq!(
            candidates.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [3, 2, 1]
        );
        sort(&mut candidates, "price", false);
        assert_eq!(
            candidates.iter().map(|c| c.event.id).collect::<Vec<_>>(),
            [1, 2, 3]
        );
    }
}
