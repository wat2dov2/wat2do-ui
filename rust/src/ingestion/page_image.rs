//! The pictures of a directory's event (`services/scraper/page_image.py`).
//!
//! Directory pages state their event image in an Open Graph or Twitter meta tag
//! or in JSON-LD, which the Haiku directory agent cannot see through WebFetch's
//! Markdown. Reading it here, deterministically, is why directory events get a
//! poster at all; without it they fall back to the directory club's logo. A
//! campus calendar often keeps the picture in the page's content or in its
//! listing's entry instead ([`event_pictures`]).

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Result, bail};
use futures_util::StreamExt;
use regex::{Regex, RegexBuilder};
use serde_json::Value;
use url::Url;

use crate::images::resolves_publicly;
use crate::urls::urljoin;

// Some WAFs reject a full browser user-agent from a non-browser HTTP client.
pub(super) const USER_AGENT: &str = "curl/8.7.1";
/// What a download answers when an address it was led to may not be read.
pub(super) const NOT_ALLOWED: &str = "refusing an address that may not be read";
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
// The poster lives in <head>; a couple of megabytes is far more than enough.
const MAX_PAGE_BYTES: usize = 2_000_000;
// httpx's limit, which the Python services followed.
const MAX_REDIRECTS: usize = 20;

fn insensitive(pattern: &str) -> Regex {
    RegexBuilder::new(pattern)
        .case_insensitive(true)
        .dot_matches_new_line(true)
        .build()
        .expect("valid regex")
}

static META: LazyLock<Regex> = LazyLock::new(|| insensitive(r"<meta\b[^>]*>"));
static LD_JSON: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(r#"<script\b[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>(.*?)</script>"#)
});
static CONTENT: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r#"content\s*=\s*["']([^"']+)["']"#));
// Path fragments that mark a site's own default/logo asset, not an event's poster.
// Event uploads live under /content/, /upload/, Drupal's /system/files/ and the
// like, so those are kept; a page whose og:image is a default keeps the event's
// club-logo fallback instead. A site's theme holds its own art, and Campus Labs
// Engage shows a stock picture per theme for an event with no image
// (static.campuslabsengage.com/discovery/images/events/<theme>.jpg).
static GENERIC_ASSET: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(
        r"/images/system/|/themes/|/clientlibs/|/static/|//static\.campuslabsengage\.com/|(?:^|[/\-_])(?:default|placeholder)[\-_.]",
    )
});
// Icon folders, drawings and files named for a logo: furniture, never a poster.
static NOT_A_PICTURE: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(concat!(
        r"/(?:icons|logos)/|\.svg(?:[?#]|$)|",
        r"(?:/|[\-_.]|%20)(?:logo|icon|favicon|sprite|avatar|crest|wordmark|spacer)s?",
        r"(?:[\-_.][^/?#]*)?(?:[?#]|$)",
    ))
});

// Elements that hold no other, so never open a part of a page.
const VOID_ELEMENTS: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
    "wbr",
];
// What a page holds that is not its markup.
static NOT_MARKUP: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(concat!(
        r"<script\b.*?</script\s*>|<style\b.*?</style\s*>|<noscript\b.*?</noscript\s*>|",
        r"<template\b.*?</template\s*>|<svg\b.*?</svg\s*>|<!--.*?-->",
    ))
});
// A quote opens a value only after "=": pages with a stray quote in a tag are common.
static TAG: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(r#"<(/?)([a-z][a-z0-9-]*)((?:[^<>=]|=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]*))*)>"#)
});
static ATTRIBUTE: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r#"([^\s"'<>=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))"#));
// One address of a `srcset`, with its width or density when it gives one.
static SRCSET: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"(\S+)(?:\s+(\d+(?:\.\d+)?)[wx])?\s*(?:,|$)"));
// The `class` or `id` of a page's main part, and of what stands beside its content.
static MAIN_PART: LazyLock<Regex> = LazyLock::new(|| insensitive(r"(?:^|[\s_-])main(?:$|[\s_-])"));
static BESIDE: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"related|sidebar|sponsor|partner|breadcrumb|menu|footer|logo"));
// What a title has in brackets: the campus or date that tells one of a series from another.
static IN_BRACKETS: LazyLock<Regex> = LazyLock::new(|| insensitive(r"\([^()]*\)"));

// A listing's entries: a feed's items, a calendar's events and a page's cards.
static ENTRY_START: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"<(?:item|entry|article)[\s>]|BEGIN:VEVENT"));
static ENTRY_END: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"</(?:item|entry|article)\s*>|END:VEVENT"));
static ENTRY_TITLE: LazyLock<Regex> = LazyLock::new(|| {
    insensitive(concat!(
        r"<title\b[^>]*>(.*?)</title>|<h[1-6]\b[^>]*>(.*?)</h[1-6]>|",
        r"(?m:^SUMMARY[^:\r\n]*:([^\r\n]*))",
    ))
});
static MEDIA: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"<(?:enclosure|media:content|media:thumbnail)\b[^>]*>"));
static ATTACHMENT: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"(?m:^ATTACH[^:\r\n]*:(https://[^\r\n]+))"));
// An iCalendar line carried onto the next one.
static FOLD: LazyLock<Regex> = LazyLock::new(|| insensitive(r"\r?\n[ \t]"));
static MARKUP: LazyLock<Regex> = LazyLock::new(|| insensitive(r"<!\[CDATA\[|\]\]>|<[^>]*>"));
static PICTURE_FIELD: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"image|photo|picture|thumbnail|banner|poster"));
static PICTURE_FILE: LazyLock<Regex> =
    LazyLock::new(|| insensitive(r"\.(?:jpe?g|png|webp)(?:[?#]|$)"));
/// A path shorter than this names no one event in a listing.
const MIN_EVENT_PATH: usize = 8;

