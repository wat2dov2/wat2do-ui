//! What a site's robots.txt asks of every reader (`User-agent: *`), kept by the campus
//! calendars' reader, the announcements' and the source checks: the paths it leaves out
//! and the seconds between requests.
//!
//! A site without the file allows everything; one that refuses to show it, or
//! answers with a page of its own instead, is taken to refuse its pages too.

use std::collections::HashMap;
use std::time::Duration;

use regex::Regex;
use url::Url;

use super::page_image::{USER_AGENT, download_from, public_hop};

const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_BYTES: usize = 500_000;

/// One site's rules for `User-agent: *`.
#[derive(Debug, Clone, Default)]
pub struct Rules {
    /// When nothing on the site may be read: what came in place of its rules.
    pub closed: Option<String>,
    /// Path patterns, and whether each allows.
    paths: Vec<(String, bool)>,
    pub crawl_delay: Duration,
}

impl Rules {
    fn closed(why: impl Into<String>) -> Self {
        Self {
            closed: Some(why.into()),
            ..Self::default()
        }
    }

    /// The rules of the groups for every reader in a robots.txt.
    fn parse(text: &str) -> Self {
        let mut rules = Self::default();
        let (mut ours, mut naming) = (false, false);
        for line in text.lines() {
            let line = line.split('#').next().unwrap_or_default();
            let Some((field, value)) = line.split_once(':') else {
                continue;
            };
            let (field, value) = (field.trim().to_ascii_lowercase(), value.trim());
            if field == "user-agent" {
                // Names on consecutive lines share the rules after them.
                ours = value == "*" || (naming && ours);
                naming = true;
                continue;
            }
            naming = false;
            if !ours {
                continue;
            }
            match field.as_str() {
                "allow" | "disallow" if !value.is_empty() => {
                    rules.paths.push((value.to_owned(), field == "allow"));
                }
                "crawl-delay" => {
                    if let Some(delay) = value
                        .parse()
                        .ok()
                        .and_then(|seconds| Duration::try_from_secs_f64(seconds).ok())
                    {
                        rules.crawl_delay = delay;
                    }
                }
                _ => {}
            }
        }
        rules
    }

    /// Whether `url` may be read: the longest pattern that matches it decides, `Allow` on a tie.
    /// A path left out is left out in upper and lower case alike: on many servers
    /// `/Images` and `/images` are one folder.
    pub fn allows(&self, url: &str) -> bool {
        let Ok(url) = Url::parse(url) else {
            return false;
        };
        if self.closed.is_some() {
            return false;
        }
        let target = match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        };
        self.paths
            .iter()
            .filter(|(pattern, allows)| {
                matches(pattern, &target)
                    || (!allows && matches(&pattern.to_lowercase(), &target.to_lowercase()))
            })
            .max_by_key(|(pattern, allows)| (pattern.len(), *allows))
            .is_none_or(|(_, allows)| *allows)
    }
}

/// A robots.txt path pattern: a prefix in which `*` is anything and a final `$` the end.
fn matches(pattern: &str, target: &str) -> bool {
    let (pattern, end) = match pattern.strip_suffix('$') {
        Some(pattern) => (pattern, "$"),
        None => (pattern, ""),
    };
    let parts: Vec<String> = pattern.split('*').map(regex::escape).collect();
    Regex::new(&format!("^{}{end}", parts.join(".*"))).is_ok_and(|pattern| pattern.is_match(target))
}

/// The rules of the sites one run reads, each asked for once, under the name the run
/// reads the sites' pages with.
pub struct Robots {
    user_agent: &'static str,
    sites: HashMap<String, Rules>,
}

impl Default for Robots {
    fn default() -> Self {
        Self::new(USER_AGENT)
    }
}

impl Robots {
    pub fn new(user_agent: &'static str) -> Self {
        Self {
            user_agent,
            sites: HashMap::new(),
        }
    }

    /// The rules of the site `url` is on.
    pub async fn rules(&mut self, url: &str) -> Rules {
        self.rules_within(url, public_hop).await
    }

    /// [`Self::rules`], asked for only where `allowed` lets each hop go.
    pub async fn rules_within<F, Allowed>(&mut self, url: &str, allowed: F) -> Rules
    where
        F: Fn(Url) -> Allowed,
        Allowed: Future<Output = bool>,
    {
        let Some(site) = Url::parse(url)
            .ok()
            .map(|url| url.origin().ascii_serialization())
        else {
            return Rules::closed("no address");
        };
        if let Some(rules) = self.sites.get(&site) {
            return rules.clone();
        }
        let address = format!("{site}/robots.txt");
        let answer = download_from(
            self.user_agent,
            &address,
            None,
            FETCH_TIMEOUT,
            MAX_BYTES,
            allowed,
        )
        .await;
        let rules = match answer {
            // A site's own "not found" page served as a success is no robots.txt.
            Ok(body) => Rules::parse(&String::from_utf8_lossy(&body)),
            Err(error) if ["HTTP 404", "HTTP 410"].contains(&error.to_string().as_str()) => {
                Rules::default()
            }
            Err(error) => Rules::closed(error.to_string()),
        };
        self.sites.insert(site, rules.clone());
        rules
    }
}

#[cfg(test)]
mod tests {
    use super::super::page_image::NOT_ALLOWED;
    use super::super::page_image::download_tests::serve;
    use super::*;

    const FILE: &str = "# Everyone\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: Bingbot\nUser-agent: *\n\
Disallow: /search/\nDisallow: /core/\nAllow: /core/*.css\nDisallow: /*.pdf$\nDisallow:\nCrawl-delay: 30\n\n\
User-agent: Slurp\nCrawl-delay: 600\nDisallow: /events/";

    #[test]
    fn a_page_is_read_only_where_the_site_lets_every_reader_in() {
        let rules = Rules::parse(FILE);
        for (path, allowed) in [
            ("/events/spring-fair", true),
            ("/search/node?keys=fair", false),
            ("/Search/fair.jpg", false),
            ("/core/install.php", false),
            ("/core/themes/site.css", true),
            ("/files/map.pdf", false),
            ("/files/map.pdf?page=2", true),
        ] {
            assert_eq!(
                rules.allows(&format!("https://campus.example.edu{path}")),
                allowed,
                "{path}"
            );
        }
        assert_eq!(rules.crawl_delay, Duration::from_secs(30));
        assert!(!rules.allows("not an address"));
    }

    #[tokio::test]
    async fn a_robots_txt_that_is_refused_or_leads_where_we_do_not_go_closes_its_site() {
        let (refusing, _) = serve(|_| ("403 Forbidden", vec![], vec![])).await;
        let (leading, _) = serve(|request| match request {
            "GET /robots.txt" => ("302 Found", vec![("Location", "/closed".into())], vec![]),
            _ => ("200 OK", vec![], b"User-agent: *".to_vec()),
        })
        .await;
        let allowed = async |hop: Url| hop.path() != "/closed";
        for (site, why) in [(refusing, "HTTP 403"), (leading, NOT_ALLOWED)] {
            let rules = Robots::default().rules_within(&site, allowed).await;
            assert_eq!(rules.closed.as_deref(), Some(why));
        }
    }

    #[test]
    fn a_site_without_rules_for_everyone_is_open_and_one_that_refuses_is_closed() {
        let page = Rules::parse("<!doctype html><p>Page not found</p>");
        assert!(page.allows("https://campus.example.edu/events"));
        assert_eq!(page.crawl_delay, Duration::ZERO);
        assert!(!Rules::closed("HTTP 403").allows("https://campus.example.edu/events"));
    }
}
