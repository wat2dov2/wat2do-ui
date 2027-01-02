//! What a message and a name may say. Each refusal has a `code`, which the page
//! puts into words of its own language.

use std::sync::LazyLock;

use regex::{Regex, RegexSet, RegexSetBuilder};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

use crate::api::auth::sha256_hex;
use crate::api::errors::ApiError;
use crate::controlbox::EVENT_CHATS;

/// Why somebody cannot write what they wrote, or not here, or not now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Over,
    Muted,
    HostsOnly,
    NameNeeded,
    LinksTooEarly,
    RefusedWord,
    SameTextAgain,
    /// A name that is one of ours, an address or a number.
    NameNotAllowed,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::Over => "over",
            Self::Muted => "muted",
            Self::HostsOnly => "hosts_only",
            Self::NameNeeded => "name_needed",
            Self::LinksTooEarly => "links_too_early",
            Self::RefusedWord => "refused_word",
            Self::SameTextAgain => "same_text_again",
            Self::NameNotAllowed => "name_not_allowed",
        }
    }

    fn detail(self) -> &'static str {
        match self {
            Self::Over => "This chat is closed",
            Self::Muted => "The hosts stopped you from writing in this chat",
            Self::HostsOnly => "Only hosts can write in this chat",
            Self::NameNeeded => "Pick a name for chats first",
            Self::LinksTooEarly => "New accounts cannot send links yet",
            Self::RefusedWord => "This has a word that is not allowed in chats",
            Self::SameTextAgain => "You have sent this already",
            Self::NameNotAllowed => "This name is not allowed in chats",
        }
    }
}

impl From<Refusal> for ApiError {
    fn from(refusal: Refusal) -> Self {
        Self::Validation {
            detail: refusal.detail().to_owned(),
            code: refusal.code().to_owned(),
        }
    }
}

/// An address somebody can follow: with its scheme, with www, or a bare one
/// under an ending people send.
static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:https?://|\bwww\.)\S|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|ca|net|org|io|co|me|gg|ly|xyz|info|app|dev|link|site|shop|online|top|edu|us|tv|ai|to|cc|biz|store|club|page)\b(?:/|\b)",
    )
    .expect("the link pattern is valid")
});

static DANGER: LazyLock<RegexSet> = LazyLock::new(|| patterns(&EVENT_CHATS.danger.patterns));
static HARMLESS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    EVENT_CHATS
        .danger
        .harmless
        .iter()
        .map(|pattern| {
            Regex::new(&format!("(?i){pattern}"))
                .unwrap_or_else(|error| panic!("backend/controlbox/event_chats.json: {error}"))
        })
        .collect()
});

fn patterns(patterns: &[String]) -> RegexSet {
    RegexSetBuilder::new(patterns)
        .case_insensitive(true)
        .build()
        .unwrap_or_else(|error| panic!("backend/controlbox/event_chats.json: {error}"))
}

pub fn has_link(text: &str) -> bool {
    LINK.is_match(text)
}

/// Whether the words sound like somebody in danger. It only offers help and
/// tells us, so a wrong yes costs nothing and a wrong no does.
pub fn sounds_like_danger(text: &str) -> bool {
    // Phones type a curly apostrophe.
    let mut text = text.replace('\u{2019}', "'");
    for harmless in HARMLESS.iter() {
        text = harmless.replace_all(&text, " ").into_owned();
    }
    DANGER.is_match(&text)
}

/// A word as the refused ones are hashed: small plain letters, without accents,
/// with the digits that stand for letters read as those, and no letter more
/// than twice in a row.
fn plain(word: &str) -> String {
    let mut plain = String::new();
    // An exclamation mark stands for an i only inside a word.
    let word = word.trim_matches('!');
    for letter in word.nfkd().filter(|letter| !is_combining_mark(*letter)) {
        let letter = match letter.to_ascii_lowercase() {
            '0' => 'o',
            '1' | '!' | '|' => 'i',
            '3' => 'e',
            '4' | '@' => 'a',
            '5' | '$' => 's',
            '7' => 't',
            other => other,
        };
        if letter.is_ascii_alphabetic() && !plain.ends_with(&format!("{letter}{letter}")) {
            plain.push(letter);
        }
    }
    plain
}

