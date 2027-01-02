//! The logged-out post sweep: every followed club's newest posts, read on a schedule, and
//! those of a new school's listed clubs until its account follows its first
//! (`public.instagram_swept_accounts` says which accounts are read, for every query here).
//!
//! Instagram's daily digest carries about two thirds of a school's posts and its bell
//! pushes almost none (2026-11-28 audit: Berkeley's sampled clubs 1 post in 8 seen), so
//! every account a school that is not hidden follows has its public profile rendered
//! logged out (`fetch::fetch_profile_posts`, the same Lightpanda render the club logos
//! use), digest or not, and each post since its last read joins the ingestion queue like
//! a notified post. The digest stays the fast path: a post it already queued keeps its
//! row (`ingestion_items.source_url` is unique), so nothing is ingested twice.
//!
//! Every setting is in `controlbox/post_sweep.json`, which the processor reads live
//! (`controlbox::post_sweep`), so the ramp and the schedule are tuned without a restart.
//!
//! How often a handle is read follows how recently it posts, by the newest post its last
//! read saw (`schedule`; older or none, `dormant_read_every_hours`); each read stores that
//! and when the handle is due next in `public.instagram_post_sweep`. Within a school, handles
//! never read go first, then the most overdue, and the schools share the reads in proportion
//! to how many handles each has due. A page Lightpanda did not render is
//! due again after `failed_retry_hours`, and a page with no profile while Instagram serves
//! others (private, gone, or seen only logged in) waits like a dormant one. The list is
//! built again every `relist_minutes`, and a refused read is given back to be read first
//! once reads resume.
//!
//! What a read shows of the sources Wat2Do lists goes to `source_checks`: which of its
//! listed posts are in the grid, which should be and are not, and whether the account is
//! still there.
//!
//! Every post a read sees in its window is remembered once, with when the sweep first saw
//! it (`public.instagram_post_sweep_sightings`), and every hour's reads, outcomes and
//! refusals are counted (`public.instagram_post_sweep_hours`), so the maintenance report
//! can tell how many of the posts Instagram's notifications brought the sweep had found,
//! and how much sooner or later.
//!
//! [`Lanes`] walks the ramp (`steps`, slowest first, each a number of lanes reading one
//! Lightpanda at a time and `read_delay_seconds` apart): a step down after
//! `spike_refusals` refusals within `spike_hours` since the last change, a step up after
//! `calm_hours` with at most `calm_refusals`. Whatever the step, read starts across every
//! lane are kept a minute divided by `max_reads_per_minute` apart. Its state (the step,
//! the last change, recent refusals) is kept in `post_sweep.json` in the ingestion state
//! directory, where the watchdog reads it too.
//!
//! The night pass (`night`, all day but a quarter of an hour since 2027-01-01, 09:00 to
//! 08:45 Toronto time, because Instagram had refused reads for hours on end at a quicker
//! pace; about 8,550 reads, so quiet clubs wait about four days): inside the window every
//! followed handle not read since the window began is due whatever its schedule (a page
//! that did not render still waits `failed_retry_hours`; a club whose newest post is
//! older than `quiet_after_days` is due every `quiet_every_nights` nights, 2026-12-26,
//! since every club no longer fits in one night), school by school, the school
//! whose wat2do account has the most followers first (latest
//! `instagram_account_snapshots` row; a school with none goes last), and within a school
//! by how recently a handle posts (the first `unknown_after_tiers` schedule tiers, then
//! handles whose newest post is unknown, then the other tiers, then dormant ones), oldest
//! read first. From `active_again_at` on, the clubs that posted most recently go before
//! everything else until each was read once more (2026-12-31: read only at the end of the
//! night, half of their posts waited over 15 hours). The lanes walk the night's own ramp
//! under its own ceiling: each night starts on its `start_step`, steps down on the day's
//! spike rule and up after the night's `calm_hours`. The day's step is kept as it was and
//! resumes at the window's end, counting refusals only from then on. `night.enabled` false
//! turns it off within seconds.

use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::Result;
use chrono::{DateTime, MappedLocalTime, NaiveDate, NaiveTime, TimeDelta, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use super::club_logos::normalize_handle;
use super::fetch::{Grid, GridPost, fetch_profile_posts, profile_renderer, serves_profiles};
use super::items::{queue_instagram, shortcode};
use super::older_posts::{may_name_its_day_on_the_poster, may_still_come};
use super::source_checks;
use crate::controlbox::{
    INGESTION, PostSweepControl, PostSweepNight, PostSweepStep, post_sweep as controls,
};
use crate::time_zones::Tz;

/// The most lanes the processor starts for the sweep; a step's lanes past the current
/// one's wait (`controlbox/post_sweep.json` `steps` and `night.steps` allow at most this
/// many).
pub const MAX_LANES: usize = 16;

/// About how long one Lightpanda profile render takes, for the night plan's estimate.
pub const RENDER_SECONDS: f64 = 5.0;

/// The night window `now` is in, as its start and end; None outside it or when the night
/// pass is off. The window is Toronto wall-clock time and may wrap past midnight.
pub fn night_window(
    night: &PostSweepNight,
    now: DateTime<Utc>,
) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
    if !night.enabled {
        return None;
    }
    let (start, end) = (clock(&night.start)?, clock(&night.end)?);
    let today = now.with_timezone(&Tz::AMERICA_TORONTO).date_naive();
    [today.pred_opt()?, today].into_iter().find_map(|day| {
        let begins = toronto(day, start)?;
        let ends = toronto(if end <= start { day.succ_opt()? } else { day }, end)?;
        (begins <= now && now < ends).then_some((begins, ends))
    })
}

/// The next night window that starts after `now` (or the one `now` is in), for the plan.
pub fn coming_night(
    night: &PostSweepNight,
    now: DateTime<Utc>,
) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
    let (start, end) = (clock(&night.start)?, clock(&night.end)?);
    let today = now.with_timezone(&Tz::AMERICA_TORONTO).date_naive();
    [today.pred_opt()?, today, today.succ_opt()?]
        .into_iter()
        .find_map(|day| {
            let begins = toronto(day, start)?;
            let ends = toronto(if end <= start { day.succ_opt()? } else { day }, end)?;
            (now < ends).then_some((begins, ends))
        })
}

/// When the night that began at `since` reads the most recent posters once more
/// (`active_again_at`); None before that time, or without one.
pub fn active_again_since(
    night: &PostSweepNight,
    since: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let time = clock(night.active_again_at.as_ref()?)?;
    let day = since.with_timezone(&Tz::AMERICA_TORONTO).date_naive();
    [day, day.succ_opt()?]
        .into_iter()
        .filter_map(|day| toronto(day, time))
        .find(|at| *at >= since)
        .filter(|at| *at <= now)
}

/// "HH:MM".
fn clock(text: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(text, "%H:%M").ok()
}

/// A Toronto wall-clock time as an instant: in a fall-back fold the first of the two, in a
/// spring-forward gap the hour after.
fn toronto(day: NaiveDate, time: NaiveTime) -> Option<DateTime<Utc>> {
    let local = day.and_time(time);
    let instant = match Tz::AMERICA_TORONTO.from_local_datetime(&local) {
        MappedLocalTime::Single(at) | MappedLocalTime::Ambiguous(at, _) => at,
        MappedLocalTime::None => Tz::AMERICA_TORONTO
            .from_local_datetime(&(local + TimeDelta::hours(1)))
            .earliest()?,
    };
    Some(instant.with_timezone(&Utc))
}

