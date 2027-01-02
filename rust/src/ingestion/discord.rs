//! Clubs' Discord announcements: channels of our own server follow the announcement
//! channels of clubs' servers, so Discord itself puts each message they publish into ours.
//!
//! Every `read_interval_seconds` the processor reads those channels with our bot, newest
//! message first, and queues each announcement in `public.ingestion_items` for the school of
//! the club whose server it came from (`public.discord_servers`); its agent, the labels and
//! the duplicate check then treat it like any post. A server nobody has given a club yet is
//! listed there without one, and its messages wait in our channel until it has: then
//! everything it published is queued.
//!
//! Each read goes back `reread_days`, so an announcement its club edited is read again. When
//! the details are behind a start.gg link, the tournament's page is read along with it
//! (`start_gg`); no other link is followed.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use chrono::{DateTime, TimeDelta, Utc};
use regex::{Captures, Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;

use super::items;
use super::robots::Robots;
use super::start_gg::{self, Link, Page};
use super::stop::Stop;
use crate::controlbox::{DISCORD_ANNOUNCEMENTS, EVENT_DISCOVERY};
use crate::schools;
use crate::settings::settings;
use crate::time_zones::Tz;

const API: &str = "https://discord.com/api/v10";
/// The name Discord asks of a bot's own client.
const USER_AGENT: &str = "DiscordBot (https://wat2do.ca, 1.0)";
/// The most messages one request gives.
const PAGE: usize = 100;
/// How often a request is sent again when Discord says to wait, and the longest such wait.
const ATTEMPTS: usize = 4;
const LONGEST_WAIT: Duration = Duration::from_secs(60);
/// Message flags: it came from a channel ours follows, and the original is gone.
const IS_CROSSPOST: u64 = 1 << 1;
const SOURCE_MESSAGE_DELETED: u64 = 1 << 3;

#[derive(Debug, Clone, Deserialize)]
struct Message {
    id: String,
    #[serde(default)]
    content: String,
    timestamp: DateTime<Utc>,
    edited_timestamp: Option<DateTime<Utc>>,
    #[serde(default)]
    flags: u64,
    author: Author,
    message_reference: Option<Reference>,
    #[serde(default)]
    mention_channels: Vec<Channel>,
    #[serde(default)]
    embeds: Vec<Embed>,
    #[serde(default)]
    attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, Deserialize)]
struct Author {
    username: String,
}

/// Where the original of a followed message is.
#[derive(Debug, Clone, Deserialize)]
struct Reference {
    guild_id: Option<String>,
    channel_id: Option<String>,
    message_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct Channel {
    id: String,
    name: String,
}

/// A link's preview, or a card a bot wrote.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct Embed {
    #[serde(rename = "type")]
    kind: String,
    url: Option<String>,
    title: Option<String>,
    description: Option<String>,
    fields: Vec<Field>,
    image: Option<Picture>,
    thumbnail: Option<Picture>,
}

#[derive(Debug, Clone, Deserialize)]
struct Field {
    name: String,
    value: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Picture {
    url: String,
    /// Discord's own copy, which spares the site it came from.
    proxy_url: Option<String>,
}

impl Embed {
    fn picture(&self) -> Option<&Picture> {
        self.image.as_ref().or(self.thumbnail.as_ref())
    }
}

#[derive(Debug, Clone, Deserialize)]
struct Attachment {
    url: String,
    content_type: Option<String>,
}

/// One message a club published to the channels that follow its own.
#[derive(Debug, Clone)]
struct Announcement {
    server: i64,
    /// Its server's name, as our channel shows it.
    server_name: String,
    /// The original message, which its members can open.
    url: String,
    message: Message,
}

impl Announcement {
    /// `None` for anything else in the channel: what our own members or bots write, and the
    /// notice that a channel was followed.
    fn of(message: Message) -> Option<Self> {
        if message.flags & IS_CROSSPOST == 0 {
            return None;
        }
        let original = message.message_reference.as_ref()?;
        let (server, channel, id) = (
            original.guild_id.as_deref()?,
            original.channel_id.as_deref()?,
            original.message_id.as_deref()?,
        );
        // "UW Smash Club #announcements"
        let author = message.author.username.as_str();
        let name = author.rsplit_once(" #").map_or(author, |(name, _)| name);
        Some(Self {
            server: server.parse().ok()?,
            server_name: name.trim().to_owned(),
            url: format!("https://discord.com/channels/{server}/{channel}/{id}"),
            message,
        })
    }

    fn deleted(&self) -> bool {
        self.message.flags & SOURCE_MESSAGE_DELETED != 0
    }

    fn edited(&self) -> Option<String> {
        self.message.edited_timestamp.map(|time| time.to_rfc3339())
    }

