//! Reading public Instagram posts and profiles the way a logged-out browser
//! sees them (`services/ingestion/instagram_fetch.py`).
//!
//! No account, cookie or session ID is involved: the request carries only a
//! browser TLS fingerprint. A post's details come from the JSON Instagram
//! embeds in its public page, projected into the post shape the agent reads.
//! A profile comes from its public page rendered logged out by Lightpanda.

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, SecondsFormat, TimeZone, Utc};
use regex::Regex;
use serde_json::{Map, Value, json};
use wreq_util::Emulation;

use crate::controlbox::INGESTION;
use crate::time_zones::Tz;

static JSON_SCRIPT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)<script type="application/json"[^>]*>(.*?)</script>"#).expect("valid regex")
});
// Instagram's grey silhouette for accounts that never set a picture.
const DEFAULT_PICTURE: &str = "44884218_345707102882519_2446069589734326272_n";

/// Instagram refused the logged-out request; nothing about the post is known.
#[derive(Debug)]
pub struct FetchBlocked(pub String);

impl std::fmt::Display for FetchBlocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for FetchBlocked {}

fn client() -> Result<wreq::Client, FetchBlocked> {
    // `fetch_impersonate` names the browser family; the newest profile of it is used.
    let emulation = match INGESTION.fetch_impersonate.as_str() {
        "chrome" => Emulation::Chrome149,
        other => {
            return Err(FetchBlocked(format!(
                "unsupported fetch_impersonate {other}"
            )));
        }
    };
    wreq::Client::builder()
        .emulation(emulation)
        // Compressed responses are decoded only where asked for (page_image).
        .gzip(false)
        .deflate(false)
        .brotli(false)
        .redirect(wreq::redirect::Policy::limited(30))
        .timeout(Duration::from_secs_f64(INGESTION.fetch_timeout_seconds))
        .build()
        .map_err(|_| FetchBlocked("Instagram client could not start".into()))
}

struct Page {
    status: u16,
    url: String,
    body: String,
}

async fn get(url: &str, iframe: bool) -> Result<Page, FetchBlocked> {
    let mut request = client()?.get(url);
    if iframe {
        for (name, value) in [
            ("Accept", "text/html,application/xhtml+xml"),
            ("Sec-Fetch-Dest", "iframe"),
            ("Sec-Fetch-Mode", "navigate"),
            ("Sec-Fetch-Site", "cross-site"),
            ("Referer", "https://wat2do.io/"),
        ] {
            request = request.header(name, value);
        }
    }
    let failed = |_| FetchBlocked("Instagram request failed".into());
    let response = request.send().await.map_err(failed)?;
    let status = response.status().as_u16();
    let url = response.uri().to_string();
    let body = response.text().await.map_err(failed)?;
    Ok(Page { status, url, body })
}

/// What a post's public page shows a visitor who is not signed in.
#[derive(Debug, PartialEq)]
pub enum PostPage {
    Post(Value),
    /// Its account is private, which says nothing about the post.
    Private,
    /// Instagram says there is no such post.
    Deleted,
    /// A page that is none of these.
    Unread,
}

/// The post as its public page shows it.
pub async fn fetch_post(shortcode: &str) -> Result<PostPage, FetchBlocked> {
    let page = get(&format!("https://www.instagram.com/p/{shortcode}/"), false).await?;
    if page.url.contains("/accounts/login") || page.status == 429 {
        return Err(FetchBlocked("Instagram asked for a login".into()));
    }
    if page.status == 404 {
        return Ok(PostPage::Deleted);
    }
    if page.status != 200 {
        return Err(FetchBlocked(format!(
            "Instagram answered HTTP {}",
            page.status
        )));
    }
    Ok(post_page(&page.body, shortcode))
}

fn post_page(html: &str, shortcode: &str) -> PostPage {
    if let Some(post) = post_media(html, shortcode).and_then(|media| project(&media, shortcode)) {
        PostPage::Post(post)
    } else if nothing_there(html, "MEDIA") {
        PostPage::Deleted
    } else if html.contains(r#""pageID":"privatePostPage""#) {
        PostPage::Private
    } else {
        PostPage::Unread
    }
}

