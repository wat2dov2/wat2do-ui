//! HTML and plain-text bodies of the scheduled emails
//! (`services/notifications/rendering.py`). Pure functions: the same inputs
//! give the same bytes Python rendered.

use chrono::{DateTime, NaiveDate, Utc};

use crate::email::layout::{
    self, BORDER, FONT, FOREGROUND, MUTED_FOREGROUND, SURFACE_ELEVATED, escape,
};
use crate::event_days::{Days, days_without_hour};
use crate::time_zones::Tz;

/// One event as an email shows it.
#[derive(Debug, Clone, Default)]
pub struct Event {
    pub id: i64,
    pub title: String,
    pub location: String,
    pub dtstart_utc: Option<DateTime<Utc>>,
    pub dtend_utc: Option<DateTime<Utc>>,
}

/// What a digest card shows besides its item: the poster and the posting club.
/// `image_src` and `club_logo_src` are embedded `cid:` images or the original URLs.
#[derive(Debug, Clone, Default)]
pub struct CardMedia {
    pub image_src: Option<String>,
    pub club_name: Option<String>,
    pub club_logo_src: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct EventCard {
    pub event: Event,
    pub media: CardMedia,
}

#[derive(Debug, Clone, Default)]
pub struct PositionCard {
    pub id: i64,
    pub title: String,
    pub deadline_at: Option<DateTime<Utc>>,
    pub deadline_date: Option<NaiveDate>,
    pub media: CardMedia,
}

/// Where the email's links go.
pub struct Links<'a> {
    pub frontend_url: &'a str,
    pub preferences_url: &'a str,
    pub unsubscribe_url: &'a str,
}

const FOOTER: &str = "wat2do helps students discover campus events.";
const GRID_GUTTER_PX: u32 = 8;
/// Space under each row of digest cards.
const GRID_ROW_GAP_PX: u32 = 10;
/// How much text a digest card holds on two lines on a phone, at the 16px Outlook draws it in
/// (9 in 10 club names cut here, and 96 in 100 titles and places, take no third line).
const CLUB_NAME_CHARS: usize = 30;
const CARD_LINE_CHARS: usize = 36;

fn or<'a>(value: &'a str, fallback: &'a str) -> &'a str {
    if value.is_empty() { fallback } else { value }
}

pub fn morning_email_subject(event_count: usize, position_count: usize) -> String {
    [(event_count, "event"), (position_count, "position")]
        .into_iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, noun)| {
            let plural = if count == 1 { "" } else { "s" };
            format!("{count} new {noun}{plural}")
        })
        .collect::<Vec<_>>()
        .join(" and ")
}

pub fn render_morning_email_text(
    subject: &str,
    events: &[EventCard],
    positions: &[PositionCard],
    tz: Tz,
    links: &Links,
) -> String {
    let mut lines = vec![subject.to_owned(), String::new()];
    if !events.is_empty() {
        lines.extend(["New events".to_owned(), String::new()]);
        lines.extend(events.iter().map(|card| {
            let event = &card.event;
            format!(
                "- {} | {} | {} | {}",
                or(&event.title, "Untitled event"),
                start_line(event, tz, " "),
                or(&event.location, "Location TBA"),
                event_url(event.id, links.frontend_url)
            )
        }));
        lines.push(String::new());
    }
    if !positions.is_empty() {
        lines.extend(["New positions".to_owned(), String::new()]);
        lines.extend(positions.iter().map(|position| {
            let deadline = format_position_deadline(position, tz).map_or_else(
                || "No deadline listed".to_owned(),
                |day| format!("Apply by {day}"),
            );
            format!(
                "- {} | {deadline} | {}/positions",
                or(&position.title, "Untitled position"),
                links.frontend_url
            )
        }));
        lines.push(String::new());
    }
    lines.extend([
        format!("Manage email preferences: {}", links.preferences_url),
        format!(
            "Unsubscribe from the morning email: {}",
            links.unsubscribe_url
        ),
        String::new(),
        FOOTER.to_owned(),
    ]);
    lines.join("\n")
}