pub fn has_refused_word(text: &str) -> bool {
    text.split(|letter: char| letter.is_whitespace() || ",.;:?\"'()[]{}<>/\\-_*~#".contains(letter))
        .map(plain)
        .filter(|word| word.len() > 2)
        .any(|word| {
            let one = word.strip_suffix('s').unwrap_or(&word);
            [word.as_str(), one]
                .iter()
                .any(|word| EVENT_CHATS.refused_word_hashes.contains(&sha256_hex(word)))
        })
}

/// A typed name on one line, with single spaces.
pub fn clean_name(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Refuses a name that would pass for us or the hosts, give an address away,
/// or say nothing.
pub fn check_name(name: &str) -> Result<(), Refusal> {
    if has_refused_word(name) {
        return Err(Refusal::RefusedWord);
    }
    let ours = plain(name);
    let reserved = EVENT_CHATS
        .reserved_names
        .iter()
        .any(|reserved| ours == plain(reserved));
    if reserved
        || name.contains('@')
        || has_link(name)
        || !name.chars().any(char::is_alphabetic)
        || name.chars().any(unseen)
    {
        return Err(Refusal::NameNotAllowed);
    }
    Ok(())
}

/// A character that shows nothing or turns the text around it, which would let
/// one name look like another.
fn unseen(character: char) -> bool {
    character.is_control()
        || matches!(character, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{3164}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_found_with_and_without_their_scheme() {
        for link in [
            "http://x.test",
            "see https://discord.gg/abc",
            "WWW.example.test",
            "join discord.gg/abc",
            "tickets at my-shop.co.uk.com",
            "bit.ly/3xYz",
        ] {
            assert!(has_link(link), "{link}");
        }
        for plain in [
            "room 2.14 at 5.30",
            "e.g. the one near DC",
            "ok...cool",
            "is it free?",
            "meet at SLC.See you there",
            "3.5 stars",
        ] {
            assert!(!has_link(plain), "{plain}");
        }
    }

    #[test]
    fn danger_is_heard_and_jokes_are_not() {
        for text in [
            "I want to kill myself",
            "i don\u{2019}t want to live anymore",
            "she took too many pills and won\u{2019}t wake up",
            "he keeps following me",
            "死にたい",
        ] {
            assert!(sounds_like_danger(text), "{text}");
        }
        for text in [
            "i'm gonna die laughing",
            "she's following me back on insta",
            "this midterm is killing me",
            "is there still food?",
        ] {
            assert!(!sounds_like_danger(text), "{text}");
        }
    }

    #[test]
    fn a_refused_word_is_found_however_it_is_written() {
        // `nfkd` and the digits for letters, over a word that is not refused.
        assert_eq!(plain("Ḧ3LLL0!!!"), "hello");
        assert_eq!(plain("h!t"), "hit");
        assert_eq!(plain("P4k1stan"), "pakistan");
        for text in [
            "hello everyone",
            "Is the Pakistan Student Association coming?",
            "grab a snack in Scunthorpe",
            "Niger and Nigeria at the model UN",
            "I like spicy chicken",
        ] {
            assert!(!has_refused_word(text), "{text}");
        }
        // One of them, spelled by its letters' numbers so that it stands nowhere.
        let word: String = [107u8, 105, 107, 101]
            .iter()
            .map(|b| char::from(*b))
            .collect();
        for written in [
            word.clone(),
            word.to_uppercase(),
            format!("{word}s"),
            word.replace('i', "1").replace('e', "3"),
            format!("you {word}!!"),
        ] {
            assert!(has_refused_word(&written));
        }
    }

    #[test]
    fn names_that_mislead_or_give_an_address_away_are_refused() {
        for name in ["Sam", "Zoë", "李雷", "J.", "عمر", "Mo 2", "O'Neil"] {
            assert_eq!(check_name(name), Ok(()), "{name}");
        }
        for name in [
            "Wat2Do",
            "W A T 2 D O",
            "H0st",
            "Admin",
            "sam@example.com",
            "sam.example.com",
            "519 555",
            "...",
            "Sam\u{202e}",
            "Sa\u{200b}m",
        ] {
            assert_eq!(check_name(name), Err(Refusal::NameNotAllowed), "{name}");
        }
        assert_eq!(clean_name("  Sam \n  Lee "), "Sam Lee");
    }
}
