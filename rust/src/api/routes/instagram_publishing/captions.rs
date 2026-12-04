//! `build_caption` and `default_caption_intro`
//! (`services/instagram_publishing/captions.py`): the factual caption a
//! carousel posts with, built from its events' live data, and the intro a
//! daily draft starts with.
//!
//! The editor and the daily drafts (`crate::instagram_publishing::drafts`)
//! both build captions here; the tests below carry Python's
//! `test_captions.py` cases.

use chrono::{DateTime, Duration, Utc};

use crate::api::errors::ApiError;
use crate::api::events::model::Event;
use crate::text::{python_space, python_strip};
use crate::time_zones::Tz;

const INSTAGRAM_CAPTION_LIMIT: usize = 2200;
pub const CAPTION_TOO_LONG: &str = "Caption intro and generated event details exceed Instagram's 2200-character limit. Shorten the intro or reduce the number of slides.";

/// The school facts a caption needs.
pub struct CaptionSchool<'a> {
    /// The canonical slug (`canonical_school_key`).
    pub slug: &'a str,
    pub timezone: Tz,
    pub french: bool,
}

/// What one slide's caption entry prints: the event's first occurrence.
pub struct CaptionEvent<'a> {
    pub title: &'a str,
    pub club: Option<&'a str>,
    pub ig_handle: Option<&'a str>,
    pub location: Option<&'a str>,
    pub start: DateTime<Utc>,
}

impl<'a> CaptionEvent<'a> {
    /// A hydrated event's entry; `None` for an event without a date.
    pub fn of(event: &'a Event) -> Option<Self> {
        Some(Self {
            title: &event.title,
            club: event.club.as_deref(),
            ig_handle: event.ig_handle.as_deref(),
            location: event.location.as_deref(),
            start: event.occurrences.first()?.dtstart_utc,
        })
    }
}

fn char_len(value: &str) -> usize {
    value.chars().count()
}

/// `_truncate`: collapse whitespace, then cut to `length` characters with an ellipsis.
fn truncate(value: &str, length: usize) -> String {
    let cleaned = value
        .split(python_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if char_len(&cleaned) <= length {
        return cleaned;
    }
    let kept: String = cleaned
        .chars()
        .take(length.saturating_sub(1).max(1))
        .collect();
    format!("{}…", kept.trim_end_matches(python_space))
}

/// The first line of every carousel caption.
pub const FOLLOW_LINE_EN: &str = "Follow us to stay up to date on events on campus!";
pub const FOLLOW_LINE_FR: &str =
    "Abonnez-vous pour rester au courant des événements sur le campus !";

fn follow_line(french: bool) -> &'static str {
    if french {
        FOLLOW_LINE_FR
    } else {
        FOLLOW_LINE_EN
    }
}

/// How long a draft's window reads in its count line: "24 hours" for a
/// window of up to `DAY_WINDOW_MAX_HOURS`, otherwise its length in whole days
/// (at least two), so the line stays true when skipped days widen the window.
const DAY_WINDOW_MAX_HOURS: i64 = 30;

fn window_phrase(window: Duration, french: bool) -> String {
    let hours = window.num_minutes() as f64 / 60.0;
    if hours <= DAY_WINDOW_MAX_HOURS as f64 {
        return if french {
            "dans les dernières 24 heures".to_owned()
        } else {
            "in the last 24 hours".to_owned()
        };
    }
    let days = ((hours / 24.0).round() as i64).max(2);
    if french {
        format!("dans les {days} derniers jours")
    } else {
        format!("in the last {days} days")
    }
}

