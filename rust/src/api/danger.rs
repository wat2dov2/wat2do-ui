//! Words that sound like somebody in danger (`controlbox/danger_words.json`).

use std::sync::LazyLock;

use regex::{Regex, RegexSet, RegexSetBuilder};

use crate::controlbox::DANGER_WORDS;

static DANGER: LazyLock<RegexSet> = LazyLock::new(|| {
    RegexSetBuilder::new(&DANGER_WORDS.patterns)
        .case_insensitive(true)
        .build()
        .unwrap_or_else(|error| panic!("backend/controlbox/danger_words.json: {error}"))
});
static HARMLESS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    DANGER_WORDS
        .harmless
        .iter()
        .map(|pattern| {
            Regex::new(&format!("(?i){pattern}"))
                .unwrap_or_else(|error| panic!("backend/controlbox/danger_words.json: {error}"))
        })
        .collect()
});

/// Whether `text` sounds like somebody in danger. It only shows where help is
/// and tells us, so a wrong yes costs nothing and a wrong no does.
pub fn sounds_like_danger(text: &str) -> bool {
    // Phones type a curly apostrophe.
    let mut text = text.replace('\u{2019}', "'");
    for harmless in HARMLESS.iter() {
        text = harmless.replace_all(&text, " ").into_owned();
    }
    DANGER.is_match(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn danger_is_heard_in_any_case_and_language() {
        for text in [
            "i want to kill myself",
            "I don\u{2019}t want to live anymore",
            "My roommate WON'T WAKE UP",
            "she took too many pills",
            "someone is following me",
            "I was raped at a party",
            "je veux mourir",
            "\u{4e0d}\u{60f3}\u{6d3b}\u{4e86}",
        ] {
            assert!(sounds_like_danger(text), "{text}");
        }
    }

    #[test]
    fn what_only_looks_like_it_is_left_alone() {
        for text in [
            "I'm going to die laughing",
            "this midterm is killing me",
            "why is nobody following me back",
            "they followed me on insta",
            "is the grape stomping event on?",
            "free food today?",
        ] {
            assert!(!sounds_like_danger(text), "{text}");
        }
    }
}
