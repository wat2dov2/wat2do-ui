//! What the forms take from a poster, one detail at a time.
//!
//! The model answers with one JSON object per line, each naming one or more
//! details ([`Form::take`]), in the order the prompts ask for them
//! (`scraper/poster_event.md` and `scraper/poster_position.md` in the local
//! prompts folder). Its answer is untrusted: a detail that is not what the form
//! can hold stays empty and the others still count.

use chrono::{DateTime, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::api::json;
use crate::api::messages::{EVENT_IMAGE_NO_EVENT, POSITION_IMAGE_NO_POSITION};
use crate::constants::{
    EVENT_CATEGORIES, MAX_POSITION_DESCRIPTION_LENGTH, MAX_POSITION_DETAIL_LENGTH,
    MAX_POSITION_REQUIREMENT_COUNT, MAX_POSITION_REQUIREMENT_LENGTH, MAX_POSITION_TITLE_LENGTH,
};
use crate::prompts;
use crate::schools::School;
use crate::text::python_strip;
use crate::time_zones::Tz;

pub const POSITION_TYPES: &[&str] = &[
    "executive",
    "committee",
    "volunteer",
    "staff",
    "internship",
    "general",
];

/// A date without a year is at most this long ago, else it is next year's.
const DAYS_BACK: u64 = 14;
const LOCAL_FORMAT: &str = "%Y-%m-%dT%H:%M";

/// The values of a form that a poster is read for.
pub trait Form: Default + Serialize + Send + 'static {
    /// The prompt the model reads the poster by.
    const PROMPT: &str;
    /// What a visitor is told when the poster has nothing for this form.
    const NOTHING_FOUND: &str;

    /// Takes one detail of the model's answer.
    fn take(&mut self, name: &str, value: &Value, zone: Tz);
    /// Whether the poster had something for this form: without a title it did not.
    fn is_found(&self) -> bool;
    fn set_club(&mut self, club_id: i32);
    fn set_picture(&mut self, url: String);

    /// Takes a line of the model's answer, and says which club it named.
    fn take_line(&mut self, line: &str, zone: Tz) -> Option<String> {
        // Whatever is no object, such as a code fence, says nothing.
        let details: Map<String, Value> = serde_json::from_str(line.trim()).ok()?;
        for (name, value) in &details {
            self.take(name, value, zone);
        }
        details.get("club").and_then(text)
    }
}

/// The prompt for a poster that was sent in at `school` now.
pub fn prompt<F: Form>(school: &School, now: DateTime<Utc>) -> anyhow::Result<String> {
    let local = now.with_timezone(&school.tz());
    let today = local.date_naive();
    let semester = match (school.semester_start, school.semester_end) {
        (Some(start), Some(end)) if start <= today && today <= end => {
            format!("The semester runs from {start} to {end}.\n")
        }
        _ => String::new(),
    };
    Ok(prompts::fill(
        &prompts::read(F::PROMPT)?,
        &[
            ("school", school.name.clone()),
            ("now", local.format("%A, %Y-%m-%d, %H:%M").to_string()),
            ("time_zone", school.tz().to_string()),
            ("semester", semester),
            ("years", years(today)),
            ("categories", EVENT_CATEGORIES.join(", ")),
        ],
    ))
}

/// Which year a date without one is in, which the model often gets wrong by itself.
fn years(today: NaiveDate) -> String {
    let first = today - Days::new(DAYS_BACK);
    let last = first
        .checked_add_months(chrono::Months::new(12))
        .unwrap_or(first)
        - Days::new(1);
    let (this_year, next_year) = (first.format("%Y"), last.format("%Y"));
    if this_year.to_string() == next_year.to_string() {
        return format!("the date is in {this_year}.");
    }
    format!(
        "{} to December 31 is {this_year}, January 1 to {} is {next_year}.",
        first.format("%B %-d"),
        last.format("%B %-d"),
    )
}

/// The text of a detail, or none when it is blank or no text.
fn text(value: &Value) -> Option<String> {
    let text = python_strip(value.as_str()?);
    (!text.is_empty()).then(|| text.to_owned())
}

/// A text cut to what its field holds.
fn text_within(value: &Value, limit: usize) -> Option<String> {
    Some(text(value)?.chars().take(limit).collect())
}

/// The different texts of a list.
fn texts(value: &Value, limit: usize) -> Vec<String> {
    let mut texts: Vec<String> = Vec::new();
    for item in value.as_array().into_iter().flatten() {
        if let Some(item) = text_within(item, limit)
            && !texts.contains(&item)
        {
            texts.push(item);
        }
    }
    texts
}

/// A day, and its hour when the poster prints one.
fn moment(value: &Value) -> Option<(NaiveDate, Option<NaiveTime>)> {
    let text = value.as_str()?.trim();
    if let Ok(day) = text.parse::<NaiveDate>() {
        return Some((day, None));
    }
    let at = NaiveDateTime::parse_from_str(text, LOCAL_FORMAT)
        .or_else(|_| text.parse::<NaiveDateTime>())
        .ok()?;
    Some((at.date(), Some(at.time())))
}

/// One occurrence of the event form, in the poster's local time.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, utoipa::ToSchema)]
#[schema(as = EventFormOccurrenceResponse)]
pub struct FormOccurrence {
    /// At midnight when the poster prints no hour, as an event without one is stored.
    pub dtstart_local: String,
    pub dtend_local: String,
}