/// Whether the page is Instagram's error page for an address with nothing at it: a
/// deleted post or a made-up code (`MEDIA`), a deleted or renamed account (`PROFILE`).
/// It answers HTTP 200 and names a reason when there is one, so a page closed to some
/// readers (by age, say) is not one of these (2027-01-01, five posts and one account).
fn nothing_there(html: &str, kind: &str) -> bool {
    html.contains(&format!(
        r#""failure_reason":null,"restricted_age":null,"page_type":"{kind}""#
    ))
}

/// A profile's display name and picture, read from its rendered public page.
#[derive(Debug, Default, PartialEq)]
pub struct Profile {
    pub name: Option<String>,
    pub picture_url: Option<String>,
}

/// Where the logged-out profile renderer (Lightpanda) is installed.
pub fn profile_renderer() -> std::path::PathBuf {
    crate::launch_agents::home().join(&INGESTION.profile_renderer)
}

/// `fetch_profile`: the profile, empty when it is renamed or deleted, or None when
/// Lightpanda did not render the page (it timed out, failed or printed an empty one), so
/// nothing is known.
///
/// Instagram stopped serving profile embeds in November 2026 (every `/embed/` page
/// is an error page now), and a plain request gets only the app shell, so the
/// public profile page is rendered logged out by Lightpanda, which fills in the
/// same `og:title` and `og:image` tags a browser sees. No cookie is involved.
pub async fn fetch_profile(handle: &str) -> Result<Option<Profile>, FetchBlocked> {
    let Some(html) = render_profile(handle).await else {
        return Ok(None);
    };
    rendered_profile(&html, handle)
}

/// The public profile page as Lightpanda renders it logged out, or None when it did not.
async fn render_profile(handle: &str) -> Option<String> {
    let render = tokio::process::Command::new(profile_renderer())
        .args(["fetch", "--dump", "html", "--wait-until", "networkidle"])
        .args(["--wait-ms", &INGESTION.profile_render_wait_ms.to_string()])
        .arg(format!("https://www.instagram.com/{handle}/"))
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let timeout = Duration::from_secs_f64(INGESTION.profile_render_timeout_seconds);
    match tokio::time::timeout(timeout, render).await {
        Ok(Ok(output)) if output.status.success() => {
            Some(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        _ => None,
    }
}

/// A post in a profile's grid: its URL and, when the page says, when it was posted and
/// its caption (empty otherwise).
#[derive(Debug, PartialEq)]
pub struct GridPost {
    pub url: String,
    pub posted_at: Option<DateTime<Utc>>,
    pub caption: String,
}

/// A public profile that always exists, rendered to tell Instagram's login wall from a
/// handle that alone shows no profile.
const CONTROL_HANDLE: &str = "instagram";

/// Whether Instagram serves logged-out profiles right now: the control profile renders.
/// A page without a profile is Instagram's login wall only when this is false; otherwise
/// that handle alone has no public profile.
pub async fn serves_profiles() -> bool {
    matches!(fetch_profile(CONTROL_HANDLE).await, Ok(Some(_)))
}

/// What a handle's profile page shows logged out.
#[derive(Debug, PartialEq)]
pub enum Grid {
    /// The newest posts in its grid; none when the account is private.
    Posts(Vec<GridPost>),
    /// No account has this handle any more: it was deleted or renamed.
    Gone,
}

/// `fetch_profile_posts`: a profile's grid, or None when Lightpanda did not render the
/// page; blocked when the page shows no profile (see [`serves_profiles`]).
pub async fn fetch_profile_posts(handle: &str) -> Result<Option<Grid>, FetchBlocked> {
    let Some(html) = render_profile(handle).await else {
        return Ok(None);
    };
    // The same check fetch_profile makes: a page without profile tags is a wall.
    Ok(rendered_profile(&html, handle)?.map(|_| grid(&html)))
}

fn grid(html: &str) -> Grid {
    if nothing_there(html, "PROFILE") {
        Grid::Gone
    } else {
        Grid::Posts(grid_posts(html))
    }
}

static GRID_POST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)href="/(?:[A-Za-z0-9._]+/)?(?:p|reel|tv)/([A-Za-z0-9_-]+)/"[^>]*>(.*?)</a>"#)
        .expect("valid regex")
});
static POSTED_ON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"alt="[^"]*? on ([A-Z][a-z]+ \d{1,2}, \d{4})"#).expect("valid regex")
});
/// Instagram's media IDs start with the milliseconds since this moment, shifted left 23 bits.
pub(crate) const MEDIA_ID_EPOCH_MS: i64 = 1_314_220_021_721;

