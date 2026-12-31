//! Which older posts in a profile's grid are still worth reading.
//!
//! The post sweep queues what a club posted since its last read, and at most the last
//! `max_post_days` days when it was never read. A trip in late January announced in
//! mid-November was lost that way for every club first read after it went up
//! (2026-12-25: of 90 clubs' posts 40 to 69 days old, 129 of 187 never reached the queue,
//! two of McGill's January ski trips among them, and every new school starts like that).
//! So each read also queues the grid's older posts, up to `older_post_days` days, whose
//! caption can still announce something to come ([`may_still_come`]). Team introductions,
//! recaps and events with a day that has passed are most of the older posts and stay out:
//! nothing but the caption the grid already holds is read to tell.
//!
//! An account's first read also queues the posts whose day may stand only on the poster:
//! an invitation that names none, or no caption at all ([`may_name_its_day_on_the_poster`]).
//! Later reads leave them out, since each post was new to one of them once.

use std::sync::LazyLock;

use chrono::{Datelike, Months, NaiveDate};
use regex::Regex;

/// Month names in English and French, by month: full, or the usual short form.
const MONTHS: [&str; 12] = [
    "jan(?:uary|vier)?",
    "feb(?:ruary)?|f[ée]v(?:rier)?",
    "mar(?:ch|s)?",
    "apr(?:il)?|avr(?:il)?",
    "may|mai",
    "june?|juin",
    "july?|juil(?:let)?",
    "aug(?:ust)?|ao[ûu]t",
    "sep(?:t(?:ember|embre)?)?",
    "oct(?:ober|obre)?",
    "nov(?:ember|embre)?",
    "d[ée]c(?:ember|embre)?",
];

/// "January 22", "Jan. 22nd", "22 janvier" or a full month name alone.
static MONTH_DAY: LazyLock<Regex> = LazyLock::new(|| {
    let month = MONTHS
        .iter()
        .enumerate()
        .map(|(index, names)| format!("(?P<m{index}>{names})"))
        .collect::<Vec<_>>()
        .join("|");
    Regex::new(&format!(
        r"(?i)\b(?:(?P<before>\d{{1,2}})(?:st|nd|rd|th|er|e)?\s*(?:of |de )?)?(?:{month})\b\.?(?:\s*(?P<after>\d{{1,2}})(?:st|nd|rd|th|er)?\b)?"
    ))
    .expect("valid regex")
});
/// "2026-2027", "2026-27": the school year a team serves, never an event's year.
static SCHOOL_YEAR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b20\d\d\s?[-/–—]\s?(?:20)?\d\d\b").expect("valid regex"));
static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b20\d\d\b").expect("valid regex"));
static NEXT_TERM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\bnew year'?s\b|\bnext (?:term|semester|year)\b|\b(?:winter|spring) (?:term|semester)\b|\breading week\b|\bspring break\b|\bsemaine de rel[âa]che\b|\bsession d.hiver\b",
    )
    .expect("valid regex")
});
/// Events announced weeks ahead, their day often only on the poster.
static BIG_EVENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:trip|retreat|gala|formal|conference|conf[ée]rence|hackathon|tournament|tournoi|competition|comp[ée]tition|symposium|colloque|summit|congress|congr[èe]s|invitational|showcase|festival|convention|voyage|bal|marathon|expo)s?\b|\bsave the date\b",
    )
    .expect("valid regex")
});
static SIGN_UP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\btickets?\b|\bbillets?\b|\bregist(?:er|ration)\b|\binscri\w*|\bapplications?\b|\bapply\b|\bsign[- ]?ups?\b",
    )
    .expect("valid regex")
});
/// A day that belongs to the sale or the form, so the event's own day may be elsewhere.
static SALE_DAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\bdrops?\b|\bon sale\b|\bgo(?:es)? live\b|\bearly[- ]bird\b|\bopens?\b|\bdeadline\b|\bcloses?\b|\bdue\b|\ben vente\b|\bdate limite\b",
    )
    .expect("valid regex")
});
/// Days counted from the post's own, all of them over by now.
static SOON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:today|tonight|tomorrow|demain|aujourd.hui|ce soir)\b|\b(?:this|next) (?:week|weekend|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?)\b|\b\d+ (?:more )?(?:days?|sleeps?|jours)\b",
    )
    .expect("valid regex")
});

/// An invitation, whatever it is to.
static INVITATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\byou.re (?:all )?invited\b|\bjoin us\b|\bcome (?:to|out|join|see|celebrate|watch|hang)\b|\bsee you there\b|\bupcoming\b|\bcoming soon\b|\bup next\b|\bpostponed\b|\brsvp\b|\bmark your calendars?\b|\bdon.t miss\b|\brejoignez\b|\bvenez\b|\bà venir\b|\bbientôt\b",
    )
    .expect("valid regex")
});
/// What a post says about something over.
static OVER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\bthank(?:s| you)\b|\brecap\b|\bcongrat|\bthrowback\b|\blast (?:week|weekend|night|month)\b|\bcancell?ed\b|\bmerci\b|\bfélicitations\b",
    )
    .expect("valid regex")
});
static WEEKDAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b|\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b",
    )
    .expect("valid regex")
});

/// Whether an older post may carry the day of its event on the poster alone: it has no
/// caption, or it invites to something and names no day.
pub fn may_name_its_day_on_the_poster(caption: &str) -> bool {
    caption.trim().is_empty()
        || (INVITATION.is_match(caption)
            && ![&*MONTH_DAY, &*SOON, &*WEEKDAY, &*OVER]
                .iter()
                .any(|day_or_end| day_or_end.is_match(caption)))
}