/// The ramp the lanes walk: the day's, or the night's inside the night window.
#[derive(Debug, Clone, PartialEq)]
pub struct Ramp {
    pub steps: Vec<PostSweepStep>,
    pub start_step: usize,
    pub max_reads_per_minute: f64,
    pub spike_refusals: usize,
    pub spike_hours: f64,
    pub calm_hours: f64,
    pub calm_refusals: usize,
}

impl Ramp {
    pub fn day(control: &PostSweepControl) -> Self {
        Self {
            steps: control.steps.clone(),
            start_step: control.start_step,
            max_reads_per_minute: control.max_reads_per_minute,
            spike_refusals: control.spike_refusals,
            spike_hours: control.spike_hours,
            calm_hours: control.calm_hours,
            calm_refusals: control.calm_refusals,
        }
    }

    pub fn night(control: &PostSweepControl, night: &PostSweepNight) -> Self {
        Self {
            steps: night.steps.clone(),
            start_step: night.start_step,
            max_reads_per_minute: night.max_reads_per_minute,
            calm_hours: night.calm_hours,
            ..Self::day(control)
        }
    }

    /// The highest step.
    fn top(&self) -> usize {
        self.steps.len().saturating_sub(1)
    }

    /// Step `index`, or the top one past the ramp's end (the steps were shortened live).
    pub fn step(&self, index: usize) -> PostSweepStep {
        self.steps[index.min(self.top())]
    }

    /// The least time between two read starts, across every lane.
    pub fn start_gap(&self) -> Duration {
        Duration::from_secs_f64(60.0 / self.max_reads_per_minute)
    }

    /// About how many profiles a minute step `index` reads, under the ceiling.
    pub fn reads_per_minute(&self, index: usize) -> f64 {
        let step = self.step(index);
        (step.lanes as f64 * 60.0 / (RENDER_SECONDS + step.read_delay_seconds))
            .min(self.max_reads_per_minute)
    }
}

/// A followed handle due a read, with what its last read saw.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Due {
    pub handle: String,
    pub school: String,
    pub read_at: Option<DateTime<Utc>>,
    pub newest_post_at: Option<DateTime<Utc>>,
}

/// How a handle's read went, when Instagram did not refuse it.
#[derive(Debug, PartialEq)]
pub enum Read {
    /// Its profile rendered: the newest post in its grid, and how many posts were new.
    Profile {
        newest_post_at: Option<DateTime<Utc>>,
        queued: usize,
    },
    /// Its page showed no profile while the control profile rendered.
    NoPublicProfile,
    /// Lightpanda did not render its page.
    NotRendered,
}

impl Read {
    fn outcome(&self) -> &'static str {
        match self {
            Self::Profile { .. } => "read",
            Self::NoPublicProfile => "no_profile",
            Self::NotRendered => "not_rendered",
        }
    }
}

#[derive(Default)]
pub struct PostSweep {
    /// In reading order.
    waiting: VecDeque<Due>,
    /// Taken by a lane and not yet recorded, so a relist never hands them out twice.
    in_flight: HashSet<String>,
    listed_at: Option<Instant>,
    renderer_missing_logged: bool,
    /// The earliest the next read may start, across every lane.
    next_start: Option<Instant>,
    /// The night window the list was built for (its start), None for the day's list: the
    /// list is built again as soon as the window opens or closes.
    listed_night: Option<DateTime<Utc>>,
}

impl PostSweep {
    /// The next handle due a read; None when none is.
    pub async fn take_next(&mut self, pool: &PgPool) -> Result<Option<Due>> {
        if !profile_renderer().is_file() {
            if !self.renderer_missing_logged {
                tracing::warn!(renderer = %profile_renderer().display(), "post sweep waits: the profile renderer is not installed");
                self.renderer_missing_logged = true;
            }
            return Ok(None);
        }
        let backoff = Duration::from_secs(INGESTION.retry_backoff_seconds);
        let control = controls();
        let relist = Duration::from_secs(control.relist_minutes * 60);
        let night = control
            .night
            .as_ref()
            .and_then(|night| night_window(night, Utc::now()))
            .map(|(start, _)| start);
        if night != self.listed_night
            || self.listed_at.is_none_or(|listed| {
                listed.elapsed() >= relist
                    || (self.waiting.is_empty() && listed.elapsed() >= backoff)
            })
        {
            self.listed_at = Some(Instant::now());
            self.listed_night = night;
            let in_flight = &self.in_flight;
            let due = match night {
                Some(since) => night_due_handles(pool, since).await?,
                None => due_handles(pool).await?,
            };
            self.waiting = due
                .into_iter()
                .filter(|due| !in_flight.contains(&due.handle))
                .collect();
            if !self.waiting.is_empty() {
                tracing::info!(
                    handles = self.waiting.len(),
                    night = night.is_some(),
                    "Post sweep: handles due"
                );
            }
        }
        let Some(due) = self.waiting.pop_front() else {
            return Ok(None);
        };
        self.in_flight.insert(due.handle.clone());
        Ok(Some(due))
    }

    /// The read was refused or failed: the handle goes back to the front, due as before.
    pub fn give_back(&mut self, due: Due) {
        self.in_flight.remove(&due.handle);
        self.waiting.push_front(due);
    }

    /// The read is recorded.
    pub fn done(&mut self, handle: &str) {
        self.in_flight.remove(handle);
    }

    /// When a read taken at `now` may start: at least `gap` after the start reserved
    /// before it, so every lane together stays under `max_reads_per_minute`.
    pub fn reserve_start(&mut self, now: Instant, gap: Duration) -> Instant {
        let start = self.next_start.map_or(now, |next| next.max(now));
        self.next_start = Some(start + gap);
        start
    }
}

/// Read one handle's grid and queue its posts since its last read for its school. An
/// error that is `FetchBlocked` (`club_logos::is_blocked`) is Instagram refusing reads.
pub async fn read_handle(pool: &PgPool, due: &Due) -> Result<Read> {
    let posts = match fetch_profile_posts(&due.handle).await {
        Ok(Some(grid)) => {
            source_checks::read_by_sweep(pool, &due.handle, &due.school, &grid).await;
            match grid {
                Grid::Posts(posts) => posts,
                Grid::Gone => Vec::new(),
            }
        }
        Ok(None) => return Ok(Read::NotRendered),
        // Instagram serves profiles: only this handle has none to show logged out.
        Err(_) if serves_profiles().await => return Ok(Read::NoPublicProfile),
        Err(blocked) => return Err(anyhow::Error::new(blocked)),
    };
    let now = Utc::now();
    let seen = posts_since(&posts, window_start(due.read_at, now));
    if !seen.is_empty() {
        remember_sightings(pool, &due.handle, &seen).await?;
    }
    let older = older_posts_to_come(&posts, due.read_at, now);
    let urls: Vec<String> = seen
        .into_iter()
        .chain(older)
        .map(|post| post.url.clone())
        .collect();
    let queued = if urls.is_empty() {
        0
    } else {
        queue_instagram(pool, &urls, &due.school).await?
    };
    Ok(Read::Profile {
        newest_post_at: posts.iter().filter_map(|post| post.posted_at).max(),
        queued,
    })
}