/// Cards in two columns, like the app's event grid.
pub fn render_morning_email_html(
    subject: &str,
    events: &[EventCard],
    positions: &[PositionCard],
    tz: Tz,
    links: &Links,
) -> String {
    let mut content = String::new();
    if !events.is_empty() {
        let cards: Vec<String> = events
            .iter()
            .map(|card| {
                let event = &card.event;
                grid_card(
                    &event_url(event.id, links.frontend_url),
                    &card.media,
                    or(&event.title, "Untitled event"),
                    &[
                        start_line(event, tz, " \u{b7} "),
                        or(&event.location, "Location TBA").to_owned(),
                    ],
                )
            })
            .collect();
        content += &grid_section("New events", &cards);
    }
    if !positions.is_empty() {
        let cards: Vec<String> = positions
            .iter()
            .map(|position| {
                let details: Vec<String> = format_position_deadline(position, tz)
                    .map(|day| format!("Apply by {day}"))
                    .into_iter()
                    .collect();
                grid_card(
                    &format!("{}/positions", links.frontend_url),
                    &position.media,
                    or(&position.title, "Untitled position"),
                    &details,
                )
            })
            .collect();
        content += &grid_section("New positions", &cards);
    }
    content += &if events.is_empty() {
        layout::button(
            &format!("{}/positions", links.frontend_url),
            "See all positions",
        )
    } else {
        layout::button(
            &emailed_events_url(links.frontend_url, events),
            "See all new events",
        )
    };
    layout::shell(subject, &content, &footer_links(links))
}

pub fn event_reminder_subject(event: &Event, tz: Tz) -> String {
    let when = match event_days(event, tz) {
        Some(_) => "Tomorrow",
        None => "Starts in about 1 hour",
    };
    format!("{when}: {}", or(&event.title, "Your event"))
}

/// A reminder's first sentence. A day without an hour is reminded about the evening before.
fn reminder_intro(event: &Event, tz: Tz) -> String {
    let when = match event_days(event, tz) {
        Some(days) => format!("tomorrow, {}", day_label(days.first)),
        None => "in about an hour".to_owned(),
    };
    format!("You're going to this event. It starts {when}.")
}

pub fn render_event_reminder_text(subject: &str, event: &Event, tz: Tz, links: &Links) -> String {
    [
        subject.to_owned(),
        String::new(),
        reminder_intro(event, tz),
        String::new(),
        format!(
            "- When: {}",
            occurrence_line(event.dtstart_utc, event.dtend_utc, tz, ", ")
        ),
        format!("- Where: {}", or(&event.location, "Location TBA")),
        String::new(),
        format!(
            "View the event: {}",
            event_url(event.id, links.frontend_url)
        ),
        String::new(),
        format!("Manage email preferences: {}", links.preferences_url),
        format!(
            "Unsubscribe from event reminders: {}",
            links.unsubscribe_url
        ),
        String::new(),
        FOOTER.to_owned(),
    ]
    .join("\n")
}

pub fn render_event_reminder_html(
    subject: &str,
    event: &Event,
    image_src: Option<&str>,
    tz: Tz,
    links: &Links,
) -> String {
    let content = event_spotlight(
        &reminder_intro(event, tz),
        event,
        image_src,
        links.frontend_url,
        &[
            occurrence_line(event.dtstart_utc, event.dtend_utc, tz, " \u{b7} "),
            or(&event.location, "Location TBA").to_owned(),
        ],
    );
    layout::shell(subject, &content, &footer_links(links))
}

fn footer_links<'a>(links: &Links<'a>) -> [(&'a str, &'a str); 2] {
    [
        ("Manage email preferences", links.preferences_url),
        ("Unsubscribe", links.unsubscribe_url),
    ]
}

/// An event's page on its school's site, where every email about it links.
pub fn event_url(id: i64, frontend_url: &str) -> String {
    format!("{frontend_url}/events/{id}")
}

