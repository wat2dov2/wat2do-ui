//! Campus Labs Engage event feeds as directory sources.
//!
//! Many schools' student organizations post their events on Campus Labs Engage
//! (Michigan's Maize Pages, the University of Calgary Students' Union's SU Clubs,
//! NYU Engage, Brock's ExperienceBU, ExploreTMU). Its public discovery API
//! answers JSON without a login, but only page by page and only for the dates
//! asked, so a `directory_sources` row whose URL is an Engage event search
//! (`https://<site>/api/discovery/event/search`) is not downloaded as it stands:
//! [`listing`] asks for the window's approved events (`take` 100 a page, a
//! couple of seconds apart) and the site's organizations (one request), and
//! hands the directory agent one compact JSON listing instead: each event's own
//! page URL, title, local times, place, host, the host's categories and a plain
//! text description, with its poster kept aside for the queue.
//!
//! Events whose host organization is a religious, political or university unit
//! (by the organization's own Engage categories), religious events, and office
//! hours never reach the agent (Tony, 2026-12-07); the agent judges the rest
//! as for any directory.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, SecondsFormat, Utc};
use regex::{Regex, RegexBuilder};
use serde_json::{Value, json};

use super::page_image::download;
use crate::controlbox::INGESTION;
use crate::time_zones::Tz;

const EVENT_SEARCH: &str = "/api/discovery/event/search";
const ORGANIZATION_SEARCH: &str = "/api/discovery/search/organizations";
const PAGE_SIZE: usize = 100;
/// A school posts at most a few hundred events a month; past this the run
/// reads what it has.
const MAX_PAGES: usize = 6;
const PAGE_DELAY: Duration = Duration::from_secs(2);
const DESCRIPTION_CHARS: usize = 1500;
const POSTER_BASE: &str = "https://se-images.campuslabs.com/clink/images/";

fn insensitive(pattern: &str) -> Regex {
    RegexBuilder::new(pattern)
        .case_insensitive(true)
        .build()
        .expect("a valid pattern")
}

/// Organization or event categories wat2do never lists: religion and politics.
static EXCLUDED_TOPIC: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"relig|spiritual|faith|ministr|politic"));
/// Organization categories that mark a university unit, not a student group.
static UNIVERSITY_UNIT: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"department|administrative"));
static OFFICE_HOURS: LazyLock<Regex> = LazyLock::new(|| insensitive(r"office\s*hours?\b"));
static TAG: LazyLock<Regex> = LazyLock::new(|| insensitive(r"<[^>]*>"));
static BREAK: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"<\s*(br|/p|/li|/h[1-6]|/div)\b[^>]*>"));
static BLANKS: LazyLock<Regex> = LazyLock::new(|| insensitive(r"[ \t\u{a0}]+"));
static BLANK_LINES: LazyLock<Regex> = LazyLock::new(|| insensitive(r"\s*\n\s*"));

/// Whether a directory source's URL is an Engage event search.
pub fn is_engage(url: &str) -> bool {
    site(url).is_some()
}

/// The Engage site an event search URL belongs to (`https://host[/engage]`).
fn site(url: &str) -> Option<&str> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.query().is_some() {
        return None;
    }
    url.strip_suffix(EVENT_SEARCH)
        .filter(|site| !site.is_empty())
}

/// What a directory agent is given for an Engage source.
pub struct Listing {
    /// The compact JSON listing.
    pub json: Vec<u8>,
    /// Each listed event page's poster.
    pub posters: HashMap<String, String>,
    /// Events left out before the agent, by reason (`engage_skipped_<reason>`).
    pub skipped: BTreeMap<String, u64>,
}