/// Remember when the sweep first saw each of `posts` (a post seen before keeps its time).
pub async fn remember_sightings(pool: &PgPool, handle: &str, posts: &[&GridPost]) -> Result<()> {
    let (codes, posted): (Vec<&str>, Vec<Option<DateTime<Utc>>>) = posts
        .iter()
        .filter_map(|post| shortcode(&post.url).map(|code| (code, post.posted_at)))
        .unzip();
    sqlx::query(
        "INSERT INTO public.instagram_post_sweep_sightings (shortcode, handle, posted_at) \
         SELECT code, $2, posted FROM unnest($1::text[], $3::timestamptz[]) AS post(code, posted) \
         ON CONFLICT (shortcode) DO NOTHING",
    )
    .bind(&codes)
    .bind(handle)
    .bind(&posted)
    .execute(pool)
    .await?;
    Ok(())
}

/// Count one more of `column` (with `queued` new posts) in this hour's tally.
async fn tally(pool: &PgPool, column: &'static str, queued: usize) -> Result<()> {
    let query = format!(
        "INSERT INTO public.instagram_post_sweep_hours (hour, {column}, queued) \
         VALUES (date_trunc('hour', now()), 1, $1) \
         ON CONFLICT (hour) DO UPDATE SET \
           {column} = public.instagram_post_sweep_hours.{column} + 1, \
           queued = public.instagram_post_sweep_hours.queued + EXCLUDED.queued"
    );
    sqlx::query(&query)
        .bind(i32::try_from(queued).unwrap_or(i32::MAX))
        .execute(pool)
        .await?;
    Ok(())
}

/// Count a refused logged-out read (a new pause) in this hour's tally.
pub async fn tally_refusal(pool: &PgPool) -> Result<()> {
    tally(pool, "refusals", 0).await
}

/// Store what the read saw and when the handle is due next, and count it in the hour.
pub async fn record(pool: &PgPool, due: &Due, read: &Read) -> Result<()> {
    let now = Utc::now();
    let (read_at, newest_post_at, wait) = next_read(due, read, now);
    sqlx::query(
        "INSERT INTO public.instagram_post_sweep (handle, read_at, newest_post_at, due_at, outcome) \
         VALUES ($1, $2, $3, $4, $5) \
         ON CONFLICT (handle) DO UPDATE SET read_at = EXCLUDED.read_at, \
           newest_post_at = EXCLUDED.newest_post_at, due_at = EXCLUDED.due_at, outcome = EXCLUDED.outcome",
    )
    .bind(&due.handle)
    .bind(read_at)
    .bind(newest_post_at)
    .bind(now + wait)
    .bind(read.outcome())
    .execute(pool)
    .await?;
    match read {
        Read::Profile { queued, .. } => tally(pool, "reads", *queued).await,
        Read::NoPublicProfile => tally(pool, "no_profile", 0).await,
        Read::NotRendered => tally(pool, "not_rendered", 0).await,
    }
}

/// After `read`: when the handle counts as last read, its newest post known, and how long
/// until its next read. A page that did not render leaves what the last read saw.
fn next_read(
    due: &Due,
    read: &Read,
    now: DateTime<Utc>,
) -> (Option<DateTime<Utc>>, Option<DateTime<Utc>>, TimeDelta) {
    match read {
        Read::NotRendered => (
            due.read_at,
            due.newest_post_at,
            hours(controls().failed_retry_hours),
        ),
        Read::NoPublicProfile => (Some(now), due.newest_post_at, read_every(None, now)),
        Read::Profile { newest_post_at, .. } => {
            let newest = newest_post_at.or(due.newest_post_at);
            (Some(now), newest, read_every(newest, now))
        }
    }
}

fn hours(count: u64) -> TimeDelta {
    TimeDelta::hours(i64::try_from(count).unwrap_or(i64::MAX / 3_600_000))
}

