//! Let Haiku ingest one captured source straight into events and positions
//! (`services/ingestion/agent.py`).
//!
//! The agent reads the source, inspects what is already listed, and writes the
//! result itself through a database login scoped to events and positions. Its
//! instructions live in `ingestion/prompt.md` in the local prompts folder
//! ([`crate::prompts`]); this module prepares the source and applies
//! the side effects of what the agent changed.

use std::collections::{HashMap, HashSet};
use std::fs::Permissions;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, NaiveDateTime, TimeDelta, Utc};
use percent_encoding::percent_decode_str;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::PgPool;
use url::Url;

use super::changes;
use super::items::{self, Item};
use super::prompt::{self, ImageLine, poster_reference};
use crate::claude::{self, Agent, Answered};
use crate::constants::BUCKET_EVENT_IMAGES;
use crate::controlbox::INGESTION;
use crate::images::{fetch_image, is_carousel_post, single_post_video_url};
use crate::schools;
use crate::settings::settings;
use crate::storage::{store_image, upload_video_from_url};
use crate::text::normalize_scraped_text;

pub const WORKDIR_PREFIX: &str = "wat2do-ingestion-";

/// The one command the agent has, and the folder in its working directory it is in.
/// The agent reads what strangers post, and psql's own commands start programs and
/// read files on this Mac, so it never gets psql itself.
const SQL_COMMAND: &str = "wat2do-sql";
const SQL_SCRIPT: &str = include_str!("wat2do-sql.sh");
const COMMANDS_FOLDER: &str = "commands";

static SHORTCODE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)").expect("valid regex"));

/// The poster tokens of the agent runs going in this process, the only one
/// that writes placeholders: any other placeholder belongs to a run that
/// stopped before it stored its posters.
static RUNNING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// One agent run's poster token, counted as running until the run is over.
struct Running(String);

impl Running {
    fn start(token: &str) -> Self {
        running().insert(token.to_owned());
        Self(token.to_owned())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        running().remove(&self.0);
    }
}

fn running() -> std::sync::MutexGuard<'static, HashSet<String>> {
    RUNNING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// One source image saved for the agent to view, kept until a row claims it.
struct Image {
    file: String,
    data: Vec<u8>,
    content_type: String,
    video_url: Option<String>,
}

/// What reading one source did.
pub struct Reading {
    /// Whether it changed anything in the database.
    pub changed: bool,
    /// Why, in one line, kept on the queue row.
    pub note: String,
}

impl Reading {
    fn unread(changed: bool, note: &str) -> Self {
        Self {
            changed,
            note: note.to_owned(),
        }
    }
}

