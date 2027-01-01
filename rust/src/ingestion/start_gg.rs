//! start.gg, where esports clubs keep their tournaments: an announcement often gives only
//! the link, and the tournament's own page has its name, times and address.
//!
//! The page carries them as JSON for its own scripts (`__NEXT_DATA__`). It is read under
//! wat2do's own name and only where the site's robots.txt lets every reader in.

use std::sync::LazyLock;
use std::time::Duration;

use chrono::{DateTime, Utc};
use regex::{Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::Value;
use url::Url;

use super::page_image::{NOT_ALLOWED, download_from};
use super::robots::Robots;
use crate::time_zones::Tz;

const HOST: &str = "www.start.gg";

static PAGE_DATA: LazyLock<Regex> = LazyLock::new(|| {
    RegexBuilder::new(r#"<script id="__NEXT_DATA__"[^>]*>(.*?)</script>"#)
        .dot_matches_new_line(true)
        .build()
        .expect("valid regex")
});
static PICTURE_OF: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/images/tournament/(\d+)/").expect("valid regex"));

/// A link to a tournament.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Link {
    /// The tournament's own page, by its slug.
    Tournament(String),
    /// An organizer's short name, which leads to whichever tournament it was last given.
    Short(String),
}

impl Link {
    pub fn parse(address: &str) -> Option<Self> {
        let url = Url::parse(address).ok()?;
        if !matches!(url.host_str()?, "start.gg" | HOST) {
            return None;
        }
        let mut path = url.path_segments()?.filter(|part| !part.is_empty());
        match (path.next()?, path.next()) {
            ("tournament", slug) => Some(Self::Tournament(slug?.to_owned())),
            (name, None) => Some(Self::Short(name.to_owned())),
            _ => None,
        }
    }

    fn address(&self) -> String {
        match self {
            Self::Tournament(slug) => format!("https://{HOST}/tournament/{slug}/details"),
            Self::Short(name) => format!("https://{HOST}/{name}"),
        }
    }
}

/// What a tournament's page says of it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tournament {
    id: i64,
    name: String,
    /// `tournament/<slug>`.
    slug: String,
    #[serde(with = "chrono::serde::ts_seconds_option", default)]
    start_at: Option<DateTime<Utc>>,
    #[serde(with = "chrono::serde::ts_seconds_option", default)]
    end_at: Option<DateTime<Utc>>,
    venue_name: Option<String>,
    venue_address: Option<String>,
    city: Option<String>,
    #[serde(default)]
    has_online_events: Option<bool>,
}

impl Tournament {
    /// The tournament a page is about, or `None` on a page about something else.
    fn on(page: &str) -> Option<Self> {
        let data: Value = serde_json::from_str(&PAGE_DATA.captures(page)?[1]).ok()?;
        data["props"]["pageProps"]["fluxStoreData"]
            .as_array()?
            .iter()
            .find_map(|store| Self::deserialize(&store["entities"]["tournament"]).ok())
    }

    /// Whether a link preview with this title and picture showed this tournament: the
    /// picture's address holds the tournament's id, and a long title is cut short.
    pub fn is_shown_by(&self, title: &str, picture: Option<&str>) -> bool {
        if let Some(shown) = picture.and_then(|picture| PICTURE_OF.captures(picture)) {
            return shown[1] == self.id.to_string();
        }
        let title = title.trim_end_matches(['.', '…']).trim();
        !title.is_empty() && self.name.starts_with(title)
    }