/// GET `url` the way a plain HTTP client does (curl's user-agent, compressed
/// bodies decoded, redirects followed) and keep at most `max_bytes` of the
/// decoded body. Every hop must be http(s) on a host whose addresses are all
/// public, since the URLs come from pages and agents.
pub async fn download(url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>> {
    download_from(USER_AGENT, url, None, timeout, max_bytes, public_hop).await
}

/// [`download`], but POSTing `body` as JSON to `url` itself; a redirect is
/// followed with a plain GET, the way a browser follows one.
pub async fn post_json(
    url: &str,
    body: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    download_from(USER_AGENT, url, Some(body), timeout, max_bytes, public_hop).await
}

/// What GET `url` ends in.
#[derive(Debug)]
pub struct Answered {
    pub status: u16,
    /// Where the redirects led.
    pub address: Url,
    /// Its beginning.
    pub text: String,
}

/// GET `url` as `user_agent` whatever its status, going only where `allowed` lets each
/// hop go. A page that breaks off answered all the same.
pub(super) async fn answer<F, Allowed>(
    user_agent: &str,
    url: &str,
    timeout: Duration,
    max_bytes: usize,
    allowed: F,
) -> Result<Answered>
where
    F: Fn(Url) -> Allowed,
    Allowed: Future<Output = bool>,
{
    let (response, address) = respond(user_agent, url, None, timeout, allowed).await?;
    let status = response.status().as_u16();
    let body = body_of(response, max_bytes).await.unwrap_or_default();
    Ok(Answered {
        status,
        address,
        text: String::from_utf8_lossy(&body).into_owned(),
    })
}

pub(super) async fn public_hop(hop: Url) -> bool {
    is_public_url(&hop).await
}

async fn is_public_url(url: &Url) -> bool {
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https") && resolves_publicly(host, port).await
}

/// GET or POST `url` as `user_agent`, going only where `allowed` lets each hop go.
pub(super) async fn download_from<F, Allowed>(
    user_agent: &str,
    url: &str,
    body: Option<&str>,
    timeout: Duration,
    max_bytes: usize,
    allowed: F,
) -> Result<Vec<u8>>
where
    F: Fn(Url) -> Allowed,
    Allowed: Future<Output = bool>,
{
    let (response, _) = respond(user_agent, url, body, timeout, allowed).await?;
    if !response.status().is_success() {
        bail!("HTTP {}", response.status().as_u16());
    }
    body_of(response, max_bytes).await
}

/// The first `max_bytes` of a decoded body.
async fn body_of(response: wreq::Response, max_bytes: usize) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    let mut chunks = response.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        body.extend_from_slice(&chunk?);
        if body.len() >= max_bytes {
            break;
        }
    }
    body.truncate(max_bytes);
    Ok(body)
}

/// The first answer that sends nowhere else, and its address.
async fn respond<F, Allowed>(
    user_agent: &str,
    url: &str,
    mut body: Option<&str>,
    timeout: Duration,
    allowed: F,
) -> Result<(wreq::Response, Url)>
where
    F: Fn(Url) -> Allowed,
    Allowed: Future<Output = bool>,
{
    let client = wreq::Client::builder()
        .user_agent(user_agent)
        // Redirects are followed by hand so each destination is checked.
        .redirect(wreq::redirect::Policy::none())
        .connect_timeout(timeout)
        .read_timeout(timeout)
        .build()?;
    let mut current = Url::parse(url)?;
    for _ in 0..=MAX_REDIRECTS {
        if !allowed(current.clone()).await {
            bail!("{NOT_ALLOWED}");
        }
        let request = match body.take() {
            Some(body) => client
                .post(current.as_str())
                .header("Content-Type", "application/json")
                .body(body.to_owned()),
            None => client.get(current.as_str()),
        };
        let response = request.header("Accept", "*/*").send().await?;
        if response.status().is_redirection()
            && let Some(location) = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
        {
            current = current.join(location)?;
            continue;
        }
        return Ok((response, current));
    }
    bail!("too many redirects")
}

/// An event's own page, or None when it cannot be read.
pub async fn event_page(url: &str) -> Option<String> {
    let lower = url.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    let page = download(url, FETCH_TIMEOUT, MAX_PAGE_BYTES).await.ok()?;
    Some(String::from_utf8_lossy(&page).into_owned())
}

/// The first picture the page states as its own. http posters and the site's own
/// default/logo assets give none, so the event keeps its club-logo fallback.
pub fn extract_poster(html: &str, base_url: &str) -> Option<String> {
    declared_pictures(html, base_url).into_iter().next()
}

/// The pictures a page states as its own: og:image, then twitter:image, then a
/// JSON-LD image, resolved against `base_url`. A site's home page states the
/// site's.
pub fn declared_pictures(html: &str, base_url: &str) -> Vec<String> {
    usable(base_url, declared(html))
}

/// The pictures that may show the event on `url`, the likeliest first: what its
/// page states, what its listing's entry carries, then the pictures in the page's
/// main part. An address with a fragment is a place on a page of many events,
/// none of whose pictures is known to be this one's.
pub fn event_pictures(html: &str, url: &str, entries: &[ListingEntry]) -> Vec<String> {
    let Ok(address) = Url::parse(url) else {
        return Vec::new();
    };
    if address.fragment().is_some() {
        return Vec::new();
    }
    let mut candidates = declared(html);
    // The smallest entry naming the page is the event's own; a larger one holds others too.
    if let Some(entry) = entries
        .iter()
        .filter(|entry| names(&entry.text, &address))
        .min_by_key(|entry| entry.text.len())
    {
        candidates.extend(entry.pictures.iter().cloned());
    }
    candidates.extend(main_pictures(html, &address));
    usable(url, candidates)
}

/// The pictures offered under more than one title: the site's own, not any
/// event's. Titles that differ only in brackets are one series, whose picture it is.
pub fn shared_by_titles<'a>(
    offered: impl IntoIterator<Item = (&'a str, &'a [String])>,
) -> HashSet<String> {
    let mut first: HashMap<&str, String> = HashMap::new();
    let mut shared = HashSet::new();
    for (title, pictures) in offered {
        let series = IN_BRACKETS.replace_all(title, "").trim().to_lowercase();
        for picture in pictures {
            if *first.entry(picture).or_insert_with(|| series.clone()) != series {
                shared.insert(picture.clone());
            }
        }
    }
    shared
}