/// Have the agent bring the database in line with one source; `publisher_ig` is the
/// account of the club whose directory it came from.
pub async fn ingest(pool: &PgPool, item: &Item, publisher_ig: Option<&str>) -> Result<Reading> {
    let post = item.post.as_ref().context("the source was not fetched")?;
    let source = item.source.as_str();
    let source_url = post["url"].as_str().context("the source has no url")?;
    let read_before = items::read_before(post);
    // A run cut short (the processor stopped mid-run) leaves the rows it wrote
    // pointing at placeholders, and its retry finds the source already listed.
    store_leftover_posters(pool, post, source_url).await?;
    if read_before.is_none() && already_imported(pool, source_url).await? {
        return Ok(Reading::unread(true, "Already listed"));
    }
    let Some(school) = schools::by_slug(pool, &item.school).await? else {
        bail!("School is not registered");
    };
    let handles = candidate_handles(post);
    if let Some(owner) = handles.first()
        && removed_from_school(pool, owner, school.id).await?
    {
        return Ok(Reading::unread(
            false,
            "The club was removed from this school",
        ));
    }
    let caption = normalize_scraped_text(
        post.get("caption")
            .or_else(|| post.get("text"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let description = own_description(post, source, &caption);
    let token = uuid::Uuid::new_v4().simple().to_string()[..12].to_owned();
    let _running = Running::start(&token);
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    let images = download_images(post, workdir.path(), is_instagram(source_url)).await?;
    let owner = match item.club_id {
        Some(club) => announcing_club(pool, club).await?,
        None => owner_club(pool, &handles, publisher_ig, school.id).await?,
    };
    let posted_at = posted_at(post, source);
    let rendered = prompt::render(&prompt::Source {
        post,
        source,
        school: &school,
        carousel_requested: item.carousel_requested,
        read_before: read_before.is_some(),
        caption: &caption,
        images: images
            .iter()
            .map(|image| ImageLine {
                file: &image.file,
                is_video: image.video_url.is_some(),
            })
            .collect(),
        token: &token,
        owner: &owner,
        coauthors: handles.get(1..).unwrap_or_default(),
        posted_at,
        now: Utc::now(),
    })?;
    // Allow for clock skew between this Mac and the database's added_at.
    let started = Utc::now() - TimeDelta::minutes(5);
    let reading = run(&rendered, workdir.path()).await;
    let refreshed = listed_events_given_this_poster(pool, &token, started).await?;
    store_chosen_posters(pool, &token, &images).await?;
    cover_posterless_events(pool, source_url, &images, started).await?;
    link_registered_hosts(pool, source_url).await?;
    changes::stamp_new_rows(pool, source_url, &description, posted_at, started).await?;
    changes::refresh_sources(pool, &refreshed, source_url, &description, posted_at).await?;
    if let Some(before) = read_before {
        let before = normalize_scraped_text(before);
        changes::replace_words(pool, source_url, &before, &description).await?;
    }
    changes::drain(pool, false).await?;
    reading
}

/// The source's own words, which the rows it lists show as their description:
/// a post's caption, a directory page's own description, or a club's own message. A
/// directory page's text is the listing block its directory agent wrote for this agent
/// (kind, title, dates, place and host before the description), and a message's also
/// holds what its links lead to, so neither is shown as is; one with no words of its own
/// leaves the agent's own summary.
fn own_description(post: &Value, source: &str, caption: &str) -> String {
    if matches!(source, "directory" | "discord") {
        return normalize_scraped_text(post["details"]["description"].as_str().unwrap_or_default());
    }
    caption.to_owned()
}

pub fn is_instagram(source_url: &str) -> bool {
    Url::parse(source_url)
        .ok()
        .and_then(|url| {
            url.host_str()
                .map(|host| host.trim_start_matches("www.") == "instagram.com")
        })
        .unwrap_or(false)
}

/// A post already listed is not ingested again.
async fn already_imported(pool: &PgPool, source_url: &str) -> Result<bool> {
    let shortcode = is_instagram(source_url)
        .then(|| Url::parse(source_url).ok())
        .flatten()
        .and_then(|url| SHORTCODE.captures(url.path()).map(|c| c[1].to_owned()));
    let query = match &shortcode {
        Some(_) => {
            "SELECT EXISTS (SELECT 1 FROM public.events WHERE source_url ILIKE '%/' || $1 || '%' \
             AND substring(source_url FROM '/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)') = $1)"
        }
        None => {
            "SELECT EXISTS (SELECT 1 FROM public.events WHERE source_url = $1) \
             OR EXISTS (SELECT 1 FROM public.positions WHERE source_url = $1)"
        }
    };
    Ok(sqlx::query_scalar(query)
        .bind(shortcode.as_deref().unwrap_or(source_url))
        .fetch_one(pool)
        .await?)
}

/// An admin removed this account from the school as added by mistake
/// (`POST /clubs/{id}/remove`), so nothing it posts is listed there.
pub(super) async fn removed_from_school(
    pool: &PgPool,
    handle: &str,
    school_id: i32,
) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM public.instagram_follow_candidates \
         WHERE school_id = $1 AND handle = public.club_handle_key($2) AND removed_at IS NOT NULL)",
    )
    .bind(school_id)
    .bind(handle)
    .fetch_one(pool)
    .await?)
}

/// Owner first, then coauthors, each once, lowercased and without "@".
pub fn candidate_handles(post: &Value) -> Vec<String> {
    let owner = post
        .get("ownerUsername")
        .and_then(Value::as_str)
        .into_iter();
    let coauthors = post
        .get("coauthors")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|coauthor| match coauthor {
            Value::Object(map) => map.get("username").and_then(Value::as_str),
            other => other.as_str(),
        });
    let mut handles: Vec<String> = Vec::new();
    for handle in owner.chain(coauthors) {
        let cleaned = handle.trim().trim_start_matches('@').to_lowercase();
        if !cleaned.is_empty() && !handles.contains(&cleaned) {
            handles.push(cleaned);
        }
    }
    handles
}