/// The day in an alt text is this zone's (2026-12-25: right for 899 of 915 posts, the other
/// 16 scheduled).
static ALT_TEXT_ZONE: LazyLock<Tz> =
    LazyLock::new(|| "America/Los_Angeles".parse().expect("valid zone"));

/// The grid's posts in page order (pinned first, then newest first), each with when it was
/// posted ([`posted_at`]).
fn grid_posts(html: &str) -> Vec<GridPost> {
    let data = data_by_code(html);
    let mut posts: Vec<GridPost> = Vec::new();
    for captures in GRID_POST.captures_iter(html) {
        let url = format!("https://www.instagram.com/p/{}/", &captures[1]);
        if posts.iter().any(|post| post.url == url) {
            continue;
        }
        let (made_at, caption) = data.get(&captures[1]).cloned().unwrap_or_default();
        let shown_on = POSTED_ON
            .captures(&captures[2])
            .and_then(|date| NaiveDate::parse_from_str(&date[1], "%B %d, %Y").ok());
        posts.push(GridPost {
            url,
            posted_at: posted_at(made_at, shown_on),
            caption,
        });
    }
    posts
}

/// When a post went up. Its media ID in the page's data holds the exact moment it was made,
/// which is when it was posted unless the club scheduled it: then its picture's alt text
/// ("Photo by NAME on November 14, 2026.") names a later day, taken to its end so the post is
/// never thought older than it is (2026-12-25: posts @p2c.concordia made on Dec 7 went up on
/// Dec 12, 15 and 18, and every read took them for old ones). Reels often have neither.
fn posted_at(made_at: Option<DateTime<Utc>>, shown_on: Option<NaiveDate>) -> Option<DateTime<Utc>> {
    let zone = *ALT_TEXT_ZONE;
    match (made_at, shown_on) {
        (Some(made), Some(day)) if made.with_timezone(&zone).date_naive() >= day => Some(made),
        (_, Some(day)) => day
            .and_hms_opt(23, 59, 59)
            .and_then(|end| zone.from_local_datetime(&end).latest())
            .map(|end| end.with_timezone(&Utc)),
        (made_at, None) => made_at,
    }
}

/// When each post in the page's embedded data was made, from its media ID, and its
/// caption, by shortcode.
fn data_by_code(html: &str) -> HashMap<String, (Option<DateTime<Utc>>, String)> {
    let mut data_of: HashMap<String, (Option<DateTime<Utc>>, String)> = HashMap::new();
    for captures in JSON_SCRIPT.captures_iter(html) {
        let Ok(data) = serde_json::from_str::<Value>(&captures[1]) else {
            continue;
        };
        walk(&data, &mut |node| {
            let Some(code) = node.get("code").and_then(Value::as_str) else {
                return;
            };
            let id = match node.get("pk") {
                Some(Value::String(id)) => id.split('_').next().and_then(|id| id.parse().ok()),
                Some(Value::Number(id)) => id.as_u64(),
                _ => None,
            };
            let caption = node
                .get("caption")
                .and_then(|caption| caption.get("text"))
                .and_then(Value::as_str);
            let (posted, text) = data_of.entry(code.to_owned()).or_default();
            *posted = posted.or_else(|| id.and_then(media_posted_at));
            if text.is_empty() {
                *text = caption.unwrap_or_default().to_owned();
            }
        });
    }
    data_of
}