/// How often a handle whose newest post is `newest_post_at` is read.
fn read_every(newest_post_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> TimeDelta {
    let control = controls();
    let age = newest_post_at.map(|newest| now - newest);
    control
        .schedule
        .iter()
        .find(|tier| age.is_some_and(|age| age < TimeDelta::days(tier.newest_post_within_days)))
        .map_or(hours(control.dormant_read_every_hours), |tier| {
            hours(tier.read_every_hours)
        })
}

/// The oldest post a read queues: everything since the last read, at least the last
/// `min_post_days` and at most the last `max_post_days` days.
fn window_start(read_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> DateTime<Utc> {
    let control = controls();
    let min = TimeDelta::days(control.min_post_days);
    let max = TimeDelta::days(control.max_post_days);
    now - read_at.map_or(max, |read_at| (now - read_at).clamp(min, max))
}

/// The grid's posts since `since`. A post without a date (reels often have none) takes the
/// date of the next dated post after it: below the pinned posts the grid runs newest
/// first, so it is at least that new. Pinned posts carry their own (old) dates, so they
/// never pass.
fn posts_since(posts: &[GridPost], since: DateTime<Utc>) -> Vec<&GridPost> {
    let mut seen = Vec::new();
    for (index, post) in posts.iter().enumerate() {
        let posted_at = post
            .posted_at
            .or_else(|| posts[index + 1..].iter().find_map(|later| later.posted_at));
        if posted_at.is_some_and(|at| at >= since) {
            seen.push(post);
        }
    }
    seen
}

/// The grid's posts from before the read's window, at most `older_post_days` days old,
/// whose caption can still announce something to come (`older_posts`), on the account's
/// first read also those whose day may stand only on the poster. A post already in the
/// queue keeps its row, so each is read once, whichever read of the club finds it first.
fn older_posts_to_come(
    posts: &[GridPost],
    read_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Vec<&GridPost> {
    let since = window_start(read_at, now);
    let oldest = now - TimeDelta::days(controls().older_post_days);
    posts
        .iter()
        .filter(|post| {
            post.posted_at.is_some_and(|at| {
                at < since
                    && at >= oldest
                    && (may_still_come(&post.caption, at.date_naive(), now.date_naive())
                        || (read_at.is_none() && may_name_its_day_on_the_poster(&post.caption)))
            })
        })
        .collect()
}

/// Every account of `instagram_swept_accounts` that is due a read, each with one of its
/// schools: one that lists it as an approved club's account, since its posts are about that
/// campus, else the first to follow it. Within a school, never read first (newest follows
/// first), then the most overdue; the schools share the reads in proportion to how many
/// handles each has due, so a school whose clubs were all read before is not held behind
/// another school's never-read backlog (2026-11-29: umanitoba got 1 read in 8 h while
/// 1,700 newly followed US clubs went first).
pub async fn due_handles(pool: &PgPool) -> Result<Vec<Due>> {
    let rows: Vec<Due> = sqlx::query_as(
        "WITH accounts AS ( \
           SELECT DISTINCT ON (account.handle) account.handle, account.slug AS school, account.followed_at \
           FROM public.instagram_swept_accounts AS account \
           LEFT JOIN public.clubs AS own ON own.school_id = account.school_id \
             AND own.status = 'approved' AND public.club_handle_key(own.ig) = account.handle \
           ORDER BY account.handle, own.id IS NULL, account.followed_at NULLS LAST, account.slug \
         ), due AS ( \
           SELECT a.handle, a.school, r.read_at, r.newest_post_at, r.due_at, \
             row_number() OVER (PARTITION BY a.school ORDER BY r.handle IS NOT NULL, \
               CASE WHEN r.handle IS NULL THEN a.followed_at END DESC NULLS LAST, \
               r.due_at, a.handle) AS turn, \
             count(*) OVER (PARTITION BY a.school) AS school_due \
           FROM accounts AS a \
           LEFT JOIN public.instagram_post_sweep AS r ON r.handle = a.handle \
           WHERE r.handle IS NULL OR r.due_at <= now() \
         ) \
         SELECT handle, school, read_at, newest_post_at FROM due \
         ORDER BY turn::float8 / school_due, due_at NULLS FIRST, school, handle",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|due| normalize_handle(&due.handle).map(|handle| Due { handle, ..due }))
        .collect())
}

/// The night pass's list (`$1` the window's start, `$2` the schedule tiers' days, `$3`
/// `unknown_after_tiers`, `$4` `by_school`, `$5` `active_last`, `$6` `quiet_after_days`,
/// `$7` `quiet_every_nights`, `$8` [`active_again_since`]). Every account of
/// `instagram_swept_accounts` not read since `$1` is due (a page that did not render waits
/// for its retry), plus anything the day's schedule has due, but a quiet club read in the
/// last `$7` nights, this one included, waits its turn. With `by_school`, school by school: a handle several schools
/// follow is ordered with the one whose wat2do account has the most followers (and still
/// queued for the school the day's list gives it); without it, all schools mixed.
/// Then by tier, most recent posters first, or last with `active_last`; oldest read first.
/// Before all of that go the clubs of the first schedule tier not read since `$8`.
pub const NIGHT_DUE_SQL: &str = r#"
WITH audience AS (
  SELECT DISTINCT ON (a.school_id) a.school_id, snapshot.followers_count
  FROM public.instagram_publishing_accounts AS a
  JOIN public.instagram_account_snapshots AS snapshot ON snapshot.account_key = a.account_key
  ORDER BY a.school_id, snapshot.captured_on DESC
), accounts AS (
  SELECT account.handle,
    (array_agg(account.slug ORDER BY own.id IS NULL, account.followed_at NULLS LAST, account.slug))[1] AS school,
    (array_agg(account.slug ORDER BY audience.followers_count DESC NULLS LAST, account.slug))[1] AS audience_school,
    max(audience.followers_count) AS audience
  FROM public.instagram_swept_accounts AS account
  LEFT JOIN audience ON audience.school_id = account.school_id
  LEFT JOIN public.clubs AS own ON own.school_id = account.school_id
    AND own.status = 'approved' AND public.club_handle_key(own.ig) = account.handle
  GROUP BY account.handle
), due AS (
SELECT a.handle, a.school, a.audience_school, a.audience, r.read_at, r.newest_post_at,
  CASE
    WHEN r.newest_post_at IS NULL AND r.outcome IS DISTINCT FROM 'no_profile' THEN $3::int + 1
    ELSE coalesce(
      (SELECT min(CASE WHEN tier.i <= $3::int THEN tier.i ELSE tier.i + 1 END)::int
       FROM unnest($2::bigint[]) WITH ORDINALITY AS tier(days, i)
       WHERE r.newest_post_at > now() - make_interval(days => tier.days::int)),
      cardinality($2::bigint[]) + 2)
  END AS tier
FROM accounts AS a
LEFT JOIN public.instagram_post_sweep AS r ON r.handle = a.handle
WHERE r.handle IS NULL OR (
  (r.due_at <= now()
    OR ((r.read_at IS NULL OR r.read_at < $1) AND r.outcome IS DISTINCT FROM 'not_rendered'))
  AND (r.newest_post_at < now() - make_interval(days => $6)
    AND r.read_at >= $1 - make_interval(days => $7 - 1)
    AND r.outcome IS DISTINCT FROM 'not_rendered') IS NOT TRUE
)
)
SELECT * FROM due
ORDER BY CASE WHEN read_at < $8
    AND newest_post_at > now() - make_interval(days => ($2::bigint[])[1]::int) THEN 0 ELSE 1 END,
  CASE WHEN $4::bool THEN audience END DESC NULLS LAST,
  CASE WHEN $4::bool THEN audience_school END,
  CASE WHEN $5::bool THEN -tier ELSE tier END,
  read_at NULLS FIRST, handle
"#;

/// A handle the night pass has due, with the school it is ordered with and its tier.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct NightDue {
    pub handle: String,
    pub school: String,
    /// The following school whose wat2do account has the most followers.
    pub audience_school: String,
    /// That account's followers, None without a snapshot.
    pub audience: Option<i32>,
    pub read_at: Option<DateTime<Utc>>,
    pub newest_post_at: Option<DateTime<Utc>>,
    /// 1-based: the first `unknown_after_tiers` schedule tiers, unknown, the other tiers,
    /// then dormant.
    pub tier: i32,
}

/// Every handle the night pass that began at `since` has due, in the reading order
/// post_sweep.json's night block sets (`by_school`, `active_last`, `active_again_at`).
pub async fn night_plan(pool: &PgPool, since: DateTime<Utc>) -> Result<Vec<NightDue>> {
    let control = controls();
    let (by_school, active_last, active_again) =
        control.night.as_ref().map_or((true, false, None), |night| {
            (
                night.by_school,
                night.active_last,
                active_again_since(night, since, Utc::now()),
            )
        });
    night_plan_in(pool, since, by_school, active_last, active_again).await
}

/// [`night_plan`] in a given order: school by school (the biggest wat2do audience first,
/// none last) or all schools mixed, then by tier (most recent posters first, or last with
/// `active_last`), oldest read first; before them the recent posters not read since
/// `active_again`.
pub async fn night_plan_in(
    pool: &PgPool,
    since: DateTime<Utc>,
    by_school: bool,
    active_last: bool,
    active_again: Option<DateTime<Utc>>,
) -> Result<Vec<NightDue>> {
    let control = controls();
    let days: Vec<i64> = control
        .schedule
        .iter()
        .map(|tier| tier.newest_post_within_days)
        .collect();
    let unknown_after = control.night.as_ref().map_or(days.len(), |night| {
        night.unknown_after_tiers.min(days.len())
    });
    let (quiet_after, quiet_every) = control.night.as_ref().map_or((1, 1), |night| {
        (night.quiet_after_days, night.quiet_every_nights)
    });
    let rows: Vec<NightDue> = sqlx::query_as(NIGHT_DUE_SQL)
        .bind(since)
        .bind(&days)
        .bind(i32::try_from(unknown_after).unwrap_or(i32::MAX))
        .bind(by_school)
        .bind(active_last)
        .bind(quiet_after)
        .bind(quiet_every)
        .bind(active_again)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|due| normalize_handle(&due.handle).map(|handle| NightDue { handle, ..due }))
        .collect())
}

/// The night pass's list as the lanes take it.
pub async fn night_due_handles(pool: &PgPool, since: DateTime<Utc>) -> Result<Vec<Due>> {
    Ok(night_plan(pool, since)
        .await?
        .into_iter()
        .map(|due| Due {
            handle: due.handle,
            school: due.school,
            read_at: due.read_at,
            newest_post_at: due.newest_post_at,
        })
        .collect())
}

