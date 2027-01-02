//! Whether the sources of what Wat2Do lists are still there (Tony, 2027-01-01: "every like
//! twice per week we should be going over all the urls in the wat2do database of events and
//! positions and clubs and checking if they're still legit").
//!
//! One row per address in `public.source_checks`. Two misses in a row, at least
//! `confirm_after_hours` apart, make it gone; whatever else comes back (a refusal, a login
//! page, a timeout, a private account) is no miss. Nothing is written on a listing: the
//! lists leave out what has a gone source (`api::events::store::source_gone`), so a source
//! that answers again brings its listings back.
//!
//! An Instagram post is asked at its public page, signed out, by one lane of the processor
//! that stops with the post sweep whenever Instagram refuses. Most need no request: the
//! sweep reads every club's profile every few days, and a post in the grid is there
//! ([`read_by_sweep`]). One that should be in the grid and is not goes to the front.
//! Pages elsewhere (school calendars, clubs' own pages) are asked under [`USER_AGENT`],
//! host by host as its robots.txt says ([`run`]). A site that closed itself to us is not
//! asked ([`Closed`]), and neither is Discord, whose terms forbid automatic collection.
//!
//! An event to come or an open role whose post is gone moves to another live post of the
//! same account about it, when there is one ([`follow_repost`]) or once there is
//! ([`post_read`]).
//!
//! The guard: while more than `guard_max_missing_share` of the last day's answers are new
//! misses, or a whole host's pages go missing at once, nothing more is confirmed, since then
//! the check is wrong and not the sources. Every setting is in
//! `controlbox/source_checks.json`, read live. The maintenance watchdog reads
//! [`STATUS_FILE`].

use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::Result;
use chrono::{DateTime, Utc};
use futures_util::{StreamExt, stream};
use regex::Regex;
use serde::Serialize;
use sqlx::PgPool;
use url::Url;

use super::fetch::{Grid, GridPost, PostPage, fetch_post};
use super::items::shortcode;
use super::page_image::{Answered, NOT_ALLOWED, answer, public_hop};
use super::robots::Robots;
use super::stop::Stop;
use crate::api::events::store::{not_ended_sql, still_on_at};
use crate::api::routes::positions::OpenWindow;
use crate::controlbox::{SourceChecksControl, source_checks as controls};
use crate::revalidation::revalidate_schools;

/// How we introduce ourselves to the pages we ask.
pub const USER_AGENT: &str = "Wat2Do-link-check/1.0 (+https://wat2do.io)";

/// What the watchdog and the maintenance report read, in the ingestion state directory.
pub const STATUS_FILE: &str = "source_checks.json";

/// This many pages of a host in a row that did not answer end its turn.
const HOST_FAILURES: usize = 3;
/// A robot check says so at its start.
const PAGE_START_BYTES: usize = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Post,
    /// A club's Instagram account; only the post sweep tells of these.
    Account,
    Page,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Post => "post",
            Self::Account => "account",
            Self::Page => "page",
        }
    }

    /// Whether the address in SQL `url` is one of these, among those asked: `closed` is the
    /// SQL of a [`Closed`] pattern.
    fn has(self, url: &str, closed: &str) -> String {
        match self {
            Self::Post => format!("{url} LIKE 'https://www.instagram.com/p/%'"),
            _ => format!(
                "({url} !~* '^https?://([^/]+\\.)?instagram\\.com(/|$)' AND {url} !~ {closed})"
            ),
        }
    }
}

/// What asking an address told.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Answer {
    Live,
    Missing,
    /// The post is there, its account closed to us: what it says now is not known.
    Private,
    /// Neither, and why.
    Unclear(String),
    /// Its host does not want to be asked by us.
    Refused {
        host: String,
        why: String,
    },
}

/// What an answer changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Kept,
    /// Missing, and not confirmed yet.
    Missing,
    /// Missing twice, but the guard holds.
    Held,
    /// Confirmed gone just now.
    Gone,
    /// It was gone and is back.
    Back,
}

/// An address whose turn it is.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct Due {
    pub url: String,
    /// Whether an open role, an event to come or a club names it.
    pub listed: bool,
}

// ── Whose turn it is ────────────────────────────────────────────────────

/// Every address an event to come, an open role or a club names (`url`), with when the
/// first of them is on or closes (`soon`) and when the last was added (`added`). What is
/// hidden for its source stays in, or it could never come back. `$1` and `$2` are an
/// [`OpenWindow`].
fn listed_sql() -> String {
    format!(
        "SELECT source.url, min(source.soon) AS soon, max(source.added) AS added FROM (\
         SELECT e.source_url::text AS url, d.dtstart_utc AS soon, e.added_at AS added \
             FROM public.events e JOIN public.event_dates d ON d.event_id = e.id \
             WHERE NOT e.cancelled AND {} \
         UNION ALL SELECT p.source_url::text, \
                 coalesce(p.deadline_at, p.deadline_date::timestamptz, 'infinity'), p.added_at \
             FROM public.positions p WHERE {} \
         UNION ALL SELECT link.url, 'infinity', '-infinity' FROM public.clubs c \
             CROSS JOIN LATERAL (VALUES (c.club_page::text), (c.discord::text)) AS link(url) \
             WHERE c.status = 'approved') source \
         WHERE source.url ~* '^https?://' GROUP BY source.url",
        still_on_at("now()"),
        OpenWindow::accepting_sql("p", "$1", "$2"),
    )
}

/// Whether the source in `c` was missing when last asked and is not confirmed gone.
const WAITING: &str = "(c.missing_since IS NOT NULL AND c.gone_at IS NULL)";

/// The sweep missed it in the grid since it was last asked.
const SUSPECTED: &str =
    "coalesce(c.suspected_at > coalesce(c.asked_at, '-infinity'::timestamptz), false)";

/// Up to `limit` listed addresses whose turn it is: those missing once, those the sweep
/// missed, then the soonest.
async fn listed_due(pool: &PgPool, kind: Kind, limit: i64) -> Result<Vec<Due>> {
    let control = controls();
    let closed = Closed::now(pool, &control).await?;
    let open = OpenWindow::now();
    Ok(sqlx::query_as(&format!(
        "SELECT l.url, true AS listed FROM ({}) l \
         LEFT JOIN public.source_checks c ON c.url = l.url \
         WHERE {} AND {} \
         ORDER BY coalesce({WAITING}, false) DESC, {SUSPECTED} DESC, l.soon, l.url LIMIT $5",
        listed_sql(),
        kind.has("l.url", "$6"),
        due_sql("$3", "l.added", "make_interval(hours => $4)"),
    ))
    .bind(open.now)
    .bind(open.cutoff)
    .bind(control.confirm_after_hours)
    .bind(control.recheck_hours)
    .bind(limit)
    .bind(closed.0.as_str())
    .fetch_all(pool)
    .await?)
}

/// Whether the source in `c` is due: missing for `$confirm` hours since it was last asked,
/// missed by the sweep, or last asked, seen or read (`added`, when its listing was made)
/// over `again` ago.
fn due_sql(confirm: &str, added: &str, again: &str) -> String {
    format!(
        "(({WAITING} AND c.asked_at <= now() - make_interval(hours => {confirm})) \
         OR {SUSPECTED} \
         OR greatest(c.asked_at, c.live_at, {added}) <= now() - {again})"
    )
}

/// Up to `limit` addresses of events that are over, newest first.
async fn past_due(pool: &PgPool, kind: Kind, limit: i64) -> Result<Vec<Due>> {
    let control = controls();
    let closed = Closed::now(pool, &control).await?;
    Ok(sqlx::query_as(&format!(
        "SELECT p.url, false AS listed FROM (\
             SELECT e.source_url::text AS url, max(coalesce(d.dtend_utc, d.dtstart_utc)) AS ended \
             FROM public.events e JOIN public.event_dates d ON d.event_id = e.id \
             WHERE e.source_url ~* '^https?://' GROUP BY e.source_url) p \
         LEFT JOIN public.source_checks c ON c.url = p.url \
         WHERE p.ended < now() AND {} AND {} \
         ORDER BY coalesce({WAITING}, false) DESC, (c.url IS NULL) DESC, p.ended DESC, p.url \
         LIMIT $3",
        kind.has("p.url", "$4"),
        due_sql("$1", "'-infinity'", "make_interval(days => $2)"),
    ))
    .bind(control.confirm_after_hours)
    .bind(control.past_recheck_days)
    .bind(limit)
    .bind(closed.0.as_str())
    .fetch_all(pool)
    .await?)
}

// ── What an answer means ────────────────────────────────────────────────

/// Keep what asking (or reading) `url` told.
pub async fn record(
    pool: &PgPool,
    kind: Kind,
    url: &str,
    listed: bool,
    answer: &Answer,
) -> Result<Outcome> {
    let changes = match answer {
        Answer::Missing => return miss(pool, kind, url, listed).await,
        Answer::Live => {
            "live_at = now(), missing_since = NULL, gone_at = NULL, note = EXCLUDED.note"
        }
        Answer::Private => {
            "live_at = NULL, missing_since = NULL, gone_at = NULL, note = EXCLUDED.note"
        }
        Answer::Unclear(_) | Answer::Refused { .. } => "note = EXCLUDED.note",
    };
    let note = match answer {
        Answer::Private => Some("private account".to_owned()),
        Answer::Unclear(why) => Some(why.clone()),
        // `refused_hosts` reads this.
        Answer::Refused { host, why } => Some(format!("refused by {host} ({why})")),
        _ => None,
    };
    let back: bool = sqlx::query_scalar(&format!(
        "WITH was AS (SELECT gone_at FROM public.source_checks WHERE url = $1), \
         kept AS (INSERT INTO public.source_checks AS c \
                 (url, kind, listed, asked_at, live_at, note) \
             VALUES ($1, $2, $3, now(), CASE WHEN $4 THEN now() END, $5) \
             ON CONFLICT (url) DO UPDATE SET listed = EXCLUDED.listed, asked_at = now(), \
                 {changes} \
             RETURNING c.gone_at) \
         SELECT EXISTS (SELECT 1 FROM was WHERE was.gone_at IS NOT NULL) \
             AND EXISTS (SELECT 1 FROM kept WHERE kept.gone_at IS NULL)"
    ))
    .bind(url)
    .bind(kind.name())
    .bind(listed)
    .bind(*answer == Answer::Live)
    .bind(note)
    .fetch_one(pool)
    .await?;
    if !back {
        return Ok(Outcome::Kept);
    }
    tracing::info!(url, "A source that was gone is back");
    refresh_site(pool, url).await?;
    Ok(Outcome::Back)
}

