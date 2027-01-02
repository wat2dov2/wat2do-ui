//! What the bubble is told while its message is answered: each step as it
//! happens, never one that did not, then the answer. They travel as
//! server-sent events, which Caddy passes on at once and our own compression
//! leaves alone.

use chrono::NaiveDate;
use serde::Serialize;
use tokio::sync::mpsc::UnboundedSender;
use utoipa::ToSchema;

use super::SiteMessageResponse;
use super::cards::Cards;
use super::search::{Listing, Search};
use crate::api::json;

/// A step's words are cut to this many characters, so that its line fits on a phone.
const MAXIMUM_WORDS: usize = 24;

#[derive(Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SiteMessageEvent<'a> {
    /// The AI is given the message.
    Reading {
        /// What a page shows if the connection breaks before the answer: who can
        /// help, when the message sounds like danger.
        #[schema(required)]
        cards: Option<Box<Cards>>,
    },
    Searching {
        #[schema(inline)]
        listing: Listing,
        /// What it searches for: plain text on one short line.
        #[schema(required)]
        words: Option<String>,
        /// The days it asks for, from the first to the last.
        #[schema(required, value_type = Option<String>, format = Date)]
        #[serde(serialize_with = "json::option_date")]
        from: Option<NaiveDate>,
        #[schema(required, value_type = Option<String>, format = Date)]
        #[serde(serialize_with = "json::option_date")]
        to: Option<NaiveDate>,
    },
    /// What the search before it found.
    Found {
        #[schema(inline)]
        listing: Listing,
        #[schema(minimum = 0)]
        count: usize,
    },
    /// The AI has begun the reply.
    Writing,
    /// Always the last one.
    Answer(Box<SiteMessageResponse<'a>>),
}

impl SiteMessageEvent<'_> {
    /// The step of a `search` that may show `words`.
    pub fn searching(search: &Search, words: Option<&str>) -> Self {
        let (from, to) = search.days();
        Self::Searching {
            listing: search.listing(),
            words: words.and_then(short),
            from,
            to,
        }
    }
}

/// `words` on one line and short, cut after a whole one, or none when there are none.
fn short(words: &str) -> Option<String> {
    let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= MAXIMUM_WORDS {
        return (!line.is_empty()).then_some(line);
    }
    let start: String = line.chars().take(MAXIMUM_WORDS + 1).collect();
    let cut = match start.rfind(' ') {
        Some(end) => start[..end].to_owned(),
        None => start.chars().take(MAXIMUM_WORDS).collect(),
    };
    Some(format!("{cut}…"))
}

/// Where the events of one message go, each as JSON.
pub struct Listener(pub UnboundedSender<String>);

impl Listener {
    pub fn tell(&self, event: &SiteMessageEvent<'_>) {
        match serde_json::to_string(event) {
            // A visitor who has left hears nothing more.
            Ok(event) => drop(self.0.send(event)),
            Err(error) => tracing::error!("A step of a site message cannot be told: {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_steps_words_are_one_short_line() {
        assert_eq!(short("  free\n pizza "), Some("free pizza".into()));
        assert_eq!(short(" \n"), None);
        let whole = "é".repeat(MAXIMUM_WORDS);
        assert_eq!(short(&whole), Some(whole.clone()));
        assert_eq!(short(&format!("{whole}é")), Some(format!("{whole}…")));
        assert_eq!(short(&format!("{whole} é")), Some(format!("{whole}…")));
        let cut = short("symposium on neuroscience research");
        assert_eq!(cut, Some("symposium on…".into()));
    }
}