/// Image URLs from a fetched Instagram post or a directory page.
fn image_urls(post: &Value) -> Vec<String> {
    let from = |values: Option<&Value>, key: Option<&str>| -> Vec<String> {
        values
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|entry| match (entry, key) {
                (Value::Object(map), Some(key)) => {
                    map.get(key).and_then(Value::as_str).unwrap_or("")
                }
                (Value::String(url), None) => url.as_str(),
                (Value::Object(map), None) => map.get("url").and_then(Value::as_str).unwrap_or(""),
                _ => "",
            })
            .map(str::to_owned)
            .collect()
    };
    let mut images = from(post.get("images"), None);
    if !images.iter().any(|url| !url.is_empty()) {
        images = from(post.get("childPosts"), Some("displayUrl"));
    }
    if !images.iter().any(|url| !url.is_empty()) {
        images = vec![
            post.get("displayUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
        ];
    }
    images.into_iter().filter(|url| !url.is_empty()).collect()
}

/// Each carousel video's poster URL, mapped to its downloadable source.
fn video_urls(post: &Value) -> HashMap<String, String> {
    let records: Vec<&Value> = if is_carousel_post(post) {
        post.get("childPosts")
            .and_then(Value::as_array)
            .map(|c| c.iter().collect())
            .unwrap_or_default()
    } else {
        vec![post]
    };
    records
        .into_iter()
        .filter_map(|record| {
            let video = record
                .get("videoUrl")
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty())?;
            let poster = record
                .get("displayUrl")
                .and_then(Value::as_str)
                .unwrap_or("");
            Some((poster.to_owned(), video.to_owned()))
        })
        .collect()
}

/// The file extension for an image's content type, `.jpg` when unknown.
pub(crate) fn extension(content_type: &str) -> &'static str {
    match content_type {
        "image/png" => ".png",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        _ => ".jpg",
    }
}

/// Download each image once for the agent to view; nothing is stored yet.
async fn download_images(post: &Value, workdir: &Path, instagram: bool) -> Result<Vec<Image>> {
    let videos = video_urls(post);
    let fallback = single_post_video_url(post);
    let mut images = Vec::new();
    for url in image_urls(post)
        .into_iter()
        .take(INGESTION.max_images_per_item)
    {
        let Some((data, content_type)) = fetch_image(&url, !instagram).await else {
            continue;
        };
        let file = format!("image-{}{}", images.len(), extension(&content_type));
        tokio::fs::write(workdir.join(&file), &data).await?;
        images.push(Image {
            file,
            data,
            content_type,
            video_url: videos.get(&url).cloned().or_else(|| fallback.clone()),
        });
    }
    Ok(images)
}

/// The publishing club as the agent is told it; ingestion never invents a club. A club's
/// handle is matched however it was written (`club_handle_key`: "@Club", a profile link),
/// and every account a school follows has its club (the `club_for_followed_account`
/// trigger), so a followed account's post always names its club.
async fn owner_club(
    pool: &PgPool,
    handles: &[String],
    publisher_ig: Option<&str>,
    school_id: i32,
) -> Result<String> {
    let publisher: Vec<String> = publisher_ig
        .map(|ig| ig.trim().trim_start_matches('@').to_lowercase())
        .filter(|ig| !ig.is_empty())
        .into_iter()
        .collect();
    let candidates = if handles.is_empty() {
        &publisher[..]
    } else {
        handles
    };
    let Some(first) = candidates.first() else {
        return Ok("unknown; find the host named in the source".to_owned());
    };
    for handle in candidates {
        let club: Option<(i32, String)> = sqlx::query_as(
            "SELECT id, club_name FROM public.clubs \
             WHERE public.club_handle_key(ig) = public.club_handle_key($1) AND school_id = $2 \
             ORDER BY id LIMIT 1",
        )
        .bind(handle)
        .bind(school_id)
        .fetch_optional(pool)
        .await?;
        if let Some((id, name)) = club {
            return Ok(format!(
                "{} (clubs.id = {id}, Instagram @{handle})",
                name.trim()
            ));
        }
    }
    Ok(format!("@{first} (not registered at this school)"))
}