/// The school's events page listing exactly the events an email named, opened
/// at the list (the frontend's `QP.EMAILED_EVENTS`). It names them by id because
/// the page's New filter counts from when an event was announced, and the
/// morning email from when it was added.
pub fn emailed_events_url(frontend_url: &str, events: &[EventCard]) -> String {
    let ids: Vec<String> = events
        .iter()
        .map(|card| card.event.id.to_string())
        .collect();
    format!("{frontend_url}/events?emailed={}", ids.join(","))
}

/// Two cards per row on every screen, like the app's event grid (Tony, 2026-12-01: phones
/// showed one card per row). A table keeps the two columns in every email app, phones
/// included; an odd last card leaves its row's right cell empty.
fn grid_section(title: &str, cards: &[String]) -> String {
    let cell = |card: &str, padding: &str| {
        format!(
            r#"<td width="50%" valign="top" style="width:50%;padding:{padding};vertical-align:top;text-align:left;font:16px/1.35 {FONT};">{card}</td>"#
        )
    };
    let half = GRID_GUTTER_PX / 2;
    let rows: String = cards
        .chunks(2)
        .map(|pair| {
            let left = cell(&pair[0], &format!("0 {half}px {GRID_ROW_GAP_PX}px 0"));
            let right = cell(
                pair.get(1).map_or("", String::as_str),
                &format!("0 0 {GRID_ROW_GAP_PX}px {half}px"),
            );
            format!("<tr>{left}{right}</tr>")
        })
        .collect();
    format!(
        r#"{}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;margin:0 0 4px;">{rows}</table>"#,
        layout::section_heading(title)
    )
}

fn grid_card(href: &str, media: &CardMedia, title: &str, details: &[String]) -> String {
    let image = match &media.image_src {
        Some(src) if !src.is_empty() => format!(
            r#"<img src="{}" alt="" width="288" style="display:block;width:100%;height:auto;border:0;border-radius:16px;">"#,
            escape(src)
        ),
        _ => format!(
            r#"<div class="w2d-elevated w2d-fg" style="padding:56px 12px;background:{SURFACE_ELEVATED};border-radius:16px;color:{FOREGROUND};text-align:center;font:600 16px/1.3 {FONT};">{}</div>"#,
            escape(title)
        ),
    };
    let detail_lines: String = details
        .iter()
        .map(|detail| {
            format!(
                r#"<div class="w2d-muted" style="color:{MUTED_FOREGROUND};font:14px/20px {FONT};{TWO_LINES}">{}</div>"#,
                escape(&shorten(detail, CARD_LINE_CHARS))
            )
        })
        .collect();
    format!(
        concat!(
            r#"<a class="w2d-fg" href="{href}" style="display:block;color:{fg};text-decoration:none;">{image}{club}"#,
            r#"<div style="padding:6px 2px 0;"><div style="font:700 16px/22px {font};{clamp}">{title}</div>{details}</div></a>"#,
        ),
        href = escape(href),
        fg = FOREGROUND,
        image = image,
        club = club_line(media),
        font = FONT,
        title = escape(&shorten(title, CARD_LINE_CHARS)),
        clamp = TWO_LINES,
        details = detail_lines,
    )
}

/// Cuts a digest card's text at two lines with an ellipsis where a mail app can (Tony,
/// 2026-12-03: a long club name ran to five lines). [`shorten`] does it for the others. Never a
/// max-height: Outlook on a phone ignores the font sizes, and sliced the second line in half.
const TWO_LINES: &str = "display:block;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-overflow:ellipsis;";

/// `text` in at most `limit` characters, cut after a whole word where there is one, with an ellipsis.
fn shorten(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let head: String = text.chars().take(limit - 1).collect();
    let cuts_a_word = !text.chars().nth(limit - 1).is_some_and(char::is_whitespace);
    let whole: &str = match head.rfind(char::is_whitespace) {
        Some(space) if cuts_a_word && space >= head.len() / 2 => &head[..space],
        _ => &head,
    };
    let kept = whole.trim_end_matches(|c: char| !c.is_alphanumeric() && !")!?".contains(c));
    format!("{}\u{2026}", if kept.is_empty() { whole } else { kept })
}