    /// The pictures it shows: its own, those it links directly, and a tournament's. Any
    /// other link's picture is often its site's logo.
    fn pictures(&self) -> Vec<&str> {
        let own = self
            .message
            .attachments
            .iter()
            .filter(|file| {
                file.content_type
                    .as_deref()
                    .is_some_and(|kind| kind.starts_with("image/"))
            })
            .map(|file| file.url.as_str());
        let linked = self
            .message
            .embeds
            .iter()
            .filter(|embed| {
                embed.kind == "image"
                    || embed
                        .url
                        .as_deref()
                        .is_some_and(|url| Link::parse(url).is_some())
            })
            .filter_map(Embed::picture)
            .map(|picture| picture.proxy_url.as_ref().unwrap_or(&picture.url).as_str());
        own.chain(linked).collect()
    }

    /// The tournaments it links, each once, with the preview Discord showed for it.
    fn tournaments(&self) -> Vec<(Link, Option<&Embed>)> {
        let mut links: Vec<(Link, Option<&Embed>)> = Vec::new();
        let previews = self
            .message
            .embeds
            .iter()
            .filter_map(|embed| Some((Link::parse(embed.url.as_deref()?)?, Some(embed))));
        let written = ADDRESS
            .find_iter(&self.message.content)
            .filter_map(|address| Some((Link::parse(address.as_str())?, None)));
        for (link, preview) in previews.chain(written) {
            if !links.iter().any(|(known, _)| *known == link) {
                links.push((link, preview));
            }
        }
        links
    }

    /// What its links' previews and its cards say, beside the message itself.
    fn cards(&self, zone: &Tz) -> Vec<String> {
        self.message
            .embeds
            .iter()
            .map(|embed| {
                let heading = match (embed.title.as_deref(), embed.url.as_deref()) {
                    (Some(title), Some(url)) => format!("Preview of {url}: {title}"),
                    (Some(title), None) => title.to_owned(),
                    _ => String::new(),
                };
                let fields = embed
                    .fields
                    .iter()
                    .map(|field| format!("{}: {}", field.name, field.value));
                let parts: Vec<String> = [heading]
                    .into_iter()
                    .chain(embed.description.clone())
                    .chain(fields)
                    .filter(|part| !part.trim().is_empty())
                    .collect();
                plain(&parts.join("\n"), &self.message.mention_channels, zone)
            })
            .filter(|card| !card.is_empty())
            .collect()
    }