/// One entry of a listing that carries a picture.
#[derive(Debug)]
pub struct ListingEntry {
    /// The entry as the listing gives it, where its event's address is looked for.
    text: String,
    pub title: Option<String>,
    pub pictures: Vec<String>,
}

/// The entries of a listing that carry a picture, resolved against `base_url`:
/// the objects of a JSON feed, the items of an RSS or Atom feed, an iCalendar's
/// events and a page's `<article>` cards.
pub fn listing_entries(listing: &str, base_url: &str) -> Vec<ListingEntry> {
    let mut entries = Vec::new();
    match serde_json::from_str::<Value>(listing.trim_start_matches('\u{feff}').trim()) {
        Ok(feed) => json_entries(&feed, &mut entries),
        Err(_) => markup_entries(listing, &mut entries),
    }
    for entry in &mut entries {
        entry.pictures = usable(base_url, std::mem::take(&mut entry.pictures));
    }
    entries.retain(|entry| !entry.pictures.is_empty());
    entries
}

fn json_entries(value: &Value, entries: &mut Vec<ListingEntry>) {
    match value {
        Value::Array(items) => items.iter().for_each(|item| json_entries(item, entries)),
        Value::Object(fields) => {
            let pictures: Vec<String> = fields
                .iter()
                .filter(|(name, _)| PICTURE_FIELD.is_match(name))
                .filter_map(|(_, picture)| ld_image_url(picture))
                .filter(|address| {
                    address.starts_with("http")
                        || address.starts_with('/')
                        || PICTURE_FILE.is_match(address)
                })
                .collect();
            if !pictures.is_empty() {
                entries.push(ListingEntry {
                    text: value.to_string(),
                    title: ["title", "name", "summary"]
                        .iter()
                        .find_map(|name| fields.get(*name)?.as_str())
                        .map(str::to_owned),
                    pictures,
                });
            }
            fields
                .values()
                .for_each(|field| json_entries(field, entries));
        }
        _ => {}
    }
}

fn markup_entries(listing: &str, entries: &mut Vec<ListingEntry>) {
    let listing = if listing.contains("BEGIN:VCALENDAR") {
        FOLD.replace_all(listing, "")
    } else {
        listing.into()
    };
    let starts: Vec<usize> = ENTRY_START
        .find_iter(&listing)
        .map(|found| found.start())
        .collect();
    for (index, &start) in starts.iter().enumerate() {
        // Up to its end, or to the next one when it holds others.
        let next = starts.get(index + 1).copied().unwrap_or(listing.len());
        let block = &listing[start..next];
        let block = ENTRY_END
            .find(block)
            .map_or(block, |end| &block[..end.end()]);
        // Feeds often carry their markup as entities.
        let markup = htmlize::unescape(block);
        let mut pictures: Vec<String> = MEDIA
            .find_iter(&markup)
            .filter_map(|media| attribute(media.as_str(), "url"))
            .chain(
                ATTACHMENT
                    .captures_iter(&markup)
                    .filter_map(|found| found.get(1))
                    .map(|address| address.as_str().trim()),
            )
            .filter(|address| PICTURE_FILE.is_match(address))
            .map(str::to_owned)
            .collect();
        pictures.extend(
            TAG.captures_iter(&markup)
                .filter(|tag| &tag[1] != "/" && tag[2].eq_ignore_ascii_case("img"))
                .filter_map(|tag| image_source(tag.get(3)?.as_str())),
        );
        if pictures.is_empty() {
            continue;
        }
        let title = ENTRY_TITLE
            .captures(&markup)
            .and_then(|found| (1..=3).find_map(|group| found.get(group)))
            .map(|title| MARKUP.replace_all(title.as_str(), "").trim().to_owned())
            .filter(|title| !title.is_empty());
        entries.push(ListingEntry {
            text: block.to_owned(),
            title,
            pictures,
        });
    }
}

/// Whether `text` names the page at `url`, by its path.
fn names(text: &str, url: &Url) -> bool {
    let path = match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().trim_end_matches('/').to_owned(),
    };
    if path.len() < MIN_EVENT_PATH {
        return false;
    }
    let text = htmlize::unescape(text);
    text.match_indices(&path).any(|(at, _)| {
        // The whole path: not the end of a longer one, nor the start of one.
        let before = &text[..at];
        let after = &text[at + path.len()..];
        let after = after.strip_prefix('/').unwrap_or(after);
        let starts = url.host_str().is_some_and(|host| before.ends_with(host))
            || before
                .chars()
                .next_back()
                .is_none_or(|last| "\"'=>(".contains(last) || last.is_whitespace());
        let ends = after
            .chars()
            .next()
            .is_none_or(|next| "\"'<?#)".contains(next) || next.is_whitespace());
        starts && ends
    })
}

/// An element of a page that is still open.
struct Element {
    name: String,
    /// Whether it is the page's main part.
    main: bool,
    /// Whether it holds what stands beside the content: menus, related events, sponsors.
    beside: bool,
    /// Whether it is a link to another page, whose picture is that page's.
    away: bool,
}

impl Element {
    fn new(name: String, attributes: &str, page: &Url) -> Self {
        let named = format!(
            "{} {}",
            attribute(attributes, "class").unwrap_or_default(),
            attribute(attributes, "id").unwrap_or_default()
        );
        let main = matches!(name.as_str(), "main" | "article")
            || attribute(attributes, "role") == Some("main")
            || (!matches!(name.as_str(), "html" | "body") && MAIN_PART.is_match(&named));
        let away =
            name == "a" && attribute(attributes, "href").is_some_and(|href| leads_away(href, page));
        Self {
            beside: BESIDE.is_match(&named),
            away,
            main,
            name,
        }
    }
}

/// Whether a link goes to another page: not to a picture file, nor to this one.
fn leads_away(href: &str, page: &Url) -> bool {
    let Ok(mut target) = page.join(&htmlize::unescape(href.trim())) else {
        return false;
    };
    target.set_fragment(None);
    matches!(target.scheme(), "http" | "https")
        && !PICTURE_FILE.is_match(target.as_str())
        && target.as_str().trim_end_matches('/') != page.as_str().trim_end_matches('/')
}

