//! Email addresses in the chat. The one a visitor types is kept with their
//! message so that the team can write back. The AI is shown none but the team's.

use std::sync::LazyLock;

use regex::{Captures, Regex};

use crate::api::email_address::normalize;

/// What the AI reads in place of an address the visitor typed.
pub const THEIRS: &str = "[their email address]";
/// What the AI reads in place of an address in a club's post.
pub const IN_THE_POST: &str = "(email address in the post)";

/// The team's own addresses are nobody's to be written back to.
const OUR_DOMAIN: &str = "wat2do.io";

static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[\p{L}\p{N}._%+'-]*[\p{L}\p{N}_+-]@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}")
        .expect("a valid regex")
});

fn is_ours(address: &str) -> bool {
    address
        .rsplit_once('@')
        .is_some_and(|(_, domain)| domain.eq_ignore_ascii_case(OUR_DOMAIN))
}

/// The first address `text` gives, in the form the site stores addresses in.
pub fn find(text: &str) -> Option<String> {
    ADDRESS
        .find_iter(text)
        .filter(|address| !is_ours(address.as_str()))
        .find_map(|address| normalize(address.as_str()).ok())
}

/// `text` with `stand_in` for every address but the team's own.
pub fn mask(text: &str, stand_in: &str) -> String {
    ADDRESS
        .replace_all(text, |found: &Captures| {
            if is_ours(&found[0]) {
                found[0].to_owned()
            } else {
                stand_in.to_owned()
            }
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_found_and_masked_wherever_it_stands() {
        for (text, address, masked) in [
            (
                "maya@example.com",
                "maya@example.com",
                "[their email address]",
            ),
            (
                "Sure, it's Maya.Lee+uw@Mail.Example.co.uk. Thanks!",
                "Maya.Lee+uw@mail.example.co.uk",
                "Sure, it's [their email address]. Thanks!",
            ),
            (
                "écris-moi:<zoé@exemple.ca>",
                "zoé@exemple.ca",
                "écris-moi:<[their email address]>",
            ),
            (
                "a@example.com or b@example.com",
                "a@example.com",
                "[their email address] or [their email address]",
            ),
        ] {
            assert_eq!(find(text).as_deref(), Some(address), "{text}");
            assert_eq!(mask(text, THEIRS), masked);
        }
    }

    #[test]
    fn what_is_no_address_of_theirs_stays_as_typed() {
        for text in [
            "maya@example",
            "maya at example dot com",
            "Follow @uw.chess.club on Instagram",
            "I wrote to team@wat2do.io twice",
            "Free pizza @ SLC 2.13",
        ] {
            assert_eq!(find(text), None, "{text}");
            assert_eq!(mask(text, THEIRS), text);
        }
        let both = "I wrote to team@wat2do.io from maya@example.com";
        assert_eq!(find(both).as_deref(), Some("maya@example.com"));
        assert_eq!(
            mask(both, THEIRS),
            "I wrote to team@wat2do.io from [their email address]"
        );
    }
}