/// The club whose Discord server published the message, as the agent is told it.
async fn announcing_club(pool: &PgPool, club: i32) -> Result<String> {
    let (name, handle): (String, String) = sqlx::query_as(
        "SELECT club_name::text, public.club_handle_key(ig) FROM public.clubs WHERE id = $1",
    )
    .bind(club)
    .fetch_one(pool)
    .await?;
    let account = if handle.is_empty() {
        "no Instagram account".to_owned()
    } else {
        format!("Instagram @{handle}")
    };
    Ok(format!("{} (clubs.id = {club}, {account})", name.trim()))
}

/// Give this source's events that the agent left without a club the school's club with
/// their host's handle, when there is one (a school has at most one per handle,
/// `clubs_school_handle_key`), so their club badge opens the club's page.
pub(super) async fn link_registered_hosts(pool: &PgPool, source_url: &str) -> Result<()> {
    sqlx::query(
        "UPDATE public.events AS e SET club_id = c.id \
         FROM public.clubs AS c \
         WHERE e.source_url = $1 AND e.club_id IS NULL \
           AND public.club_handle_key(e.ig_handle) <> '' AND c.school_id = e.school_id \
           AND public.club_handle_key(c.ig) = public.club_handle_key(e.ig_handle)",
    )
    .bind(source_url)
    .execute(pool)
    .await?;
    Ok(())
}

/// When an Instagram post or a Discord announcement went up; directory pages have no post time.
fn posted_at(post: &Value, source: &str) -> Option<DateTime<Utc>> {
    if !matches!(source, "instagram" | "discord") {
        return None;
    }
    let value = post.get("timestamp").and_then(Value::as_str)?;
    DateTime::parse_from_rfc3339(value)
        .map(|parsed| parsed.with_timezone(&Utc))
        .ok()
        .or_else(|| {
            NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f")
                .ok()
                .map(|naive| naive.and_utc())
        })
}

/// Run the agent and return what it reported.
async fn run(prompt: &str, workdir: &Path) -> Result<Reading> {
    let schema = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["outcome", "summary"],
        "properties": {
            "outcome": {"enum": ["added", "updated", "nothing"]},
            "summary": {"type": "string"},
        },
    });
    let answered = claude::run_agent_with_denials(
        prompt,
        workdir,
        Agent {
            name: "Ingestion agent",
            job: "ingestion",
            model: &INGESTION.model,
            effort: None,
            system_prompt: None,
            tools: &["Read", "Bash"],
            allowed_tools: &["Read(./**)", &format!("Bash({SQL_COMMAND}:*)")],
            schema: &schema,
            timeout: Duration::from_secs(INGESTION.model_timeout_seconds),
            env: agent_environment(&sql_command(workdir)?)?,
        },
    )
    .await?;
    reading(&answered)
}

/// What the run did. One that changed nothing after a command of its was refused fails,
/// so its source is read again and never filed as not an event: on 2027-01-01 one refused
/// command ended the run for two posts with 56 and 16 dates to come.
fn reading(Answered { answer, denied }: &Answered) -> Result<Reading> {
    let changed = match answer.get("outcome").and_then(Value::as_str) {
        Some("added" | "updated") => true,
        Some("nothing") if !denied.is_empty() => bail!(
            "Ingestion agent changed nothing after {} refused tool calls",
            denied.len()
        ),
        Some("nothing") => false,
        _ => bail!("Ingestion agent gave no outcome"),
    };
    Ok(Reading {
        changed,
        note: answer
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
    })
}

/// Put the agent's command in its working directory and return the folder it is in.
fn sql_command(workdir: &Path) -> Result<PathBuf> {
    let folder = workdir.join(COMMANDS_FOLDER);
    std::fs::create_dir(&folder)?;
    let command = folder.join(SQL_COMMAND);
    std::fs::write(&command, SQL_SCRIPT)?;
    std::fs::set_permissions(&command, Permissions::from_mode(0o755))?;
    Ok(folder)
}