fn media_posted_at(id: u64) -> Option<DateTime<Utc>> {
    let millis = i64::try_from(id >> 23).ok()? + MEDIA_ID_EPOCH_MS;
    DateTime::from_timestamp_millis(millis)
}

static OG_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<meta property="og:(title|image)" content="([^"]*)""#).expect("valid regex")
});
static TITLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<title>([^<]*)").expect("valid regex"));
const TITLE_SUFFIX: &str = " • Instagram photos and videos";

/// The profile in a rendered page, or None when the page is empty: Lightpanda prints a bare
/// doctype when its wait ran out before the page came, as on 2026-12-24 while the Mac was
/// building. Blocked when Instagram showed its login wall, which always has a title.
fn rendered_profile(html: &str, handle: &str) -> Result<Option<Profile>, FetchBlocked> {
    let mut title = None;
    let mut image = None;
    for captures in OG_TAG.captures_iter(html) {
        let value = htmlize::unescape(&captures[2]).into_owned();
        match &captures[1] {
            "title" => title = title.or(Some(value)),
            _ => image = image.or(Some(value)),
        }
    }
    let Some(title) = title else {
        let page_title = TITLE
            .captures(html)
            .map(|captures| captures[1].trim().to_owned())
            .unwrap_or_default();
        if page_title.is_empty() {
            return Ok(None);
        }
        // A gone handle names itself; anything else without profile tags is a wall.
        if page_title.starts_with("Profile isn't available") {
            return Ok(Some(Profile::default()));
        }
        return Err(FetchBlocked(format!(
            "Instagram rendered no profile ({page_title})"
        )));
    };
    // Since 2026-12-11 the login wall carries profile tags of its own (og:title
    // "Login • Instagram"), so a page whose profile is the login page is still a wall.
    if is_login_title(&title) {
        return Err(FetchBlocked(format!(
            "Instagram rendered its login wall ({title})"
        )));
    }
    let name = title
        .strip_suffix(TITLE_SUFFIX)
        .unwrap_or(&title)
        .trim()
        .strip_suffix(&format!("(@{handle})"))
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned);
    Ok(Some(Profile {
        name,
        // A profile with no picture renders an empty og:image (seen 2026-12): no picture,
        // not one to copy, or its handle would be read again every few hours.
        picture_url: image
            .map(|picture| picture.trim().to_owned())
            .filter(|picture| !picture.is_empty() && !picture.contains(DEFAULT_PICTURE)),
    }))
}

/// Whether a page or profile title is Instagram's login page ("Login • Instagram").
fn is_login_title(title: &str) -> bool {
    title
        .trim()
        .strip_suffix("Instagram")
        .is_some_and(|rest| rest.trim_end().trim_end_matches('•').trim() == "Login")
}

/// The fullest embedded copy of this post; the page also embeds other posts.
fn post_media(html: &str, shortcode: &str) -> Option<Map<String, Value>> {
    let mut best: Option<Map<String, Value>> = None;
    for captures in JSON_SCRIPT.captures_iter(html) {
        let Ok(data) = serde_json::from_str::<Value>(&captures[1]) else {
            continue;
        };
        walk(&data, &mut |node| {
            if node.get("code").and_then(Value::as_str) == Some(shortcode)
                && node.contains_key("taken_at")
                && best.as_ref().is_none_or(|best| node.len() > best.len())
            {
                best = Some(node.clone());
            }
        });
    }
    best
}

fn walk(node: &Value, visit: &mut impl FnMut(&Map<String, Value>)) {
    match node {
        Value::Object(map) => {
            visit(map);
            map.values().for_each(|value| walk(value, visit));
        }
        Value::Array(values) => values.iter().for_each(|value| walk(value, visit)),
        _ => {}
    }
}