    /// The page's details for the reading agent, its times in the school's.
    pub fn details(&self, school: &Tz) -> String {
        let at = |time: DateTime<Utc>| {
            time.with_timezone(school)
                .format("%A %Y-%m-%d %H:%M")
                .to_string()
        };
        let place = [&self.venue_name, &self.venue_address]
            .into_iter()
            .flatten()
            .map(|part| part.trim())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let place = match (place.is_empty(), self.has_online_events) {
            (false, _) => place,
            (true, Some(true)) => "Online".to_owned(),
            (true, _) => self.city.clone().unwrap_or_default(),
        };
        [
            Some(format!(
                "Linked tournament page: https://{HOST}/{}",
                self.slug
            )),
            Some(format!("Title: {}", self.name)),
            self.start_at.map(|time| format!("Starts: {}", at(time))),
            self.end_at.map(|time| format!("Ends: {}", at(time))),
            (!place.is_empty()).then(|| format!("Where: {place}")),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n")
    }
}

/// What reading a link found.
#[derive(Debug, Clone)]
pub enum Page {
    Of(Box<Tournament>),
    /// Nothing there, no tournament, or a page its robots.txt leaves out.
    Nothing,
    /// The site turns us away: it is not asked again.
    Refused,
    /// The site did not answer this time.
    Unreachable,
}

pub async fn read(
    link: &Link,
    user_agent: &str,
    robots: &mut Robots,
    timeout: Duration,
    max_bytes: usize,
) -> Page {
    let address = link.address();
    let rules = robots.rules(&address).await;
    // Short links lead on to the tournament's page; each address on the way is checked.
    let allowed = |hop: Url| {
        let readable =
            hop.scheme() == "https" && hop.host_str() == Some(HOST) && rules.allows(hop.as_str());
        async move { readable }
    };
    match download_from(user_agent, &address, None, timeout, max_bytes, allowed).await {
        Ok(page) => match Tournament::on(&String::from_utf8_lossy(&page)) {
            Some(tournament) => Page::Of(Box::new(tournament)),
            None => Page::Nothing,
        },
        Err(error) => {
            let reason = error.to_string();
            tracing::warn!("start.gg page not read ({error:#}): {address}");
            match reason.as_str() {
                "HTTP 401" | "HTTP 403" | "HTTP 429" => Page::Refused,
                NOT_ALLOWED => Page::Nothing,
                _ if reason.starts_with("HTTP 4") => Page::Nothing,
                _ => Page::Unreachable,
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use serde_json::json;

    use super::*;

    /// A tournament's page, as start.gg writes one.
    fn page(tournament: &Value) -> String {
        let data = json!({"props": {"pageProps": {"fluxStoreData": [
            {"entities": {"league": {"id": 7}}},
            {"entities": {"tournament": tournament, "stream": []}},
        ]}}});
        format!(
            "<html><head><title>x</title></head><body>\n\
             <script id=\"__NEXT_DATA__\" type=\"application/json\">{data}</script></body></html>"
        )
    }

    /// A weekly tournament with this id.
    pub fn tournament(id: i64) -> Tournament {
        let mut weekly = weekly();
        weekly["id"] = json!(id);
        Tournament::on(&page(&weekly)).unwrap()
    }

    fn weekly() -> Value {
        json!({
            "id": 981369, "name": "Melee Weekly # 13 - THE GRAND FINALE",
            "slug": "tournament/melee-weekly-13-the-grand-finale", "shortSlug": null,
            "startAt": 1796769000, "endAt": 1796788800, "timezone": "America/Toronto",
            "venueName": null, "city": "Waterloo", "hasOnlineEvents": false,
            "venueAddress": "200 University Ave W, Waterloo, ON N2L 3G1, Canada",
        })
    }

    fn toronto() -> Tz {
        "America/Toronto".parse().unwrap()
    }

    #[test]
    fn a_tournaments_page_gives_its_title_times_and_place() {
        let tournament = Tournament::on(&page(&weekly())).unwrap();
        assert_eq!(
            tournament.details(&toronto()),
            "Linked tournament page: https://www.start.gg/tournament/melee-weekly-13-the-grand-finale\n\
             Title: Melee Weekly # 13 - THE GRAND FINALE\n\
             Starts: Tuesday 2026-12-08 17:30\n\
             Ends: Tuesday 2026-12-08 23:00\n\
             Where: 200 University Ave W, Waterloo, ON N2L 3G1, Canada"
        );
    }

    #[test]
    fn a_page_says_only_what_it_holds() {
        let online = json!({"id": 1, "name": "Online Cup", "slug": "tournament/online-cup",
            "venueAddress": "", "hasOnlineEvents": true});
        assert_eq!(
            Tournament::on(&page(&online)).unwrap().details(&toronto()),
            "Linked tournament page: https://www.start.gg/tournament/online-cup\n\
             Title: Online Cup\nWhere: Online"
        );
        assert!(Tournament::on("<html><p>Not found</p></html>").is_none());
        assert!(Tournament::on(&page(&Value::Null)).is_none());
    }

    #[test]
    fn a_link_is_a_tournaments_own_or_an_organizers_short_one() {
        let tournament = |slug: &str| Some(Link::Tournament(slug.into()));
        let short = |name: &str| Some(Link::Short(name.into()));
        for (address, expected) in [
            ("https://start.gg/uw-melee", short("uw-melee")),
            ("https://www.start.gg/grt/", short("grt")),
            (
                "https://www.start.gg/tournament/summit/event/singles?x=1",
                tournament("summit"),
            ),
            ("https://start.gg/user/1234", None),
            ("https://start.gg/", None),
            ("https://start.gg/tournament", None),
            ("https://start.gg.example.com/tournament/summit", None),
            ("https://discord.gg/uw-melee", None),
        ] {
            assert_eq!(Link::parse(address), expected, "{address}");
        }
    }

    #[test]
    fn a_preview_tells_whether_a_short_link_has_moved_on() {
        let tournament = tournament(981369);
        let picture = |id: i64| format!("https://images.start.gg/images/tournament/{id}/image.png");
        assert!(tournament.is_shown_by("Renamed since", Some(&picture(981369))));
        assert!(!tournament.is_shown_by(&tournament.name, Some(&picture(975602))));
        assert!(tournament.is_shown_by("Melee Weekly # 13 - THE GRAND...", None));
        assert!(!tournament.is_shown_by("Melee Weekly # 12 - Dollar Duels", None));
        assert!(!tournament.is_shown_by("...", None));
    }
}