/// `url` was not there: the first miss is kept, a later one confirms it if the guard lets
/// it. An account keeps its note, the handle it was renamed to.
async fn miss(pool: &PgPool, kind: Kind, url: &str, listed: bool) -> Result<Outcome> {
    let control = controls();
    let (gone, again): (bool, bool) = sqlx::query_as(
        "INSERT INTO public.source_checks AS c (url, kind, listed, asked_at, missing_since) \
         VALUES ($1, $2, $3, now(), now()) \
         ON CONFLICT (url) DO UPDATE SET listed = EXCLUDED.listed, asked_at = now(), \
             missing_since = coalesce(c.missing_since, now()), \
             note = CASE WHEN c.kind = 'account' THEN c.note END \
         RETURNING gone_at IS NOT NULL, missing_since <= now() - make_interval(hours => $4)",
    )
    .bind(url)
    .bind(kind.name())
    .bind(listed)
    .bind(control.confirm_after_hours)
    .fetch_one(pool)
    .await?;
    if gone {
        return Ok(Outcome::Kept);
    }
    if !again || !control.hide_gone {
        return Ok(Outcome::Missing);
    }
    if !trusted(pool, kind, url, &control).await? {
        return Ok(Outcome::Held);
    }
    if kind == Kind::Post {
        follow_repost(pool, url).await?;
    }
    sqlx::query("UPDATE public.source_checks SET gone_at = now() WHERE url = $1")
        .bind(url)
        .execute(pool)
        .await?;
    tracing::info!(url, "A source is gone");
    refresh_site(pool, url).await?;
    Ok(Outcome::Gone)
}

/// How many sources were there, and how many were not.
#[derive(Debug, Clone, Copy, Default, PartialEq, sqlx::FromRow)]
struct Tally {
    live: i64,
    missing: i64,
}

impl Tally {
    fn too_many_missing(self, control: &SourceChecksControl) -> bool {
        self.missing as f64 > control.guard_max_missing_share * (self.live + self.missing) as f64
    }

    /// Why nothing of this kind may be confirmed gone, if so. The tally is of the guard's
    /// hours, a miss counting only while it is new.
    fn hold(self, control: &SourceChecksControl) -> Option<&'static str> {
        if self.live + self.missing < control.guard_min_answers {
            Some("too few answers")
        } else if self.too_many_missing(control) {
            Some("too many missing")
        } else {
            None
        }
    }

    /// Whether so many of one host's pages are missing that the site moved or broke.
    fn host_broke(self, control: &SourceChecksControl) -> bool {
        self.missing >= control.guard_host_missing && self.too_many_missing(control)
    }
}

/// Each kind's answers in the guard's hours that say whether the check works: about what is
/// listed, asked in its turn. A past event's source is likelier to be gone, and so is a post
/// the sweep missed.
const TALLY: &str = "SELECT \
        count(*) FILTER (WHERE c.live_at > since.at AND c.missing_since IS NULL) AS live, \
        count(*) FILTER (WHERE c.missing_since > since.at) AS missing \
     FROM public.source_checks c, \
         (SELECT now() - make_interval(hours => $2) AS at) since \
     WHERE c.kind = $1 AND c.listed AND c.suspected_at IS NULL AND c.asked_at > since.at";

async fn tally(pool: &PgPool, kind: Kind, control: &SourceChecksControl) -> Result<Tally> {
    Ok(sqlx::query_as(TALLY)
        .bind(kind.name())
        .bind(control.guard_hours)
        .fetch_one(pool)
        .await?)
}

/// Whether misses are to be believed now: of this kind, and on this page's host.
async fn trusted(
    pool: &PgPool,
    kind: Kind,
    url: &str,
    control: &SourceChecksControl,
) -> Result<bool> {
    if tally(pool, kind, control).await?.hold(control).is_some() {
        return Ok(false);
    }
    let Some(host) = (kind == Kind::Page).then(|| host_of(url)).flatten() else {
        return Ok(true);
    };
    Ok(!broken_hosts(pool, control)
        .await?
        .iter()
        .any(|broken| broken.host == host))
}

/// A site most of whose pages went missing, which its pages wait on.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BrokenHost {
    pub host: String,
    pub live: i64,
    pub missing: i64,
}

async fn broken_hosts(pool: &PgPool, control: &SourceChecksControl) -> Result<Vec<BrokenHost>> {
    let hosts: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT lower(split_part(c.url, '/', 3)) AS host, \
             count(*) FILTER (WHERE c.live_at IS NOT NULL AND c.missing_since IS NULL), \
             count(*) FILTER (WHERE c.missing_since IS NOT NULL AND c.gone_at IS NULL) AS missing \
         FROM public.source_checks c WHERE c.kind = 'page' \
         GROUP BY host HAVING count(*) FILTER \
             (WHERE c.missing_since IS NOT NULL AND c.gone_at IS NULL) >= $1 \
         ORDER BY missing DESC, host",
    )
    .bind(control.guard_host_missing)
    .fetch_all(pool)
    .await?;
    Ok(hosts
        .into_iter()
        .filter(|(host, live, missing)| {
            Tally {
                live: *live,
                missing: *missing,
            }
            .host_broke(control)
                && !control.hosts_confirmed_gone.contains(host)
        })
        .map(|(host, live, missing)| BrokenHost {
            host,
            live,
            missing,
        })
        .collect())
}

/// The host as [`broken_hosts`] groups by it.
fn host_of(url: &str) -> Option<String> {
    url.split('/').nth(2).map(str::to_lowercase)
}

/// Have the site read again what names `url`.
async fn refresh_site(pool: &PgPool, url: &str) -> Result<()> {
    let schools: Vec<String> = sqlx::query_scalar(
        "SELECT s.slug FROM public.schools s WHERE s.id IN (\
             SELECT e.school_id FROM public.events e WHERE e.source_url = $1 \
             UNION SELECT p.school_id FROM public.positions p WHERE p.source_url = $1 \
             UNION SELECT c.school_id FROM public.clubs c \
                 WHERE $1 IN (c.club_page, c.discord, \
                     'https://www.instagram.com/' || public.club_handle_key(c.ig) || '/'))",
    )
    .bind(url)
    .fetch_all(pool)
    .await?;
    revalidate_schools(&schools, &["events", "clubs", "positions"]).await;
    Ok(())
}

// ── Instagram posts ─────────────────────────────────────────────────────

/// The next post to ask: a listed one, else a past event's.
pub async fn next_post(pool: &PgPool) -> Result<Option<Due>> {
    if let Some(due) = listed_due(pool, Kind::Post, 1).await?.pop() {
        return Ok(Some(due));
    }
    Ok(past_due(pool, Kind::Post, 1).await?.pop())
}

/// How long the lane waits after asking a post.
pub fn post_gap(listed: bool, control: &SourceChecksControl) -> Duration {
    let an_hour = if listed {
        control.posts_per_hour
    } else {
        control.past_posts_per_hour
    };
    Duration::from_secs_f64(3600.0 / an_hour)
}

/// Ask one post and keep the answer. An error that is `FetchBlocked`
/// (`club_logos::is_blocked`) is Instagram refusing reads, and changes nothing.
pub async fn check_post(pool: &PgPool, due: &Due) -> Result<Outcome> {
    let (answer, owner) = ask_post(&due.url).await?;
    if let Some(owner) = owner {
        note_rename(pool, &due.url, &owner).await?;
    }
    record(pool, Kind::Post, &due.url, due.listed, &answer).await
}

/// What the post's page says, and whose it is now.
async fn ask_post(url: &str) -> Result<(Answer, Option<String>)> {
    let Some(code) = shortcode(url) else {
        return Ok((Answer::Unclear("no post's address".into()), None));
    };
    Ok(match fetch_post(code).await? {
        PostPage::Post(post) => (
            Answer::Live,
            post["ownerUsername"].as_str().map(str::to_lowercase),
        ),
        PostPage::Deleted => (Answer::Missing, None),
        PostPage::Private => (Answer::Private, None),
        PostPage::Unread => (Answer::Unclear("a page that tells nothing".into()), None),
    })
}

/// A post names its account's handle of today: when it was read under another, that one
/// was renamed.
async fn note_rename(pool: &PgPool, url: &str, owner: &str) -> Result<()> {
    sqlx::query(
        "INSERT INTO public.source_checks (url, kind, note) \
         SELECT 'https://www.instagram.com/' || lower(i.post->>'ownerUsername') || '/', \
             'account', 'renamed to @' || $2 \
         FROM public.ingestion_items i \
         WHERE i.source_url = $1 AND lower(i.post->>'ownerUsername') <> $2 \
         ON CONFLICT (url) DO UPDATE SET note = EXCLUDED.note",
    )
    .bind(url)
    .bind(owner)
    .execute(pool)
    .await?;
    Ok(())
}

fn account_url(handle: &str) -> String {
    format!("https://www.instagram.com/{handle}/")
}

/// What the sweep's read of `handle`'s profile says of its sources. The read itself never
/// fails over it.
pub async fn read_by_sweep(pool: &PgPool, handle: &str, school: &str, grid: &Grid) {
    if !controls().enabled {
        return;
    }
    let kept = match grid {
        Grid::Posts(posts) => seen_on_profile(pool, handle, school, posts).await,
        Grid::Gone => account_missing(pool, handle).await.map(drop),
    };
    if let Err(error) = kept {
        tracing::warn!("What @{handle}'s profile says of its sources was not kept ({error:#})");
    }
}