/// Whether a post from `posted` can still announce something on or after `today`: it names
/// a day, month or year to come or the next term, or it is about an event of the kind
/// announced weeks ahead, or about signing up, without a day that has passed.
pub fn may_still_come(caption: &str, posted: NaiveDate, today: NaiveDate) -> bool {
    let caption = SCHOOL_YEAR.replace_all(caption, " ");
    let days: Vec<NaiveDate> = MONTH_DAY
        .captures_iter(&caption)
        .filter_map(|found| {
            let (month, name) = (0..12)
                .find_map(|index| Some((index, found.name(&format!("m{index}"))?.as_str())))?;
            let day = found.name("after").or_else(|| found.name("before"));
            // Alone, "may", "mar" or "march" is a word or a name.
            if day.is_none() && (name.len() < 5 || name.eq_ignore_ascii_case("march")) {
                return None;
            }
            next_occurrence(
                posted,
                month + 1,
                day.and_then(|day| day.as_str().parse().ok()),
            )
        })
        .collect();
    let later_year = YEAR
        .find_iter(&caption)
        .filter_map(|year| year.as_str().parse::<i32>().ok())
        .any(|year| year > posted.year() && year >= today.year());
    if later_year || days.iter().any(|day| *day >= today) || NEXT_TERM.is_match(&caption) {
        return true;
    }
    if BIG_EVENT.is_match(&caption) {
        return days.is_empty() || SALE_DAY.is_match(&caption);
    }
    days.is_empty() && SIGN_UP.is_match(&caption) && !SOON.is_match(&caption)
}

/// The first such day on or after `posted` (the month's last day when only the month is
/// named). A day more than eight months ahead is one just gone by, in a recap: none.
fn next_occurrence(posted: NaiveDate, month: usize, day: Option<u32>) -> Option<NaiveDate> {
    let month = u32::try_from(month).ok()?;
    (posted.year()..=posted.year() + 1)
        .filter_map(|year| match day {
            Some(day) => NaiveDate::from_ymd_opt(year, month, day),
            None => NaiveDate::from_ymd_opt(year, month, 1)?
                .checked_add_months(Months::new(1))?
                .pred_opt(),
        })
        .find(|date| *date >= posted)
        .filter(|date| Some(*date) <= posted.checked_add_months(Months::new(8)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn kept(posted: &str, caption: &str) -> bool {
        may_still_come(caption, day(posted), day("2026-12-26"))
    }

    #[test]
    fn a_day_month_or_year_to_come_keeps_a_post() {
        for (posted, caption) in [
            (
                "2026-11-09",
                "Join us at the coalition conference, January 15–18!",
            ),
            ("2026-11-09", "Our case night is on 22 janvier à 18 h"),
            ("2026-11-20", "New Year's Eve party on Dec. 31st"),
            ("2026-10-30", "Semi-formal is coming in February"),
            ("2026-10-30", "Science Rendezvous 2027"),
            ("2026-11-25", "Meet us at Clubs Days next term"),
        ] {
            assert!(kept(posted, caption), "{caption}");
        }
    }

    #[test]
    fn a_big_event_or_a_sign_up_with_no_day_of_its_own_keeps_a_post() {
        for caption in [
            "Join us at our first ski trip of the year! Tickets include the bus ride and one night. Tickets drop next Wednesday (11/18) at 5PM!",
            "Gala tickets go on sale November 20th",
            "Our gala planning team is recruiting!",
            "Tickets are LIVE, link in bio",
        ] {
            assert!(kept("2026-11-14", caption), "{caption}");
        }
    }

    #[test]
    fn posts_that_are_over_or_announce_nothing_stay_out() {
        for (posted, caption) in [
            (
                "2026-10-28",
                "Introducing our 2026-2027 team! Our directors: May Li and Jan Kowalski",
            ),
            ("2026-10-22", "EXEC REVEAL (3/3) for 2026-27"),
            (
                "2026-11-16",
                "Our annual semi-formal is on November 18th at the pub",
            ),
            (
                "2026-10-19",
                "On October 2 we planted garlic, thank you to everyone who came",
            ),
            (
                "2026-11-10",
                "2 MORE DAYS! Tickets are moving fast, link in bio",
            ),
            (
                "2026-11-17",
                "Join us this Friday for a day of thrifting, register in bio",
            ),
            ("2026-11-20", "You may march with us. Happy Friday!"),
            ("2026-11-13", ""),
        ] {
            assert!(!kept(posted, caption), "{caption}");
        }
    }

    #[test]
    fn an_invitation_without_a_day_may_name_it_on_the_poster() {
        for caption in [
            "",
            " \n",
            "Come to our show!!!!! #musiciansclub",
            "UP NEXT: BUG by Tracy Letts",
            "Venez jouer avec nous au local",
        ] {
            assert!(may_name_its_day_on_the_poster(caption), "{caption}");
            assert!(!kept("2026-12-05", caption), "{caption}");
        }
        for caption in [
            "Our new president loves hiking and board games",
            "Thank you to everyone who came, see you there next time",
            "Join us on Friday for pizza",
            "Join us tomorrow for pizza",
            "Join us on November 18 for pizza",
        ] {
            assert!(!may_name_its_day_on_the_poster(caption), "{caption}");
        }
    }

    #[test]
    fn a_day_is_the_first_one_after_the_post() {
        let posted = day("2026-11-14");
        assert_eq!(next_occurrence(posted, 11, Some(14)), Some(posted));
        assert_eq!(
            next_occurrence(posted, 1, Some(22)),
            Some(day("2027-01-22"))
        );
        assert_eq!(next_occurrence(posted, 2, None), Some(day("2027-02-28")));
        // A day just gone by, not one eleven months ahead.
        assert_eq!(next_occurrence(posted, 10, Some(2)), None);
        assert_eq!(next_occurrence(posted, 2, Some(31)), None);
    }
}