/// The night tier names, in reading order, for `schedule` days and `unknown_after` tiers.
pub fn night_tier_names(days: &[i64], unknown_after: usize) -> Vec<String> {
    let unknown_after = unknown_after.min(days.len());
    let mut names: Vec<String> = days.iter().map(|day| format!("<{day} d")).collect();
    names.insert(unknown_after, "unknown".into());
    names.push("dormant".into());
    names
}

/// The night pass's plan for people: in reading order, school by school (`by_school`) or
/// tier by tier, its handles due per tier, and when the pass should finish it reading
/// `reads_per_minute` from `start`.
pub fn night_plan_report(
    rows: &[NightDue],
    names: &[String],
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    reads_per_minute: f64,
    by_school: bool,
) -> String {
    let mut schools: Vec<(&str, Option<i32>, Vec<usize>)> = Vec::new();
    for row in rows {
        let tier = usize::try_from(row.tier - 1)
            .unwrap_or(0)
            .min(names.len() - 1);
        let (label, audience) = if by_school {
            (row.audience_school.as_str(), row.audience)
        } else {
            (names[tier].as_str(), None)
        };
        if schools.last().is_none_or(|(school, ..)| *school != label) {
            schools.push((label, audience, vec![0; names.len()]));
        }
        if let Some((.., counts)) = schools.last_mut() {
            counts[tier] += 1;
        }
    }
    let local = |at: DateTime<Utc>| at.with_timezone(&Tz::AMERICA_TORONTO).format("%a %H:%M");
    let mut lines = vec![
        format!(
            "Night pass {} to {} (Toronto), {} handles due, at {reads_per_minute:.1} reads/min",
            local(start),
            local(end),
            rows.len()
        ),
        format!(
            "{:<14} {:>9} {:>7} {} {:>10} {:>8}",
            if by_school { "school" } else { "tier" },
            "followers",
            "handles",
            names
                .iter()
                .map(|name| format!("{name:>8}"))
                .collect::<String>(),
            "cumulative",
            "done by"
        ),
    ];
    let mut cumulative = 0;
    for (school, audience, counts) in &schools {
        let handles: usize = counts.iter().sum();
        cumulative += handles;
        let minutes = cumulative as f64 / reads_per_minute;
        let done = start + TimeDelta::seconds((minutes * 60.0) as i64);
        lines.push(format!(
            "{:<14} {:>9} {:>7} {} {:>10} {:>8}{}",
            school,
            audience.map_or("-".to_string(), |count| count.to_string()),
            handles,
            counts
                .iter()
                .map(|count| format!("{count:>8}"))
                .collect::<String>(),
            cumulative,
            local(done).to_string(),
            if done > end {
                "  (after the window)"
            } else {
                ""
            }
        ));
    }
    let mut totals = vec![0; names.len()];
    for (.., counts) in &schools {
        for (total, count) in totals.iter_mut().zip(counts) {
            *total += count;
        }
    }
    let minutes = rows.len() as f64 / reads_per_minute;
    lines.push(format!(
        "{:<14} {:>9} {:>7} {}",
        "total",
        "",
        rows.len(),
        totals
            .iter()
            .map(|count| format!("{count:>8}"))
            .collect::<String>()
    ));
    lines.push(format!(
        "Estimated finish {} ({:.1} h of the window's {:.1} h)",
        local(start + TimeDelta::seconds((minutes * 60.0) as i64)),
        minutes / 60.0,
        (end - start).num_minutes() as f64 / 60.0
    ));
    lines.join("\n")
}

/// The sweep's step on the ramp, a refusal history and the last change, kept across
/// restarts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct LaneState {
    /// The day's step: an index into `controlbox/post_sweep.json` `steps`.
    step: usize,
    /// Seconds since the epoch.
    changed_at: f64,
    /// When Instagram refused a logged-out read (any lane's), newest last.
    refusals: Vec<f64>,
    /// Tonight's pass while its window is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    night: Option<NightState>,
}

/// The night pass's own step, kept apart from the day's.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct NightState {
    /// Tonight's window, seconds since the epoch.
    started_at: f64,
    ends_at: f64,
    /// An index into `night.steps`.
    step: usize,
    changed_at: f64,
}

/// Refusals are kept this long, for the watchdog's day.
const REFUSAL_MEMORY_SECONDS: f64 = 48.0 * 3600.0;

pub struct Lanes {
    path: PathBuf,
    state: LaneState,
}

pub fn epoch_seconds() -> f64 {
    Utc::now().timestamp_millis() as f64 / 1000.0
}

fn instant(seconds: f64) -> DateTime<Utc> {
    DateTime::from_timestamp_millis((seconds * 1000.0) as i64).unwrap_or_default()
}

fn seconds(at: DateTime<Utc>) -> f64 {
    at.timestamp_millis() as f64 / 1000.0
}

/// The night window open at `now` (epoch seconds), as epoch seconds.
fn open_night(control: &PostSweepControl, now: f64) -> Option<(PostSweepNight, f64, f64)> {
    let night = control.night.as_ref()?;
    let (start, end) = night_window(night, instant(now))?;
    Some((night.clone(), seconds(start), seconds(end)))
}

impl LaneState {
    /// The ramp this state walks under `control`.
    fn ramp(&self, control: &PostSweepControl) -> Ramp {
        match (&self.night, &control.night) {
            (Some(_), Some(night)) => Ramp::night(control, night),
            _ => Ramp::day(control),
        }
    }

    /// The current mode's step and last change.
    fn current(&self) -> (usize, f64) {
        self.night.map_or((self.step, self.changed_at), |night| {
            (night.step, night.changed_at)
        })
    }

    /// Open tonight's pass on the night's start step when its window `(start, end)` opened,
    /// or close it when no window is open; the day's step then resumes, its refusals
    /// counted from `now`. True when it changed.
    fn follow_window(
        &mut self,
        window: Option<(f64, f64)>,
        night_start_step: usize,
        now: f64,
    ) -> bool {
        match (window, self.night) {
            (Some((start, _)), Some(night)) if night.started_at == start => false,
            (Some((started_at, ends_at)), _) => {
                self.night = Some(NightState {
                    started_at,
                    ends_at,
                    step: night_start_step,
                    changed_at: now,
                });
                true
            }
            (None, Some(_)) => {
                self.night = None;
                self.changed_at = now;
                true
            }
            (None, None) => false,
        }
    }

    fn set_step(&mut self, step: usize, now: f64) {
        match &mut self.night {
            Some(night) => {
                night.step = step;
                night.changed_at = now;
            }
            None => {
                self.step = step;
                self.changed_at = now;
            }
        }
    }
}