/// The posting club's round profile picture and name, under the card's poster.
fn club_line(media: &CardMedia) -> String {
    let Some(club_name) = media.club_name.as_deref().filter(|name| !name.is_empty()) else {
        return String::new();
    };
    let logo = match media.club_logo_src.as_deref().filter(|src| !src.is_empty()) {
        Some(src) => format!(
            concat!(
                r#"<td width="20" valign="middle" style="width:20px;padding:0 6px 0 0;">"#,
                r#"<img src="{}" alt="" width="20" height="20" "#,
                r#"style="display:block;width:20px;height:20px;border:0;border-radius:10px;"></td>"#,
            ),
            escape(src)
        ),
        None => String::new(),
    };
    format!(
        concat!(
            r#"<table role="presentation" cellpadding="0" cellspacing="0" "#,
            r#"style="border-collapse:collapse;margin:6px 2px 0;"><tr>"#,
            r#"{logo}<td class="w2d-muted" valign="middle" style="color:{muted};font:600 14px/18px {font};"><div style="{clamp}">{name}</div></td></tr></table>"#,
        ),
        logo = logo,
        muted = MUTED_FOREGROUND,
        font = FONT,
        clamp = TWO_LINES,
        name = escape(&shorten(club_name, CLUB_NAME_CHARS)),
    )
}

/// One event's card and link: the body of single-event emails.
fn event_spotlight(
    intro: &str,
    event: &Event,
    image_src: Option<&str>,
    frontend_url: &str,
    lines: &[String],
) -> String {
    let url = event_url(event.id, frontend_url);
    format!(
        "{}{}{}",
        layout::paragraph(&escape(intro), false),
        layout::info_card(&url, or(&event.title, "Untitled event"), lines, image_src),
        layout::button(&url, "View event on wat2do"),
    )
}

/// A labelled line of a summary, such as a receipt's total.
pub(crate) fn detail_row(label: &str, value: &str) -> String {
    format!(
        concat!(
            r#"<div class="w2d-border" style="padding:12px 0;border-top:1px solid {border};">"#,
            r#"<div class="w2d-muted" style="margin:0 0 4px;color:{muted};font:700 12px/1.4 {font};"#,
            r#"letter-spacing:.06em;text-transform:uppercase;">{label}</div>"#,
            r#"<div class="w2d-fg" style="color:{fg};font:16px/1.45 {font};"><strong>{value}</strong></div></div>"#,
        ),
        border = BORDER,
        muted = MUTED_FOREGROUND,
        font = FONT,
        label = escape(label),
        fg = FOREGROUND,
        value = escape(value),
    )
}

/// `Mon, Nov 2`.
fn day_label(day: NaiveDate) -> String {
    day.format("%a, %b %-d").to_string()
}

/// ("Fri, May 1", "11 AM") in the school's time zone.
fn format_event_date_time(start: Option<DateTime<Utc>>, tz: Tz) -> (String, String) {
    let Some(start) = start else {
        return ("Date TBA".to_owned(), "Time TBA".to_owned());
    };
    let local = start.with_timezone(&tz);
    (day_label(local.date_naive()), time_label(local))
}

fn time_label(local: DateTime<Tz>) -> String {
    use chrono::Timelike;
    let minute = if local.minute() == 0 {
        String::new()
    } else {
        format!(":{:02}", local.minute())
    };
    let hour = match local.hour() % 12 {
        0 => 12,
        hour => hour,
    };
    let am_pm = if local.hour() < 12 { "AM" } else { "PM" };
    format!("{hour}{minute} {am_pm}")
}

fn format_position_deadline(position: &PositionCard, tz: Tz) -> Option<String> {
    if let Some(deadline) = position.deadline_at {
        return Some(day_label(deadline.with_timezone(&tz).date_naive()));
    }
    position.deadline_date.map(day_label)
}