/// Claude Code plus the agent's command and the scoped database login it uses.
fn agent_environment(commands: &Path) -> Result<HashMap<String, String>> {
    let database = Url::parse(&settings()?.ingest_agent_database_url)
        .ok()
        .filter(|url| url.host_str().is_some() && !url.username().is_empty())
        .context("INGEST_AGENT_DATABASE_URL is not configured")?;
    let decode = |value: &str| percent_decode_str(value).decode_utf8_lossy().into_owned();
    // The URL's own sslmode wins; the Mac's loopback Postgres has no TLS, so
    // forcing `require` there made every agent query fail.
    let ssl_mode = database
        .query_pairs()
        .find(|(key, _)| key == "sslmode")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_else(|| "prefer".to_owned());
    let mut env = claude::claude_environment();
    let path = env.entry("PATH".to_owned()).or_default();
    *path = format!("{}:{path}", commands.display());
    env.extend([
        (
            "PGHOST".to_owned(),
            database.host_str().unwrap_or_default().to_owned(),
        ),
        (
            "PGPORT".to_owned(),
            database.port().unwrap_or(5432).to_string(),
        ),
        ("PGUSER".to_owned(), decode(database.username())),
        (
            "PGPASSWORD".to_owned(),
            decode(database.password().unwrap_or("")),
        ),
        (
            "PGDATABASE".to_owned(),
            Some(database.path().trim_start_matches('/'))
                .filter(|p| !p.is_empty())
                .unwrap_or("postgres")
                .to_owned(),
        ),
        ("PGSSLMODE".to_owned(), ssl_mode),
        ("PGAPPNAME".to_owned(), "wat2do-ingestion-agent".to_owned()),
    ]);
    Ok(env)
}

/// The stored poster and its video; a row's old video goes with its old poster.
async fn store_poster(image: Option<&Image>) -> (Option<String>, Option<String>) {
    let Some(image) = image else {
        return (None, None);
    };
    let poster = store_image(image.data.clone(), &image.content_type, BUCKET_EVENT_IMAGES).await;
    let video = match (&poster, &image.video_url) {
        (Some(_), Some(url)) => upload_video_from_url(url).await,
        _ => None,
    };
    (poster, video)
}

/// Events listed before this run that the agent pointed at one of this source's posters:
/// the source is about them, so they also take its link, caption and post time.
async fn listed_events_given_this_poster(
    pool: &PgPool,
    token: &str,
    started: DateTime<Utc>,
) -> Result<Vec<i64>> {
    let prefix = poster_reference(token, 0).trim_end_matches('0').to_owned();
    Ok(sqlx::query_scalar(
        "SELECT id::bigint FROM public.events WHERE source_image_url LIKE $1 || '%' AND added_at < $2",
    )
    .bind(&prefix)
    .bind(started)
    .fetch_all(pool)
    .await?)
}

/// Store only the images the agent chose as posters and point their rows at them.
async fn store_chosen_posters(pool: &PgPool, token: &str, images: &[Image]) -> Result<()> {
    let prefix = poster_reference(token, 0).trim_end_matches('0').to_owned();
    let mut stored: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    for table in ["events", "positions"] {
        let references: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT DISTINCT source_image_url FROM public.{table} WHERE source_image_url LIKE $1 || '%'"
        ))
        .bind(&prefix)
        .fetch_all(pool)
        .await?;
        for reference in references {
            if !stored.contains_key(&reference) {
                let index = reference
                    .strip_prefix(&prefix)
                    .and_then(|index| index.parse::<usize>().ok());
                stored.insert(
                    reference.clone(),
                    store_poster(index.and_then(|i| images.get(i))).await,
                );
            }
            let (poster, video) = &stored[&reference];
            sqlx::query(&format!(
                "UPDATE public.{table} SET source_image_url = $2, source_video_url = $3 WHERE source_image_url = $1"
            ))
            .bind(&reference)
            .bind(poster)
            .bind(video)
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

/// Store the posters a run cut short left as placeholders on this source's
/// rows: the same images, downloaded again from the source.
async fn store_leftover_posters(pool: &PgPool, post: &Value, source_url: &str) -> Result<()> {
    let tokens = leftover_poster_tokens(pool, source_url).await?;
    if tokens.is_empty() {
        return Ok(());
    }
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    let images = download_images(post, workdir.path(), is_instagram(source_url)).await?;
    for token in &tokens {
        store_chosen_posters(pool, token, &images).await?;
    }
    changes::drain(pool, false).await
}

/// The poster tokens on this source's rows that no run here still owns.
async fn leftover_poster_tokens(pool: &PgPool, source_url: &str) -> Result<Vec<String>> {
    let tokens: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT substring(source_image_url FROM '^pending:([^/]+)/') FROM ( \
             SELECT source_image_url FROM public.events WHERE source_url = $1 \
             UNION ALL SELECT source_image_url FROM public.positions WHERE source_url = $1 \
         ) AS listed WHERE source_image_url ~ '^pending:[^/]+/'",
    )
    .bind(source_url)
    .fetch_all(pool)
    .await?;
    Ok(not_running(tokens))
}