/// The pictures in the main part of the page at `page`, leaving out the site's
/// and the page's own furniture.
fn main_pictures(html: &str, page: &Url) -> Vec<String> {
    let markup = NOT_MARKUP.replace_all(html, " ");
    let mut open: Vec<Element> = Vec::new();
    let mut pictures = Vec::new();
    for tag in TAG.captures_iter(&markup) {
        let name = tag[2].to_ascii_lowercase();
        let attributes = tag.get(3).map_or("", |found| found.as_str());
        if &tag[1] == "/" {
            if let Some(at) = open.iter().rposition(|element| element.name == name) {
                open.truncate(at);
            }
        } else if name == "img" {
            if in_content(&open) {
                pictures.extend(image_source(attributes));
            }
        } else if !VOID_ELEMENTS.contains(&name.as_str()) && !attributes.trim_end().ends_with('/') {
            open.push(Element::new(name, attributes, page));
        }
    }
    pictures
}

/// Whether what the open elements hold is the main part's content.
fn in_content(open: &[Element]) -> bool {
    let Some(main) = open.iter().position(|element| element.main) else {
        return false;
    };
    !open
        .iter()
        .any(|element| element.away || matches!(element.name.as_str(), "nav" | "footer" | "aside"))
        && !open[main + 1..].iter().any(|element| element.beside)
}

/// The value of the attribute `name` of a tag.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    ATTRIBUTE
        .captures_iter(tag)
        .find(|found| found[1].eq_ignore_ascii_case(name))
        .and_then(|found| {
            found
                .get(2)
                .or_else(|| found.get(3))
                .or_else(|| found.get(4))
        })
        .map(|value| value.as_str())
}

/// The address an `<img>` shows: the largest of its set, else the one it loads.
fn image_source(tag: &str) -> Option<String> {
    let set = attribute(tag, "data-srcset").or_else(|| attribute(tag, "srcset"));
    let mut largest: Option<(f64, &str)> = None;
    for found in SRCSET.captures_iter(set.unwrap_or_default()) {
        let size = found
            .get(2)
            .and_then(|size| size.as_str().parse().ok())
            .unwrap_or(0.0);
        if largest.is_none_or(|(most, _)| size > most) {
            largest = found.get(1).map(|address| (size, address.as_str()));
        }
    }
    largest
        .map(|(_, address)| address)
        .or_else(|| attribute(tag, "data-src"))
        .or_else(|| attribute(tag, "src"))
        .filter(|address| !address.trim().is_empty())
        .map(str::to_owned)
}

/// What the page states as its picture, in the order sites mean it.
fn declared(html: &str) -> Vec<String> {
    ["og:image", "og:image:url", "twitter:image"]
        .iter()
        .filter_map(|key| meta_content(html, key))
        .chain(jsonld_image(html))
        .collect()
}

/// `candidates` as https addresses, without repeats or the site's own assets.
fn usable(base_url: &str, candidates: Vec<String>) -> Vec<String> {
    let mut usable: Vec<String> = Vec::new();
    for candidate in candidates {
        let Some(address) = absolute_https(base_url, &candidate) else {
            continue;
        };
        let address = address.replace(' ', "%20");
        if !GENERIC_ASSET.is_match(&address)
            && !NOT_A_PICTURE.is_match(&address)
            && !usable.contains(&address)
        {
            usable.push(address);
        }
    }
    usable
}

/// The content of the first `<meta property|name="key">` tag, any attribute order.
fn meta_content(html: &str, key: &str) -> Option<String> {
    let names = insensitive(&format!(
        r#"(?:property|name)\s*=\s*["']{}["']"#,
        regex::escape(key)
    ));
    META.find_iter(html)
        .map(|tag| tag.as_str())
        .filter(|tag| names.is_match(tag))
        .find_map(|tag| {
            CONTENT
                .captures(tag)
                .map(|found| found[1].to_owned())
                .filter(|content| !content.trim().is_empty())
        })
}

fn jsonld_image(html: &str) -> Option<String> {
    LD_JSON.captures_iter(html).find_map(|block| {
        let data: Value = serde_json::from_str(block[1].trim()).ok()?;
        let mut nodes = Vec::new();
        ld_nodes(&data, &mut nodes);
        nodes
            .into_iter()
            .find_map(|node| node.get("image").and_then(ld_image_url))
    })
}

/// Every object in a JSON-LD value, through lists and `@graph`.
fn ld_nodes<'a>(data: &'a Value, nodes: &mut Vec<&'a serde_json::Map<String, Value>>) {
    match data {
        Value::Array(items) => items.iter().for_each(|item| ld_nodes(item, nodes)),
        Value::Object(node) => {
            nodes.push(node);
            if let Some(Value::Array(graph)) = node.get("@graph") {
                graph.iter().for_each(|item| ld_nodes(item, nodes));
            }
        }
        _ => {}
    }
}

fn ld_image_url(image: &Value) -> Option<String> {
    match image {
        Value::String(url) if !url.is_empty() => Some(url.clone()),
        Value::Object(image) => image
            .get("url")
            .and_then(Value::as_str)
            .filter(|url| !url.is_empty())
            .map(str::to_owned),
        Value::Array(images) => images.iter().find_map(ld_image_url),
        _ => None,
    }
}

fn absolute_https(base_url: &str, candidate: &str) -> Option<String> {
    let absolute = urljoin(base_url, &htmlize::unescape(candidate.trim()))?;
    absolute
        .to_lowercase()
        .starts_with("https://")
        .then_some(absolute)
}