/// An event's days when nobody gave its hour ([`days_without_hour`]).
pub(super) fn event_days(event: &Event, tz: Tz) -> Option<Days> {
    days_without_hour(
        event.dtstart_utc?.with_timezone(&tz),
        event.dtend_utc.map(|end| end.with_timezone(&tz)),
    )
}

/// "Fri, May 1", or "Fri, May 1 - Sun, May 3".
fn days_label(days: Days) -> String {
    if days.first == days.last {
        return day_label(days.first);
    }
    format!("{} - {}", day_label(days.first), day_label(days.last))
}

/// When an event starts, in the school's time zone: its day and hour with `separator` between
/// them, or its day alone when nobody gave an hour.
fn start_line(event: &Event, tz: Tz, separator: &str) -> String {
    if let Some(days) = event_days(event, tz) {
        return days_label(days);
    }
    let (day, time) = format_event_date_time(event.dtstart_utc, tz);
    format!("{day}{separator}{time}")
}

/// When one date is, from its start to its end: "Fri, May 1, 11 AM - 2 PM" with ", " as the
/// `separator`, or its day alone when nobody gave an hour.
pub(crate) fn occurrence_line(
    start: Option<DateTime<Utc>>,
    end: Option<DateTime<Utc>>,
    tz: Tz,
    separator: &str,
) -> String {
    let event = Event {
        dtstart_utc: start,
        dtend_utc: end,
        ..Event::default()
    };
    let line = start_line(&event, tz, separator);
    match end.filter(|_| event_days(&event, tz).is_none()) {
        Some(end) => format!("{line} - {}", time_label(end.with_timezone(&tz))),
        None => line,
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    const TORONTO: Tz = Tz::AMERICA_TORONTO;
    const LINKS: Links = Links {
        frontend_url: "https://uwaterloo.wat2do.io",
        preferences_url: "https://uwaterloo.wat2do.io/profile?tab=notifications",
        unsubscribe_url: "https://uwaterloo.wat2do.io/unsubscribe",
    };

    fn utc(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .with_timezone(&Utc)
    }

    pub(crate) fn event(id: i64, title: &str) -> Event {
        Event {
            id,
            title: title.to_owned(),
            location: "SLC".to_owned(),
            dtstart_utc: Some(utc("2026-05-01T15:00:00+00:00")),
            dtend_utc: None,
        }
    }

    fn card(event: Event, image_src: Option<&str>) -> EventCard {
        EventCard {
            event,
            media: CardMedia {
                image_src: image_src.map(str::to_owned),
                ..CardMedia::default()
            },
        }
    }

    fn position() -> PositionCard {
        PositionCard {
            id: 7,
            title: "VP Events".to_owned(),
            deadline_at: Some(utc("2026-05-08T03:59:00+00:00")),
            deadline_date: None,
            media: CardMedia {
                image_src: Some("cid:position-7".to_owned()),
                club_name: Some("Esports".to_owned()),
                club_logo_src: Some("cid:club-esports".to_owned()),
            },
        }
    }

    #[test]
    fn the_subject_counts_events_and_positions() {
        assert_eq!(
            morning_email_subject(4, 2),
            "4 new events and 2 new positions"
        );
        assert_eq!(morning_email_subject(1, 0), "1 new event");
        assert_eq!(morning_email_subject(0, 1), "1 new position");
    }

    #[test]
    fn the_morning_html_escapes_event_values() {
        let mut tea = event(42, "<script>alert(1)</script>");
        tea.location = "SLC & DC".to_owned();
        let html = render_morning_email_html(
            "2 new events",
            &[card(tea, Some("cid:event-42"))],
            &[],
            TORONTO,
            &LINKS,
        );
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("SLC &amp; DC"));
        assert!(html.contains(r#"src="cid:event-42""#));
        assert!(html.contains("background:#ffffff"));
        assert!(html.contains(r#"href="https://uwaterloo.wat2do.io/events?emailed=42""#));
        assert!(html.contains(">See all new events</a>"));
        assert!(html.contains(r#"href="https://uwaterloo.wat2do.io/events/42""#));
        assert!(!html.contains("New positions"));
    }

    #[test]
    fn the_morning_html_lays_cards_out_two_per_row_on_every_screen() {
        let events: Vec<EventCard> = (1..=3)
            .map(|id| card(event(id, "Tea Tasting"), None))
            .collect();
        let html =
            render_morning_email_html("2 new events", &events, &[position()], TORONTO, &LINKS);
        let (events_table, positions_table) = html.split_once("New positions").unwrap();
        let cell = r#"<td width="50%" valign="top""#;
        // Three events fill a row and a half; one position leaves its right cell empty.
        let row = r#"<tr><td width="50%""#;
        assert_eq!(events_table.matches(row).count(), 2);
        assert_eq!(events_table.matches(cell).count(), 4);
        assert_eq!(positions_table.matches(row).count(), 1);
        assert_eq!(positions_table.matches(cell).count(), 2);
        assert!(events_table.contains("Tea Tasting"));
        assert!(positions_table.contains(r#"src="cid:position-7""#));
        assert!(positions_table.contains("Apply by Thu, May 7"));
        assert!(positions_table.contains(r#"href="https://uwaterloo.wat2do.io/positions""#));
        assert!(positions_table.contains(r#"src="cid:club-esports""#));
        assert!(positions_table.contains("Esports"));
        let positions_only =
            render_morning_email_html("1 new position", &[], &[position()], TORONTO, &LINKS);
        assert!(positions_only.contains(">See all positions</a>"));
    }

    #[test]
    fn the_morning_cards_cut_title_club_and_details_at_two_lines() {
        let mut long = card(event(42, "Winter <Formal>"), Some("cid:event-42"));
        long.event.location = "Federation Hall & Main Campus".to_owned();
        long.media.club_name = Some("Graduate Student Association & Co".to_owned());
        let html = render_morning_email_html("1 new event", &[long], &[], TORONTO, &LINKS);
        assert!(html.contains(&format!(
            r#"font:700 16px/22px {FONT};{TWO_LINES}">Winter &lt;Formal&gt;</div>"#
        )));
        assert!(html.contains(&format!(
            r#"{TWO_LINES}">Graduate Student Association…</div></td>"#
        )));
        assert!(html.contains(&format!(
            r#"{TWO_LINES}">Federation Hall &amp; Main Campus</div>"#
        )));
        // A fixed height slices a line in half wherever the mail app picks its own text size.
        assert!(!html.contains("max-height"));
        // Half the old spacing: 8px between the two columns, 10px under each row.
        assert!(html.contains("padding:0 4px 10px 0;"));
        assert!(html.contains("padding:0 0 10px 4px;"));
    }

    #[test]
    fn card_text_is_shortened_after_a_whole_word() {
        let club = |name: &str| shorten(name, CLUB_NAME_CHARS);
        assert_eq!(club("Creators Collective"), "Creators Collective");
        assert_eq!(
            club("The Islamic Information Center of the University Waterloo (IICUW)"),
            "The Islamic Information\u{2026}"
        );
        assert_eq!(
            club("Association of Korean Canadian Scientists and Engineers"),
            "Association of Korean\u{2026}"
        );
        // Exactly at the limit stays, a word that ends there is kept, a dash before the cut is not.
        assert_eq!(shorten("Tea and Talk", 12), "Tea and Talk");
        assert_eq!(shorten("Tea and Talk Night", 13), "Tea and Talk\u{2026}");
        assert_eq!(shorten("Tea Night - Winter", 13), "Tea Night\u{2026}");
        // No space to cut at, and letters longer than one byte.
        assert_eq!(
            shorten("\u{c9}tudiantsInternationaux", 10),
            "\u{c9}tudiants\u{2026}"
        );
        assert_eq!(
            shorten("\u{1f389}\u{1f389}\u{1f389}\u{1f389}", 3),
            "\u{1f389}\u{1f389}\u{2026}"
        );
        // The longest date line is never cut.
        let date = "Wed, Sep 30 \u{b7} 11:30 AM - 12:30 PM";
        assert_eq!(shorten(date, CARD_LINE_CHARS), date);
    }

    #[test]
    fn the_morning_text_lists_every_card_and_the_unsubscribe_link() {
        let mut no_deadline = position();
        no_deadline.deadline_at = None;
        no_deadline.title = String::new();
        let mut dated = position();
        dated.deadline_at = None;
        dated.deadline_date = NaiveDate::from_ymd_opt(2026, 5, 8);
        let mut tba = event(43, "");
        tba.location = String::new();
        tba.dtstart_utc = None;
        let text = render_morning_email_text(
            "2 new events and 2 new positions",
            &[card(event(42, "Tea Tasting"), None), card(tba, None)],
            &[no_deadline, dated],
            TORONTO,
            &LINKS,
        );
        assert_eq!(
            text,
            "2 new events and 2 new positions\n\nNew events\n\n\
             - Tea Tasting | Fri, May 1 11 AM | SLC | https://uwaterloo.wat2do.io/events/42\n\
             - Untitled event | Date TBA Time TBA | Location TBA | https://uwaterloo.wat2do.io/events/43\n\n\
             New positions\n\n\
             - Untitled position | No deadline listed | https://uwaterloo.wat2do.io/positions\n\
             - VP Events | Apply by Fri, May 8 | https://uwaterloo.wat2do.io/positions\n\n\
             Manage email preferences: https://uwaterloo.wat2do.io/profile?tab=notifications\n\
             Unsubscribe from the morning email: https://uwaterloo.wat2do.io/unsubscribe\n\n\
             wat2do helps students discover campus events."
        );
    }

    #[test]
    fn every_email_uses_the_site_font() {
        let html = render_morning_email_html(
            "Today",
            &[card(event(42, "Tea"), None)],
            &[],
            TORONTO,
            &LINKS,
        );
        assert!(html.contains("api.fontshare.com/v2/css?f[]=satoshi"));
        assert!(!html.contains("{font}"));
        assert!(!html.contains(" sans-serif;"));
        assert_eq!(
            html.matches("font:").count(),
            html.matches("Satoshi,system-ui").count()
        );
        let reminder = render_event_reminder_html(
            "x",
            &event(42, "Tea"),
            Some("cid:event-image"),
            TORONTO,
            &LINKS,
        );
        assert_eq!(
            reminder.matches("font:").count(),
            reminder.matches("Satoshi,system-ui").count()
        );
    }

    #[test]
    fn the_reminder_reads_the_occurrence_in_local_time() {
        let mut tea = event(42, "<Tea>");
        tea.dtend_utc = Some(utc("2026-05-01T16:30:00+00:00"));
        let subject = event_reminder_subject(&tea, TORONTO);
        assert_eq!(subject, "Starts in about 1 hour: <Tea>");
        assert_eq!(
            event_reminder_subject(&event(1, ""), TORONTO),
            "Starts in about 1 hour: Your event"
        );
        let text = render_event_reminder_text(&subject, &tea, TORONTO, &LINKS);
        assert!(text.contains("You're going to this event. It starts in about an hour.\n"));
        assert!(text.contains("- When: Fri, May 1, 11 AM - 12:30 PM\n- Where: SLC\n"));
        assert!(
            text.contains(
                "Unsubscribe from event reminders: https://uwaterloo.wat2do.io/unsubscribe"
            )
        );
        let html =
            render_event_reminder_html(&subject, &tea, Some("cid:event-image"), TORONTO, &LINKS);
        assert!(html.contains("&lt;Tea&gt;"));
        assert!(html.contains(r#"<img src="cid:event-image""#));
        assert!(html.contains(r#"<img src="cid:wat2do-logo" alt="wat2do""#));
        assert_eq!(
            html.matches(r#"href="https://uwaterloo.wat2do.io/events/42""#)
                .count(),
            3
        );
        assert!(html.contains("You&#x27;re going to this event."));
        let bare = render_event_reminder_html(&subject, &tea, None, TORONTO, &LINKS);
        assert_eq!(
            bare.matches(r#"href="https://uwaterloo.wat2do.io/events/42""#)
                .count(),
            2
        );
    }

    #[test]
    fn times_follow_daylight_saving_and_half_hour_zones() {
        // 2026-11-01 is the end of daylight saving time in North America.
        let before = Some(Utc.with_ymd_and_hms(2026, 10, 31, 13, 0, 0).unwrap());
        let after = Some(Utc.with_ymd_and_hms(2026, 11, 2, 13, 0, 0).unwrap());
        assert_eq!(
            format_event_date_time(before, TORONTO),
            ("Sat, Oct 31".into(), "9 AM".into())
        );
        assert_eq!(
            format_event_date_time(after, TORONTO),
            ("Mon, Nov 2".into(), "8 AM".into())
        );
        let st_johns: Tz = "America/St_Johns".parse().unwrap();
        assert_eq!(
            format_event_date_time(after, st_johns),
            ("Mon, Nov 2".into(), "9:30 AM".into())
        );
        let midnight = Some(Utc.with_ymd_and_hms(2026, 11, 2, 5, 5, 0).unwrap());
        assert_eq!(
            format_event_date_time(midnight, TORONTO),
            ("Mon, Nov 2".into(), "12:05 AM".into())
        );
        let noon = Some(Utc.with_ymd_and_hms(2026, 11, 2, 17, 0, 0).unwrap());
        assert_eq!(format_event_date_time(noon, TORONTO).1, "12 PM");
    }

    #[test]
    fn british_columbia_no_longer_falls_back() {
        // UBC Symphony Orchestra, Nov 6 2026, 7:30-9:30 PM: BC stays on UTC-07.
        let vancouver: Tz = "America/Vancouver".parse().unwrap();
        assert_eq!(
            occurrence_line(
                Some(Utc.with_ymd_and_hms(2026, 11, 7, 2, 30, 0).unwrap()),
                Some(Utc.with_ymd_and_hms(2026, 11, 7, 4, 30, 0).unwrap()),
                vancouver,
                ", ",
            ),
            "Fri, Nov 6, 7:30 PM - 9:30 PM"
        );
    }

    #[test]
    fn a_day_without_an_hour_is_named_alone_in_every_email() {
        let mut trip = event(42, "Ski Trip");
        trip.dtstart_utc = Some(utc("2027-01-15T05:00:00+00:00"));
        let subject = event_reminder_subject(&trip, TORONTO);
        assert_eq!(subject, "Tomorrow: Ski Trip");
        let reminder = render_event_reminder_text(&subject, &trip, TORONTO, &LINKS);
        assert!(reminder.contains("It starts tomorrow, Fri, Jan 15.\n"));
        assert!(reminder.contains("- When: Fri, Jan 15\n- Where: SLC\n"));
        let reminder_html = render_event_reminder_html(&subject, &trip, None, TORONTO, &LINKS);
        let cards = [card(trip.clone(), None)];
        let morning = render_morning_email_text("x", &cards, &[], TORONTO, &LINKS);
        assert!(morning.contains("- Ski Trip | Fri, Jan 15 | SLC | "));
        let morning_html = render_morning_email_html("x", &cards, &[], TORONTO, &LINKS);
        for email in [&reminder, &reminder_html, &morning, &morning_html] {
            assert!(email.contains("Fri, Jan 15"));
            assert!(!email.contains(" AM") && !email.contains("hour"), "{email}");
        }
        // Over several days it names the first and the last.
        trip.dtend_utc = Some(utc("2027-01-18T05:00:00+00:00"));
        assert_eq!(
            occurrence_line(trip.dtstart_utc, trip.dtend_utc, TORONTO, ", "),
            "Fri, Jan 15 - Sun, Jan 17"
        );
        // A party from midnight to 3 AM keeps its hours.
        trip.dtend_utc = Some(utc("2027-01-15T08:00:00+00:00"));
        assert_eq!(
            occurrence_line(trip.dtstart_utc, trip.dtend_utc, TORONTO, ", "),
            "Fri, Jan 15, 12 AM - 3 AM"
        );
    }
}