/// The sweep read `handle`'s profile, so its account is there, and so is every post in the
/// grid. A listed post of the account from the time the grid covers that is not in it may be
/// gone: its page is asked next. It may also just not show there (a club can keep a post off
/// its profile), so a post is suspected once, until a grid shows it again.
async fn seen_on_profile(
    pool: &PgPool,
    handle: &str,
    school: &str,
    posts: &[GridPost],
) -> Result<()> {
    record(
        pool,
        Kind::Account,
        &account_url(handle),
        true,
        &Answer::Live,
    )
    .await?;
    let urls: Vec<&str> = posts.iter().map(|post| post.url.as_str()).collect();
    let back: Vec<String> = sqlx::query_scalar(
        "WITH was AS (SELECT url FROM public.source_checks \
             WHERE url = ANY($1) AND gone_at IS NOT NULL), \
         seen AS (INSERT INTO public.source_checks (url, kind, live_at) \
             SELECT grid.url, 'post', now() FROM unnest($1::text[]) AS grid(url) \
             WHERE EXISTS (SELECT 1 FROM public.events e WHERE e.source_url = grid.url) \
                 OR EXISTS (SELECT 1 FROM public.positions p WHERE p.source_url = grid.url) \
             ON CONFLICT (url) DO UPDATE SET live_at = now(), missing_since = NULL, \
                 gone_at = NULL, suspected_at = NULL, note = NULL) \
         SELECT url FROM was",
    )
    .bind(&urls)
    .fetch_all(pool)
    .await?;
    for url in back {
        refresh_site(pool, &url).await?;
    }
    // The grid runs newest first below the pinned posts, so its last one is the oldest.
    let Some(oldest) = posts.iter().rev().find_map(|post| post.posted_at) else {
        return Ok(());
    };
    sqlx::query(
        "INSERT INTO public.source_checks AS c (url, kind, suspected_at) \
         SELECT i.source_url, 'post', now() FROM public.ingestion_items i \
         WHERE i.school_id = (SELECT id FROM public.schools WHERE slug = $2) \
             AND i.post->>'ownerUsername' = $3 AND i.source = 'instagram' \
             AND (i.post->>'timestamp')::timestamptz > $4 AND i.source_url <> ALL($1) \
             AND (EXISTS (SELECT 1 FROM public.events e WHERE e.source_url = i.source_url) \
                 OR EXISTS (SELECT 1 FROM public.positions p WHERE p.source_url = i.source_url)) \
         ON CONFLICT (url) DO UPDATE SET suspected_at = now() \
             WHERE c.suspected_at IS NULL AND c.missing_since IS NULL",
    )
    .bind(&urls)
    .bind(school)
    .bind(handle)
    .bind(oldest)
    .execute(pool)
    .await?;
    Ok(())
}

/// The sweep found no account at `handle`.
async fn account_missing(pool: &PgPool, handle: &str) -> Result<Outcome> {
    record(
        pool,
        Kind::Account,
        &account_url(handle),
        true,
        &Answer::Missing,
    )
    .await
}

// ── Reposts ─────────────────────────────────────────────────────────────

/// Another post of the account whose post is gone.
#[derive(Debug, Clone, sqlx::FromRow)]
struct OtherPost {
    url: String,
    caption: String,
    /// It went up after the one that is gone.
    newer: bool,
    /// The reader that got it filed it under the listing.
    filed_under_it: bool,
    /// Asked or seen within `recheck_hours`.
    known_live: bool,
}

/// An event to come or an open role whose post is gone.
#[derive(Debug, sqlx::FromRow)]
struct Lost {
    role: bool,
    id: i64,
    title: String,
    /// What the post said.
    caption: String,
}

/// Point every event to come and open role from `url` at another live post of the same
/// account about it: a club that corrects a poster often deletes the post and puts up
/// another. Only the link changes, and no alert is sent. An error leaves `url` unconfirmed,
/// to be asked again.
async fn follow_repost(pool: &PgPool, url: &str) -> Result<()> {
    let control = controls();
    for lost in still_to_come(pool, url).await? {
        let found = reposts(pool, url, &lost, &control).await?;
        for post in found.into_iter().take(control.reposts_asked) {
            let due = Due {
                url: post.url,
                listed: true,
            };
            if !post.known_live {
                tokio::time::sleep(Duration::from_secs_f64(control.page_delay_seconds)).await;
                let (answer, _) = ask_post(&due.url).await?;
                // A miss is its own first one, never this listing's second.
                Box::pin(record(pool, Kind::Post, &due.url, due.listed, &answer)).await?;
                if answer != Answer::Live {
                    continue;
                }
            }
            // The reader may have listed the role from that post as well: then this one is over.
            sqlx::query(if lost.role {
                "UPDATE public.positions SET source_url = $2 WHERE id = $1 AND NOT EXISTS (\
                     SELECT 1 FROM public.positions listed WHERE listed.source_url = $2 \
                         AND lower(listed.title) = lower(positions.title))"
            } else {
                "UPDATE public.events SET source_url = $2 WHERE id = $1"
            })
            .bind(lost.id)
            .bind(&due.url)
            .execute(pool)
            .await?;
            tracing::info!(
                lost.role, lost.id, from = url, to = %due.url, "A listing follows its repost"
            );
            break;
        }
    }
    Ok(())
}

/// An Instagram post was just read, so it is there. What the reader judged to be listed
/// already may be hidden, since its own post is gone: it follows this one. Reading posts
/// never fails over it.
pub async fn post_read(pool: &PgPool, url: &str) {
    if !controls().enabled {
        return;
    }
    if let Err(error) = take_up(pool, url).await {
        tracing::warn!("What {url} reposts could not be looked up ({error:#})");
    }
}

async fn take_up(pool: &PgPool, url: &str) -> Result<()> {
    let gone: Vec<String> = sqlx::query_scalar(
        "SELECT c.url FROM public.ingestion_items i \
         JOIN public.ingestion_items other ON other.school_id = i.school_id \
             AND other.post->>'ownerUsername' = i.post->>'ownerUsername' \
             AND other.source = 'instagram' \
         JOIN public.source_checks c ON c.url = other.source_url AND c.gone_at IS NOT NULL \
         WHERE i.source_url = $1",
    )
    .bind(url)
    .fetch_all(pool)
    .await?;
    if gone.is_empty() {
        return Ok(());
    }
    record(pool, Kind::Post, url, true, &Answer::Live).await?;
    for gone in &gone {
        follow_repost(pool, gone).await?;
    }
    refresh_site(pool, url).await
}

async fn still_to_come(pool: &PgPool, url: &str) -> Result<Vec<Lost>> {
    let open = OpenWindow::now();
    Ok(sqlx::query_as(&format!(
        "SELECT lost.role, lost.id, lost.title, coalesce(i.post->>'caption', '') AS caption FROM (\
             SELECT false AS role, e.id::int8, e.title::text FROM public.events e \
                 WHERE e.source_url = $1 AND NOT e.cancelled AND {} \
             UNION ALL SELECT true, p.id, p.title::text FROM public.positions p \
                 WHERE p.source_url = $1 AND {}) lost \
         LEFT JOIN public.ingestion_items i ON i.source_url = $1 ORDER BY lost.role, lost.id",
        not_ended_sql(),
        OpenWindow::accepting_sql("p", "$2", "$3"),
    ))
    .bind(url)
    .bind(open.now)
    .bind(open.cutoff)
    .fetch_all(pool)
    .await?)
}

/// The account's other posts about `lost`, newest first, none known to be missing.
async fn reposts(
    pool: &PgPool,
    url: &str,
    lost: &Lost,
    control: &SourceChecksControl,
) -> Result<Vec<OtherPost>> {
    let others: Vec<OtherPost> = sqlx::query_as(
        "SELECT other.source_url::text AS url, coalesce(other.post->>'caption', '') AS caption, \
             coalesce((other.post->>'timestamp')::timestamptz \
                 > (i.post->>'timestamp')::timestamptz, false) AS newer, \
             coalesce(other.result_note ~ ('\\m' || $2 || '\\M'), false) AS filed_under_it, \
             coalesce(c.live_at > now() - make_interval(hours => $3), false) AS known_live \
         FROM public.ingestion_items i \
         JOIN public.ingestion_items other ON other.school_id = i.school_id \
             AND other.post->>'ownerUsername' = i.post->>'ownerUsername' \
             AND other.source = 'instagram' AND other.source_url <> i.source_url \
         LEFT JOIN public.source_checks c ON c.url = other.source_url \
         WHERE i.source_url = $1 AND c.missing_since IS NULL \
         ORDER BY (other.post->>'timestamp')::timestamptz DESC",
    )
    .bind(url)
    .bind(lost.id.to_string())
    .bind(control.recheck_hours)
    .fetch_all(pool)
    .await?;
    Ok(others
        .into_iter()
        .filter(|other| is_about(lost, other, control))
        .collect())
}

/// Whether `other` is about `lost`: it went up later and says the same as its own post did
/// (an earlier one may be last week's, its words used again, and "Meeting tonight!" fits
/// any week), or the reader filed it under the listing and it names it. The reader also
/// notes a listing it only told the post apart from, so its word alone is not enough.
fn is_about(lost: &Lost, other: &OtherPost, control: &SourceChecksControl) -> bool {
    let (own, theirs) = (words(&lost.caption), words(&other.caption));
    let shared = own.intersection(&theirs).count();
    let same = shared >= control.repost_min_shared_words
        && shared as f64 >= control.repost_same_caption * own.union(&theirs).count() as f64;
    let title = words(&lost.title);
    let named = title.intersection(&theirs).count() as f64;
    (other.newer && same)
        || (other.filed_under_it
            && !title.is_empty()
            && named >= control.repost_names_title * title.len() as f64)
}