/// Read the site's approved public events from `now` to `horizon` and its
/// organizations, and build the agent's listing.
pub async fn listing(
    url: &str,
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
    timezone: &Tz,
) -> Result<Listing> {
    let Some(site) = site(url) else {
        bail!("not an Engage event search URL");
    };
    let timeout = Duration::from_secs_f64(INGESTION.fetch_timeout_seconds);
    let max_bytes = INGESTION.directory_listing_max_bytes;
    let organizations = get_json(
        &format!("{site}{ORGANIZATION_SEARCH}?top=5000&skip=0"),
        timeout,
        max_bytes,
    )
    .await
    .context("Engage organizations")?;
    let mut events = Vec::new();
    for page in 0..MAX_PAGES {
        tokio::time::sleep(PAGE_DELAY).await;
        let answer = get_json(&search_url(site, now, horizon, page), timeout, max_bytes)
            .await
            .context("Engage events")?;
        let values = answer["value"].as_array().cloned().unwrap_or_default();
        let total = answer["@odata.count"].as_u64().unwrap_or(0);
        let got = values.len();
        events.extend(values);
        if got < PAGE_SIZE || events.len() as u64 >= total {
            break;
        }
    }
    let organizations = organizations["value"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok(build(site, &events, &organizations, now, horizon, timezone))
}

fn search_url(site: &str, now: DateTime<Utc>, horizon: DateTime<Utc>, page: usize) -> String {
    let time = |at: DateTime<Utc>| at.to_rfc3339_opts(SecondsFormat::Secs, true);
    format!(
        "{site}{EVENT_SEARCH}?endsAfter={}&startsBefore={}&status=Approved\
         &orderByField=startsOn&orderByDirection=ascending&take={PAGE_SIZE}&skip={}",
        time(now),
        time(horizon),
        page * PAGE_SIZE
    )
}

async fn get_json(url: &str, timeout: Duration, max_bytes: usize) -> Result<Value> {
    let body = download(url, timeout, max_bytes).await?;
    if body.len() >= max_bytes {
        bail!("answer over {max_bytes} bytes");
    }
    Ok(serde_json::from_slice(&body)?)
}

/// The organizations' categories by organization id.
fn categories_by_organization(organizations: &[Value]) -> HashMap<String, Vec<String>> {
    organizations
        .iter()
        .filter_map(|organization| {
            let id = id_text(&organization["Id"])?;
            Some((id, strings(&organization["CategoryNames"])))
        })
        .collect()
}

fn id_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().trim().to_owned()
}

/// Why an event never reaches the agent, if it does not.
fn skip_reason(event: &Value, host_categories: &[String]) -> Option<&'static str> {
    if text(&event["status"]) != "Approved" || text(&event["visibility"]) != "Public" {
        return Some("not_public");
    }
    if host_categories
        .iter()
        .any(|category| UNIVERSITY_UNIT.is_match(category))
    {
        return Some("university_unit");
    }
    let event_categories = strings(&event["categoryNames"]);
    if text(&event["theme"]) == "Spirituality"
        || host_categories
            .iter()
            .chain(&event_categories)
            .any(|category| EXCLUDED_TOPIC.is_match(category))
    {
        return Some("religion_or_politics");
    }
    if OFFICE_HOURS.is_match(&text(&event["name"])) {
        return Some("office_hours");
    }
    None
}

/// Engage's HTML description as plain text, at most `DESCRIPTION_CHARS` long.
fn plain(html: &str) -> String {
    let text = BREAK.replace_all(html, "\n");
    let text = TAG.replace_all(&text, " ");
    let text = htmlize::unescape(text.as_ref()).into_owned();
    let text = BLANKS.replace_all(&text, " ");
    let text = BLANK_LINES.replace_all(text.trim(), "\n").into_owned();
    match text.char_indices().nth(DESCRIPTION_CHARS) {
        Some((cut, _)) => format!("{}...", &text[..cut]),
        None => text,
    }
}

fn local(value: &Value, timezone: &Tz) -> Option<String> {
    let at = DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(
        at.with_timezone(timezone)
            .format("%Y-%m-%dT%H:%M")
            .to_string(),
    )
}