fn occurrence(date: &Value) -> Option<FormOccurrence> {
    let (day, hour) = moment(&date["start"])?;
    let start = day.and_time(hour.unwrap_or(NaiveTime::MIN));
    let end = moment(&date["end"])
        .map(|(day, hour)| match hour {
            Some(hour) => day.and_time(hour),
            // Without an hour the last day is meant to its end.
            None => day.and_hms_opt(23, 59, 0).expect("23:59 is a time"),
        })
        .filter(|end| *end > start && (hour.is_some() || end.date() > day));
    let written = |at: NaiveDateTime| at.format(LOCAL_FORMAT).to_string();
    Some(FormOccurrence {
        dtstart_local: written(start),
        dtend_local: end.map(written).unwrap_or_default(),
    })
}

/// `EventFormDataResponse`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct EventForm {
    pub title: String,
    /// The school's club the poster names, when one has that name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub club_id: Option<i32>,
    pub description: String,
    pub occurrences: Vec<FormOccurrence>,
    pub location: String,
    pub category: String,
    #[serde(serialize_with = "json::float")]
    pub price: f64,
    pub food: Vec<String>,
    pub registration: bool,
    pub source_image_url: Option<String>,
}

impl Form for EventForm {
    const PROMPT: &str = "scraper/poster_event.md";
    const NOTHING_FOUND: &str = EVENT_IMAGE_NO_EVENT;

    fn take(&mut self, name: &str, value: &Value, _zone: Tz) {
        match name {
            "title" => self.title = text(value).unwrap_or_default(),
            "description" => self.description = text(value).unwrap_or_default(),
            "location" => self.location = text(value).unwrap_or_default(),
            "category" => {
                self.category = text(value)
                    .filter(|category| EVENT_CATEGORIES.contains(&category.as_str()))
                    .unwrap_or_default();
            }
            "price" => self.price = value.as_f64().unwrap_or_default().max(0.0),
            "registration" => self.registration = value.as_bool().unwrap_or_default(),
            "food" => self.food = texts(value, usize::MAX),
            "dates" => {
                let dates = value.as_array().into_iter().flatten();
                self.occurrences = dates.filter_map(occurrence).collect();
                self.occurrences.sort();
                self.occurrences.dedup();
            }
            _ => {}
        }
    }

    fn is_found(&self) -> bool {
        !self.title.is_empty()
    }

    fn set_club(&mut self, club_id: i32) {
        self.club_id = Some(club_id);
    }

    fn set_picture(&mut self, url: String) {
        self.source_image_url = Some(url);
    }
}

/// `PositionImageResponse`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PositionForm {
    pub title: String,
    /// The school's club the poster names, when one has that name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub club_id: Option<i32>,
    pub description: String,
    pub position_type: &'static str,
    pub requirements: Vec<String>,
    pub commitment: Option<String>,
    pub compensation: Option<String>,
    pub is_paid: Option<bool>,
    pub location: Option<String>,
    pub contact_email: Option<String>,
    #[serde(serialize_with = "json::option_date")]
    pub deadline_date: Option<NaiveDate>,
    /// With the offset the school's clock has then.
    pub deadline_at: Option<String>,
    pub source_image_url: Option<String>,
}

impl Default for PositionForm {
    fn default() -> Self {
        Self {
            title: String::new(),
            club_id: None,
            description: String::new(),
            position_type: "general",
            requirements: Vec::new(),
            commitment: None,
            compensation: None,
            is_paid: None,
            location: None,
            contact_email: None,
            deadline_date: None,
            deadline_at: None,
            source_image_url: None,
        }
    }
}

impl Form for PositionForm {
    const PROMPT: &str = "scraper/poster_position.md";
    const NOTHING_FOUND: &str = POSITION_IMAGE_NO_POSITION;

    fn take(&mut self, name: &str, value: &Value, zone: Tz) {
        let detail = || text_within(value, MAX_POSITION_DETAIL_LENGTH);
        match name {
            "title" => {
                self.title = text_within(value, MAX_POSITION_TITLE_LENGTH).unwrap_or_default();
            }
            "description" => {
                self.description = text_within(value, MAX_POSITION_DESCRIPTION_LENGTH as usize)
                    .unwrap_or_default();
            }
            "position_type" => {
                let named = POSITION_TYPES.iter().find(|kind| value == **kind);
                self.position_type = named.unwrap_or(&"general");
            }
            "requirements" => {
                self.requirements = texts(value, MAX_POSITION_REQUIREMENT_LENGTH);
                self.requirements.truncate(MAX_POSITION_REQUIREMENT_COUNT);
            }
            "commitment" => self.commitment = detail(),
            "compensation" => self.compensation = detail(),
            "location" => self.location = detail(),
            "is_paid" => self.is_paid = value.as_bool(),
            "contact_email" => {
                self.contact_email = text(value).filter(|email| email.contains('@'));
            }
            "deadline" => {
                let deadline = moment(value);
                self.deadline_date = deadline.map(|(day, _)| day);
                self.deadline_at = deadline
                    .and_then(|(day, hour)| {
                        zone.from_local_datetime(&day.and_time(hour?)).earliest()
                    })
                    .map(|at| json::format_offset_datetime(&at.fixed_offset()));
            }
            _ => {}
        }
    }

    fn is_found(&self) -> bool {
        !self.title.is_empty()
    }

    fn set_club(&mut self, club_id: i32) {
        self.club_id = Some(club_id);
    }

    fn set_picture(&mut self, url: String) {
        self.source_image_url = Some(url);
    }
}