impl Lanes {
    pub fn new(path: PathBuf) -> Self {
        let control = controls();
        let mut state = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<LaneState>(&text).ok())
            .unwrap_or_else(|| LaneState {
                step: control.start_step,
                changed_at: epoch_seconds(),
                refusals: Vec::new(),
                night: None,
            });
        state.step = state.step.min(Ramp::day(&control).top());
        let mut lanes = Self { path, state };
        lanes.follow_window(epoch_seconds());
        // Saved at once, so the watchdog sees the step before the first refusal or change.
        if let Err(error) = lanes.save() {
            tracing::warn!("Post sweep lanes could not be saved ({error:#})");
        }
        lanes
    }

    /// How many lanes read now, and how far apart each lane's reads are.
    pub fn active(&self) -> PostSweepStep {
        let control = controls();
        self.state.ramp(&control).step(self.state.current().0)
    }

    /// The least time between two read starts across every lane now.
    pub fn start_gap(&self) -> Duration {
        self.state.ramp(&controls()).start_gap()
    }

    /// Instagram refused a logged-out read: remember it, and step down when refusals
    /// spike.
    pub fn refused(&mut self, now: f64) -> Result<()> {
        self.state.refusals.push(now);
        self.state
            .refusals
            .retain(|at| *at > now - REFUSAL_MEMORY_SECONDS);
        self.follow_window(now);
        self.adjust(now);
        self.save()
    }

    /// Open or close the night pass with its window, and step up once it has been calm
    /// long enough.
    pub fn settle(&mut self, now: f64) -> Result<()> {
        let moved = self.follow_window(now);
        if self.adjust(now) || moved {
            self.save()?;
        }
        Ok(())
    }

    fn follow_window(&mut self, now: f64) -> bool {
        let control = controls();
        let open = open_night(&control, now);
        let start_step = open.as_ref().map_or(0, |(night, ..)| night.start_step);
        let window = open.map(|(_, start, end)| (start, end));
        let was_night = self.state.night.is_some();
        if !self.state.follow_window(window, start_step, now) {
            return false;
        }
        let step = self.active();
        tracing::warn!(
            night = self.state.night.is_some(),
            was_night,
            lanes = step.lanes,
            delay = step.read_delay_seconds,
            "Post sweep night pass {}",
            if self.state.night.is_some() {
                "opened"
            } else {
                "closed"
            }
        );
        true
    }

    fn adjust(&mut self, now: f64) -> bool {
        let control = controls();
        let ramp = self.state.ramp(&control);
        let (current, changed_at) = self.state.current();
        let step = next_step(current, changed_at, &self.state.refusals, now, &ramp);
        if step == current {
            return false;
        }
        let (from, to) = (ramp.step(current), ramp.step(step));
        tracing::warn!(
            night = self.state.night.is_some(),
            from_step = current,
            to_step = step,
            from_lanes = from.lanes,
            to_lanes = to.lanes,
            from_delay = from.read_delay_seconds,
            to_delay = to.read_delay_seconds,
            "Post sweep lanes changed by the logged-out refusal rate"
        );
        self.state.set_step(step, now);
        true
    }

    fn save(&self) -> Result<()> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(&temporary, serde_json::to_vec(&self.state)?)?;
        std::fs::rename(&temporary, &self.path)?;
        Ok(())
    }
}