/// `default_caption_intro`: the line a draft's caption opens with, in the
/// school's language. An events carousel counts the school's events added in
/// the draft's whole window (`new_events`, the number its cover shows, over
/// `window` = window_end - window_start, so nothing added since the last
/// posted carousel is missed) ahead of the follow line (Tony, 2026-12-03 and
/// 12-04), or opens with the follow line alone when there are none; an
/// employer carousel names its topic, after the follow line `build_caption`
/// adds.
pub fn default_caption_intro(
    school: &CaptionSchool<'_>,
    batch_kind: &str,
    new_events: i64,
    window: Duration,
) -> String {
    let slug = school.slug;
    let french = school.french;
    if batch_kind == "employers_on_campus" {
        return if french {
            format!("Occasions de réseautage à {slug} 👀")
        } else {
            format!("Networking opportunities at {slug} 👀")
        };
    }
    let follow = follow_line(french);
    let when = window_phrase(window, french);
    let count = match (new_events, french) {
        (n, _) if n <= 0 => return follow.to_owned(),
        (1, true) => format!("1 nouvel événement ajouté {when} !"),
        (n, true) => format!("{n} nouveaux événements ajoutés {when} !"),
        (1, false) => format!("1 new event added {when}!"),
        (n, false) => format!("{n} new events added {when}!"),
    };
    format!("{count} {follow}")
}