/// The agent's listing from Engage's answers.
fn build(
    site: &str,
    events: &[Value],
    organizations: &[Value],
    now: DateTime<Utc>,
    horizon: DateTime<Utc>,
    timezone: &Tz,
) -> Listing {
    let categories = categories_by_organization(organizations);
    let mut skipped = BTreeMap::new();
    let mut posters = HashMap::new();
    let mut seen = HashSet::new();
    let mut listed = Vec::new();
    for event in events {
        let Some(id) = id_text(&event["id"]) else {
            continue;
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        // Only events that start in the window: Engage also answers events that
        // started long ago and are still on (a club's "weekly events" page).
        let starts_in_window =
            DateTime::parse_from_rfc3339(event["startsOn"].as_str().unwrap_or(""))
                .is_ok_and(|start| (now..=horizon).contains(&start.with_timezone(&Utc)));
        let Some(starts) = local(&event["startsOn"], timezone).filter(|_| starts_in_window) else {
            continue;
        };
        let host_categories = id_text(&event["organizationId"])
            .and_then(|host| categories.get(&host).cloned())
            .unwrap_or_default();
        if let Some(reason) = skip_reason(event, &host_categories) {
            *skipped
                .entry(format!("engage_skipped_{reason}"))
                .or_default() += 1;
            continue;
        }
        let url = format!("{site}/event/{id}");
        let image = text(&event["imagePath"]);
        if !image.is_empty() {
            posters.insert(url.clone(), format!("{POSTER_BASE}{image}?preset=med-w"));
        }
        let cohosts: Vec<String> = strings(&event["organizationNames"])
            .into_iter()
            .filter(|name| *name != text(&event["organizationName"]))
            .collect();
        listed.push(json!({
            "url": url,
            "title": text(&event["name"]),
            "starts": starts,
            "ends": local(&event["endsOn"], timezone),
            "location": text(&event["location"]),
            "host": text(&event["organizationName"]),
            "cohosts": cohosts,
            "host_categories": host_categories,
            "event_categories": strings(&event["categoryNames"]),
            "theme": text(&event["theme"]),
            "perks": strings(&event["benefitNames"]),
            "description": plain(event["description"].as_str().unwrap_or_default()),
        }));
    }
    let json = serde_json::to_vec_pretty(&json!({ "events": listed })).unwrap_or_default();
    Listing {
        json,
        posters,
        skipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = "https://suuofc.campuslabs.ca/engage";

    fn event(id: &str, host: u64, name: &str, theme: &str, categories: &[&str]) -> Value {
        json!({
            "id": id,
            "organizationId": host,
            "organizationName": format!("Org {host}"),
            "organizationNames": [],
            "name": name,
            "description": "<p>Join us &amp; friends!<br />Free pizza.</p><p>Room&nbsp;101</p>",
            "location": "MacHall 101",
            "startsOn": "2026-12-08T01:00:00+00:00",
            "endsOn": "2026-12-08T03:00:00+00:00",
            "imagePath": "abc.png",
            "theme": theme,
            "categoryNames": categories,
            "benefitNames": ["Free Food"],
            "visibility": "Public",
            "status": "Approved",
        })
    }

    fn organizations() -> Vec<Value> {
        vec![
            json!({"Id": "1", "CategoryNames": ["Interest / Hobby"]}),
            json!({"Id": "2", "CategoryNames": ["Religious / Spiritual"]}),
            json!({"Id": "3", "CategoryNames": ["Political / Ideological"]}),
            json!({"Id": "4", "CategoryNames": ["University Departments & Services"]}),
            json!({"Id": "5", "CategoryNames": ["Administrative "]}),
        ]
    }

    fn now() -> DateTime<Utc> {
        "2026-12-07T18:30:00Z".parse().unwrap()
    }

    fn horizon() -> DateTime<Utc> {
        "2027-01-06T00:00:00Z".parse().unwrap()
    }

    #[test]
    fn only_event_searches_are_engage_sources() {
        assert!(is_engage(
            "https://maizepages.umich.edu/api/discovery/event/search"
        ));
        assert!(is_engage(
            "https://suuofc.campuslabs.ca/engage/api/discovery/event/search"
        ));
        assert_eq!(
            site("https://suuofc.campuslabs.ca/engage/api/discovery/event/search"),
            Some(SITE)
        );
        assert!(!is_engage("https://wusa.ca/events/"));
        assert!(!is_engage(
            "http://maizepages.umich.edu/api/discovery/event/search"
        ));
        assert!(!is_engage(
            "https://maizepages.umich.edu/api/discovery/event/search?take=5"
        ));
    }

    #[test]
    fn the_search_asks_for_the_window_page_by_page() {
        assert_eq!(
            search_url(SITE, now(), horizon(), 2),
            "https://suuofc.campuslabs.ca/engage/api/discovery/event/search?\
             endsAfter=2026-12-07T18:30:00Z&startsBefore=2027-01-06T00:00:00Z&status=Approved\
             &orderByField=startsOn&orderByDirection=ascending&take=100&skip=200"
        );
    }

    #[test]
    fn the_listing_keeps_student_events_with_local_times() {
        // Alberta stays on UTC-06 all year since 2026-11-01.
        let edmonton: Tz = "America/Edmonton".parse().unwrap();
        let listing = build(
            SITE,
            &[event("9", 1, "Board Game Night", "Social", &["Games"])],
            &organizations(),
            now(),
            horizon(),
            &edmonton,
        );
        let parsed: Value = serde_json::from_slice(&listing.json).unwrap();
        assert_eq!(
            parsed["events"][0],
            json!({
                "url": "https://suuofc.campuslabs.ca/engage/event/9",
                "title": "Board Game Night",
                "starts": "2026-12-07T19:00",
                "ends": "2026-12-07T21:00",
                "location": "MacHall 101",
                "host": "Org 1",
                "cohosts": [],
                "host_categories": ["Interest / Hobby"],
                "event_categories": ["Games"],
                "theme": "Social",
                "perks": ["Free Food"],
                "description": "Join us & friends!\nFree pizza.\nRoom 101",
            })
        );
        assert_eq!(
            listing.posters["https://suuofc.campuslabs.ca/engage/event/9"],
            "https://se-images.campuslabs.com/clink/images/abc.png?preset=med-w"
        );
        assert!(listing.skipped.is_empty());
    }

    #[test]
    fn religion_politics_university_units_and_office_hours_are_left_out() {
        let edmonton: Tz = "America/Edmonton".parse().unwrap();
        let mut hidden = event("7", 1, "Members Night", "Social", &[]);
        hidden["visibility"] = json!("Institution");
        let mut later = event("8", 1, "Next Term Social", "Social", &[]);
        later["startsOn"] = json!("2027-02-01T01:00:00+00:00");
        let mut ongoing = event("12", 1, "Weekly Events", "Social", &[]);
        ongoing["startsOn"] = json!("2016-11-29T17:00:00+00:00");
        let events = [
            event("1", 2, "Bible Study", "ThoughtfulLearning", &[]),
            event("2", 3, "Debate Watch Party", "Social", &[]),
            event("3", 4, "Study Skills Workshop", "ThoughtfulLearning", &[]),
            event("4", 5, "Advising Drop-In", "ThoughtfulLearning", &[]),
            event("5", 1, "Prayer Night", "Spirituality", &[]),
            event("6", 1, "Exec Office Hours", "Social", &[]),
            event(
                "10",
                1,
                "Service",
                "Social",
                &["Religious Activity / Service"],
            ),
            hidden,
            later,
            ongoing,
            event("11", 1, "Skate Night", "Athletics", &[]),
            event("11", 1, "Skate Night", "Athletics", &[]),
        ];
        let listing = build(SITE, &events, &organizations(), now(), horizon(), &edmonton);
        let parsed: Value = serde_json::from_slice(&listing.json).unwrap();
        let titles: Vec<&str> = parsed["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|event| event["title"].as_str().unwrap())
            .collect();
        assert_eq!(titles, ["Skate Night"]);
        assert_eq!(
            listing.skipped,
            BTreeMap::from([
                ("engage_skipped_not_public".to_owned(), 1),
                ("engage_skipped_office_hours".to_owned(), 1),
                ("engage_skipped_religion_or_politics".to_owned(), 4),
                ("engage_skipped_university_unit".to_owned(), 2),
            ])
        );
    }

    #[test]
    fn long_descriptions_are_cut() {
        let long = format!("<p>{}</p>", "a".repeat(DESCRIPTION_CHARS + 50));
        let cut = plain(&long);
        assert_eq!(cut.chars().count(), DESCRIPTION_CHARS + 3);
        assert!(cut.ends_with("..."));
    }
}