    /// The queue's post: the message's own words as its description, and for the agent
    /// those with its previews and `pages`, what the tournaments it links say.
    fn post(&self, pages: &[String], zone: &Tz) -> Value {
        let words = plain(&self.message.content, &self.message.mention_channels, zone);
        let text = [words.clone()]
            .into_iter()
            .chain(self.cards(zone))
            .chain(pages.iter().cloned())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        json!({
            "url": self.url,
            "text": text,
            "details": {"description": words},
            "images": self.pictures(),
            "timestamp": self.message.timestamp.to_rfc3339(),
            "edited": self.edited(),
        })
    }
}

static ADDRESS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"https?://[^\s<>()\[\]"]+"#).expect("valid regex"));
/// What Discord writes in angle brackets: emoji, times, mentions and links it does not preview.
static BRACKETED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"<(?:a?:\w+:\d+|t:(?P<time>-?\d+)(?::\w)?|#(?P<channel>\d+)|(?:@[!&]?|/[^:>]+:|id:)\w+|(?P<link>https?://[^\s>]+))>",
    )
    .expect("valid regex")
});
static NAMED_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\]\n]+)\]\(\s*(https?://[^\s)]+)\s*\)").expect("valid regex")
});
static LINE_MARK: LazyLock<Regex> = LazyLock::new(|| {
    RegexBuilder::new(r"^[ \t]*(?:#{1,3}|-#|>{1,3})[ \t]+")
        .multi_line(true)
        .build()
        .expect("valid regex")
});
static EMPHASIS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\*{2,3}|~~|\|\||`+").expect("valid regex"));
static UNDERLINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(^|[\s(])(?:__|\*)([^\s_*][^_*\n]*)(?:__|\*)").expect("valid regex")
});
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t]{2,}").expect("valid regex"));
static BLANK_LINES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]*\n(?:[ \t]*\n){2,}").expect("valid regex"));

/// A message as it reads, without Discord's markup: its times in the school's, its links in
/// full, and no custom emoji, which only its own server can show.
fn plain(text: &str, channels: &[Channel], zone: &Tz) -> String {
    let text = BRACKETED.replace_all(text, |found: &Captures| {
        if let Some(link) = found.name("link") {
            return link.as_str().to_owned();
        }
        if let Some(channel) = found.name("channel") {
            return channels
                .iter()
                .find(|known| known.id == channel.as_str())
                .map_or_else(String::new, |known| format!("#{}", known.name));
        }
        found
            .name("time")
            .and_then(|time| DateTime::from_timestamp(time.as_str().parse().ok()?, 0))
            .map(|time| {
                time.with_timezone(zone)
                    .format("%A, %B %-d, %Y %-I:%M %p")
                    .to_string()
            })
            .unwrap_or_default()
    });
    let text = NAMED_LINK.replace_all(&text, "$1 ($2)");
    let text = LINE_MARK.replace_all(&text, "");
    let text = EMPHASIS.replace_all(&text, "");
    let text = UNDERLINE.replace_all(&text, "$1$2");
    let text = SPACES.replace_all(&text, " ");
    BLANK_LINES.replace_all(&text, "\n\n").trim().to_owned()
}

/// Our bot's view of Discord.
struct Discord {
    client: wreq::Client,
    api: String,
    token: String,
}

impl Discord {
    fn new(api: &str, token: &str) -> Result<Self> {
        if token.is_empty() {
            bail!("DISCORD_BOT_TOKEN is not set, so no announcement can be read");
        }
        let client = wreq::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs_f64(
                DISCORD_ANNOUNCEMENTS.request_timeout_seconds,
            ))
            .build()?;
        Ok(Self {
            client,
            api: api.to_owned(),
            token: token.to_owned(),
        })
    }

    /// The messages of our channel since `since`, or all of them, newest first.
    async fn messages(&self, channel: &str, since: Option<DateTime<Utc>>) -> Result<Vec<Message>> {
        let mut messages: Vec<Message> = Vec::new();
        loop {
            let before = messages
                .last()
                .map(|oldest| format!("&before={}", oldest.id))
                .unwrap_or_default();
            let address = format!(
                "{}/channels/{channel}/messages?limit={PAGE}{before}",
                self.api
            );
            let page: Vec<Message> = self.get(&address).await?;
            let last = page.len() < PAGE;
            messages.extend(page);
            let reached = messages
                .last()
                .is_none_or(|oldest| since.is_some_and(|since| oldest.timestamp < since));
            if last || reached {
                break;
            }
        }
        messages.retain(|message| since.is_none_or(|since| message.timestamp >= since));
        Ok(messages)
    }

    /// One request's answer, sent again when Discord asks for a pause.
    async fn get<T: serde::de::DeserializeOwned>(&self, address: &str) -> Result<T> {
        for _ in 0..ATTEMPTS {
            let response = self
                .client
                .get(address)
                .header("Authorization", format!("Bot {}", self.token))
                .send()
                .await?;
            let status = response.status().as_u16();
            if status == 429 {
                let wait = response
                    .headers()
                    .get("retry-after")
                    .and_then(|seconds| seconds.to_str().ok()?.parse::<f64>().ok())
                    .and_then(|seconds| Duration::try_from_secs_f64(seconds).ok())
                    .unwrap_or(LONGEST_WAIT);
                if wait > LONGEST_WAIT {
                    bail!("Discord asked to wait {} s", wait.as_secs());
                }
                tokio::time::sleep(wait).await;
                continue;
            }
            if !response.status().is_success() {
                bail!("Discord answered HTTP {status}");
            }
            return Ok(serde_json::from_slice(&response.bytes().await?)?);
        }
        bail!("Discord kept asking to wait")
    }
}

/// The tournament pages one run reads, each once.
struct Pages {
    robots: Robots,
    read: HashMap<Link, Page>,
    last: Option<Instant>,
}

/// What a tournament link gives an announcement.
enum Details {
    Found(Vec<String>),
    /// A page did not answer, and the message is new enough to wait for it.
    Waiting,
}

impl Pages {
    fn new() -> Self {
        Self {
            robots: Robots::new(&EVENT_DISCOVERY.map_geocoding.user_agent),
            read: HashMap::new(),
            last: None,
        }
    }

    async fn page(&mut self, link: &Link) -> Page {
        if let Some(page) = self.read.get(link) {
            return page.clone();
        }
        // Once the site turns us away, nothing more is asked of it.
        if self.read.values().any(|page| matches!(page, Page::Refused)) {
            return Page::Refused;
        }
        if let Some(last) = self.last {
            let gap = Duration::from_secs_f64(DISCORD_ANNOUNCEMENTS.link_delay_seconds);
            tokio::time::sleep(gap.saturating_sub(last.elapsed())).await;
        }
        let page = start_gg::read(
            link,
            &EVENT_DISCOVERY.map_geocoding.user_agent,
            &mut self.robots,
            Duration::from_secs_f64(DISCORD_ANNOUNCEMENTS.request_timeout_seconds),
            DISCORD_ANNOUNCEMENTS.link_max_bytes,
        )
        .await;
        self.last = Some(Instant::now());
        self.read.insert(link.clone(), page.clone());
        page
    }

    async fn details(
        &mut self,
        announcement: &Announcement,
        zone: &Tz,
        now: DateTime<Utc>,
    ) -> Details {
        let hours = (now - announcement.message.timestamp).as_seconds_f64() / 3600.0;
        let mut found = Vec::new();
        for (link, preview) in announcement.tournaments() {
            match self.page(&link).await {
                Page::Of(tournament) => {
                    let announced = match (&link, preview.map(|p| (p, p.title.as_deref()))) {
                        (Link::Tournament(_), _) => true,
                        // The short name may have gone on to a later tournament since.
                        (Link::Short(_), Some((preview, Some(title)))) => tournament.is_shown_by(
                            title,
                            preview.picture().map(|picture| picture.url.as_str()),
                        ),
                        _ => hours <= DISCORD_ANNOUNCEMENTS.short_link_hours,
                    };
                    if announced {
                        found.push(tournament.details(zone));
                    }
                }
                Page::Unreachable if hours <= DISCORD_ANNOUNCEMENTS.link_retry_hours => {
                    return Details::Waiting;
                }
                Page::Nothing | Page::Refused | Page::Unreachable => {}
            }
        }
        Details::Found(found)
    }
}

/// A server with a club, and what its messages are read with.
#[derive(Debug, Clone)]
struct Server {
    school_id: i32,
    zone: Tz,
}

/// What a message's queue row says of it.
#[derive(Debug, Clone, sqlx::FromRow)]
struct Row {
    source_url: String,
    status: String,
    edited: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    /// It is new.
    Queue,
    /// Its club changed it since it was queued.
    ReadAgain,
    /// Its club deleted it before it was read.
    Drop,
    /// Nothing about it is new, or its agent is reading it now: a change waits for the next read.
    Leave,
}

fn step(row: Option<&Row>, announcement: &Announcement) -> Step {
    match row {
        None if announcement.deleted() => Step::Leave,
        None => Step::Queue,
        Some(row) if announcement.deleted() && row.status == "ready" => Step::Drop,
        // What a deleted message listed stays: its text is gone, which says nothing of the event.
        Some(_) if announcement.deleted() => Step::Leave,
        Some(row) if row.edited != announcement.edited() && row.status != "working" => {
            Step::ReadAgain
        }
        Some(_) => Step::Leave,
    }
}

/// What one run found to do.
struct Plan {
    /// Every server that published something, by the name our channel shows.
    servers: BTreeMap<i64, String>,
    /// The servers that had a club when the run started.
    with_club: Vec<i64>,
    /// The names of those without one.
    without_club: BTreeSet<String>,
    steps: Vec<(Step, i32, i64, Value)>,
    counts: BTreeMap<&'static str, u64>,
    /// Channels that could not be read, and why.
    unread: Vec<String>,
}

async fn plan(pool: &PgPool, discord: &Discord, now: DateTime<Utc>) -> Result<Plan> {
    let listed: Vec<(i64, i32, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT server.id, club.school_id, server.read_at FROM public.discord_servers AS server \
         JOIN public.clubs AS club ON club.id = server.club_id WHERE club.school_id IS NOT NULL",
    )
    .fetch_all(pool)
    .await?;
    let by_school = schools::by_id(pool).await?;
    let mut servers: HashMap<i64, Server> = HashMap::new();
    for (id, school_id, _) in &listed {
        let school = by_school.get(school_id).context("a club's school")?;
        let zone = school.tz();
        servers.insert(
            *id,
            Server {
                school_id: *school_id,
                zone,
            },
        );
    }
    // A server just given its club has messages that waited for it, however old.
    let since = listed
        .iter()
        .map(|(_, _, read_at)| *read_at)
        .min()
        .flatten()
        .map(|read_at| read_at - TimeDelta::days(DISCORD_ANNOUNCEMENTS.reread_days));

    let mut plan = Plan {
        servers: BTreeMap::new(),
        with_club: servers.keys().copied().collect(),
        without_club: BTreeSet::new(),
        steps: Vec::new(),
        counts: BTreeMap::new(),
        unread: Vec::new(),
    };
    let mut announcements: Vec<Announcement> = Vec::new();
    for channel in &DISCORD_ANNOUNCEMENTS.channel_ids {
        match discord.messages(channel, since).await {
            Ok(messages) => {
                announcements.extend(messages.into_iter().filter_map(Announcement::of));
            }
            Err(error) => plan.unread.push(format!("channel {channel}: {error:#}")),
        }
    }
    // The queue is read oldest first.
    announcements.sort_by_key(|announcement| announcement.message.timestamp);
    let urls: Vec<&str> = announcements.iter().map(|a| a.url.as_str()).collect();
    let rows: HashMap<String, Row> = sqlx::query_as(
        "SELECT source_url::text, status, post ->> 'edited' AS edited \
         FROM public.ingestion_items WHERE source_url = ANY($1)",
    )
    .bind(&urls)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|row: Row| (row.source_url.clone(), row))
    .collect();

    let mut pages = Pages::new();
    for announcement in &announcements {
        let name = &announcement.server_name;
        plan.servers.insert(announcement.server, name.clone());
        *plan.counts.entry("announcements").or_default() += 1;
        let Some(server) = servers.get(&announcement.server) else {
            plan.without_club.insert(name.clone());
            *plan.counts.entry("waiting_for_club").or_default() += 1;
            continue;
        };
        let step = step(rows.get(&announcement.url), announcement);
        let (counted, post) = match step {
            Step::Leave => continue,
            Step::Drop => ("deleted", announcement.post(&[], &server.zone)),
            Step::Queue | Step::ReadAgain => {
                match pages.details(announcement, &server.zone, now).await {
                    Details::Waiting => {
                        *plan.counts.entry("waiting_for_page").or_default() += 1;
                        continue;
                    }
                    Details::Found(details) => (
                        if step == Step::Queue {
                            "queued"
                        } else {
                            "changed"
                        },
                        announcement.post(&details, &server.zone),
                    ),
                }
            }
        };
        *plan.counts.entry(counted).or_default() += 1;
        plan.steps
            .push((step, server.school_id, announcement.server, post));
    }
    Ok(plan)
}

/// Read our channels once and queue what is new or changed.
pub async fn read_announcements(pool: &PgPool) -> Result<BTreeMap<&'static str, u64>> {
    let discord = Discord::new(API, &settings()?.discord_bot_token)?;
    read_from(pool, &discord, Utc::now()).await
}

async fn read_from(
    pool: &PgPool,
    discord: &Discord,
    now: DateTime<Utc>,
) -> Result<BTreeMap<&'static str, u64>> {
    let plan = plan(pool, discord, now).await?;
    for (step, school_id, server, post) in &plan.steps {
        let url = post["url"].as_str().unwrap_or_default();
        match step {
            Step::Queue => {
                sqlx::query(
                    "INSERT INTO public.ingestion_items \
                         (source_url, school_id, source, discord_server_id, status, post) \
                     VALUES ($1, $2, 'discord', $3, 'ready', $4) \
                     ON CONFLICT (source_url) DO NOTHING",
                )
                .bind(url)
                .bind(school_id)
                .bind(server)
                .bind(post)
                .execute(pool)
                .await?;
            }
            Step::ReadAgain => items::read_again(pool, url, post).await?,
            Step::Drop => {
                sqlx::query(
                    "UPDATE public.ingestion_items SET status = 'gone', claimed_until = NULL, \
                     result_note = 'Its club deleted the message', updated_at = now() \
                     WHERE source_url = $1 AND status = 'ready'",
                )
                .bind(url)
                .execute(pool)
                .await?;
            }
            Step::Leave => {}
        }
    }
    let (ids, names): (Vec<i64>, Vec<&str>) = plan
        .servers
        .iter()
        .map(|(id, name)| (*id, name.as_str()))
        .unzip();
    sqlx::query(
        "INSERT INTO public.discord_servers AS known (id, name) \
         SELECT * FROM unnest($1::bigint[], $2::text[]) \
         ON CONFLICT (id) DO UPDATE SET name = excluded.name WHERE known.name <> excluded.name",
    )
    .bind(&ids)
    .bind(&names)
    .execute(pool)
    .await?;
    if !plan.without_club.is_empty() {
        tracing::warn!(
            "Discord servers with no club in public.discord_servers, so their messages wait: {}",
            Vec::from_iter(plan.without_club).join(", ")
        );
    }
    if !plan.unread.is_empty() {
        bail!("{}", plan.unread.join("; "));
    }
    sqlx::query("UPDATE public.discord_servers SET read_at = $2 WHERE id = ANY($1)")
        .bind(&plan.with_club)
        .bind(now)
        .execute(pool)
        .await?;
    Ok(plan.counts)
}

/// What the next read would do, writing nothing.
pub async fn dry_run(pool: &PgPool) -> Result<Value> {
    let discord = Discord::new(API, &settings()?.discord_bot_token)?;
    let plan = plan(pool, &discord, Utc::now()).await?;
    let steps: Vec<Value> = plan
        .steps
        .iter()
        .map(|(step, school_id, _, post)| {
            json!({"step": format!("{step:?}"), "school_id": school_id, "post": post})
        })
        .collect();
    Ok(json!({
        "counts": plan.counts,
        "servers_without_club": plan.without_club,
        "unread": plan.unread,
        "steps": steps,
    }))
}

/// Read the channels every `read_interval_seconds` until `stopping`.
pub async fn run(pool: PgPool, stopping: Stop) {
    while !stopping.is_set() {
        match read_announcements(&pool).await {
            Ok(counts) => tracing::info!("Discord announcements read: {counts:?}"),
            Err(error) => tracing::warn!("Discord announcements not read: {error:#}"),
        }
        let pause = Duration::from_secs(DISCORD_ANNOUNCEMENTS.read_interval_seconds);
        stopping.sleep(pause).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex, OnceLock};

    use super::super::page_image::download_tests::{Reply, serve};
    use super::super::start_gg::tests::tournament;
    use super::*;

    fn toronto() -> Tz {
        "America/Toronto".parse().unwrap()
    }

    fn time(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    /// A message as Discord gives one that came from a followed channel.
    pub fn published(server: i64, id: u64, at: &str, content: &str) -> Value {
        json!({
            "id": id.to_string(), "type": 0, "flags": 2, "content": content,
            "timestamp": at, "edited_timestamp": null, "webhook_id": "15",
            "author": {"id": "15", "username": "Chess Club #announcements", "bot": true},
            "message_reference": {"type": 0, "guild_id": server.to_string(), "channel_id": "44",
                                  "message_id": (id + 1).to_string()},
            "embeds": [], "attachments": [], "mention_channels": [],
        })
    }

    fn announcement(message: Value) -> Announcement {
        Announcement::of(serde_json::from_value(message).unwrap()).unwrap()
    }

    #[test]
    fn a_message_reads_without_discords_markup() {
        let channels = [Channel {
            id: "772966342088327178".into(),
            name: "rides".into(),
        }];
        for (written, read) in [
            (
                "@Melee CREWS WEEK <:hype:1205036701190328340> <a:wave:12> REG NOW",
                "@Melee CREWS WEEK REG NOW",
            ),
            (
                "# The **return**\n\n\n\n## of ~~fall~~ `weeklies`\n> Fee: ||$5||\n-# small",
                "The return\n\nof fall weeklies\nFee: $5\nsmall",
            ),
            (
                "Rides are in <#772966342088327178>, not <#1>",
                "Rides are in #rides, not",
            ),
            (
                "Due <t:1793073540:F>, <t:1793073540>",
                "Due Monday, October 26, 2026 11:59 PM, Monday, October 26, 2026 11:59 PM",
            ),
            (
                "**[Apply](<https://forms.example.com/r/a_b_c>)** or <https://example.com/x__y__z>",
                "Apply (https://forms.example.com/r/a_b_c) or https://example.com/x__y__z",
            ),
            (
                "*Free* food, __really__ 2 * 3 * 4",
                "Free food, really 2 * 3 * 4",
            ),
            ("<@&12> <@34> hi", "hi"),
        ] {
            assert_eq!(plain(written, &channels, &toronto()), read, "{written}");
        }
    }

    #[test]
    fn only_what_a_followed_channel_published_is_an_announcement() {
        let of = |message: Value| Announcement::of(serde_json::from_value(message).unwrap());
        let message = published(9, 100, "2026-12-11T20:41:00+00:00", "Jam tonight");
        let found = of(message.clone()).unwrap();
        assert_eq!(found.server, 9);
        assert_eq!(found.server_name, "Chess Club");
        assert_eq!(found.url, "https://discord.com/channels/9/44/101");
        // A member's own message, and the notice that our channel follows another.
        let mut member = message.clone();
        member["flags"] = json!(0);
        assert!(of(member).is_none());
        let mut notice = message;
        notice["type"] = json!(12);
        notice["flags"] = json!(0);
        notice["message_reference"] = json!({"guild_id": "9", "channel_id": "44"});
        assert!(of(notice).is_none());
    }

    #[test]
    fn a_post_keeps_the_clubs_words_apart_from_what_its_links_say() {
        let mut message = published(9, 100, "2026-12-11T20:41:00+00:00", "**Weekly** in MC 1056");
        message["attachments"] = json!([
            {"url": "https://cdn.discordapp.com/a.png?ex=1", "content_type": "image/png"},
            {"url": "https://cdn.discordapp.com/rules.pdf", "content_type": "application/pdf"},
        ]);
        message["embeds"] = json!([
            {"type": "article", "url": "https://start.gg/chess", "title": "Weekly #2",
             "thumbnail": {"url": "https://images.start.gg/2.png", "proxy_url": "https://proxy/2.png"}},
            {"type": "link", "url": "https://forms.example.com", "title": "Form", "description": "Sign up",
             "thumbnail": {"url": "https://forms.example.com/logo.png"}},
        ]);
        let post = announcement(message).post(&["Starts: Tuesday".into()], &toronto());
        assert_eq!(post["details"]["description"], "Weekly in MC 1056");
        assert_eq!(
            post["text"],
            "Weekly in MC 1056\n\nPreview of https://start.gg/chess: Weekly #2\n\n\
             Preview of https://forms.example.com: Form\nSign up\n\nStarts: Tuesday"
        );
        assert_eq!(
            post["images"],
            json!([
                "https://cdn.discordapp.com/a.png?ex=1",
                "https://proxy/2.png"
            ])
        );
        assert_eq!(post["timestamp"], "2026-12-11T20:41:00+00:00");
    }

    #[test]
    fn a_message_is_queued_once_and_again_only_when_its_club_changes_it() {
        let message = published(9, 100, "2026-12-11T20:41:00+00:00", "Jam");
        let mut edited = message.clone();
        edited["edited_timestamp"] = json!("2026-12-11T21:00:00+00:00");
        let mut deleted = message.clone();
        deleted["flags"] = json!(2 | 8);
        let row = |status: &str, edited: Option<&str>| {
            Some(Row {
                source_url: String::new(),
                status: status.into(),
                edited: edited.map(str::to_owned),
            })
        };
        let same = Some("2026-12-11T21:00:00+00:00");
        for (row, message, expected) in [
            (None, &message, Step::Queue),
            (None, &edited, Step::Queue),
            (None, &deleted, Step::Leave),
            (row("done", None), &message, Step::Leave),
            (row("done", None), &edited, Step::ReadAgain),
            (row("not_event", None), &edited, Step::ReadAgain),
            (row("ready", None), &edited, Step::ReadAgain),
            (row("working", None), &edited, Step::Leave),
            (row("done", same), &edited, Step::Leave),
            (row("ready", None), &deleted, Step::Drop),
            (row("done", None), &deleted, Step::Leave),
        ] {
            let found = step(row.as_ref(), &announcement(message.clone()));
            assert_eq!(found, expected, "{row:?}");
        }
    }

    #[tokio::test]
    async fn a_short_links_tournament_counts_only_while_it_is_the_one_announced() {
        let posted = "2026-12-11T20:41:00+00:00";
        let linking = |preview: Option<i64>, content: &str| {
            let mut message = published(9, 100, posted, content);
            if let Some(id) = preview {
                let picture = format!("https://images.start.gg/images/tournament/{id}/image.png");
                message["embeds"] = json!([{"type": "article", "url": "https://start.gg/chess",
                    "title": "Weekly", "thumbnail": {"url": picture}}]);
            }
            announcement(message)
        };
        let short = "Weekly! https://start.gg/chess";
        let soon = time(posted) + TimeDelta::minutes(10);
        let later = time(posted) + TimeDelta::days(30);
        let found = async |announcement: Announcement, now, page: Page| {
            let mut pages = Pages::new();
            for link in [
                Link::Short("chess".into()),
                Link::Tournament("weekly-2".into()),
            ] {
                pages.read.insert(link, page.clone());
            }
            match pages.details(&announcement, &toronto(), now).await {
                Details::Found(details) => Some(details.len()),
                Details::Waiting => None,
            }
        };
        let page = || Page::Of(Box::new(tournament(2)));
        assert_eq!(found(linking(Some(2), short), later, page()).await, Some(1));
        // The short name went on to another tournament since.
        assert_eq!(found(linking(Some(1), short), soon, page()).await, Some(0));
        assert_eq!(found(linking(None, short), soon, page()).await, Some(1));
        assert_eq!(found(linking(None, short), later, page()).await, Some(0));
        let own = "https://www.start.gg/tournament/weekly-2/details";
        assert_eq!(found(linking(None, own), later, page()).await, Some(1));
        // A site that does not answer is waited for, one that refuses is not.
        assert_eq!(
            found(linking(None, own), soon, Page::Unreachable).await,
            None
        );
        assert_eq!(
            found(linking(None, own), later, Page::Unreachable).await,
            Some(0)
        );
        assert_eq!(
            found(linking(None, own), soon, Page::Refused).await,
            Some(0)
        );
    }

    /// Discord, as far as the messages of the first channel asked for go: newest first,
    /// `before` a message. Every other channel is empty.
    pub async fn discord(messages: Arc<Mutex<Vec<Value>>>) -> Discord {
        let filled = OnceLock::new();
        let answer = move |request: &str| -> Reply {
            let channel = request.split("/messages").next().unwrap().to_owned();
            if *filled.get_or_init(|| channel.clone()) != channel {
                return ("200 OK", vec![], b"[]".to_vec());
            }
            let number = |name: &str| {
                let (_, value) = request.split_once(&format!("{name}="))?;
                value.split('&').next()?.parse::<u64>().ok()
            };
            let id = |message: &Value| message["id"].as_str().unwrap().parse::<u64>().unwrap();
            let before = number("before").unwrap_or(u64::MAX);
            let mut page = messages.lock().unwrap().clone();
            page.retain(|message| id(message) < before);
            page.sort_by_key(|message| std::cmp::Reverse(id(message)));
            page.truncate(number("limit").unwrap() as usize);
            ("200 OK", vec![], serde_json::to_vec(&page).unwrap())
        };
        let (api, _) = serve(answer).await;
        Discord::new(&api, "secret").unwrap()
    }

    #[tokio::test]
    async fn a_channel_is_read_back_to_the_last_read_or_to_its_start() {
        let start = time("2026-12-01T00:00:00Z");
        let messages = (0..250).map(|hour| {
            let at = (start + TimeDelta::hours(hour)).to_rfc3339();
            published(9, 1000 + hour as u64, &at, "Jam")
        });
        let discord = discord(Arc::new(Mutex::new(messages.collect()))).await;
        assert_eq!(discord.messages("1", None).await.unwrap().len(), 250);
        let since = start + TimeDelta::hours(130);
        let read = discord.messages("1", Some(since)).await.unwrap();
        assert_eq!(read.len(), 120);
        assert_eq!(read[0].id, "1249");
    }

    #[tokio::test]
    async fn a_refusal_is_said_without_the_token_and_a_wait_is_kept() {
        let asked = Arc::new(Mutex::new(0));
        let count = Arc::clone(&asked);
        let (api, _) = serve(move |_| {
            let mut asked = count.lock().unwrap();
            *asked += 1;
            match *asked {
                1 => (
                    "429 Too Many Requests",
                    vec![("Retry-After", "0.01".into())],
                    vec![],
                ),
                2 => ("200 OK", vec![], b"[]".to_vec()),
                _ => ("403 Forbidden", vec![], vec![]),
            }
        })
        .await;
        let discord = Discord::new(&api, "secret").unwrap();
        assert!(discord.messages("1", None).await.unwrap().is_empty());
        assert_eq!(*asked.lock().unwrap(), 2);
        let refused = format!("{:#}", discord.messages("1", None).await.unwrap_err());
        assert_eq!(refused, "Discord answered HTTP 403");
        assert!(Discord::new(&api, "").is_err());
    }
}

#[cfg(test)]
mod database_tests {
    use std::sync::{Arc, Mutex};

    use uuid::Uuid;

    use super::super::database_tests::school;
    use super::super::items::{Stage, claim, mark};
    use super::tests::{discord, published};
    use super::*;
    use crate::api::test_database::database;

    #[tokio::test]
    async fn announcements_wait_for_their_servers_club_and_are_read_again_once_edited() {
        let Some(db) = database() else { return };
        let (school, slug) = school(&db).await;
        let club: i32 = sqlx::query_scalar(
            "INSERT INTO public.clubs (club_name, categories, school_id, status) \
             VALUES ('Chess', '[]', $1, 'approved') RETURNING id",
        )
        .bind(school)
        .fetch_one(&db)
        .await
        .unwrap();
        let server = (Uuid::new_v4().as_u128() >> 66) as i64;
        let now = Utc::now();
        let at = |days: i64| (now - TimeDelta::days(days)).to_rfc3339();
        let messages = Arc::new(Mutex::new(vec![
            published(server, 100, &at(40), "Chess night Friday"),
            published(server, 200, &at(1), "Chess night moved"),
        ]));
        let discord = discord(Arc::clone(&messages)).await;
        let url = |id: u64| format!("https://discord.com/channels/{server}/44/{}", id + 1);
        let row = async |id: u64| -> Option<(String, Value)> {
            sqlx::query_as("SELECT status, post FROM public.ingestion_items WHERE source_url = $1")
                .bind(url(id))
                .fetch_optional(&db)
                .await
                .unwrap()
        };

        // Nobody has said whose server it is: it is listed, and its messages wait.
        let counts = read_from(&db, &discord, now).await.unwrap();
        assert!(counts.contains_key("waiting_for_club"), "{counts:?}");
        let (name, known_club, read_at): (String, Option<i32>, Option<DateTime<Utc>>) =
            sqlx::query_as(
                "SELECT name, club_id, read_at FROM public.discord_servers WHERE id = $1",
            )
            .bind(server)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(
            (name.as_str(), known_club, read_at),
            ("Chess Club", None, None)
        );
        assert!(row(100).await.is_none());

        // Once it has its club, everything it published is queued, however old.
        sqlx::query("UPDATE public.discord_servers SET club_id = $2 WHERE id = $1")
            .bind(server)
            .bind(club)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(read_from(&db, &discord, now).await.unwrap()["queued"], 2);
        assert_eq!(row(100).await.unwrap().0, "ready");
        let again = read_from(&db, &discord, now).await.unwrap();
        assert!(!again.contains_key("queued"), "{again:?}");

        // The processor is told the club and its school. The oldest rows are claimed first,
        // so these are, whatever other tests queue.
        sqlx::query(
            "UPDATE public.ingestion_items SET created_at = created_at - interval '30 years' \
             WHERE discord_server_id = $1",
        )
        .bind(server)
        .execute(&db)
        .await
        .unwrap();
        for id in [100, 200] {
            let item = claim(&db, Stage::Ready).await.unwrap().expect("a row");
            assert_eq!(item.source_url, url(id));
            assert_eq!((item.club_id, item.club_ig.as_deref()), (Some(club), None));
            assert_eq!(item.school, slug);
            mark(&db, &item, "done", None).await.unwrap();
        }

        // Edited after it was read: read again, with the words it was read with.
        messages.lock().unwrap()[1]["content"] = json!("Chess night is off");
        messages.lock().unwrap()[1]["edited_timestamp"] = json!(now.to_rfc3339());
        assert_eq!(read_from(&db, &discord, now).await.unwrap()["changed"], 1);
        let (status, post) = row(200).await.unwrap();
        assert_eq!(status, "ready");
        assert_eq!(post["text"], "Chess night is off");
        assert_eq!(items::read_before(&post), Some("Chess night moved"));
        // Edited again before that: still the words it was read with.
        messages.lock().unwrap()[1]["content"] = json!("Chess night is on");
        messages.lock().unwrap()[1]["edited_timestamp"] =
            json!((now + TimeDelta::minutes(1)).to_rfc3339());
        read_from(&db, &discord, now).await.unwrap();
        let (_, post) = row(200).await.unwrap();
        assert_eq!(post["text"], "Chess night is on");
        assert_eq!(items::read_before(&post), Some("Chess night moved"));

        // Deleted before it was read.
        messages.lock().unwrap()[1]["flags"] = json!(2 | 8);
        assert_eq!(read_from(&db, &discord, now).await.unwrap()["deleted"], 1);
        assert_eq!(row(200).await.unwrap().0, "gone");
        assert_eq!(row(100).await.unwrap().0, "done");
    }
}