/// The URL of the largest candidate; the first wins a tie, as in Python.
fn largest(candidates: Option<&Value>) -> Option<String> {
    let mut best: Option<(i64, &str)> = None;
    for candidate in candidates.and_then(Value::as_array).into_iter().flatten() {
        let Some(url) = candidate
            .get("url")
            .and_then(Value::as_str)
            .filter(|url| !url.is_empty())
        else {
            continue;
        };
        let size = candidate.get("width").and_then(Value::as_i64).unwrap_or(0)
            * candidate.get("height").and_then(Value::as_i64).unwrap_or(0);
        if best.is_none_or(|(best_size, _)| size > best_size) {
            best = Some((size, url));
        }
    }
    best.map(|(_, url)| url.to_owned())
}

fn slide(media: &Value) -> Map<String, Value> {
    let video = largest(media.get("video_versions"));
    let image = largest(
        media
            .get("image_versions2")
            .and_then(|v| v.get("candidates")),
    );
    let mut slide = Map::new();
    slide.insert(
        "type".into(),
        json!(if video.is_some() { "Video" } else { "Image" }),
    );
    slide.insert("displayUrl".into(), json!(image));
    slide.insert("videoUrl".into(), json!(video));
    slide
}

fn usernames(entries: impl Iterator<Item = Value>) -> Vec<Value> {
    entries
        .filter_map(|entry| {
            entry
                .get("username")
                .and_then(Value::as_str)
                .filter(|n| !n.is_empty())
                .map(str::to_owned)
        })
        .map(|name| json!({"username": name}))
        .collect()
}

fn truthy_object(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| value.as_object().is_some_and(|map| !map.is_empty()))
}