/// The words of a text of three letters or digits and more.
fn words(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| word.chars().count() >= 3)
        .map(str::to_owned)
        .collect()
}

// ── Pages elsewhere ─────────────────────────────────────────────────────

/// Ask the pages whose turn it is, round after round, and keep [`STATUS_FILE`], until stopped.
pub async fn run(pool: PgPool, stopping: Stop) {
    tokio::join!(check_pages(&pool, &stopping), keep_status(&pool, &stopping));
}

async fn check_pages(pool: &PgPool, stopping: &Stop) {
    while !stopping.is_set() {
        let control = controls();
        if control.enabled
            && let Err(error) = check_due_pages(pool, &control, stopping).await
        {
            tracing::warn!("Source pages could not be checked ({error:#})");
        }
        stopping.sleep(round(&control)).await;
    }
}

/// The status is written apart from the rounds, since a round over many hosts takes hours.
async fn keep_status(pool: &PgPool, stopping: &Stop) {
    while !stopping.is_set() {
        let control = controls();
        if control.enabled
            && let Err(error) = status(pool, &control)
                .await
                .and_then(|status| save(&status))
        {
            tracing::warn!("The source checks' status could not be written ({error:#})");
        }
        stopping.sleep(round(&control)).await;
    }
}

fn round(control: &SourceChecksControl) -> Duration {
    Duration::from_secs(control.look_again_minutes * 60)
}

/// Every host with pages due, `page_hosts_at_once` at a time, each for no longer than a round.
async fn check_due_pages(
    pool: &PgPool,
    control: &SourceChecksControl,
    stopping: &Stop,
) -> Result<()> {
    let mut due = listed_due(pool, Kind::Page, i64::MAX).await?;
    let listed: HashSet<String> = due.iter().map(|page| page.url.clone()).collect();
    let past = past_due(pool, Kind::Page, i64::MAX).await?;
    due.extend(past.into_iter().filter(|page| !listed.contains(&page.url)));
    let mut hosts: BTreeMap<String, Vec<Due>> = BTreeMap::new();
    for page in due {
        if let Some(host) = host_of(&page.url) {
            hosts.entry(host).or_default().push(page);
        }
    }
    stream::iter(hosts)
        .for_each_concurrent(control.page_hosts_at_once, |(host, pages)| async move {
            if let Err(error) = check_host(pool, control, stopping, pages).await {
                tracing::warn!("The pages of {host} could not be checked ({error:#})");
            }
        })
        .await;
    Ok(())
}

/// Ask one host's pages in turn, as far apart as it asks for.
async fn check_host(
    pool: &PgPool,
    control: &SourceChecksControl,
    stopping: &Stop,
    pages: Vec<Due>,
) -> Result<()> {
    let mut robots = Robots::new(USER_AGENT);
    let mut spent = Duration::ZERO;
    let mut failures = 0;
    for page in pages {
        // It may have refused since the round began, here or where another site led.
        let closed = Closed::now(pool, control).await?;
        if closed.covers(&page.url) {
            return Ok(());
        }
        let answer = match way_in(&mut robots, &page.url, control, &closed).await {
            Ok(pause) => {
                if !spent.is_zero() && spent + pause > round(control) {
                    return Ok(());
                }
                spent += pause;
                stopping.sleep(pause).await;
                if stopping.is_set() {
                    return Ok(());
                }
                ask_page(&page.url, control, &closed).await
            }
            Err(answer) => answer,
        };
        failures = match &answer {
            Answer::Unclear(why) if why.starts_with(NO_ANSWER) => failures + 1,
            _ => 0,
        };
        record(pool, Kind::Page, &page.url, page.listed, &answer).await?;
        if failures >= HOST_FAILURES {
            return Ok(());
        }
    }
    Ok(())
}

/// A host that refused us, left alone for `refused_host_days`.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct RefusedHost {
    pub host: String,
    pub why: String,
    /// In the last 24 hours.
    pub today: bool,
}

async fn refused_hosts(pool: &PgPool, control: &SourceChecksControl) -> Result<Vec<RefusedHost>> {
    Ok(sqlx::query_as(
        "SELECT DISTINCT ON (said[1]) said[1] AS host, said[2] AS why, \
             asked_at > now() - interval '24 hours' AS today \
         FROM (SELECT c.asked_at, regexp_match(c.note, '^refused by (\\S+) \\((.*)\\)$') AS said \
             FROM public.source_checks c \
             WHERE c.kind = 'page' AND c.asked_at > now() - make_interval(days => $1)) c \
         WHERE said IS NOT NULL ORDER BY said[1], asked_at DESC",
    )
    .bind(control.refused_host_days)
    .fetch_all(pool)
    .await?)
}

/// The pages nobody asks for: those of `hosts_not_asked`, and of every host that refused us
/// and is still left alone. Postgres reads the same pattern as [`Regex`].
struct Closed(Regex);

impl Closed {
    async fn now(pool: &PgPool, control: &SourceChecksControl) -> Result<Self> {
        Self::of(control, &refused_hosts(pool, control).await?)
    }

    fn of(control: &SourceChecksControl, refused: &[RefusedHost]) -> Result<Self> {
        let sites: Vec<String> = control
            .hosts_not_asked
            .iter()
            .chain(refused.iter().map(|refused| &refused.host))
            .map(|site| closed_site(site))
            .collect();
        let pattern = format!("(?i)^https?://([^/?#@]*@)?({})", sites.join("|"));
        Ok(Self(Regex::new(&pattern)?))
    }

    fn covers(&self, url: &str) -> bool {
        self.0.is_match(url)
    }

    /// Whether a request may go to `hop`: a page elsewhere can lead to a closed site.
    async fn lets(&self, hop: Url) -> bool {
        !self.covers(hop.as_str()) && public_hop(hop).await
    }
}

/// The pattern of one entry of `hosts_not_asked`, or of a host that refused.
fn closed_site(entry: &str) -> String {
    let (host, end) = match entry.split_once('/') {
        Some((host, path)) => (host, format!("/{}", regex::escape(path))),
        None => (entry, "([/?#]|$)".to_owned()),
    };
    let (before, host) = match host.strip_prefix("*.") {
        Some(host) => (r"([^/?#]+\.)?", host),
        None => (r"(www\.)?", host.strip_prefix("www.").unwrap_or(host)),
    };
    format!("{before}{}(:[0-9]+)?{end}", regex::escape(host))
}

/// How long to wait before asking for the page, or why it is not asked.
async fn way_in(
    robots: &mut Robots,
    url: &str,
    control: &SourceChecksControl,
    closed: &Closed,
) -> Result<Duration, Answer> {
    let rules = robots.rules_within(url, |hop| closed.lets(hop)).await;
    if let Some(why) = rules.closed {
        return Err(match host_of(url) {
            Some(host) if REFUSALS.contains(&why.as_str()) => Answer::Refused { host, why },
            _ => Answer::Unclear(format!("no robots.txt to go by ({why})")),
        });
    }
    if !rules.allows(url) {
        return Err(Answer::Unclear("its robots.txt leaves it out".into()));
    }
    Ok(Duration::from_secs_f64(control.page_delay_seconds).max(rules.crawl_delay))
}

/// What the note of a page starts with that gave no answer, or asked us to wait.
const NO_ANSWER: &str = "no answer";
/// What a host answers that does not want to be asked.
const REFUSALS: [&str; 4] = ["HTTP 401", "HTTP 403", "HTTP 406", "HTTP 451"];

async fn ask_page(url: &str, control: &SourceChecksControl, closed: &Closed) -> Answer {
    let timeout = Duration::from_secs_f64(control.page_timeout_seconds);
    let lets = |hop| closed.lets(hop);
    match answer(USER_AGENT, url, timeout, PAGE_START_BYTES, lets).await {
        Ok(page) => page_answer(url, &page),
        Err(error) if error.to_string() == NOT_ALLOWED => {
            Answer::Unclear("leads to a site that is not asked".into())
        }
        Err(error) => Answer::Unclear(format!("{NO_ANSWER} ({error})")),
    }
}

/// Only "not found" and "gone" are misses. A site's front page or sign-in page in place of
/// the one asked for says nothing about it.
fn page_answer(asked: &str, page: &Answered) -> Answer {
    static SIGN_IN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)/(?:log-?in|sign-?in|cas|sso|saml2?)(?:/|\.|$)").expect("valid regex")
    });
    static ROBOT_CHECK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)checking your browser|<title[^>]*>\s*(?:just a moment(?:\.\.\.|…)?\s*<|[^<]*(?:attention required|captcha|human verification|are you (?:a )?(?:human|robot)|you are (?:a )?human|not a robot|robot check|pardon our interruption))",
        )
        .expect("valid regex")
    });
    let said = format!("HTTP {}", page.status);
    // AWS serves its robot check as 202.
    let why = if REFUSALS.contains(&said.as_str()) {
        Some(said.as_str())
    } else if page.status == 202 || ROBOT_CHECK.is_match(&page.text) {
        Some("robot check")
    } else {
        None
    };
    if let (Some(why), Some(host)) = (why, page.address.host_str()) {
        return Answer::Refused {
            host: host.to_owned(),
            why: why.to_owned(),
        };
    }
    let moved = Url::parse(asked).is_ok_and(|asked| asked.path() != page.address.path());
    match page.status {
        404 | 410 => Answer::Missing,
        429 | 503 => Answer::Unclear(format!("{NO_ANSWER} ({said})")),
        200..=299 if moved && page.address.path() == "/" => {
            Answer::Unclear("sent to the site's front page".into())
        }
        200..=299 if moved && SIGN_IN.is_match(page.address.path()) => {
            Answer::Unclear("sent to a sign-in page".into())
        }
        200..=299 => Answer::Live,
        _ => Answer::Unclear(said),
    }
}

// ── What the watchdog and people see ────────────────────────────────────