/// The step to read at at `now` on `ramp`, from `step` last changed at `changed_at`: one
/// down once `spike_refusals` refusals came within `spike_hours` since the last change, one
/// up once `calm_hours` passed since it with at most `calm_refusals` in them.
fn next_step(step: usize, changed_at: f64, refusals: &[f64], now: f64, ramp: &Ramp) -> usize {
    let step = step.min(ramp.top());
    let within = |hours: f64, since_change: bool| {
        refusals
            .iter()
            .filter(|at| **at > now - hours * 3600.0 && (!since_change || **at > changed_at))
            .count()
    };
    if step > 0 && within(ramp.spike_hours, true) >= ramp.spike_refusals {
        return step - 1;
    }
    if step < ramp.top()
        && now - changed_at >= ramp.calm_hours * 3600.0
        && within(ramp.calm_hours, false) <= ramp.calm_refusals
    {
        return step + 1;
    }
    step
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    fn post(code: &str, posted_at: Option<&str>) -> GridPost {
        GridPost {
            url: format!("https://www.instagram.com/p/{code}/"),
            posted_at: posted_at.map(at),
            caption: String::new(),
        }
    }

    fn urls(posts: Vec<&GridPost>) -> Vec<&str> {
        posts.into_iter().map(|post| post.url.as_str()).collect()
    }

    fn due(read_at: Option<&str>, newest_post_at: Option<&str>) -> Due {
        Due {
            handle: "club".into(),
            school: "berkeley".into(),
            read_at: read_at.map(at),
            newest_post_at: newest_post_at.map(at),
        }
    }

    #[test]
    fn only_posts_since_the_window_are_queued_and_old_pinned_posts_never_are() {
        let grid = [
            post("PINNED", Some("2025-09-01T12:00:00Z")),
            post("REEL", None),
            post("NEW", Some("2026-11-15T20:00:00Z")),
            post("EDGE", Some("2026-11-14T00:00:00Z")),
            post("OLD", Some("2026-11-10T09:00:00Z")),
        ];
        assert_eq!(
            urls(posts_since(&grid, at("2026-11-14T00:00:00Z"))),
            [
                "https://www.instagram.com/p/REEL/",
                "https://www.instagram.com/p/NEW/",
                "https://www.instagram.com/p/EDGE/",
            ]
        );
    }

    #[test]
    fn an_undated_post_with_nothing_dated_after_it_is_not_queued() {
        let grid = [post("A", Some("2026-11-15T10:00:00Z")), post("B", None)];
        assert_eq!(
            urls(posts_since(&grid, at("2026-11-14T00:00:00Z"))),
            ["https://www.instagram.com/p/A/"]
        );
    }

    #[test]
    fn an_older_post_is_queued_only_when_it_can_still_announce_something() {
        let now = at("2026-12-26T12:00:00Z");
        let read_before = Some(now - TimeDelta::days(2));
        let older = |code: &str, days: i64, caption: &str| GridPost {
            posted_at: Some(now - TimeDelta::days(days)),
            caption: caption.into(),
            ..post(code, None)
        };
        let days = controls().older_post_days;
        let grid = [
            older("PINNED", days + 1, "Ski trip on January 22"),
            older("FRESH", 1, "Ski trip on January 22"),
            older("TRIP", 40, "Ski trip on January 22"),
            older("TEAM", 40, "Meet our 2026-2027 team"),
            older("POSTER", 40, "Come to our show!"),
            post("REEL", None),
            older("OLDEST", days, "Ski trip on January 22"),
        ];
        assert_eq!(
            urls(older_posts_to_come(&grid, read_before, now)),
            [
                "https://www.instagram.com/p/TRIP/",
                "https://www.instagram.com/p/OLDEST/",
            ]
        );
        // The first read also takes the invitation whose day may stand on its poster.
        assert_eq!(
            urls(older_posts_to_come(&grid, None, now)),
            [
                "https://www.instagram.com/p/TRIP/",
                "https://www.instagram.com/p/POSTER/",
                "https://www.instagram.com/p/OLDEST/",
            ]
        );
    }

    #[test]
    fn the_window_covers_everything_since_the_last_read_within_its_bounds() {
        let now = at("2026-11-28T12:00:00Z");
        let min = TimeDelta::days(controls().min_post_days);
        let max = TimeDelta::days(controls().max_post_days);
        assert_eq!(window_start(None, now), now - max);
        assert_eq!(
            window_start(Some(now - TimeDelta::hours(3)), now),
            now - min
        );
        let between = now - (min + max) / 2;
        assert_eq!(window_start(Some(between), now), between);
        assert_eq!(window_start(Some(now - max * 3), now), now - max);
    }

    #[test]
    fn a_handle_is_read_as_often_as_its_newest_post_is_recent() {
        let now = at("2026-11-28T12:00:00Z");
        let control = controls();
        let schedule = &control.schedule;
        for tier in schedule {
            let newest = now - TimeDelta::days(tier.newest_post_within_days) + TimeDelta::hours(1);
            assert_eq!(read_every(Some(newest), now), hours(tier.read_every_hours));
        }
        let oldest = schedule.last().unwrap().newest_post_within_days;
        let dormant = hours(control.dormant_read_every_hours);
        assert_eq!(
            read_every(Some(now - TimeDelta::days(oldest + 1)), now),
            dormant
        );
        assert_eq!(read_every(None, now), dormant);
        // Each slower tier is read less often than the one before.
        assert!(
            schedule
                .windows(2)
                .all(|pair| pair[0].read_every_hours < pair[1].read_every_hours)
        );
    }

    #[test]
    fn a_page_that_did_not_render_keeps_what_the_last_read_saw_and_is_due_soon() {
        let now = at("2026-11-28T12:00:00Z");
        let before = due(Some("2026-11-20T12:00:00Z"), Some("2026-11-27T12:00:00Z"));
        let (read_at, newest, wait) = next_read(&before, &Read::NotRendered, now);
        assert_eq!((read_at, newest), (before.read_at, before.newest_post_at));
        assert_eq!(wait, hours(controls().failed_retry_hours));
        // A rendered grid with no dated post keeps the newest post known before.
        let read = Read::Profile {
            newest_post_at: None,
            queued: 0,
        };
        let (read_at, newest, wait) = next_read(&before, &read, now);
        assert_eq!((read_at, newest), (Some(now), before.newest_post_at));
        assert_eq!(wait, read_every(before.newest_post_at, now));
        let (_, newest, wait) = next_read(&due(None, None), &Read::NoPublicProfile, now);
        assert_eq!((newest, wait), (None, read_every(None, now)));
    }

    fn day() -> Ramp {
        Ramp::day(&controls())
    }

    /// The night block from post_sweep.json, switched on whatever the file says, so
    /// the night pass stays tested while it is off (Tony 2026-11-29).
    fn night_control() -> PostSweepNight {
        PostSweepNight {
            enabled: true,
            ..controls()
                .night
                .clone()
                .expect("post_sweep.json has a night pass")
        }
    }

    fn night() -> Ramp {
        Ramp::night(&controls(), &night_control())
    }

    #[test]
    fn the_ramp_steps_never_slow_down_and_stay_under_the_ceiling_from_the_start() {
        for ramp in [day(), night()] {
            assert!(ramp.steps.windows(2).all(|pair| {
                pair[1].lanes >= pair[0].lanes
                    && pair[1].read_delay_seconds <= pair[0].read_delay_seconds
            }));
            assert!(ramp.steps.iter().all(|step| step.lanes <= MAX_LANES));
            assert!(ramp.start_step <= ramp.top());
        }
        // Tony 2026-11-29: every club read daily at an even pace, at most 25 a minute.
        assert!(day().start_gap() >= Duration::from_millis(2_400));
        assert!(night().start_gap() >= Duration::from_secs(1));
    }

    #[test]
    fn the_night_starts_fast_enough_to_read_every_recent_poster_in_its_window() {
        let ramp = night();
        let night = night_control();
        let start = clock(&night.start).unwrap();
        let end = clock(&night.end).unwrap();
        let hours = (end - start + TimeDelta::days(1)).num_minutes() as f64 / 60.0 % 24.0;
        // At most 8,083 clubs had posted in the 7 days before a December day (2026-12-04).
        // All 25,000 followed clubs no longer fit at the pace Instagram allows, so the
        // quiet ones wait about four days.
        assert!(
            ramp.reads_per_minute(ramp.start_step) * 60.0 * hours >= 8_083.0,
            "{} reads a minute for {hours} h",
            ramp.reads_per_minute(ramp.start_step)
        );
        // The pass keeps the day's spike rule and never steps up slower or reads under
        // a lower ceiling (Tony 2026-11-29: an all-day pass at the day's even pace).
        assert_eq!(ramp.spike_refusals, day().spike_refusals);
        assert!(ramp.calm_hours <= day().calm_hours);
        assert!(ramp.max_reads_per_minute >= day().max_reads_per_minute);
    }

    #[test]
    fn a_refusal_spike_steps_down_but_not_below_the_first_step() {
        for ramp in [day(), night()] {
            let hour = 3600.0;
            let now = 100.0 * hour;
            let spike: Vec<f64> = (0..ramp.spike_refusals)
                .map(|i| now - i as f64 * 60.0)
                .collect();
            let top = ramp.top();
            assert_eq!(next_step(top, 0.0, &spike, now, &ramp), top - 1);
            assert_eq!(next_step(0, 0.0, &spike, now, &ramp), 0);
            // Refusals from before the last change already took their step.
            assert_eq!(next_step(top, now, &spike, now, &ramp), top);
            // A spike's refusals older than the spike hours change nothing.
            let old: Vec<f64> = spike
                .iter()
                .map(|at| at - ramp.spike_hours * hour - 60.0)
                .collect();
            assert_eq!(next_step(top, 0.0, &old, now, &ramp), top);
        }
    }

    #[test]
    fn a_calm_spell_steps_up_to_the_top() {
        for ramp in [day(), night()] {
            let hour = 3600.0;
            let calm = ramp.calm_hours * hour;
            let now = 1000.0 * hour;
            assert_eq!(next_step(0, now - calm, &[], now, &ramp), 1);
            assert_eq!(next_step(0, now - calm + 60.0, &[], now, &ramp), 0);
            let top = ramp.top();
            assert_eq!(next_step(top, 0.0, &[], now, &ramp), top);
            // A step past the ramp's end (the steps were shortened live) reads at the top.
            assert_eq!(next_step(top + 5, 0.0, &[], now, &ramp), top);
            // More refusals than a calm spell allows keep the step.
            let refusals: Vec<f64> = (0..=ramp.calm_refusals)
                .map(|i| now - calm * (i as f64 + 0.5) / (ramp.calm_refusals as f64 + 1.0))
                .collect();
            assert_eq!(next_step(0, 0.0, &refusals, now, &ramp), 0);
        }
    }

    fn toronto_at(text: &str) -> DateTime<Utc> {
        let local = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        Tz::AMERICA_TORONTO
            .from_local_datetime(&local)
            .earliest()
            .unwrap()
            .with_timezone(&Utc)
    }

    fn window_at(text: &str) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
        let night = PostSweepNight {
            start: "23:00".into(),
            end: "08:30".into(),
            ..night_control()
        };
        night_window(&night, toronto_at(text))
    }

    #[test]
    fn the_night_window_wraps_past_midnight_in_toronto_time() {
        let tonight = Some((
            toronto_at("2026-11-29 23:00"),
            toronto_at("2026-11-30 08:30"),
        ));
        assert_eq!(window_at("2026-11-29 22:59"), None);
        assert_eq!(window_at("2026-11-29 23:00"), tonight);
        assert_eq!(window_at("2026-11-30 00:00"), tonight);
        assert_eq!(window_at("2026-11-30 03:15"), tonight);
        assert_eq!(window_at("2026-11-30 08:29"), tonight);
        assert_eq!(window_at("2026-11-30 08:30"), None);
        assert_eq!(window_at("2026-11-30 12:00"), None);
        // 23:00 EST is 04:00 UTC.
        assert_eq!(
            window_at("2026-11-29 23:30").unwrap().0,
            at("2026-11-30T04:00:00Z")
        );
    }

    #[test]
    fn the_night_window_keeps_wall_clock_times_across_daylight_saving_changes() {
        // Clocks go back at 02:00 on 2026-11-01: the night is 10.5 hours long, and
        // 08:30 after it is EST (13:30 UTC).
        let (start, end) = window_at("2026-11-01 01:30").unwrap();
        assert_eq!(start, at("2026-11-01T03:00:00Z"));
        assert_eq!(end, at("2026-11-01T13:30:00Z"));
        // Clocks go forward at 02:00 on 2027-03-14: 8.5 hours, 08:30 is EDT.
        let (start, end) = window_at("2027-03-14 03:30").unwrap();
        assert_eq!(start, at("2027-03-14T04:00:00Z"));
        assert_eq!(end, at("2027-03-14T12:30:00Z"));
    }

    #[test]
    fn a_night_window_that_does_not_wrap_and_a_switched_off_night_work_too() {
        let early = PostSweepNight {
            start: "01:00".into(),
            end: "06:00".into(),
            ..night_control()
        };
        assert!(night_window(&early, toronto_at("2026-11-30 03:00")).is_some());
        assert!(night_window(&early, toronto_at("2026-11-30 00:30")).is_none());
        assert!(night_window(&early, toronto_at("2026-11-30 06:00")).is_none());
        let off = PostSweepNight {
            enabled: false,
            ..night_control()
        };
        assert!(night_window(&off, toronto_at("2026-11-30 03:00")).is_none());
        // The evening's second read of active clubs opens at its time on the night's first
        // day, or past midnight on its second, and not before.
        let evening = PostSweepNight {
            start: "14:00".into(),
            end: "08:45".into(),
            active_again_at: Some("17:00".into()),
            ..night_control()
        };
        let since = toronto_at("2026-11-29 14:00");
        let again = |night: &PostSweepNight, now| active_again_since(night, since, toronto_at(now));
        let five = Some(toronto_at("2026-11-29 17:00"));
        assert_eq!(again(&evening, "2026-11-29 16:59"), None);
        assert_eq!(again(&evening, "2026-11-29 17:00"), five);
        assert_eq!(again(&evening, "2026-11-30 08:00"), five);
        let late = PostSweepNight {
            active_again_at: Some("01:00".into()),
            ..evening.clone()
        };
        assert_eq!(again(&late, "2026-11-29 23:00"), None);
        assert_eq!(
            again(&late, "2026-11-30 02:00"),
            Some(toronto_at("2026-11-30 01:00"))
        );
        let once = PostSweepNight {
            active_again_at: None,
            ..evening
        };
        assert_eq!(again(&once, "2026-11-30 08:00"), None);
        // The plan looks ahead to tonight from the afternoon.
        let night = PostSweepNight {
            start: "23:00".into(),
            end: "08:30".into(),
            ..night_control()
        };
        assert_eq!(
            coming_night(&night, toronto_at("2026-11-29 17:00")),
            Some((
                toronto_at("2026-11-29 23:00"),
                toronto_at("2026-11-30 08:30")
            ))
        );
    }

    fn lane_state(step: usize) -> LaneState {
        LaneState {
            step,
            changed_at: 0.0,
            refusals: Vec::new(),
            night: None,
        }
    }

    #[test]
    fn the_night_starts_on_its_own_step_and_the_day_step_resumes_after_it() {
        let control = controls();
        let night_start = night_control().start_step;
        let mut state = lane_state(1);
        let window = (1000.0, 2000.0);
        assert!(state.follow_window(Some(window), night_start, 1000.0));
        assert_eq!(state.ramp(&control), night());
        assert_eq!(state.current(), (night_start, 1000.0));
        // A refusal spike at night moves only the night's step.
        state.set_step(night_start - 1, 1500.0);
        assert!(!state.follow_window(Some(window), night_start, 1600.0));
        assert_eq!(state.current(), (night_start - 1, 1500.0));
        assert_eq!(state.step, 1);
        // Closing: the day's step resumes, its refusals counted from now.
        assert!(state.follow_window(None, night_start, 2000.0));
        assert_eq!(state.ramp(&control), day());
        assert_eq!(state.current(), (1, 2000.0));
        // The next night starts on the night's start step again.
        assert!(state.follow_window(Some((87_400.0, 88_400.0)), night_start, 87_400.0));
        assert_eq!(state.current(), (night_start, 87_400.0));
    }

    #[test]
    fn a_state_from_before_the_night_pass_still_reads() {
        let old: LaneState =
            serde_json::from_str(r#"{"step": 2, "changed_at": 5.0, "refusals": [4.0]}"#).unwrap();
        assert_eq!(old.night, None);
        assert_eq!(old.current(), (2, 5.0));
        assert!(!serde_json::to_string(&old).unwrap().contains("night"));
    }

    #[test]
    fn the_night_tiers_put_unknown_posters_after_the_most_recent_tiers() {
        let days = [7, 30, 90];
        assert_eq!(
            night_tier_names(&days, 2),
            ["<7 d", "<30 d", "unknown", "<90 d", "dormant"]
        );
        assert_eq!(
            night_tier_names(&days, 9),
            ["<7 d", "<30 d", "<90 d", "unknown", "dormant"]
        );
    }

    #[test]
    fn the_step_and_refusals_survive_a_restart() {
        let path = std::env::temp_dir().join(format!("post-sweep-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let mut first = Lanes::new(path.clone());
        let control = controls();
        // The day's step starts on the start step (a night opened meanwhile has its own).
        assert_eq!(first.state.step, control.start_step);
        assert!(path.exists(), "a fresh start saves its step at once");
        first.refused(epoch_seconds()).unwrap();
        let again = Lanes::new(path.clone());
        assert_eq!(again.state, first.state);
        assert_eq!(again.state.refusals.len(), 1);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn read_starts_across_lanes_keep_the_ceiling_gap() {
        let mut sweep = PostSweep::default();
        let gap = Duration::from_secs(3);
        let now = Instant::now();
        let first = sweep.reserve_start(now, gap);
        let second = sweep.reserve_start(now, gap);
        let third = sweep.reserve_start(now + Duration::from_secs(1), gap);
        assert_eq!(first, now);
        assert_eq!(second, now + gap);
        assert_eq!(third, now + gap * 2);
        // After a quiet spell a read starts at once.
        let later = now + Duration::from_secs(60);
        assert_eq!(sweep.reserve_start(later, gap), later);
    }

    #[test]
    fn a_handle_given_back_is_read_first_and_not_listed_twice_while_taken() {
        let mut sweep = PostSweep::default();
        sweep.waiting.push_back(due(None, None));
        let taken = sweep.waiting.pop_front().unwrap();
        sweep.in_flight.insert(taken.handle.clone());
        sweep.waiting.push_back(Due {
            handle: "other".into(),
            ..due(None, None)
        });
        sweep.give_back(taken);
        assert_eq!(sweep.waiting.front().unwrap().handle, "club");
        assert!(sweep.in_flight.is_empty());
        sweep.done("other");
        assert_eq!(sweep.waiting.len(), 2);
    }
}