fn project(media: &Map<String, Value>, shortcode: &str) -> Option<Value> {
    let media = Value::Object(media.clone());
    let owner = truthy_object(media.get("user"))
        .or_else(|| truthy_object(media.get("owner")))
        .and_then(|owner| owner.get("username"))
        .and_then(Value::as_str)?;
    let taken_at = media.get("taken_at").and_then(Value::as_i64)?;
    let children: Vec<Value> = media
        .get("carousel_media")
        .and_then(Value::as_array)
        .map(|children| children.iter().filter(|c| c.is_object()).cloned().collect())
        .unwrap_or_default();
    let cover = slide(children.first().unwrap_or(&media));
    if cover.get("displayUrl").is_none_or(Value::is_null) {
        return None;
    }
    let tagged = media
        .get("usertags")
        .and_then(|tags| tags.get("in"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|tag| tag.get("user").cloned());
    let coauthors = media
        .get("coauthor_producers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut post = Map::new();
    post.insert(
        "url".into(),
        json!(format!("https://www.instagram.com/p/{shortcode}/")),
    );
    post.insert("ownerUsername".into(), json!(owner));
    post.insert(
        "timestamp".into(),
        json!(DateTime::from_timestamp(taken_at, 0)?.to_rfc3339_opts(SecondsFormat::Secs, false)),
    );
    post.insert(
        "caption".into(),
        json!(
            media
                .get("caption")
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("")
        ),
    );
    post.extend(cover.clone());
    let kind = if children.is_empty() {
        cover["type"].clone()
    } else {
        json!("Sidecar")
    };
    post.insert("type".into(), kind);
    post.insert(
        "childPosts".into(),
        Value::Array(
            children
                .iter()
                .map(|child| Value::Object(slide(child)))
                .collect(),
        ),
    );
    post.insert(
        "coauthors".into(),
        Value::Array(usernames(coauthors.into_iter())),
    );
    post.insert("taggedUsers".into(), Value::Array(usernames(tagged)));
    Some(Value::Object(post))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_rendered_grid_gives_each_post_once_with_its_day() {
        let html = concat!(
            r#"<a class="x" href="/tmsu/p/AAA111/" role="link"><div><img alt="Photo by TMSU on November 14, 2026. May be an image of text." src="x"></div></a>"#,
            r#"<a href="/reel/BBB_22/" role="link"><div><img alt="" src="y"></div></a>"#,
            r#"<a href="/tmsu/p/AAA111/" role="link">again</a>"#,
            r#"<a href="/explore/tags/tmu/">tag</a>"#,
        );
        assert_eq!(
            grid_posts(html),
            [
                GridPost {
                    url: "https://www.instagram.com/p/AAA111/".to_owned(),
                    posted_at: Some("2026-11-15T07:59:59Z".parse().unwrap()),
                    caption: String::new(),
                },
                GridPost {
                    url: "https://www.instagram.com/p/BBB_22/".to_owned(),
                    posted_at: None,
                    caption: String::new(),
                },
            ]
        );
    }

    use super::*;

    #[test]
    fn a_post_in_the_pages_data_has_its_caption_and_the_moment_of_its_media_id() {
        let html = concat!(
            r#"<script type="application/json" data-x>{"edges": [{"node": {"pk": "4034120175537296806", "code": "Df8Eu0MIxWm", "caption": {"text": "Ski trip!"}}}]}</script>"#,
            r#"<a href="/dalgazette/p/Df8Eu0MIxWm/"><img alt="Photo by The Dalhousie Gazette on November 19, 2026." src="x"></a>"#,
            r#"<a href="/reel/NODATA/"><img alt="" src="y"></a>"#,
        );
        let posts = grid_posts(html);
        assert_eq!(
            posts[0].posted_at,
            Some("2026-11-19T21:43:41.809Z".parse().unwrap())
        );
        assert_eq!(posts[0].caption, "Ski trip!");
        assert_eq!((posts[1].posted_at, posts[1].caption.as_str()), (None, ""));
    }

    #[test]
    fn a_scheduled_post_is_dated_to_the_day_it_went_up() {
        let html = concat!(
            r#"<script type="application/json" data-x>{"node": {"pk": "4047053586757532790", "code": "DgqBcuBpzx2"}}</script>"#,
            r#"<a href="/p2c.concordia/p/DgqBcuBpzx2/"><img alt="Photo by Power to Change - Concordia on December 12, 2026. May be a graphic." src="x"></a>"#,
        );
        assert_eq!(
            grid_posts(html)[0].posted_at,
            Some("2026-12-13T07:59:59Z".parse().unwrap())
        );
    }

    #[test]
    fn projects_the_fullest_copy_of_the_post() {
        let media = json!({
            "code": "ABC", "taken_at": 1_761_955_200, "user": {"username": "club"},
            "caption": {"text": "Jam night"},
            "carousel_media": [
                {"image_versions2": {"candidates": [
                    {"url": "https://a/small.jpg", "width": 100, "height": 100},
                    {"url": "https://a/big.jpg", "width": 1080, "height": 1080}]}},
                {"image_versions2": {"candidates": [{"url": "https://a/2.jpg", "width": 1, "height": 1}]},
                 "video_versions": [{"url": "https://a/2.mp4", "width": 1, "height": 1}]}
            ],
            "coauthor_producers": [{"username": "friend"}, {"username": ""}],
            "usertags": {"in": [{"user": {"username": "tagged"}}]}
        });
        let html = format!(
            r#"<script type="application/json" data-x>{{"a": {{"code": "ABC", "taken_at": 1}}, "b": {media}}}</script>"#
        );
        let post = post_media(&html, "ABC")
            .and_then(|m| project(&m, "ABC"))
            .unwrap();
        assert_eq!(post["ownerUsername"], "club");
        assert_eq!(post["timestamp"], "2025-11-01T00:00:00+00:00");
        assert_eq!(post["type"], "Sidecar");
        assert_eq!(post["displayUrl"], "https://a/big.jpg");
        assert_eq!(post["childPosts"][1]["videoUrl"], "https://a/2.mp4");
        assert_eq!(post["coauthors"], json!([{"username": "friend"}]));
        assert_eq!(post["taggedUsers"], json!([{"username": "tagged"}]));
    }

    /// The one line of Instagram's error page that tells it from every other page.
    fn error_page(reason: &str, kind: &str) -> String {
        format!(
            r#"<title>Instagram</title><script type="application/json">{{"props":{{"page_logging":{{"name":"httpErrorPage","params":{{}}}},"failure_reason":{reason},"restricted_age":null,"page_type":"{kind}"}},"polarisRouteConfig":{{"pageID":"httpErrorPage"}}}}</script>"#
        )
    }

    #[test]
    fn only_instagrams_own_error_page_says_a_post_is_deleted() {
        assert_eq!(
            post_page(&error_page("null", "MEDIA"), "ABC"),
            PostPage::Deleted
        );
        let private = r#"<script type="application/json">{"polarisRouteConfig":{"pageID":"privatePostPage"}}</script>"#;
        assert_eq!(post_page(private, "ABC"), PostPage::Private);
        for tells_nothing in [
            error_page(r#""AGE_RESTRICTED""#, "MEDIA"),
            error_page("null", "PROFILE"),
            "<title>Login • Instagram</title>".to_owned(),
            r#"{"pageID":"postPage"}"#.to_owned(),
            String::new(),
        ] {
            assert_eq!(
                post_page(&tells_nothing, "ABC"),
                PostPage::Unread,
                "{tells_nothing}"
            );
        }
        let live = r#"<script type="application/json">{"pageID":"postPage","media":{"code":"ABC","taken_at":1761955200,"user":{"username":"club"},"image_versions2":{"candidates":[{"url":"https://a/1.jpg","width":1,"height":1}]}}}</script>"#;
        assert!(matches!(post_page(live, "ABC"), PostPage::Post(_)));
    }

    #[test]
    fn a_handle_without_an_account_is_not_an_empty_grid() {
        assert_eq!(grid(&error_page("null", "PROFILE")), Grid::Gone);
        assert_eq!(grid(r#"{"is_private":true}"#), Grid::Posts(Vec::new()));
    }

    #[test]
    fn rendered_profile_reads_name_picture_and_gone_handles() {
        let page = |title: &str, image: &str| {
            format!(
                r#"<title>x</title><meta property="og:image" content="{image}"><meta property="og:title" content="{title}">"#
            )
        };
        assert_eq!(
            rendered_profile(
                &page(
                    "Dance &amp; Co (@uw.dance) • Instagram photos and videos",
                    "https://x/a.jpg?a=1&amp;b=2"
                ),
                "uw.dance"
            )
            .unwrap(),
            Some(Profile {
                name: Some("Dance & Co".into()),
                picture_url: Some("https://x/a.jpg?a=1&b=2".into())
            })
        );
        assert_eq!(
            rendered_profile(
                &page(
                    "@uw.dance • Instagram photos and videos",
                    &format!("https://x/{DEFAULT_PICTURE}.jpg")
                ),
                "uw.dance"
            )
            .unwrap(),
            Some(Profile::default())
        );
        assert_eq!(
            rendered_profile(
                &page(
                    "Michigan Visuals (@michiganvisuals) • Instagram photos and videos",
                    ""
                ),
                "michiganvisuals"
            )
            .unwrap(),
            Some(Profile {
                name: Some("Michigan Visuals".into()),
                picture_url: None
            })
        );
        assert_eq!(
            rendered_profile("<title>Profile isn't available • Instagram</title>", "gone").unwrap(),
            Some(Profile::default())
        );
        // An empty page says nothing about Instagram: neither a wall nor a gone handle.
        for empty in [
            "<!DOCTYPE html>\n",
            "<html><head></head><body></body></html>",
            "",
        ] {
            assert_eq!(rendered_profile(empty, "club").unwrap(), None);
        }
        assert!(rendered_profile("<title>Login • Instagram</title>", "club").is_err());
        // The wall as Lightpanda rendered it on 2026-12-11: profile tags naming the login page.
        let wall = r#"<title>Login • Instagram</title><meta property="og:title" content="Login • Instagram" />"#;
        assert!(rendered_profile(wall, "club").is_err());
        assert!(rendered_profile(wall, "instagram").is_err());
        // A club whose own name starts with Login is still a profile.
        assert_eq!(
            rendered_profile(
                r#"<meta property="og:title" content="Login Club (@loginclub) • Instagram photos and videos" />"#,
                "loginclub"
            )
            .unwrap()
            .and_then(|profile| profile.name),
            Some("Login Club".into())
        );
    }
}