/// Where the checks stand, for the watchdog and the maintenance report.
#[derive(Debug, Serialize)]
pub struct Status {
    pub checked_at: DateTime<Utc>,
    pub hide_gone: bool,
    pub kinds: BTreeMap<&'static str, KindStatus>,
    /// Sites most of whose pages went missing: none of their pages is confirmed gone.
    pub broken_hosts: Vec<BrokenHost>,
    /// Sites that refused us and are not in `hosts_not_asked` yet.
    pub refused_hosts: Vec<RefusedHost>,
    pub gone_accounts: Vec<GoneAccount>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct KindStatus {
    pub last_asked_at: Option<DateTime<Utc>>,
    /// Of the last 24 hours.
    pub asked: i64,
    pub unclear: i64,
    /// Missing once, waiting for the second answer.
    pub waiting: i64,
    /// Missing for long enough, and only the guard or `hide_gone` keeps it.
    pub held: i64,
    /// Listed things' sources confirmed gone, ever and in the last 24 hours.
    pub gone: i64,
    pub gone_today: i64,
    /// Listed addresses whose turn it is, and those over a day late.
    #[sqlx(default)]
    pub due: i64,
    #[sqlx(default)]
    pub overdue: i64,
    /// Why nothing of this kind is confirmed gone.
    #[sqlx(skip)]
    pub hold: Option<&'static str>,
}

/// A club whose Instagram account is gone.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct GoneAccount {
    pub club_id: i32,
    pub club: String,
    pub school: String,
    pub handle: String,
    pub gone_at: DateTime<Utc>,
    /// Its new handle, when a post of it told.
    pub note: Option<String>,
}

pub async fn status(pool: &PgPool, control: &SourceChecksControl) -> Result<Status> {
    let mut kinds = BTreeMap::new();
    for kind in [Kind::Post, Kind::Account, Kind::Page] {
        let mut row: KindStatus = sqlx::query_as(&format!(
            "SELECT max(c.asked_at) AS last_asked_at, \
                 count(*) FILTER (WHERE c.asked_at > day.ago) AS asked, \
                 count(*) FILTER (WHERE c.asked_at > day.ago AND c.missing_since IS NULL \
                     AND coalesce(c.live_at, '-infinity') < c.asked_at) AS unclear, \
                 count(*) FILTER (WHERE {WAITING}) AS waiting, \
                 count(*) FILTER (WHERE {WAITING} \
                     AND c.missing_since <= c.asked_at - make_interval(hours => $2)) AS held, \
                 count(*) FILTER (WHERE c.gone_at IS NOT NULL AND c.listed) AS gone, \
                 count(*) FILTER (WHERE c.gone_at > day.ago AND c.listed) AS gone_today \
             FROM public.source_checks c, (SELECT now() - interval '24 hours' AS ago) day \
             WHERE c.kind = $1"
        ))
        .bind(kind.name())
        .bind(control.confirm_after_hours)
        .fetch_one(pool)
        .await?;
        if kind != Kind::Account {
            (row.due, row.overdue) = backlog(pool, kind, control).await?;
        }
        row.hold = tally(pool, kind, control).await?.hold(control);
        kinds.insert(kind.name(), row);
    }
    let not_asked = Closed::of(control, &[])?;
    let mut refused = refused_hosts(pool, control).await?;
    refused.retain(|refused| !not_asked.covers(&format!("https://{}/", refused.host)));
    Ok(Status {
        checked_at: Utc::now(),
        hide_gone: control.hide_gone,
        kinds,
        broken_hosts: broken_hosts(pool, control).await?,
        refused_hosts: refused,
        gone_accounts: gone_accounts(pool).await?,
    })
}

/// How many listed addresses are due, and how many for over a day. One never asked has
/// waited since it was added, at the longest since the checks began.
async fn backlog(pool: &PgPool, kind: Kind, control: &SourceChecksControl) -> Result<(i64, i64)> {
    let open = OpenWindow::now();
    let closed = Closed::now(pool, control).await?;
    Ok(sqlx::query_as(&format!(
        "SELECT count(*) FILTER (WHERE {}), \
             count(*) FILTER (WHERE coalesce(greatest(c.asked_at, c.live_at), \
                 greatest(l.added, began.at)) <= now() - make_interval(hours => $4 + 24)) \
         FROM ({}) l LEFT JOIN public.source_checks c ON c.url = l.url, \
             (SELECT coalesce(min(asked_at), now()) AS at FROM public.source_checks) began \
         WHERE {}",
        due_sql("$3", "l.added", "make_interval(hours => $4)"),
        listed_sql(),
        kind.has("l.url", "$5"),
    ))
    .bind(open.now)
    .bind(open.cutoff)
    .bind(control.confirm_after_hours)
    .bind(control.recheck_hours)
    .bind(closed.0.as_str())
    .fetch_one(pool)
    .await?)
}

async fn gone_accounts(pool: &PgPool) -> Result<Vec<GoneAccount>> {
    Ok(sqlx::query_as(
        "SELECT c.id AS club_id, c.club_name::text AS club, s.slug::text AS school, \
             public.club_handle_key(c.ig) AS handle, gone.gone_at, gone.note \
         FROM public.source_checks gone \
         JOIN public.clubs c ON 'https://www.instagram.com/' || public.club_handle_key(c.ig) \
             || '/' = gone.url \
         JOIN public.schools s ON s.id = c.school_id \
         WHERE gone.kind = 'account' AND gone.gone_at IS NOT NULL AND c.status = 'approved' \
         ORDER BY gone.gone_at DESC, c.id",
    )
    .fetch_all(pool)
    .await?)
}

fn save(status: &Status) -> Result<()> {
    let path = super::state_directory().join(STATUS_FILE);
    let partial = path.with_extension("json.partial");
    std::fs::write(&partial, serde_json::to_vec_pretty(status)?)?;
    std::fs::rename(partial, path)?;
    Ok(())
}

/// What a source that is missing or gone takes off the lists.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Affected {
    pub url: String,
    pub state: String,
    pub missing_since: DateTime<Utc>,
    /// `id title (school)` of each.
    pub events: Vec<String>,
    pub positions: Vec<String>,
    pub clubs: Vec<String>,
    /// Posts its events and roles would move to, still to be asked when not known to be live.
    #[sqlx(skip)]
    pub reposts: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Asked {
    pub url: String,
    pub answer: Answer,
}

#[derive(Debug, Serialize)]
pub struct DryRun {
    pub status: Status,
    /// Whose turn it is next, and what each answered now.
    pub asked: Vec<Asked>,
    pub affected: Vec<Affected>,
}

/// Where the checks stand, what every missing or gone source hides or would hide, and what
/// the next `ask` posts and as many pages answer. It writes nothing.
pub async fn dry_run(pool: &PgPool, ask: usize) -> Result<DryRun> {
    let control = controls();
    let limit = i64::try_from(ask)?;
    let mut asked = Vec::new();
    for due in listed_due(pool, Kind::Post, limit).await? {
        tokio::time::sleep(Duration::from_secs_f64(control.page_delay_seconds)).await;
        let (answer, _) = ask_post(&due.url).await?;
        asked.push(Asked {
            url: due.url,
            answer,
        });
    }
    let mut robots = Robots::new(USER_AGENT);
    let mut refused = refused_hosts(pool, &control).await?;
    for due in listed_due(pool, Kind::Page, limit).await? {
        let closed = Closed::of(&control, &refused)?;
        if closed.covers(&due.url) {
            continue;
        }
        let answer = match way_in(&mut robots, &due.url, &control, &closed).await {
            Ok(pause) => {
                tokio::time::sleep(pause).await;
                ask_page(&due.url, &control, &closed).await
            }
            Err(answer) => answer,
        };
        if let Answer::Refused { host, why } = &answer {
            refused.push(RefusedHost {
                host: host.clone(),
                why: why.clone(),
                today: true,
            });
        }
        asked.push(Asked {
            url: due.url,
            answer,
        });
    }
    Ok(DryRun {
        status: status(pool, &control).await?,
        asked,
        affected: affected(pool, &control).await?,
    })
}