#[cfg(test)]
pub(super) mod download_tests {
    use std::io::Write;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    /// A status line, extra headers and body.
    pub type Reply = (&'static str, Vec<(&'static str, String)>, Vec<u8>);

    /// A one-request-per-connection HTTP server answering each request with
    /// `respond("METHOD path") -> (status line, extra headers, body)`.
    pub async fn serve(
        respond: impl Fn(&str) -> Reply + Send + 'static,
    ) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&requests);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    return;
                };
                counter.fetch_add(1, Ordering::SeqCst);
                let mut request = Vec::new();
                let mut buffer = [0u8; 1024];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    let Ok(read) = socket.read(&mut buffer).await else {
                        break;
                    };
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                // Read a POSTed body too, so closing the socket never resets it.
                let header_end = request
                    .windows(4)
                    .position(|w| w == b"\r\n\r\n")
                    .map_or(request.len(), |end| end + 4);
                let length = String::from_utf8_lossy(&request[..header_end])
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())?
                    })
                    .unwrap_or(0);
                while request.len() < header_end + length {
                    match socket.read(&mut buffer).await {
                        Ok(read) if read > 0 => request.extend_from_slice(&buffer[..read]),
                        _ => break,
                    }
                }
                let text = String::from_utf8_lossy(&request);
                let mut words = text.split_whitespace();
                let method = words.next().unwrap_or("GET");
                let path = words.next().unwrap_or("/");
                let (status, headers, body) = respond(&format!("{method} {path}"));
                let mut response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                for (name, value) in headers {
                    response.push_str(&format!("{name}: {value}\r\n"));
                }
                response.push_str("\r\n");
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.write_all(&body).await;
                let _ = socket.shutdown().await;
            }
        });
        (base, requests)
    }

    fn gzipped(text: &str) -> Vec<u8> {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(text.as_bytes()).unwrap();
        encoder.finish().unwrap()
    }

    fn pages(request: &str) -> Reply {
        match request.split_once(' ').map_or(request, |(_, path)| path) {
            "/start" => ("302 Found", vec![("Location", "/final".into())], vec![]),
            "/final" => ("200 OK", vec![], b"hello".to_vec()),
            "/to-private" => (
                "301 Moved",
                vec![("Location", "/private/admin".into())],
                vec![],
            ),
            "/gzip" => (
                "200 OK",
                vec![("Content-Encoding", "gzip".into())],
                gzipped(&"x".repeat(5000)),
            ),
            "/loop" => ("302 Found", vec![("Location", "/loop".into())], vec![]),
            _ => ("404 Not Found", vec![], vec![]),
        }
    }

    /// Stands in for the public-address check: the test server is on loopback,
    /// so only `/private` paths count as non-public.
    async fn not_private(url: Url) -> bool {
        !url.path().starts_with("/private")
    }

    const SECOND: Duration = Duration::from_secs(1);

    #[tokio::test]
    async fn a_page_answers_with_where_it_led_and_its_beginning() {
        let (base, _) = serve(pages).await;
        let ask = async |path: &str| {
            answer(USER_AGENT, &format!("{base}{path}"), SECOND, 3, not_private).await
        };
        let page = ask("/start").await.unwrap();
        assert_eq!((page.status, page.address.path()), (200, "/final"));
        assert_eq!(page.text, "hel");
        assert_eq!(ask("/nope").await.unwrap().status, 404);
        let refused = ask("/to-private").await.unwrap_err();
        assert_eq!(refused.to_string(), NOT_ALLOWED);
    }

    #[tokio::test]
    async fn redirects_are_followed_and_each_hop_is_checked() {
        let (base, _) = serve(pages).await;
        let body = download_from(
            USER_AGENT,
            &format!("{base}/start"),
            None,
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(body.unwrap(), b"hello");
        let refused = download_from(
            USER_AGENT,
            &format!("{base}/to-private"),
            None,
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(refused.unwrap_err().to_string(), NOT_ALLOWED);
        let missing = download_from(
            USER_AGENT,
            &format!("{base}/nope"),
            None,
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(missing.unwrap_err().to_string(), "HTTP 404");
    }

    fn methods(request: &str) -> Reply {
        match request {
            "POST /listing" => ("303 See Other", vec![("Location", "/after".into())], vec![]),
            other => ("200 OK", vec![], other.as_bytes().to_vec()),
        }
    }

    #[tokio::test]
    async fn a_json_body_is_posted_and_its_redirect_followed_with_a_get() {
        let (base, requests) = serve(methods).await;
        let posted = download_from(
            USER_AGENT,
            &format!("{base}/listing"),
            Some("{\"page\": 1}"),
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(posted.unwrap(), b"GET /after");
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        let plain = download_from(
            USER_AGENT,
            &format!("{base}/listing"),
            None,
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(plain.unwrap(), b"GET /listing");
    }

    #[tokio::test]
    async fn compressed_bodies_are_decoded_and_capped_by_decoded_bytes() {
        let (base, _) = serve(pages).await;
        let whole = download_from(
            USER_AGENT,
            &format!("{base}/gzip"),
            None,
            SECOND,
            10_000,
            not_private,
        )
        .await;
        assert_eq!(whole.unwrap(), "x".repeat(5000).into_bytes());
        let capped = download_from(
            USER_AGENT,
            &format!("{base}/gzip"),
            None,
            SECOND,
            1000,
            not_private,
        )
        .await;
        assert_eq!(capped.unwrap(), "x".repeat(1000).into_bytes());
    }

    #[tokio::test]
    async fn at_most_twenty_redirects_are_followed() {
        let (base, requests) = serve(pages).await;
        let looped = download_from(
            USER_AGENT,
            &format!("{base}/loop"),
            None,
            SECOND,
            100,
            not_private,
        )
        .await;
        assert_eq!(looped.unwrap_err().to_string(), "too many redirects");
        assert_eq!(requests.load(Ordering::SeqCst), MAX_REDIRECTS + 1);
    }

    #[tokio::test]
    async fn loopback_private_and_non_web_addresses_are_refused() {
        for url in [
            "http://127.0.0.1/",
            "https://[::1]/",
            "http://10.0.0.1:8080/",
            "https://192.168.1.1/",
            "https://169.254.169.254/latest/meta-data/",
            "https://localhost/",
            "ftp://8.8.8.8/",
        ] {
            assert!(!is_public_url(&Url::parse(url).unwrap()).await, "{url}");
            assert_eq!(
                download(url, SECOND, 100).await.unwrap_err().to_string(),
                NOT_ALLOWED,
                "{url}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{event_pictures, extract_poster, listing_entries, shared_by_titles};

    const BASE: &str = "https://events.example.edu/events/jam/";

    fn poster(html: &str) -> Option<String> {
        extract_poster(html, BASE)
    }

    #[test]
    fn prefers_og_image_absolute() {
        assert_eq!(
            poster(r#"<meta property="og:image" content="https://cdn.example.edu/poster.png">"#)
                .as_deref(),
            Some("https://cdn.example.edu/poster.png")
        );
    }

    #[test]
    fn resolves_relative_and_unescapes_entities() {
        assert_eq!(
            poster(r#"<meta property="og:image" content="/img/p.png?a=1&amp;b=2">"#).as_deref(),
            Some("https://events.example.edu/img/p.png?a=1&b=2")
        );
    }

    #[test]
    fn protocol_relative_becomes_https() {
        assert_eq!(
            poster(r#"<meta name="og:image" content="//cdn.example.edu/p.png">"#).as_deref(),
            Some("https://cdn.example.edu/p.png")
        );
    }

    #[test]
    fn attribute_order_does_not_matter() {
        assert_eq!(
            poster(r#"<meta content="https://cdn.example.edu/p.png" property="og:image"/>"#)
                .as_deref(),
            Some("https://cdn.example.edu/p.png")
        );
    }

    #[test]
    fn og_image_wins_over_twitter_and_jsonld() {
        let html = concat!(
            r#"<meta property="og:image" content="https://cdn.example.edu/og.png">"#,
            r#"<meta name="twitter:image" content="https://cdn.example.edu/t.png">"#,
            r#"<script type="application/ld+json">{"@type":"Event","#,
            r#""image":"https://cdn.example.edu/ld.png"}</script>"#,
        );
        assert_eq!(
            poster(html).as_deref(),
            Some("https://cdn.example.edu/og.png")
        );
    }

    #[test]
    fn falls_back_to_twitter_image() {
        assert_eq!(
            poster(r#"<meta name="twitter:image" content="https://cdn.example.edu/t.png">"#)
                .as_deref(),
            Some("https://cdn.example.edu/t.png")
        );
    }

    #[test]
    fn falls_back_to_jsonld_event_image_object() {
        let html = concat!(
            r#"<script type="application/ld+json">"#,
            r#"{"@type":"Event","image":{"url":"https://cdn.example.edu/ld.png"}}</script>"#,
        );
        assert_eq!(
            poster(html).as_deref(),
            Some("https://cdn.example.edu/ld.png")
        );
    }

    #[test]
    fn jsonld_graph_with_list_image() {
        let html = concat!(
            r#"<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},"#,
            r#"{"@type":"Event","image":["https://cdn.example.edu/first.png","x"]}]}</script>"#,
        );
        assert_eq!(
            poster(html).as_deref(),
            Some("https://cdn.example.edu/first.png")
        );
    }

    #[test]
    fn http_only_poster_is_rejected() {
        assert_eq!(
            poster(r#"<meta property="og:image" content="http://insecure.example.edu/p.png">"#),
            None
        );
    }

    #[test]
    fn no_poster_returns_none() {
        assert_eq!(poster("<html><head><title>Jam</title></head></html>"), None);
    }

    #[test]
    fn malformed_jsonld_is_ignored() {
        assert_eq!(
            poster(r#"<script type="application/ld+json">{not valid json}</script>"#),
            None
        );
    }

    #[test]
    fn a_blank_meta_falls_through_to_the_next_source() {
        let html = concat!(
            r#"<meta property="og:image" content="  ">"#,
            r#"<META NAME="Twitter:Image" CONTENT="https://cdn.example.edu/t.png">"#,
        );
        assert_eq!(
            poster(html).as_deref(),
            Some("https://cdn.example.edu/t.png")
        );
    }

    #[test]
    fn an_unbalanced_ipv6_poster_is_no_poster() {
        assert_eq!(
            poster(r#"<meta property="og:image" content="https://[bad/p.png">"#),
            None
        );
    }

    #[test]
    fn site_default_and_system_logos_are_rejected() {
        // Sites serve these when an event has no image of its own.
        assert_eq!(
            poster(concat!(
                r#"<meta property="og:image" "#,
                r#"content="https://www.concordia.ca/etc/designs/concordia/clientlibs/img/news-default.jpg">"#,
            )),
            None
        );
        assert_eq!(
            poster(
                r#"<meta property="og:image" content="https://www.wlu.ca/images/system/laurier-logo.jpg">"#
            ),
            None
        );
        assert_eq!(
            poster(concat!(
                r#"<meta property="og:image" "#,
                r#"content="https://static.campuslabsengage.com/discovery/images/events/service.jpg">"#,
            )),
            None
        );
    }

    #[test]
    fn event_upload_and_content_posters_are_kept() {
        assert_eq!(
            poster(concat!(
                r#"<meta property="og:image" "#,
                r#"content="https://www.concordia.ca/content/shared/en/events/x.img.png/1.jpg">"#,
            ))
            .as_deref(),
            Some("https://www.concordia.ca/content/shared/en/events/x.img.png/1.jpg")
        );
        // An Engage event's own image, on the US or the Canadian image host.
        assert_eq!(
            poster(concat!(
                r#"<meta property="og:image" "#,
                r#"content="https://se-images.campuslabs.ca/clink/images/a1.png?preset=med-w">"#,
            ))
            .as_deref(),
            Some("https://se-images.campuslabs.ca/clink/images/a1.png?preset=med-w")
        );
        assert_eq!(
            poster(concat!(
                r#"<meta property="og:image" "#,
                r#"content="https://cornell.campusgroups.com/upload/cornell/2026/poster.png">"#,
            ))
            .as_deref(),
            Some("https://cornell.campusgroups.com/upload/cornell/2026/poster.png")
        );
    }

    // The pages and listings below are cut from the sites' own (2026-12-25)
    // unless a test says otherwise.

    #[test]
    fn a_picture_in_the_main_part_is_found_by_its_relative_address() {
        let page = r#"
            <div class="hh-module hh-events events-detail" id="main">
              <div class="container"><div class="row">
                <div class="col-xs-12 col-sm-8 content-detail">
                  <figure>
                    <img alt="Leslie Kinton, piano" src="../00-img/music-leslie-kinton-750x500.jpg"/>
                  </figure>
                  <h1>Fridays at 12:30 Concert Series: Leslie Kinton, piano</h1>
                </div>
              </div></div>
            </div>"#;
        assert_eq!(
            event_pictures(
                page,
                "https://www.uwo.ca/events/2027/01/music-fridays-kinton.html",
                &[]
            ),
            ["https://www.uwo.ca/events/2027/00-img/music-leslie-kinton-750x500.jpg"]
        );
    }

    #[test]
    fn a_theme_default_is_passed_over_for_the_picture_under_a_stray_quote() {
        let page = r#"
            <meta property="og:image" content="https://www.utm.utoronto.ca/athletics/themes/custom/fawn/images/utm_og_image.jpg" />
            <meta name="twitter:image" content="https://www.utm.utoronto.ca|https://www.utm.utoronto.ca/athletics/themes/custom/fawn/images/utm_og_image.jpg" />
            <button id="search__mobile_trigger" data-component-id="fawn:button"">Search</button>
            <main role="main" id="main-content">
              <div class="container " id="breadcrumb"><img src="/athletics/sites/files/athletics/home.png"></div>
              <picture>
                <source srcset="/athletics/sites/files/athletics/styles/full_width_xxl/public/2026-11/Moves%20website%20banners.png.webp?itok=Xv8-5ZsX 1x" type="image/webp" width="972" height="300">
                <img loading="lazy" width="720" height="222" src="/athletics/sites/files/athletics/styles/full_width_m/public/2026-11/Moves%20website%20banners.png.webp?itok=JgfXL6Ps" alt="Toy Story 5">
              </picture>
            </main>"#;
        let url = "https://www.utm.utoronto.ca/athletics/utm-moves/utm-moves-events/movie-night-utm-pool-toy-story-5";
        assert_eq!(
            event_pictures(page, url, &[]),
            [
                "https://www.utm.utoronto.ca/athletics/sites/files/athletics/styles/full_width_m/public/2026-11/Moves%20website%20banners.png.webp?itok=JgfXL6Ps"
            ]
        );
        assert_eq!(extract_poster(page, url), None);
    }

    #[test]
    fn a_drupal_file_is_a_picture_and_the_furniture_around_the_content_is_not() {
        let page = r#"
            <header><img src="/themes/ul/logo.png"></header>
            <img src="/espace/outside-the-main-part.jpg">
            <main id="main-content" class="main">
              <nav class="breadcrumb"><img src="/espace/in-a-nav.jpg"></nav>
              <img loading="lazy" src="/system/files/styles/event_768_432/private/public/espace-etudiant/rentree/5a7.png" width="768" height="432" alt="Jeunes personnes dans un 5 à 7" />
              <img src="/espace/Logo_ULaval.jpg">
              <img src="/espace/icons/pin.png">
              <div class="event__related"><img src="/espace/another-event.jpg"></div>
              <div class="sponsors"><img src="/espace/sponsor.jpg"></div>
              <aside><img src="/espace/aside.jpg"></aside>
              <!-- <img src="/espace/commented-out.jpg"> -->
            </main>
            <footer><img src="/espace/footer.jpg"></footer>"#;
        assert_eq!(
            event_pictures(
                page,
                "https://www.ulaval.ca/calendrier-ulaval/5-a-7-au-pub-universitaire",
                &[]
            ),
            [
                "https://www.ulaval.ca/system/files/styles/event_768_432/private/public/espace-etudiant/rentree/5a7.png"
            ]
        );
    }

    #[test]
    fn the_largest_picture_of_a_set_is_taken() {
        // Written for this test.
        let page = concat!(
            r#"<article><img src="/a-small.jpg" srcset="/a-400.jpg 400w, /a-1200.jpg 1200w, /a-800.jpg 800w"></article>"#,
            r#"<article><img src="data:image/gif;base64,R0lGOD" data-src="/lazy.jpg"></article>"#,
        );
        assert_eq!(
            event_pictures(page, BASE, &[]),
            [
                "https://events.example.edu/a-1200.jpg",
                "https://events.example.edu/lazy.jpg"
            ]
        );
    }

    #[test]
    fn an_event_listed_on_a_part_of_a_page_has_no_picture_of_its_own() {
        // Written for this test.
        let page = r#"<main><img src="/first-film.jpg"></main>"#;
        assert!(event_pictures(page, "https://events.example.edu/cinema#movie-12", &[]).is_empty());
    }

    #[test]
    fn a_listing_card_gives_its_own_event_a_picture() {
        let listing = r#"
            <div class="views-row ">
            <article class="card card__teaser card__teaser--event card--show-hover">
              <div class="card__image">
                <a href="/sustainability/events/free-store-drop-10" aria-label="Free Store Drop-In">
                  <img src="/sustainability/sites/default/files/styles/uw_is_media_medium/public/uploads/images/untitled-design_1.png?itok=dV5yu1gY" alt="Free store with organized shelves with items" />
                </a>
              </div>
              <h2 class="card__title"><a href="/sustainability/events/free-store-drop-10">
                Free Store Drop-In
              </a></h2>
            </article>
            </div>"#;
        let entries = listing_entries(listing, "https://uwaterloo.ca/sustainability/events");
        assert_eq!(entries[0].title.as_deref(), Some("Free Store Drop-In"));
        assert_eq!(
            event_pictures(
                "",
                "https://uwaterloo.ca/sustainability/events/free-store-drop-10",
                &entries
            ),
            [
                "https://uwaterloo.ca/sustainability/sites/default/files/styles/uw_is_media_medium/public/uploads/images/untitled-design_1.png?itok=dV5yu1gY"
            ]
        );
        // Neither an address the card's starts with nor another event's.
        for other in ["free-store-drop-1", "free-store-drop-11"] {
            let url = format!("https://uwaterloo.ca/sustainability/events/{other}");
            assert!(event_pictures("", &url, &entries).is_empty(), "{other}");
        }
    }

    #[test]
    fn a_json_feed_gives_each_event_the_picture_of_its_own_object() {
        let listing = r#"{"events":[
            {"title":"Beyond the Pages: Nylon","url":"\/whats-on\/events\/2027\/01\/beyond-the-pages-nylon","image":"\/_assets\/images\/exhibit-event\/event_book-club-blue-gray_feed-620x400.jpg"},
            {"title":"Art Deco Weekend at The Wolf","date":"Saturday, January 16, 2027","time":"11:00 AM","url":"\/whats-on\/events\/2027\/01\/art-deco-weekend-at-the-wolf","image":"\/_assets\/images\/exhibit-event\/event_art-deco-weekend-2027_feed.jpg"}
        ]}"#;
        let entries = listing_entries(listing, "https://wolfsonian.org/");
        assert_eq!(
            event_pictures(
                "",
                "https://wolfsonian.org/whats-on/events/2027/01/art-deco-weekend-at-the-wolf",
                &entries
            ),
            [
                "https://wolfsonian.org/_assets/images/exhibit-event/event_art-deco-weekend-2027_feed.jpg"
            ]
        );
    }

    #[test]
    fn a_picture_differently_titled_entries_share_is_the_sites() {
        let listing = r#"[
            {"title":"Visite guidée du campus de la montagne","banner_image":"","slug":"https:\/\/vieetudiante.umontreal.ca\/activites\/visite-guidee-du-campus-de-la-montagne\/16552","og_image":"https:\/\/vieetudiante.umontreal.ca\/images\/services-vie-etudiante.jpg"},
            {"title":"Campus Tour (IN ENGLISH)","banner_image":"","slug":"https:\/\/vieetudiante.umontreal.ca\/activites\/campus-tour-in-english\/16553","og_image":"https:\/\/vieetudiante.umontreal.ca\/images\/services-vie-etudiante.jpg"}
        ]"#;
        let entries = listing_entries(listing, "https://vieetudiante.umontreal.ca/");
        let shared = shared_by_titles(
            entries
                .iter()
                .filter_map(|entry| Some((entry.title.as_deref()?, entry.pictures.as_slice()))),
        );
        assert!(
            shared.contains("https://vieetudiante.umontreal.ca/images/services-vie-etudiante.jpg")
        );
        // The nights of one show share its picture, and so does a series told
        // apart in brackets (Laurier's two campuses).
        let night = ["https://events.wlu.ca/images/2026/snack-social.png".to_owned()];
        assert!(
            shared_by_titles([
                ("International Snacks Social (Waterloo)", &night[..]),
                ("International Snacks Social (Brantford)", &night[..]),
                ("International snacks social", &night[..]),
            ])
            .is_empty()
        );
    }

    #[test]
    fn a_picture_inside_a_link_to_another_page_is_that_pages() {
        // The Doris McCarthy Gallery's own photo, and the exhibition it links beside it.
        let page = r#"
            <main class="site-main">
              <div class="splash-image"><figure><img src="/media/02-collectores2-1800x.jpg"></figure></div>
              <a href="/media/02-collectores2-full.jpg"><img src="/media/opening.jpg"></a>
              <div class="block">
                <a href="https://dorismccarthygallery.utoronto.ca/exhibitions/we-the-hydra">
                  <div class="block-image">
                    <img data-src="/media/pages/exhibitions/we-the-hydra/9f0fbb20df-1795121599/03-ora-600x.jpg" class="lazy">
                  </div>
                </a>
              </div>
            </main>"#;
        assert_eq!(
            event_pictures(
                page,
                "https://dorismccarthygallery.utoronto.ca/programming/events-programs/we-the-hydra-opening-reception",
                &[]
            ),
            [
                "https://dorismccarthygallery.utoronto.ca/media/02-collectores2-1800x.jpg",
                "https://dorismccarthygallery.utoronto.ca/media/opening.jpg"
            ]
        );
    }

    #[test]
    fn a_calendar_attachment_and_a_feed_enclosure_are_pictures() {
        // Written for this test.
        let calendar = concat!(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Jam Night\r\n",
            "URL:https://events.example.edu/events/jam-night\r\n",
            "ATTACH;FMTTYPE=image/jpeg:https://events.example.edu/files/jam-\r\n night.jpg\r\n",
            "END:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Minutes\r\n",
            "URL:https://events.example.edu/events/minutes\r\n",
            "ATTACH:https://events.example.edu/files/minutes.pdf\r\n",
            "END:VEVENT\r\nEND:VCALENDAR\r\n",
        );
        let feed = concat!(
            r#"<rss><channel><item><title><![CDATA[Jam Night]]></title>"#,
            r#"<link>https://events.example.edu/events/jam-night</link>"#,
            r#"<enclosure url="https://events.example.edu/files/jam.png" type="image/png"/>"#,
            r#"</item><item><title>Minutes</title>"#,
            r#"<link>https://events.example.edu/events/minutes</link>"#,
            r#"<description>&lt;img src="/files/minutes.jpg"&gt;</description></item></channel></rss>"#,
        );
        let pictures = |listing: &str, event: &str| {
            let entries = listing_entries(listing, "https://events.example.edu/feed");
            event_pictures(
                "",
                &format!("https://events.example.edu/events/{event}"),
                &entries,
            )
        };
        assert_eq!(
            pictures(calendar, "jam-night"),
            ["https://events.example.edu/files/jam-night.jpg"]
        );
        assert!(pictures(calendar, "minutes").is_empty());
        assert_eq!(
            pictures(feed, "jam-night"),
            ["https://events.example.edu/files/jam.png"]
        );
        assert_eq!(
            pictures(feed, "minutes"),
            ["https://events.example.edu/files/minutes.jpg"]
        );
    }
}
