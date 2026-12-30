//! How a search's words are matched against a listing: whole short words,
//! parts of longer ones, a few synonyms and one typo, each worth its score.
//! The prompt was tested with exactly this matching.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\W_]+").expect("a valid regex"));

/// Words that say nothing about what is looked for.
static IGNORED: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    "the a an and or of for to in on at by with is are any event events club clubs society \
     association student students university meeting this that my our your i you we me do does \
     have has there about what when where who how"
        .split_whitespace()
        .collect()
});

/// What else a word is called in titles and names.
const SYNONYMS: [(&str, &str); 19] = [
    ("movie", "film screening"),
    ("film", "movie screening"),
    ("hike", "outdoor hiking trail"),
    ("party", "social night formal dance"),
    ("job", "career recruit employer networking"),
    ("jobs", "career recruit employer networking"),
    ("career", "employer recruit networking"),
    ("coding", "hackathon programming software code"),
    ("volunteer", "volunteering charity donation"),
    ("gym", "fitness workout"),
    ("workout", "fitness gym"),
    ("dance", "dancing"),
    ("music", "concert jam band choir"),
    ("food", "snacks pizza"),
    ("religious", "christian muslim jewish prayer"),
    ("cs", "computer"),
    ("ski", "snow snowboard"),
    ("games", "game board"),
    ("art", "arts craft paint"),
];

/// The words of `query` worth looking for, lower-cased.
pub fn words(query: &str) -> Vec<String> {
    let query = query.to_lowercase();
    WORD.find_iter(&query)
        .map(|word| word.as_str())
        .filter(|word| word.chars().count() > 1 && !IGNORED.contains(word))
        .map(str::to_owned)
        .collect()
}

/// How well `words` match a listing whose name is `name` and whose other text
/// is `details`, both lower-cased; 0 when they do not.
pub fn score(words: &[String], name: &str, details: &str) -> f64 {
    let mut score = 0.0;
    let mut hits = 0;
    for word in words {
        let worth = if is_near(word, name) {
            3.0
        } else if is_near(word, details) {
            1.0
        } else if synonyms(word).any(|synonym| is_near(synonym, name)) {
            1.5
        } else {
            continue;
        };
        score += worth;
        hits += 1;
    }
    if hits == 0 {
        return 0.0;
    }
    score * (f64::from(hits) / words.len() as f64).powi(2)
}

fn synonyms(word: &str) -> impl Iterator<Item = &'static str> {
    SYNONYMS
        .iter()
        .filter(move |(known, _)| *known == word)
        .flat_map(|(_, synonyms)| synonyms.split_whitespace())
}

/// Whether `text` holds `word`: a short one as a word of its own, a longer one
/// anywhere, and one of six letters or more with a typo too.
fn is_near(word: &str, text: &str) -> bool {
    let letters: Vec<char> = word.chars().collect();
    let stem = match word.strip_suffix('s') {
        Some(stem) if letters.len() > 4 => stem,
        _ => word,
    };
    let stem_length = stem.chars().count();
    if stem_length <= 3 {
        return is_a_word_of(stem, text)
            || text.split_whitespace().any(|token| {
                token.ends_with(stem)
                    || token
                        .strip_prefix(stem)
                        .is_some_and(|ending| matches!(ending, "s" | "ing" | "ning"))
            });
    }
    text.contains(stem)
        || (stem_length > 5
            && text
                .split_whitespace()
                .filter(|token| token.chars().next() == letters.first().copied())
                .any(|token| {
                    let token: Vec<char> = token.chars().collect();
                    token.len().abs_diff(letters.len()) <= 1 && is_one_typo_apart(&letters, &token)
                }))
}

fn is_a_word_of(word: &str, text: &str) -> bool {
    let in_a_word = |neighbour: Option<char>| {
        neighbour.is_some_and(|character| character.is_alphanumeric() || character == '_')
    };
    text.match_indices(word).any(|(start, _)| {
        !in_a_word(text[..start].chars().next_back())
            && !in_a_word(text[start + word.len()..].chars().next())
    })
}

/// One letter more, less or other, or two neighbours swapped.
fn is_one_typo_apart(a: &[char], b: &[char]) -> bool {
    let same = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    let (a, b) = (&a[same..], &b[same..]);
    let after = |letters: &'_ [char], skipped: usize| -> Vec<char> {
        letters.get(skipped..).unwrap_or_default().to_vec()
    };
    after(a, 1) == b
        || a == after(b, 1)
        || after(a, 1) == after(b, 1)
        || (a.len() >= 2
            && b.len() >= 2
            && a[0] == b[1]
            && a[1] == b[0]
            && after(a, 2) == after(b, 2))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matched(query: &str, name: &str, details: &str) -> f64 {
        score(&words(query), name, details)
    }

    #[test]
    fn a_question_keeps_the_words_that_name_something() {
        assert_eq!(words("When is the Chess Club meeting?"), ["chess"]);
        assert_eq!(words("What events are there?"), [""; 0]);
        assert_eq!(
            words("C'est où, le café_bar ?"),
            ["est", "où", "le", "café", "bar"]
        );
    }

    /// Every score as the tested version (`server.py`) gave it.
    #[test]
    fn scores_match_the_tested_version() {
        for (query, name, details, expected) in [
            ("chess", "chess night uw chess club", "", 3.0),
            ("chess", "board games", "we play chess too", 1.0),
            ("movies", "film screening", "", 0.0),
            ("movie", "film screening", "", 1.5),
            ("frisbe", "ultimate frisbee", "", 3.0),
            ("frisbeee", "ultimate frisbee", "", 3.0),
            ("frisbey", "ultimate frisbee", "", 3.0),
            ("firsbee", "ultimate frisbee", "", 3.0),
            ("volleyball", "volleybll open gym", "", 3.0),
            ("art", "party at the start", "", 3.0),
            ("art", "paint and art night", "", 3.0),
            ("run", "running club", "", 3.0),
            ("cs", "computer science social", "", 1.5),
            ("ski trip", "ski trip to blue mountain", "", 6.0),
            ("ski trip", "road trip", "", 0.75),
            ("ski trip", "road trip", "ski with us", 4.0),
            ("salsa", "chess night", "", 0.0),
        ] {
            assert_eq!(matched(query, name, details), expected, "{query} in {name}");
        }
        assert_eq!(matched("", "chess", ""), 0.0);
    }
}