async fn affected(pool: &PgPool, control: &SourceChecksControl) -> Result<Vec<Affected>> {
    let open = OpenWindow::now();
    let mut all: Vec<Affected> = sqlx::query_as(&format!(
        "WITH clubs AS (SELECT link.url, \
                 array_agg(k.id || ' ' || k.club_name || ' (' || s.slug || ')' ORDER BY k.id) AS names \
             FROM public.clubs k JOIN public.schools s ON s.id = k.school_id \
             CROSS JOIN LATERAL (VALUES (k.club_page::text), (k.discord::text), \
                 ('https://www.instagram.com/' || public.club_handle_key(k.ig) || '/')) AS link(url) \
             WHERE k.status = 'approved' GROUP BY link.url) \
         SELECT c.url, c.state, c.missing_since, \
             ARRAY(SELECT e.id || ' ' || e.title || ' (' || s.slug || ')' FROM public.events e \
                 JOIN public.schools s ON s.id = e.school_id \
                 WHERE e.source_url = c.url AND NOT e.cancelled AND {} ORDER BY e.id) AS events, \
             ARRAY(SELECT p.id || ' ' || p.title || ' (' || s.slug || ')' \
                 FROM public.positions p JOIN public.schools s ON s.id = p.school_id \
                 WHERE p.source_url = c.url AND {} ORDER BY p.id) AS positions, \
             coalesce(clubs.names, '{{}}') AS clubs \
         FROM public.source_checks c LEFT JOIN clubs ON clubs.url = c.url \
         WHERE c.missing_since IS NOT NULL AND c.listed ORDER BY c.missing_since, c.url",
        not_ended_sql(),
        OpenWindow::accepting_sql("p", "$1", "$2"),
    ))
    .bind(open.now)
    .bind(open.cutoff)
    .fetch_all(pool)
    .await?;
    for source in &mut all {
        for lost in still_to_come(pool, &source.url).await? {
            let found = reposts(pool, &source.url, &lost, control).await?;
            source.reposts.extend(found.into_iter().map(|post| {
                let known = if post.known_live { "live" } else { "not asked" };
                format!("{} -> {} ({known})", lost.id, post.url)
            }));
        }
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(status: u16, address: &str, text: &str) -> Answered {
        Answered {
            status,
            address: Url::parse(address).unwrap(),
            text: text.into(),
        }
    }

    fn reads(status: u16, asked: &str, answered: &str) -> Answer {
        page_answer(asked, &page(status, answered, "<title>Games night</title>"))
    }

    #[test]
    fn only_not_found_and_gone_are_misses() {
        let page = "https://calendar.example.edu/event/12";
        assert_eq!(reads(404, page, page), Answer::Missing);
        assert_eq!(reads(410, page, page), Answer::Missing);
        assert_eq!(reads(200, page, page), Answer::Live);
        for status in [429, 500, 503] {
            assert!(
                matches!(reads(status, page, page), Answer::Unclear(_)),
                "{status}"
            );
        }
        let moved = "https://calendar.example.edu/event/12-games-night";
        assert_eq!(reads(200, page, moved), Answer::Live);
    }

    #[test]
    fn a_front_page_or_a_sign_in_page_says_nothing_of_the_page_asked_for() {
        let page = "https://clubs.example.edu/club/chess";
        for instead in [
            "https://clubs.example.edu/",
            "https://clubs.example.edu/webapp/auth/login?next=/club/chess",
            "https://sso.example.edu/cas/login",
            "https://example.edu/Login.aspx",
        ] {
            assert!(
                matches!(reads(200, page, instead), Answer::Unclear(_)),
                "{instead}"
            );
        }
        // Asked for as it is, a front page is a page, and a name is no sign-in page.
        let front = "https://chess.example.com/";
        assert_eq!(reads(200, front, front), Answer::Live);
        let casino = "https://clubs.example.edu/club/casino-night";
        assert_eq!(reads(200, page, casino), Answer::Live);
    }

    #[test]
    fn a_host_that_refuses_or_checks_for_robots_is_named() {
        let asked = "https://club.example/events";
        let host = "www.club.example";
        let led = format!("https://{host}/events");
        for status in [401, 403, 406, 451] {
            assert_eq!(
                reads(status, asked, &led),
                Answer::Refused {
                    host: host.into(),
                    why: format!("HTTP {status}"),
                }
            );
        }
        for (status, text) in [
            (200, "<html><title>Just a moment...</title>"),
            (
                503,
                "<p>Checking your browser before accessing club.example",
            ),
            (405, "<title>Human Verification</title>"),
            (200, "<TITLE>\nAttention Required! | Cloudflare</TITLE>"),
            (202, ""),
        ] {
            assert_eq!(
                page_answer(asked, &page(status, &led, text)),
                Answer::Refused {
                    host: host.into(),
                    why: "robot check".into(),
                },
                "{text}"
            );
        }
        // A form's own captcha and an event's name are no robot check.
        for text in [
            "<title>Contact us</title><div class=\"g-recaptcha\"></div>",
            "<title>Just a Moment: a mindful hour</title>",
        ] {
            assert_eq!(page_answer(asked, &page(200, asked, text)), Answer::Live);
        }
    }

    #[test]
    fn an_entry_closes_its_host_and_only_that() {
        let control = SourceChecksControl {
            hosts_not_asked: [
                "*.closed.example",
                "www.alone.example",
                "part.example/asset/",
            ]
            .map(str::to_owned)
            .to_vec(),
            ..(*controls()).clone()
        };
        let refused = RefusedHost {
            host: "said-no.example".into(),
            why: "HTTP 403".into(),
            today: true,
        };
        let closed = Closed::of(&control, &[refused]).unwrap();
        for url in [
            "https://closed.example",
            "http://a.b.Closed.example:8080/x",
            "https://me@closed.example/",
            "https://alone.example/clubs",
            "https://www.alone.example?x=1",
            "https://part.example/asset/1",
            "https://www.said-no.example/",
        ] {
            assert!(closed.covers(url), "{url}");
        }
        for url in [
            "https://notclosed.example/",
            "https://closed.example.org/",
            "https://open.example/closed.example/",
            "https://open.example?from=www.closed.example",
            "https://sub.alone.example/",
            "https://part.example/clubs",
        ] {
            assert!(!closed.covers(url), "{url}");
        }
    }

    #[test]
    fn discord_is_never_asked() {
        let closed = Closed::of(&controls(), &[]).unwrap();
        for url in [
            "https://discord.gg/chess",
            "https://discord.com/invite/chess",
            "https://discord.com/api/v10/invites/chess",
            "https://discord.com/channels/9/44/101",
            "https://ptb.discord.com/channels/9/44/101",
            "http://www.discordapp.com/invite/chess",
        ] {
            assert!(closed.covers(url), "{url}");
        }
        assert!(!closed.covers("https://example.edu/discord.com/"));
    }

    #[test]
    fn the_guard_believes_a_normal_share_of_misses_and_no_more() {
        let control = controls();
        let hold = |live, missing| Tally { live, missing }.hold(&control);
        // 3 of 90 in the sample of 2027-01-01.
        assert_eq!(hold(87, 3), None);
        assert_eq!(hold(20, 0), Some("too few answers"));
        assert_eq!(hold(0, 0), Some("too few answers"));
        assert_eq!(hold(450, 50), None);
        assert_eq!(hold(440, 60), Some("too many missing"));
        assert_eq!(hold(0, 500), Some("too many missing"));
    }

    #[test]
    fn a_host_broke_when_several_of_its_pages_and_most_of_it_went_missing() {
        let control = controls();
        let broke = |live, missing| Tally { live, missing }.host_broke(&control);
        // All three club pages of a school's directory were 404 on 2027-01-01: too few to tell.
        assert!(!broke(0, 3));
        assert!(broke(0, 5));
        assert!(broke(20, 5));
        assert!(!broke(1400, 30));
    }

    #[test]
    fn a_listed_post_waits_less_than_a_past_events() {
        let control = controls();
        assert_eq!(post_gap(true, &control), Duration::from_secs(90));
        assert_eq!(post_gap(false, &control), Duration::from_secs(180));
    }

    #[test]
    fn a_repost_says_the_same_or_was_filed_under_the_event_it_names() {
        let control = controls();
        let event = Lost {
            role: false,
            id: 7,
            title: "Lunar New Year Gala".into(),
            caption: "Join us for our Lunar New Year Gala on January 30 at the SLC! \
                      Tickets are $20, dinner is included."
                .into(),
        };
        let about = |caption: &str, newer, filed_under_it| {
            let other = OtherPost {
                url: "https://www.instagram.com/p/other/".into(),
                caption: caption.into(),
                newer,
                filed_under_it,
                known_live: false,
            };
            is_about(&event, &other, &control)
        };
        let corrected = "Join us for our Lunar New Year Gala on January 31 at the SLC! \
                         Tickets are $20, dinner is included.";
        assert!(about(corrected, true, false));
        // Before the event's own post, the same words were about another night.
        assert!(!about(corrected, false, false));
        // Another wording counts only from the post the reader filed under the event.
        let reminder = "TWO DAYS LEFT until the Lunar New Year gala, see you there";
        assert!(!about(reminder, true, false));
        assert!(about(reminder, false, true));
        assert!(!about(
            "Our general meeting is on Monday at the SLC!",
            true,
            true
        ));
        assert!(!about("", true, true));
        // A few words everybody uses tell nothing.
        let weekly = "General meeting tonight!";
        let short = Lost {
            caption: weekly.into(),
            ..event
        };
        let next = OtherPost {
            url: String::new(),
            caption: weekly.into(),
            newer: true,
            filed_under_it: false,
            known_live: true,
        };
        assert!(!is_about(&short, &next, &control));
    }
}

#[cfg(test)]
mod database_tests {
    use chrono::TimeDelta;
    use serde_json::{Value, json};
    use uuid::Uuid;

    use super::*;
    use crate::api::AppState;
    use crate::api::test_database::{database, get};
    use crate::ingestion::database_tests::{instagram_post, school};
    use crate::settings::{Settings, test_settings};

    /// A school of its own, and enough sources that answered for its misses to be believed.
    async fn setting(db: &PgPool) -> (i32, String, AppState) {
        sqlx::query(
            "INSERT INTO public.source_checks (url, kind, asked_at, live_at) \
             SELECT 'https://' || gen_random_uuid() || '.example/', kind, now(), now() \
             FROM unnest(ARRAY['post', 'account', 'page']) AS kind, generate_series(1, 300)",
        )
        .execute(db)
        .await
        .unwrap();
        let (id, slug) = school(db).await;
        let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
        let state = AppState::new(settings, db.clone(), None).unwrap();
        (id, slug, state)
    }

    /// An event from `url` that starts `days` from now.
    async fn event(db: &PgPool, school: i32, title: &str, url: &str, by: &str, days: i64) -> i64 {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO public.events (title, location, club, school_id, source_url, \
                 ingestion_source, added_at) \
             VALUES ($1, 'SLC', 'Chess Club', $2, $3, $4, now() - interval '30 days') \
             RETURNING id",
        )
        .bind(title)
        .bind(school)
        .bind(url)
        .bind(by)
        .fetch_one(db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO public.event_dates (event_id, dtstart_utc) VALUES ($1, $2)")
            .bind(id)
            .bind(Utc::now() + TimeDelta::days(days))
            .execute(db)
            .await
            .unwrap();
        i64::from(id)
    }

    async fn club(db: &PgPool, school: i32, page: &str, ig: &str) -> i32 {
        sqlx::query_scalar(
            "INSERT INTO public.clubs (club_name, school_id, status, club_page, ig) \
             VALUES ($1, $2, 'approved', $3, $4) RETURNING id",
        )
        .bind(format!("Chess Club {school}"))
        .bind(school)
        .bind(page)
        .bind(ig)
        .fetch_one(db)
        .await
        .unwrap()
    }

    async fn role(db: &PgPool, school: i32, club: i32, url: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO public.positions (club_id, school_id, title, description, position_type, \
                 source_url, added_at) \
             VALUES ($1, $2, 'Treasurer', 'Keeps the books.', 'executive', $3, \
                 now() - interval '30 days') RETURNING id",
        )
        .bind(club)
        .bind(school)
        .bind(url)
        .fetch_one(db)
        .await
        .unwrap()
    }

    async fn post_of(
        db: &PgPool,
        school: i32,
        url: &str,
        owner: &str,
        caption: &str,
        note: &str,
        days_ago: i64,
    ) {
        let post = json!({
            "ownerUsername": owner,
            "caption": caption,
            "timestamp": Utc::now() - TimeDelta::days(days_ago),
        });
        sqlx::query(
            "INSERT INTO public.ingestion_items (source_url, school_id, source, status, post, result_note) \
             VALUES ($1, $2, 'instagram', 'done', $3, $4)",
        )
        .bind(url)
        .bind(school)
        .bind(post)
        .bind(note)
        .execute(db)
        .await
        .unwrap();
    }

    /// As if everything about `url` had happened `hours` earlier.
    async fn earlier(db: &PgPool, url: &str, hours: i32) {
        sqlx::query(
            "UPDATE public.source_checks SET asked_at = asked_at - make_interval(hours => $2), \
                 live_at = live_at - make_interval(hours => $2), \
                 missing_since = missing_since - make_interval(hours => $2) WHERE url = $1",
        )
        .bind(url)
        .bind(hours)
        .execute(db)
        .await
        .unwrap();
    }

    async fn answered(db: &PgPool, kind: Kind, url: &str, answer: Answer) -> Outcome {
        record(db, kind, url, true, &answer).await.unwrap()
    }

    /// Ask twice, a day apart: both times it is not there.
    async fn lose(db: &PgPool, kind: Kind, url: &str) -> Outcome {
        assert_eq!(
            answered(db, kind, url, Answer::Missing).await,
            Outcome::Missing
        );
        earlier(db, url, 24).await;
        answered(db, kind, url, Answer::Missing).await
    }

    fn ids(list: &Value) -> Vec<i64> {
        let items = list["items"].as_array().unwrap();
        items
            .iter()
            .map(|item| item["id"].as_i64().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_source_is_gone_after_two_misses_hours_apart_and_comes_back_by_itself() {
        let Some(db) = database() else { return };
        let (school, slug, state) = setting(&db).await;
        let url = instagram_post();
        let event = event(&db, school, "Chess Night", &url, "instagram_scraper", 2).await;
        let club = club(&db, school, "", "chess").await;
        let role = role(&db, school, club, &url).await;
        let feed = format!("/events/?school={slug}");
        let roles = format!("/positions/?school={slug}");
        let shown = async || {
            (
                ids(&get(&state, &feed).await),
                ids(&get(&state, &roles).await),
            )
        };
        let there = (vec![event], vec![role]);

        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Missing).await,
            Outcome::Missing
        );
        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Missing).await,
            Outcome::Missing
        );
        assert_eq!(shown().await, there, "missing, but not for twelve hours");
        earlier(&db, &url, 13).await;
        let refused = Answer::Unclear("a page that tells nothing".into());
        assert_eq!(
            answered(&db, Kind::Post, &url, refused).await,
            Outcome::Kept
        );
        assert_eq!(
            shown().await,
            there,
            "an answer that tells nothing is no miss"
        );

        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Missing).await,
            Outcome::Gone
        );
        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Missing).await,
            Outcome::Kept
        );
        assert_eq!(shown().await, (vec![], vec![]));
        let page = get(&state, &format!("/events/{event}")).await;
        assert_eq!(page["source_gone"], true);
        assert_eq!(page["cancelled"], false);
        assert_eq!(page["source_url"], url.as_str());
        let closed = get(&state, &format!("/positions/{role}")).await;
        assert_eq!(closed["source_gone"], true);
        // Whoever saved it still has it.
        let saved = get(&state, &format!("{feed}&ids={event}")).await;
        assert_eq!(ids(&saved), [event]);

        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Live).await,
            Outcome::Back
        );
        assert_eq!(shown().await, there);
        let page = get(&state, &format!("/events/{event}")).await;
        assert_eq!(page["source_gone"], false);
    }

    #[tokio::test]
    async fn a_private_account_says_nothing_and_ends_a_run_of_misses() {
        let Some(db) = database() else { return };
        setting(&db).await;
        let url = instagram_post();
        answered(&db, Kind::Post, &url, Answer::Missing).await;
        earlier(&db, &url, 24).await;
        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Private).await,
            Outcome::Kept
        );
        // The next miss is a first one again.
        assert_eq!(
            answered(&db, Kind::Post, &url, Answer::Missing).await,
            Outcome::Missing
        );
    }

    #[tokio::test]
    async fn what_a_person_put_up_and_what_is_over_stay_listed_without_the_link() {
        let Some(db) = database() else { return };
        let (school, slug, state) = setting(&db).await;
        let url = instagram_post();
        let by_hand = event(&db, school, "Open Day", &url, "manual", 2).await;
        let over = event(&db, school, "Chess Night", &url, "instagram_scraper", -3).await;
        assert_eq!(lose(&db, Kind::Post, &url).await, Outcome::Gone);
        assert_eq!(
            ids(&get(&state, &format!("/events/?school={slug}")).await),
            [by_hand]
        );
        let past = get(&state, &format!("/events/?school={slug}&include_past=true")).await;
        let items = past["items"].as_array().unwrap();
        assert!(ids(&past).contains(&over), "{past}");
        assert!(
            items.iter().all(|item| item["source_gone"] == true),
            "{past}"
        );
    }

    #[tokio::test]
    async fn a_host_whose_pages_all_went_missing_is_not_believed() {
        let Some(db) = database() else { return };
        setting(&db).await;
        let control = controls();
        let host = format!("{}.example", Uuid::new_v4().simple());
        let pages: Vec<String> = (0..control.guard_host_missing)
            .map(|page| format!("https://{host}/event/{page}"))
            .collect();
        for page in &pages {
            answered(&db, Kind::Page, page, Answer::Missing).await;
            earlier(&db, page, 24).await;
        }
        for page in &pages {
            assert_eq!(
                answered(&db, Kind::Page, page, Answer::Missing).await,
                Outcome::Held
            );
        }
        let broken = broken_hosts(&db, &control).await.unwrap();
        assert!(
            broken.iter().any(|broken| broken.host == host),
            "{broken:?}"
        );
        // One alone on its host is.
        let alone = format!("https://{}.example/event", Uuid::new_v4().simple());
        assert_eq!(lose(&db, Kind::Page, &alone).await, Outcome::Gone);
    }

    #[tokio::test]
    async fn the_sweeps_grid_shows_what_is_there_and_what_to_ask_about() {
        let Some(db) = database() else { return };
        let (school, slug, _) = setting(&db).await;
        let handle = format!("chess{school}");
        let [shown, hidden, old] = [instagram_post(), instagram_post(), instagram_post()];
        for (url, days_ago) in [(&shown, 2), (&hidden, 3), (&old, 30)] {
            event(&db, school, "Chess Night", url, "instagram_scraper", 2).await;
            post_of(&db, school, url, &handle, "Chess night", "", days_ago).await;
        }
        let grid = |url: &str, days_ago| GridPost {
            url: url.to_owned(),
            posted_at: Some(Utc::now() - TimeDelta::days(days_ago)),
            caption: String::new(),
        };
        let posts = [grid(&shown, 2), grid(&instagram_post(), 9)];
        seen_on_profile(&db, &handle, &slug, &posts).await.unwrap();

        let due = async || -> Vec<String> {
            let all = listed_due(&db, Kind::Post, i64::MAX).await.unwrap();
            all.into_iter()
                .map(|due| due.url)
                .filter(|url| [&shown, &hidden, &old].contains(&url))
                .collect()
        };
        // The one the grid should hold goes first, the one it shows needs no request.
        assert_eq!(due().await, [hidden.clone(), old.clone()]);

        // It is asked, and the next grid does not make it due again.
        answered(&db, Kind::Post, &hidden, Answer::Live).await;
        seen_on_profile(&db, &handle, &slug, &posts).await.unwrap();
        assert_eq!(due().await, std::slice::from_ref(&old));

        // A post that was gone is back once the grid shows it.
        assert_eq!(lose(&db, Kind::Post, &old).await, Outcome::Gone);
        seen_on_profile(&db, &handle, &slug, &[grid(&old, 30)])
            .await
            .unwrap();
        let state: String =
            sqlx::query_scalar("SELECT state FROM public.source_checks WHERE url = $1")
                .bind(&old)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(state, "live");
    }

    #[tokio::test]
    async fn an_event_follows_the_repost_of_its_club() {
        let Some(db) = database() else { return };
        let (school, slug, state) = setting(&db).await;
        let handle = format!("chess{school}");
        let [first, again, other] = [instagram_post(), instagram_post(), instagram_post()];
        let id = event(
            &db,
            school,
            "Winter Chess Open",
            &first,
            "instagram_scraper",
            9,
        )
        .await;
        let caption = "Winter Chess Open: January 30, 6 pm in the SLC, all levels welcome";
        post_of(&db, school, &first, &handle, caption, "listed", 4).await;
        post_of(
            &db,
            school,
            &again,
            &handle,
            &format!("{caption} (new room)"),
            "",
            2,
        )
        .await;
        post_of(&db, school, &other, &handle, "Our weekly meeting", "", 1).await;
        for url in [&again, &other] {
            answered(&db, Kind::Post, url, Answer::Live).await;
        }
        let gone = lose(&db, Kind::Post, &first).await;
        assert_eq!(gone, Outcome::Gone);
        let page = get(&state, &format!("/events/{id}")).await;
        assert_eq!(page["source_url"], again.as_str());
        assert_eq!(page["source_gone"], false);
        assert_eq!(
            page["last_source_changed_at"],
            Value::Null,
            "no alert is sent"
        );
        assert_eq!(
            ids(&get(&state, &format!("/events/?school={slug}")).await),
            [id]
        );
    }

    #[tokio::test]
    async fn what_is_hidden_follows_the_repost_that_comes_later() {
        let Some(db) = database() else { return };
        let (school, slug, state) = setting(&db).await;
        let handle = format!("chess{school}");
        let [first, again] = [instagram_post(), instagram_post()];
        let id = event(
            &db,
            school,
            "Winter Chess Open",
            &first,
            "instagram_scraper",
            9,
        )
        .await;
        let club = club(&db, school, "", &handle).await;
        let role = role(&db, school, club, &first).await;
        post_of(
            &db,
            school,
            &first,
            &handle,
            "Winter Chess Open, and we need a treasurer",
            "",
            4,
        )
        .await;
        assert_eq!(lose(&db, Kind::Post, &first).await, Outcome::Gone);
        let feed = format!("/events/?school={slug}");
        let roles = format!("/positions/?school={slug}");
        assert!(ids(&get(&state, &feed).await).is_empty());
        assert!(ids(&get(&state, &roles).await).is_empty());

        // The reader finds both listed already and changes nothing.
        let note = format!("already listed as event {id} and position {role}");
        post_of(
            &db,
            school,
            &again,
            &handle,
            "NEW DATE! Winter chess open. Treasurer wanted",
            &note,
            0,
        )
        .await;
        post_read(&db, &again).await;
        assert_eq!(ids(&get(&state, &feed).await), [id]);
        assert_eq!(ids(&get(&state, &roles).await), [role]);
        let moved = get(&state, &format!("/positions/{role}")).await;
        assert_eq!(moved["source_url"], again.as_str());
    }

    #[tokio::test]
    async fn a_club_keeps_its_page_without_the_links_that_lead_nowhere() {
        let Some(db) = database() else { return };
        let (school, slug, state) = setting(&db).await;
        let handle = format!("chess{school}");
        let page = format!("https://{slug}.example/chess");
        let id = club(&db, school, &page, &handle).await;
        let read = format!("/clubs/{id}");
        assert_eq!(get(&state, &read).await["gone_links"], json!([]));

        assert_eq!(
            account_missing(&db, &handle).await.unwrap(),
            Outcome::Missing
        );
        earlier(&db, &account_url(&handle), 24).await;
        assert_eq!(account_missing(&db, &handle).await.unwrap(), Outcome::Gone);
        assert_eq!(lose(&db, Kind::Page, &page).await, Outcome::Gone);
        let club = get(&state, &read).await;
        assert_eq!(club["gone_links"], json!(["club_page", "ig"]));
        assert_eq!(club["ig"], handle.as_str());

        // A post of the club names its new handle, which the report then gives.
        let post = instagram_post();
        post_of(&db, school, &post, &handle, "Chess", "listed", 2).await;
        note_rename(&db, &post, "chess.new").await.unwrap();
        let report = dry_run(&db, 0).await.unwrap();
        let gone = report.status.gone_accounts;
        let account = gone
            .iter()
            .find(|account| account.handle == handle)
            .unwrap();
        assert_eq!(account.note.as_deref(), Some("renamed to @chess.new"));
        let named = format!("{id} Chess Club {school} ({slug})");
        let affected = report
            .affected
            .iter()
            .filter(|source| source.clubs.contains(&named));
        assert_eq!(affected.count(), 2);

        seen_on_profile(&db, &handle, &slug, &[]).await.unwrap();
        assert_eq!(get(&state, &read).await["gone_links"], json!(["club_page"]));
    }

    #[tokio::test]
    async fn listed_sources_are_asked_twice_a_week_soonest_first_and_past_ones_after() {
        let Some(db) = database() else { return };
        let (school, _, _) = setting(&db).await;
        let host = format!("https://{}.example", Uuid::new_v4().simple());
        let page = |name: &str| format!("{host}/{name}");
        event(&db, school, "Later", &page("later"), "directory", 9).await;
        event(&db, school, "Soon", &page("soon"), "directory", 1).await;
        event(&db, school, "Over", &page("over"), "directory", -9).await;
        let club = club(&db, school, &page("club"), "").await;
        role(&db, school, club, &page("role")).await;
        let of_host = |due: Vec<Due>| -> Vec<String> {
            due.into_iter()
                .map(|due| due.url)
                .filter(|url| url.starts_with(&host))
                .collect()
        };
        let listed = async || of_host(listed_due(&db, Kind::Page, i64::MAX).await.unwrap());
        let past = async || of_host(past_due(&db, Kind::Page, i64::MAX).await.unwrap());
        // The page of one listed just now was read then.
        let new = event(&db, school, "New", &page("new"), "directory", 1).await;
        sqlx::query("UPDATE public.events SET added_at = now() WHERE id = $1")
            .bind(i32::try_from(new).unwrap())
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(listed().await, ["soon", "later", "club", "role"].map(page));
        assert_eq!(past().await, [page("over")]);

        for name in ["soon", "later", "club", "role", "over"] {
            answered(&db, Kind::Page, &page(name), Answer::Live).await;
        }
        assert!(listed().await.is_empty());
        assert!(past().await.is_empty());
        for name in ["soon", "over"] {
            earlier(&db, &page(name), controls().recheck_hours).await;
        }
        assert_eq!(listed().await, [page("soon")]);
        assert!(
            past().await.is_empty(),
            "a past event's source is asked much later"
        );

        // One missing once is asked again before its turn.
        answered(&db, Kind::Page, &page("later"), Answer::Missing).await;
        earlier(&db, &page("later"), controls().confirm_after_hours).await;
        assert_eq!(listed().await, ["later", "soon"].map(page));
    }

    #[tokio::test]
    async fn a_closed_site_is_never_due() {
        let Some(db) = database() else { return };
        let (school, _, _) = setting(&db).await;
        let name = Uuid::new_v4().simple().to_string();
        let addresses = [
            format!("https://discord.gg/{name}"),
            format!("https://discord.com/channels/9/{name}"),
            format!("https://www.instagram.com/reel/{name}/"),
            format!("https://{name}.campuslabs.com/engage/event/1"),
            format!("https://clubs.wusa.ca/events/{name}"),
            format!("https://isaw.clubs.wusa.ca/{name}"),
            format!("https://open.example/{name}"),
        ];
        for address in &addresses {
            event(&db, school, "Soon", address, "directory", 1).await;
            event(
                &db,
                school,
                "Over",
                &format!("{address}?over"),
                "directory",
                -9,
            )
            .await;
        }
        let of_these = |due: Vec<Due>| -> Vec<String> {
            due.into_iter()
                .map(|due| due.url)
                .filter(|url| url.contains(&name))
                .collect()
        };
        let open = &addresses[6];
        let listed = listed_due(&db, Kind::Page, i64::MAX).await.unwrap();
        assert_eq!(of_these(listed), std::slice::from_ref(open));
        let past = past_due(&db, Kind::Page, i64::MAX).await.unwrap();
        assert_eq!(of_these(past), [format!("{open}?over")]);

        // Nor does it count as waiting. Other tests have a few pages due.
        for number in 0..200 {
            let address = format!("https://discord.gg/{name}-{number}");
            event(&db, school, "Soon", &address, "directory", 1).await;
        }
        let (due, _) = backlog(&db, Kind::Page, &controls()).await.unwrap();
        assert!(due < 200, "{due}");
    }

    #[tokio::test]
    async fn a_host_that_refused_is_left_alone_for_its_days_and_named() {
        let Some(db) = database() else { return };
        let (school, _, _) = setting(&db).await;
        let control = controls();
        let host = format!("{}.example", Uuid::new_v4().simple());
        let page = |name: &str| format!("https://{host}/{name}");
        for (name, days) in [("first", 1), ("second", 2), ("over", -9)] {
            event(&db, school, name, &page(name), "directory", days).await;
        }
        let due = async || -> Vec<String> {
            let mut due = listed_due(&db, Kind::Page, i64::MAX).await.unwrap();
            due.extend(past_due(&db, Kind::Page, i64::MAX).await.unwrap());
            let of_host = due.into_iter().map(|due| due.url);
            of_host.filter(|url| url.contains(&host)).collect()
        };
        assert_eq!(due().await, ["first", "second", "over"].map(page));

        let why = "HTTP 403".to_owned();
        let refused = Answer::Refused {
            host: format!("www.{host}"),
            why,
        };
        answered(&db, Kind::Page, &page("first"), refused).await;
        assert!(due().await.is_empty());
        let named = status(&db, &control).await.unwrap().refused_hosts;
        let named: Vec<_> = named
            .iter()
            .filter(|refused| refused.host.ends_with(&host))
            .map(|refused| (refused.why.as_str(), refused.today))
            .collect();
        assert_eq!(named, [("HTTP 403", true)]);

        // The round that had its other pages in hand asks none of them.
        let rest = vec![Due {
            url: page("second"),
            listed: true,
        }];
        check_host(&db, &control, &Stop::default(), rest)
            .await
            .unwrap();
        let asked: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM public.source_checks WHERE url = $1)")
                .bind(page("second"))
                .fetch_one(&db)
                .await
                .unwrap();
        assert!(!asked);

        earlier(&db, &page("first"), control.refused_host_days * 24 - 1).await;
        assert!(due().await.is_empty());
        earlier(&db, &page("first"), 2).await;
        assert_eq!(due().await, ["first", "second", "over"].map(page));

        // Asked again and only missing, it is no longer closed.
        answered(&db, Kind::Page, &page("first"), Answer::Missing).await;
        assert_eq!(due().await, ["second", "over"].map(page));
    }
}