/// `build_caption`.
pub fn build_caption(
    events: &[CaptionEvent<'_>],
    school: &CaptionSchool<'_>,
    intro: &str,
) -> Result<String, ApiError> {
    let french = school.french;
    let mut lines: Vec<String> = Vec::new();
    for (index, event) in events.iter().enumerate() {
        let start = event.start.with_timezone(&school.timezone);
        let handle = python_strip(event.ig_handle.unwrap_or_default()).trim_start_matches('@');
        let club = if handle.is_empty() {
            event.club.unwrap_or_default().to_owned()
        } else {
            format!("@{handle}")
        };
        let title = Some(event.title).filter(|title| !title.is_empty());
        let title = truncate(
            title.unwrap_or(if french {
                "Événement sans titre"
            } else {
                "Untitled event"
            }),
            90,
        );
        let location = event.location.filter(|location| !location.is_empty());
        let location = truncate(
            location.unwrap_or(if french {
                "Lieu sur Wat2Do"
            } else {
                "See Wat2Do for location"
            }),
            90,
        );
        let (date, time) = if french {
            (
                start.format("%d/%m/%Y").to_string(),
                start.format("%H h %M").to_string(),
            )
        } else {
            let hour = start.format("%I").to_string();
            (
                format!("{} {}", start.format("%a, %b"), start.format("%-d")),
                format!("{}:{}", hour.trim_start_matches('0'), start.format("%M %p")),
            )
        };
        let heading = format!("{}. {title}", index + 1);
        lines.push(if club.is_empty() {
            heading
        } else {
            format!("{heading} - {club}")
        });
        lines.push(format!("   🗓 {date} · {time}"));
        lines.push(format!("   📍 {location}"));
        lines.push(String::new());
    }
    let body = lines.join("\n");
    let body = body.trim_end_matches(python_space);
    let hostname = format!("{}.wat2do.io", school.slug);
    let footer = [
        if french {
            "À quel événement allez-vous participer ?".to_owned()
        } else {
            "Which one are you going to?".to_owned()
        },
        String::new(),
        if french {
            format!("Dates, horaires, lieux, inscriptions et mises à jour sur {hostname}.")
        } else {
            format!(
                "For final, up-to-date dates, times, locations, registration details, and event changes, visit {hostname}."
            )
        },
        String::new(),
        format!("#{} #CampusEvents #Wat2Do", school.slug.replace('-', "")),
    ]
    .join("\n");
    let separator = "\n\n";
    let intro = python_strip(intro);
    // Every caption opens with the follow line (Tony, 2026-12-02), then the
    // intro, unless the intro already carries it (a draft's new-events line).
    let follow = follow_line(french);
    let prefix = if intro.is_empty() {
        format!("{follow}{separator}")
    } else if intro.contains(follow) {
        format!("{intro}{separator}")
    } else {
        format!("{follow}\n{intro}{separator}")
    };
    let caption = format!("{prefix}{body}{separator}{footer}");
    if char_len(&caption) <= INSTAGRAM_CAPTION_LIMIT {
        return Ok(caption);
    }
    let body_limit = INSTAGRAM_CAPTION_LIMIT as i64
        - char_len(&prefix) as i64
        - char_len(separator) as i64
        - char_len(&footer) as i64
        - 1;
    if body_limit <= 0 {
        return Err(ApiError::validation(CAPTION_TOO_LONG));
    }
    let truncated: String = body.chars().take(body_limit as usize).collect();
    Ok(format!(
        "{prefix}{}…{separator}{footer}",
        truncated.trim_end_matches(python_space)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    /// A daily draft's window: the last carousel posted a day ago.
    const DAY: Duration = Duration::hours(24);

    fn school(slug: &str, french: bool) -> CaptionSchool<'_> {
        CaptionSchool {
            slug,
            timezone: "America/Toronto".parse().unwrap(),
            french,
        }
    }

    fn event<'a>(
        title: &'a str,
        club: Option<&'a str>,
        handle: Option<&'a str>,
    ) -> CaptionEvent<'a> {
        CaptionEvent {
            title,
            club,
            ig_handle: handle,
            location: Some("Student Life Centre"),
            start: Utc.with_ymd_and_hms(2026, 7, 24, 23, 30, 0).unwrap(),
        }
    }

    #[test]
    fn captions_use_the_handle_local_time_location_and_school_link() {
        // test_build_caption_uses_canonical_handle_time_location_and_cta
        let caption = build_caption(
            &[event(
                "Midnight Breakfast",
                Some("Student Society"),
                Some("verifiedclub"),
            )],
            &school("utm", false),
            "",
        )
        .unwrap();
        assert_eq!(
            caption,
            "Follow us to stay up to date on events on campus!\n\n1. Midnight Breakfast - @verifiedclub\n   🗓 Fri, Jul 24 · 7:30 PM\n   📍 Student Life Centre\n\n\
             Which one are you going to?\n\nFor final, up-to-date dates, times, locations, registration details, \
             and event changes, visit utm.wat2do.io.\n\n#utm #CampusEvents #Wat2Do"
        );
    }

    #[test]
    fn french_schools_get_french_dates_and_copy() {
        let caption = build_caption(
            &[CaptionEvent {
                title: "",
                club: Some("Club Plein Air"),
                ig_handle: Some(" @ "),
                location: None,
                start: Utc.with_ymd_and_hms(2026, 7, 4, 13, 5, 0).unwrap(),
            }],
            &school("uqam-montreal", true),
            "  Bonjour  ",
        )
        .unwrap();
        assert!(caption.starts_with(
            "Abonnez-vous pour rester au courant des événements sur le campus !\nBonjour\n\n1. Événement sans titre - Club Plein Air\n   🗓 04/07/2026 · 09 h 05\n   📍 Lieu sur Wat2Do\n\n"
        ));
        assert!(caption.ends_with(
            "mises à jour sur uqam-montreal.wat2do.io.\n\n#uqammontreal #CampusEvents #Wat2Do"
        ));
    }

    #[test]
    fn long_captions_keep_the_school_link_within_the_limit() {
        // test_build_caption_preserves_school_url_within_instagram_limit
        let title = "Long event title ".repeat(20);
        let club = "Club ".repeat(20);
        let location = "Very long location ".repeat(20);
        let events: Vec<CaptionEvent<'_>> = (0..9)
            .map(|_| CaptionEvent {
                location: Some(&location),
                ..event(&title, Some(&club), None)
            })
            .collect();
        let caption = build_caption(&events, &school("uwaterloo", false), "").unwrap();
        assert!(char_len(&caption) <= 2200);
        assert!(caption.contains("…\n\nWhich one are you going to?"));
        assert!(caption.contains("uwaterloo.wat2do.io"));
        // Each title is cut to 90 characters; the club name is printed as stored.
        assert!(caption.starts_with(&format!(
            "{FOLLOW_LINE_EN}\n\n1. {}… - {club}\n",
            &title[..89]
        )));
        let too_long = build_caption(&events, &school("uwaterloo", false), &"x".repeat(2200));
        assert!(matches!(too_long, Err(ApiError::Validation { .. })));
    }

    fn titled(title: &str, start: DateTime<Utc>) -> CaptionEvent<'_> {
        CaptionEvent {
            title,
            club: None,
            ig_handle: None,
            location: None,
            start,
        }
    }

    #[test]
    fn default_intros_count_the_new_events_in_the_school_language() {
        assert_eq!(
            default_caption_intro(&school("utm", false), "events", 12, DAY),
            "12 new events added in the last 24 hours! Follow us to stay up to date on events on campus!"
        );
        assert_eq!(
            default_caption_intro(&school("utm", false), "events", 1, DAY),
            "1 new event added in the last 24 hours! Follow us to stay up to date on events on campus!"
        );
        assert_eq!(
            default_caption_intro(&school("uqam", true), "events", 7, DAY),
            "7 nouveaux événements ajoutés dans les dernières 24 heures ! Abonnez-vous pour rester au courant des événements sur le campus !"
        );
        assert_eq!(
            default_caption_intro(&school("uqam", true), "events", 1, DAY),
            "1 nouvel événement ajouté dans les dernières 24 heures ! Abonnez-vous pour rester au courant des événements sur le campus !"
        );
        assert_eq!(
            default_caption_intro(&school("utm", false), "events", 0, DAY),
            FOLLOW_LINE_EN
        );
        assert_eq!(
            default_caption_intro(&school("uqam", true), "events", 0, DAY),
            FOLLOW_LINE_FR
        );
        // Employer carousels keep their topic and no count.
        assert_eq!(
            default_caption_intro(&school("uwaterloo", false), "employers_on_campus", 5, DAY),
            "Networking opportunities at uwaterloo 👀"
        );
        assert_eq!(
            default_caption_intro(&school("uqam", true), "employers_on_campus", 5, DAY),
            "Occasions de réseautage à uqam 👀"
        );
    }

    #[test]
    fn a_window_longer_than_a_day_counts_in_days() {
        // TMU 2026-12-04: two drafts were never posted, so the window ran
        // from Dec 1 09:13 to Dec 4 09:00 (71.8 hours) and the line must
        // count every event added since then, not "the last 24 hours".
        let tmu = school("tmu", false);
        let window = Duration::hours(71) + Duration::minutes(47);
        assert_eq!(
            default_caption_intro(&tmu, "events", 29, window),
            "29 new events added in the last 3 days! Follow us to stay up to date on events on campus!"
        );
        assert_eq!(
            default_caption_intro(&school("uqam", true), "events", 29, window),
            "29 nouveaux événements ajoutés dans les 3 derniers jours ! Abonnez-vous pour rester au courant des événements sur le campus !"
        );
        assert_eq!(
            default_caption_intro(&tmu, "events", 1, Duration::hours(30)),
            "1 new event added in the last 24 hours! Follow us to stay up to date on events on campus!"
        );
        // Just past 30 hours still reads as days, never "1 days".
        assert_eq!(
            default_caption_intro(&tmu, "events", 4, Duration::hours(31)),
            "4 new events added in the last 2 days! Follow us to stay up to date on events on campus!"
        );
        assert_eq!(
            default_caption_intro(&tmu, "events", 4, Duration::hours(24 * 7 - 1)),
            "4 new events added in the last 7 days! Follow us to stay up to date on events on campus!"
        );
    }

    #[test]
    fn the_count_line_replaces_the_follow_line_and_employer_intros_follow_it() {
        let start = Utc.with_ymd_and_hms(2026, 9, 9, 23, 30, 0).unwrap();
        let events = [titled("Pub Night", start)];
        let utsg = school("utsg", false);
        let caption = build_caption(
            &events,
            &utsg,
            &default_caption_intro(&utsg, "events", 14, DAY),
        )
        .unwrap();
        assert!(caption.starts_with(
            "14 new events added in the last 24 hours! Follow us to stay up to date on events on campus!\n\n1. Pub Night\n"
        ), "{caption}");
        assert_eq!(caption.matches(FOLLOW_LINE_EN).count(), 1);
        let caption = build_caption(
            &events,
            &utsg,
            &default_caption_intro(&utsg, "events", 0, DAY),
        )
        .unwrap();
        assert!(caption.starts_with(&format!("{FOLLOW_LINE_EN}\n\n1. Pub Night\n")));
        let caption = build_caption(
            &events,
            &utsg,
            &default_caption_intro(&utsg, "employers_on_campus", 3, DAY),
        )
        .unwrap();
        assert!(caption.starts_with(&format!(
            "{FOLLOW_LINE_EN}\nNetworking opportunities at utsg 👀\n\n1. Pub Night\n"
        )));
        let udem = school("udem", true);
        let caption = build_caption(
            &events,
            &udem,
            &default_caption_intro(&udem, "events", 1, DAY),
        )
        .unwrap();
        assert!(caption.starts_with(
            "1 nouvel événement ajouté dans les dernières 24 heures ! Abonnez-vous pour rester au courant des événements sur le campus !\n\n1. Pub Night\n"
        ), "{caption}");
    }

    #[test]
    fn the_intro_leads_and_the_events_keep_their_order() {
        // test_intro_is_preserved_and_event_suffix_follows_order
        let start = Utc.with_ymd_and_hms(2026, 9, 9, 23, 30, 0).unwrap();
        let events = [titled("Second", start), titled("First", start)];
        let utsg = school("utsg", false);
        let suffix = build_caption(&events, &utsg, "").unwrap();
        let suffix = suffix
            .strip_prefix(&format!("{FOLLOW_LINE_EN}\n\n"))
            .unwrap()
            .to_owned();
        assert_eq!(
            build_caption(&events, &utsg, "Hello\nYour campus plans").unwrap(),
            format!("{FOLLOW_LINE_EN}\nHello\nYour campus plans\n\n{suffix}")
        );
        assert!(suffix.find("1. Second").unwrap() < suffix.find("2. First").unwrap());
        let intro = default_caption_intro(&utsg, "events", 2, DAY);
        assert_eq!(
            build_caption(&events, &utsg, &intro).unwrap(),
            format!("{intro}\n\n{suffix}")
        );
        assert!(!suffix.contains("new events added"));
        // test_oversized_intro_is_rejected
        assert!(matches!(
            build_caption(&[], &utsg, &"x".repeat(2200)),
            Err(ApiError::Validation { detail, .. }) if detail == CAPTION_TOO_LONG
        ));
    }

    #[test]
    fn british_columbia_times_stay_on_utc_minus_seven_after_november_2026() {
        // UBC Symphony Orchestra, Nov 6 2026 at 7:30 PM, after BC stopped falling back.
        let ubc = CaptionSchool {
            slug: "ubc",
            timezone: "America/Vancouver".parse().unwrap(),
            french: false,
        };
        let start = Utc.with_ymd_and_hms(2026, 11, 7, 2, 30, 0).unwrap();
        let caption = build_caption(&[titled("UBC Symphony Orchestra", start)], &ubc, "").unwrap();
        assert!(caption.contains("🗓 Fri, Nov 6 · 7:30 PM"), "{caption}");
    }

    #[test]
    fn memorial_prints_french_newfoundland_times() {
        // test_memorial_caption_uses_french_and_newfoundland_time
        let mun = CaptionSchool {
            slug: "mun",
            timezone: "America/St_Johns".parse().unwrap(),
            french: true,
        };
        let start = Utc.with_ymd_and_hms(2026, 9, 23, 22, 0, 0).unwrap();
        let caption = build_caption(
            &[titled("Soirée", start)],
            &mun,
            &default_caption_intro(&mun, "events", 3, DAY),
        )
        .unwrap();
        assert!(caption.starts_with(&format!(
            "3 nouveaux événements ajoutés dans les dernières 24 heures ! {FOLLOW_LINE_FR}\n\n1. Soirée"
        )));
        assert!(caption.contains("23/09/2026 · 19 h 30"));
        assert!(caption.contains("À quel événement"));
        assert!(caption.contains("mun.wat2do.io"));
    }

    #[test]
    fn truncation_collapses_whitespace_first() {
        assert_eq!(truncate("  a \n b  ", 90), "a b");
        assert_eq!(truncate("abcdef", 4), "abc…");
        assert_eq!(truncate("ab  cdef", 4), "ab…");
    }
}