fn not_running(tokens: Vec<String>) -> Vec<String> {
    let running = running();
    tokens
        .into_iter()
        .filter(|token| !running.contains(token))
        .collect()
}

/// Give events the agent created without a poster the source's cover image,
/// so posts with no flyer do not show a placeholder card.
async fn cover_posterless_events(
    pool: &PgPool,
    source_url: &str,
    images: &[Image],
    since: DateTime<Utc>,
) -> Result<()> {
    let Some(cover) = images.first() else {
        return Ok(());
    };
    let ids: Vec<i32> = sqlx::query_scalar(
        "SELECT id FROM public.events WHERE source_url = $1 AND added_at >= $2 AND source_image_url IS NULL",
    )
    .bind(source_url)
    .bind(since)
    .fetch_all(pool)
    .await?;
    if ids.is_empty() {
        return Ok(());
    }
    let (poster, video) = store_poster(Some(cover)).await;
    sqlx::query(
        "UPDATE public.events SET source_image_url = $2, source_video_url = $3 WHERE id = ANY($1)",
    )
    .bind(&ids)
    .bind(poster)
    .bind(video)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::process::{Command, Stdio};

    use super::*;

    #[test]
    fn a_placeholder_is_left_over_only_once_its_run_is_over() {
        let (going, stopped) = ("0f1e2d3c4b5a".to_owned(), "a5b4c3d2e1f0".to_owned());
        let run = Running::start(&going);
        assert_eq!(
            not_running(vec![going.clone(), stopped.clone()]),
            vec![stopped]
        );
        drop(run);
        assert_eq!(not_running(vec![going.clone()]), vec![going]);
    }

    /// What the agent's command hands to a stand-in for psql, which runs nothing.
    fn handed_to_psql(arguments: &[&str], input: &str) -> (bool, String) {
        let workdir = tempfile::tempdir().unwrap();
        let commands = sql_command(workdir.path()).unwrap();
        let psql = commands.join("psql");
        std::fs::write(&psql, "#!/bin/sh\necho \"$@\"\ncat\n").unwrap();
        std::fs::set_permissions(&psql, Permissions::from_mode(0o755)).unwrap();
        let mut command = Command::new(commands.join(SQL_COMMAND))
            .args(arguments)
            .env("PATH", format!("{}:/usr/bin:/bin", commands.display()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        // The command may end without reading its input.
        let _ = command.stdin.take().unwrap().write_all(input.as_bytes());
        let output = command.wait_with_output().unwrap();
        let handed = String::from_utf8(output.stdout).unwrap();
        (output.status.success(), handed)
    }

    #[test]
    fn the_agent_writes_sql_and_none_of_the_commands_of_psql() {
        let mut keys = HashSet::new();
        for (arguments, input) in [
            (&["-c", "SELECT 1;\n\\! id"][..], ""),
            (&[][..], "SELECT 1;\n\\! id\n"),
        ] {
            let (ran, handed) = handed_to_psql(arguments, input);
            assert!(ran);
            let mut lines = handed.lines();
            assert_eq!(lines.next(), Some("-X -v ON_ERROR_STOP=1"));
            let key = lines.next().unwrap().strip_prefix("\\restrict ").unwrap();
            assert!(key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_hexdigit()));
            assert!(keys.insert(key.to_owned()), "a new key every time");
            assert_eq!(lines.collect::<Vec<_>>(), ["SELECT 1;", "\\! id"]);
        }
        for arguments in [
            &["-f", "/etc/hosts"][..],
            &["-c"][..],
            &["-c", "SELECT 1", "-o", "|id"][..],
        ] {
            assert_eq!(handed_to_psql(arguments, ""), (false, String::new()));
        }
    }

    #[test]
    fn handles_and_images_follow_the_python_rules() {
        let post = json!({
            "ownerUsername": "@Club", "coauthors": [{"username": "friend"}, "club", ""],
            "type": "Sidecar",
            "childPosts": [
                {"displayUrl": "https://a/1.jpg"},
                {"displayUrl": "https://a/2.jpg", "videoUrl": "https://a/2.mp4"}
            ],
        });
        assert_eq!(candidate_handles(&post), vec!["club", "friend"]);
        assert_eq!(
            image_urls(&post),
            vec!["https://a/1.jpg", "https://a/2.jpg"]
        );
        assert_eq!(
            video_urls(&post).get("https://a/2.jpg").map(String::as_str),
            Some("https://a/2.mp4")
        );
        let directory = json!({"images": [{"url": "https://d/1.png"}, "https://d/2.png"]});
        assert_eq!(
            image_urls(&directory),
            vec!["https://d/1.png", "https://d/2.png"]
        );
    }

    #[test]
    fn a_directory_page_lists_its_own_description_never_its_listing_block() {
        // ExploreTMU's page as the directory run queued it on 2026-12-09, whose
        // whole listing block became the event's description.
        let description = "TMU Bold women's hockey faces the Brock Badgers at the Mattamy Athletic Centre at 6:15pm. Admission is free. More information is on the TMU Bold website and Instagram, @TMUBold.";
        let post = json!({
            "url": "https://torontomu.campuslabs.ca/engage/event/332365",
            "text": format!(
                "Kind: event\nTitle: Women's Hockey vs. Brock Badgers\n\
                 When: 2027-01-08T18:15 to 2027-01-08T20:15\nWhere: Mattamy Athletic Centre\n\
                 Host: TMU Bold\nDescription: {description}"
            ),
            "details": {
                "ends": ["2027-01-08T20:15"],
                "host": "TMU Bold",
                "title": "Women's Hockey vs. Brock Badgers",
                "starts": ["2027-01-08T18:15"],
                "location": "Mattamy Athletic Centre",
                "description": description,
            },
        });
        let caption = post["text"].as_str().unwrap();
        assert_eq!(own_description(&post, "directory", caption), description);
        // A page with no description of its own gives none, so the agent's summary stays.
        let bare = json!({"text": "Kind: event\nTitle: MOMA Visit!\nWhen: 2026-11-20T15:00\nWhere: \nHost: \nDescription: ", "details": {"title": "MOMA Visit!"}});
        assert_eq!(
            own_description(&bare, "directory", bare["text"].as_str().unwrap()),
            ""
        );
        // An announcement's rows show the message, without what its links lead to.
        let message =
            json!({"text": "Weekly!\n\nTitle: Weekly #2", "details": {"description": "Weekly!"}});
        assert_eq!(
            own_description(&message, "discord", message["text"].as_str().unwrap()),
            "Weekly!"
        );
        // An Instagram post's rows show its caption.
        assert_eq!(
            own_description(&json!({"caption": "Jam night"}), "instagram", "Jam night"),
            "Jam night"
        );
    }

    #[test]
    fn nothing_after_a_refused_command_is_read_again_and_not_filed() {
        let answered = |outcome: &str, denied: &[&str]| Answered {
            answer: json!({"outcome": outcome, "summary": "Why"})
                .as_object()
                .unwrap()
                .clone(),
            denied: denied.iter().map(|&shape| shape.to_owned()).collect(),
        };
        let refused = ["Bash wat2do-sql"];
        assert!(reading(&answered("nothing", &refused)).is_err());
        let nothing = reading(&answered("nothing", &[])).unwrap();
        assert!(!nothing.changed);
        assert_eq!(nothing.note, "Why");
        // It found its way around the refusal.
        assert!(reading(&answered("added", &refused)).unwrap().changed);
    }

    #[test]
    fn post_time_is_read_only_from_posts_and_announcements() {
        let post = json!({"timestamp": "2026-10-25T14:00:00+00:00"});
        assert!(posted_at(&post, "instagram").is_some());
        assert!(posted_at(&post, "discord").is_some());
        assert!(posted_at(&post, "directory").is_none());
    }
}
