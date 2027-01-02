//! The always-on ingestion processor (`services/ingestion/processor.py`).
//!
//! `fetch_lanes` tasks fill in notified Instagram posts with the logged-out
//! fetcher; the caption presort (`presort`) sorts out, in batches, fetched posts
//! that clearly hold nothing to list before any agent sees them;
//! `parallel_agents` tasks each run one Haiku agent on the next ready
//! row; one more lane reads, logged out, the Instagram profile of each club that
//! still needs a logo or a real name, the post sweep's lanes read every followed
//! club's profile for new posts (`post_sweep`), and one asks whether the posts of what is
//! listed are still up (`source_checks`). A Postgres notification wakes them as soon
//! as a row is added or changes; with nothing waiting they sleep. Beside them the
//! labeler (`labels`) has Sonnet decide the labels of the events the agents list, clubs'
//! Discord announcements are read into the queue (`discord`), and the pages listed events
//! and clubs link to are asked whether they are still there.
//!
//! When Claude is unavailable (its usage limit turned a run away, or
//! `agent_failure_streak` runs in a row failed), the row goes back without
//! spending an attempt and every agent lane waits, until the reset Claude names
//! or for `agent_pause_seconds`, so an outage never fails the queue. Fetches wait
//! with the agents, so no post reaches them unsorted when Claude is back.

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Duration;

use anyhow::Result;
use chrono::{DateTime, Utc};
use fs2::FileExt;
use serde_json::Value;
use sqlx::PgPool;
use tokio::sync::{Mutex, Notify};
use tokio::time::Instant;

use super::club_logos::{self, ClubLogos, Read, is_blocked};
use super::fetch::{FetchBlocked, PostPage, fetch_post};
use super::items::{self, Item, Stage};
use super::post_sweep::{self, Lanes, PostSweep, Read as SweepRead, epoch_seconds};
use super::presort::{self, Batches, Verdict, Waiting};
use super::stop::Stop;
use super::{agent, career_labels, changes, discord, labels, source_checks, state_directory};
use crate::claude::{Limited, remove_leftovers};
use crate::controlbox::{self, DISCORD_ANNOUNCEMENTS, INGESTION, PREMIUM};
use crate::notify;

/// Counts wake-ups so a task never sleeps through one that arrived meanwhile.
#[derive(Default)]
struct Wake {
    generation: AtomicU64,
    notify: Notify,
}

impl Wake {
    fn notify(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn seen(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    async fn wait(&self, seen: u64, timeout: Duration) {
        let notified = self.notify.notified();
        if self.seen() != seen {
            return;
        }
        let _ = tokio::time::timeout(timeout, notified).await;
    }
}

#[derive(Clone, Copy)]
enum Lane {
    Fetch,
    /// Sends each presort batch whose first post has waited long enough.
    Presort,
    Process,
    ClubLogos,
    /// The post sweep's lane with this index; it reads only while the sweep has that many.
    PostSweep(usize),
    SourcePosts,
}

struct Processor {
    pool: PgPool,
    stopping: Stop,
    wake: Wake,
    stats: Mutex<BTreeMap<&'static str, u64>>,
    club_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    publishers: Mutex<Option<HashMap<i64, Option<String>>>>,
    fetch_paused_until: Mutex<Option<Instant>>,
    /// How many logged-out reads in a row Instagram refused, each after its own pause:
    /// until a sweep read works again each pause is longer (`fetch_pause`) and only the
    /// first sweep lane tries after it, not every lane at once.
    fetch_refusals_in_a_row: AtomicU32,
    agents_paused_until: Mutex<Option<Instant>>,
    agent_failures_in_a_row: AtomicU64,
    presort: Mutex<Batches>,
    club_logos: Mutex<ClubLogos>,
    post_sweep: Mutex<PostSweep>,
    post_sweep_lanes: Mutex<Lanes>,
}

impl Processor {
    async fn count(&self, outcome: &'static str) {
        *self.stats.lock().await.entry(outcome).or_default() += 1;
    }

    async fn step(&self, lane: Lane) -> Result<bool> {
        match lane {
            Lane::Fetch => self.fetch_next().await,
            Lane::Presort => self.presort_next().await,
            Lane::Process => self.process_next().await,
            Lane::ClubLogos => self.fill_club_logo_next().await,
            Lane::PostSweep(lane) => self.sweep_next(lane).await,
            Lane::SourcePosts => self.check_post_next().await,
        }
    }

    /// Repeat the lane's step until it finds nothing; then sleep until woken, or stop.
    async fn work(&self, lane: Lane, wait_for_work: bool) {
        while !self.stopping.is_set() {
            let seen = self.wake.seen();
            match self.step(lane).await {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => {
                    // Database or network trouble: wait, then carry on with the next row.
                    tracing::warn!("Ingestion queue unavailable ({error:#})");
                    self.stopping
                        .sleep(Duration::from_secs_f64(INGESTION.database_retry_seconds))
                        .await;
                    continue;
                }
            }
            if !wait_for_work {
                return;
            }
            tokio::select! {
                _ = self.wake.wait(seen, self.idle_wait(lane).await) => {}
                _ = self.stopping.stopped() => {}
            }
        }
    }

    /// How long an idle lane sleeps unless woken: the presort lane until its next
    /// batch is due; the others until released rows' retry time passes.
    async fn idle_wait(&self, lane: Lane) -> Duration {
        let backoff = Duration::from_secs(INGESTION.retry_backoff_seconds);
        match lane {
            Lane::Presort => self
                .presort
                .lock()
                .await
                .until_due(Instant::now())
                .map_or(backoff, |due| due.min(backoff)),
            _ => backoff,
        }
    }

    async fn fetch_next(&self) -> Result<bool> {
        if self.paused(&self.fetch_paused_until).await {
            return Ok(false);
        }
        if INGESTION.presort_enabled && self.paused(&self.agents_paused_until).await {
            return Ok(false);
        }
        let Some(item) = items::claim(&self.pool, Stage::Fetch).await? else {
            return Ok(false);
        };
        let Some(shortcode) = items::shortcode(&item.source_url) else {
            items::mark(&self.pool, &item, "gone", None).await?;
            self.count("gone").await;
            return Ok(true);
        };
        match fetch_post(shortcode).await {
            Err(blocked) => {
                let pause = self.pause_fetches(&blocked).await;
                items::release(&self.pool, &item, Stage::Fetch, Some(pause.as_secs())).await?;
                Ok(false)
            }
            Ok(PostPage::Deleted | PostPage::Private | PostPage::Unread) => {
                // No post to read, usually a deleted one; look once more before giving up.
                if item.attempts >= 2 {
                    items::mark(&self.pool, &item, "gone", None).await?;
                    self.count("gone").await;
                } else {
                    items::release(&self.pool, &item, Stage::Fetch, None).await?;
                }
                Ok(true)
            }
            Ok(PostPage::Post(post)) => {
                self.count("fetched").await;
                if presort::applies(&item) {
                    let full = {
                        let mut batches = self.presort.lock().await;
                        batches.add(item, post, Instant::now());
                        batches.take_full()
                    };
                    if let Some(batch) = full {
                        self.presort_batch(batch).await?;
                    }
                } else {
                    items::settle_fetched(&self.pool, &item, &post, "ready", None).await?;
                }
                self.wake.notify();
                Ok(true)
            }
        }
    }

    /// Send the oldest presort batch once its first post has waited long enough.
    async fn presort_next(&self) -> Result<bool> {
        let due = self.presort.lock().await.take_due(Instant::now());
        let Some(batch) = due else {
            return Ok(false);
        };
        self.presort_batch(batch).await?;
        Ok(true)
    }

    /// Sort one batch and settle its posts. While agents wait for Claude, and when
    /// the presort fails, every post is kept; a usage limit pauses the agents too.
    async fn presort_batch(&self, batch: Vec<Waiting>) -> Result<()> {
        let posts: Vec<&Value> = batch.iter().map(|waiting| &waiting.post).collect();
        let verdicts = if self.paused_now(&self.agents_paused_until).await {
            presort::keep_all(batch.len())
        } else {
            match presort::sort(&posts).await {
                Ok(verdicts) => verdicts,
                Err(error) => {
                    match agent_pause(&error, 0, Utc::now()) {
                        Some(wait) => self.pause_agents(wait, &error).await,
                        None => tracing::warn!(
                            "Presort failed, so its {} posts go to agents ({error:#})",
                            batch.len()
                        ),
                    }
                    self.count("presort_failed").await;
                    presort::keep_all(batch.len())
                }
            }
        };
        presort::settle(&self.pool, &batch, &verdicts).await?;
        let skipped: Vec<&str> = batch
            .iter()
            .zip(&verdicts)
            .filter(|(_, verdict)| **verdict == Verdict::Skip)
            .filter_map(|(waiting, _)| items::shortcode(&waiting.item.source_url))
            .collect();
        tracing::info!(
            "Presort kept {} of {} posts; skipped {}",
            batch.len() - skipped.len(),
            batch.len(),
            skipped.join(" ")
        );
        for verdict in &verdicts {
            self.count(match verdict {
                Verdict::Keep => "presort_kept",
                Verdict::Skip => "presort_skipped",
            })
            .await;
        }
        Ok(())
    }

    /// Posts still waiting for a presort batch go back to be fetched and sorted again.
    async fn give_back_presort(&self) -> Result<()> {
        let waiting = self.presort.lock().await.take_all();
        for waiting in waiting {
            items::put_back(&self.pool, &waiting.item, Stage::Fetch).await?;
        }
        Ok(())
    }

    /// Send every post still waiting for a presort batch, in full batches.
    async fn presort_all(&self) -> Result<()> {
        let waiting = self.presort.lock().await.take_all();
        let mut waiting = waiting.into_iter().peekable();
        while waiting.peek().is_some() {
            let batch = waiting
                .by_ref()
                .take(INGESTION.presort_batch_size)
                .collect();
            self.presort_batch(batch).await?;
        }
        Ok(())
    }

    /// Read the profile of one club that needs a logo or a real name (`club_logos`);
    /// refused reads pause with post fetches, and a page that did not render is read again soon.
    async fn fill_club_logo_next(&self) -> Result<bool> {
        if self.paused(&self.fetch_paused_until).await {
            return Ok(false);
        }
        let next = self.club_logos.lock().await.take_next(&self.pool).await?;
        let Some(taken) = next else {
            return Ok(false);
        };
        match club_logos::read_handle(&self.pool, &taken).await {
            Ok(Read::Done) => self.count("club_logo_read").await,
            Ok(Read::NoPublicProfile) => self.count("club_logo_no_public_profile").await,
            Ok(Read::NotRendered) => {
                self.count("club_logo_not_rendered").await;
                self.club_logos.lock().await.retry_soon(taken)?;
            }
            Err(error) => {
                if let Some(blocked) = is_blocked(&error) {
                    self.pause_fetches(blocked).await;
                    self.club_logos.lock().await.give_back(taken)?;
                    return Ok(false);
                }
                return Err(error);
            }
        }
        // Club logos are background work: space the reads out behind the post fetches.
        self.stopping
            .sleep(Duration::from_secs_f64(
                INGESTION.club_logo_read_delay_seconds,
            ))
            .await;
        Ok(true)
    }

    /// Read one followed club's profile that is due and queue its new posts
    /// (`post_sweep`); refused reads pause with post fetches.
    async fn sweep_next(&self, lane: usize) -> Result<bool> {
        let (step, gap) = {
            let mut lanes = self.post_sweep_lanes.lock().await;
            if let Err(error) = lanes.settle(epoch_seconds()) {
                tracing::warn!("Post sweep lanes could not be saved ({error:#})");
            }
            (lanes.active(), lanes.start_gap())
        };
        if lane >= step.lanes
            || (lane > 0 && self.fetch_refusals_in_a_row.load(Ordering::SeqCst) > 0)
        {
            return Ok(false);
        }
        if self.paused(&self.fetch_paused_until).await {
            return Ok(false);
        }
        let (due, start) = {
            let mut sweep = self.post_sweep.lock().await;
            let Some(due) = sweep.take_next(&self.pool).await? else {
                return Ok(false);
            };
            (due, sweep.reserve_start(std::time::Instant::now(), gap))
        };
        // Every lane together stays under the sweep's reads per minute.
        self.stopping
            .sleep(start.saturating_duration_since(std::time::Instant::now()))
            .await;
        if self.paused_now(&self.fetch_paused_until).await {
            // Another lane was refused while this one waited for its turn.
            self.post_sweep.lock().await.give_back(due);
            return Ok(false);
        }
        let read = match post_sweep::read_handle(&self.pool, &due).await {
            Ok(read) => read,
            Err(error) => {
                self.post_sweep.lock().await.give_back(due);
                if let Some(blocked) = is_blocked(&error) {
                    self.pause_fetches(blocked).await;
                    return Ok(false);
                }
                return Err(error);
            }
        };
        // A read already under way when another lane was refused says nothing about now.
        if !self.paused_now(&self.fetch_paused_until).await {
            self.fetch_refusals_in_a_row.store(0, Ordering::SeqCst);
        }
        let recorded = post_sweep::record(&self.pool, &due, &read).await;
        self.post_sweep.lock().await.done(&due.handle);
        recorded?;
        match read {
            SweepRead::Profile { queued, .. } => {
                self.count("post_sweep_read").await;
                if queued > 0 {
                    tracing::info!(handle = %due.handle, school = %due.school, queued, "Post sweep queued posts");
                    for _ in 0..queued {
                        self.count("post_sweep_post").await;
                    }
                    self.wake.notify();
                }
            }
            SweepRead::NoPublicProfile => self.count("post_sweep_no_public_profile").await,
            SweepRead::NotRendered => self.count("post_sweep_not_rendered").await,
        }
        // Background work like the club logos: space the reads out behind the post fetches.
        self.stopping
            .sleep(Duration::from_secs_f64(step.read_delay_seconds))
            .await;
        Ok(true)
    }

    /// Ask whether the post behind one listed thing is still up (`source_checks`). A lane
    /// of the sweep finds out first whether a pause is really over, since these requests
    /// come out of the same patience Instagram has with the sweep.
    async fn check_post_next(&self) -> Result<bool> {
        let control = controlbox::source_checks();
        if !control.enabled || self.fetch_refusals_in_a_row.load(Ordering::SeqCst) > 0 {
            return Ok(false);
        }
        if self.paused(&self.fetch_paused_until).await {
            return Ok(false);
        }
        let Some(due) = source_checks::next_post(&self.pool).await? else {
            let look_again = Duration::from_secs(control.look_again_minutes * 60);
            self.stopping.sleep(look_again).await;
            return Ok(true);
        };
        match source_checks::check_post(&self.pool, &due).await {
            Ok(_) => self.count("source_post_asked").await,
            Err(error) => {
                if let Some(blocked) = is_blocked(&error) {
                    self.pause_fetches(blocked).await;
                    return Ok(false);
                }
                return Err(error);
            }
        }
        self.stopping
            .sleep(source_checks::post_gap(due.listed, &control))
            .await;
        Ok(true)
    }

    /// Whether a pause holds now, without waiting for it.
    async fn paused_now(&self, until: &Mutex<Option<Instant>>) -> bool {
        until
            .lock()
            .await
            .is_some_and(|until| until > Instant::now())
    }

    /// Whether a pause holds the lane back; if so, first wait for it to end or a wake-up.
    async fn paused(&self, until: &Mutex<Option<Instant>>) -> bool {
        let until = *until.lock().await;
        let Some(remaining) = until.and_then(|until| until.checked_duration_since(Instant::now()))
        else {
            return false;
        };
        self.wake.wait(self.wake.seen(), remaining).await;
        true
    }

    /// Pause every logged-out read; a refusal that starts a new pause counts toward the
    /// post sweep's lanes and lengthens the pause (reads already under way when the pause
    /// began do neither). Returns the pause.
    async fn pause_fetches(&self, blocked: &FetchBlocked) -> Duration {
        let now = Instant::now();
        let (started, pause) = {
            let mut until = self.fetch_paused_until.lock().await;
            let started = until.is_none_or(|until| until <= now);
            if started {
                self.fetch_refusals_in_a_row.fetch_add(1, Ordering::SeqCst);
            }
            let pause = fetch_pause(self.fetch_refusals_in_a_row.load(Ordering::SeqCst));
            *until = Some(now + pause);
            (started, pause)
        };
        tracing::warn!(
            "Instagram refused logged-out fetches ({blocked}); pausing for {} minutes",
            pause.as_secs() / 60
        );
        if started {
            if let Err(error) = self.post_sweep_lanes.lock().await.refused(epoch_seconds()) {
                tracing::warn!("Post sweep lanes could not be saved ({error:#})");
            }
            if let Err(error) = post_sweep::tally_refusal(&self.pool).await {
                tracing::warn!("Post sweep refusal could not be counted ({error:#})");
            }
        }
        self.count("fetch_blocked").await;
        pause
    }

    async fn process_next(&self) -> Result<bool> {
        if self.paused(&self.agents_paused_until).await {
            return Ok(false);
        }
        let Some(item) = items::claim(&self.pool, Stage::Ready).await? else {
            return Ok(false);
        };
        // Two posts from one club never race to edit the same listings.
        let lock = self
            .club_locks
            .lock()
            .await
            .entry(club_key(&item))
            .or_default()
            .clone();
        let _club = lock.lock().await;
        let publisher = self.publisher(&item).await?;
        match agent::ingest(&self.pool, &item, publisher.as_deref()).await {
            Ok(reading) => {
                self.agent_failures_in_a_row.store(0, Ordering::SeqCst);
                items::mark(
                    &self.pool,
                    &item,
                    if reading.changed { "done" } else { "not_event" },
                    Some(&reading.note),
                )
                .await?;
                if item.source == "instagram" {
                    source_checks::post_read(&self.pool, &item.source_url).await;
                }
                self.count("processed").await;
            }
            // Source content stays out of logs.
            Err(error) => match self.claude_unavailable(&error) {
                Some(wait) => {
                    items::put_back(&self.pool, &item, Stage::Ready).await?;
                    self.pause_agents(wait, &error).await;
                    self.count("claude_unavailable").await;
                }
                None => {
                    // The row is retried, then given up.
                    tracing::warn!(
                        "Ingestion item failed (attempt {}): {error:#}",
                        item.attempts
                    );
                    items::release(&self.pool, &item, Stage::Ready, None).await?;
                    self.count("failed").await;
                }
            },
        }
        Ok(true)
    }

    fn claude_unavailable(&self, error: &anyhow::Error) -> Option<Duration> {
        let in_a_row = self.agent_failures_in_a_row.fetch_add(1, Ordering::SeqCst) + 1;
        agent_pause(error, in_a_row, Utc::now())
    }

    async fn pause_agents(&self, wait: Duration, error: &anyhow::Error) {
        let now = Instant::now();
        let resume = now
            .checked_add(wait)
            .unwrap_or(now + Duration::from_secs(INGESTION.agent_pause_seconds));
        let mut until = self.agents_paused_until.lock().await;
        // Every lane's run fails at once; one warning says so.
        if until.is_none_or(|until| until <= now) {
            tracing::warn!(
                "Claude is unavailable, so agents pause for {} min ({error:#})",
                wait.as_secs().div_ceil(60)
            );
        }
        *until = Some(until.map_or(resume, |until| until.max(resume)));
    }

    async fn publisher(&self, item: &Item) -> Result<Option<String>> {
        let Some(source_id) = item.directory_source_id else {
            return Ok(None);
        };
        let mut publishers = self.publishers.lock().await;
        if publishers
            .as_ref()
            .is_none_or(|known| !known.contains_key(&source_id))
        {
            let rows: Vec<(i64, Option<String>)> =
                sqlx::query_as("SELECT id, default_club_ig FROM public.directory_sources")
                    .fetch_all(&self.pool)
                    .await?;
            *publishers = Some(rows.into_iter().collect());
        }
        Ok(publishers
            .as_ref()
            .and_then(|known| known.get(&source_id).cloned().flatten()))
    }
}

/// How long every agent waits after a run failed with `error`, `failures_in_a_row`
/// runs into a streak, when Claude is unavailable: its usage limit turned the run
/// away, or so many runs in a row have failed (`agent_failure_streak`) that no one
/// row explains it. `None` leaves the failure to the row.
fn agent_pause(
    error: &anyhow::Error,
    failures_in_a_row: u64,
    now: DateTime<Utc>,
) -> Option<Duration> {
    let pause = Duration::from_secs(INGESTION.agent_pause_seconds);
    if let Some(limited) = error.downcast_ref::<Limited>() {
        let until_reset = limited
            .resets_at
            .and_then(|reset| (reset - now).to_std().ok());
        return Some(until_reset.unwrap_or(pause));
    }
    (failures_in_a_row >= INGESTION.agent_failure_streak).then_some(pause)
}

fn club_key(item: &Item) -> String {
    if let Some(source_id) = item.directory_source_id {
        return format!("directory:{source_id}");
    }
    let posted_by = item
        .post
        .as_ref()
        .and_then(|post| post.get("ownerUsername"))
        .and_then(Value::as_str);
    let owner = item
        .club_ig
        .as_deref()
        .or(posted_by)
        .unwrap_or("")
        .trim()
        .trim_start_matches('@')
        .to_lowercase();
    if !owner.is_empty() {
        return format!("instagram:{owner}");
    }
    if let Some(club) = item.club_id {
        return format!("club:{club}");
    }
    let path = url::Url::parse(&item.source_url)
        .map(|url| url.path().to_owned())
        .unwrap_or_default();
    format!("url:{path}")
}

/// How long logged-out reads wait after this many refusals in a row: twice as long each
/// time, up to the longest pause. Tried again every 12 minutes, Instagram's login wall stood
/// for 8 hours on 2026-12-31, and the next one came after only 963 reads.
fn fetch_pause(refusals_in_a_row: u32) -> Duration {
    let doublings = refusals_in_a_row.saturating_sub(1).min(31);
    Duration::from_secs(
        INGESTION
            .fetch_block_pause_seconds
            .saturating_mul(1 << doublings)
            .min(INGESTION.fetch_block_longest_pause_seconds),
    )
}

/// Fetch and process queued rows; keep waiting for more unless `wait_for_work` is off.
pub async fn process_queue(
    pool: PgPool,
    wait_for_work: bool,
    stopping: Stop,
) -> Result<BTreeMap<&'static str, u64>> {
    let directory = state_directory();
    std::fs::create_dir_all(&directory)?;
    let lock = File::options()
        .create(true)
        .append(true)
        .open(directory.join("process.lock"))?;
    if lock.try_lock_exclusive().is_err() {
        return Ok(BTreeMap::from([("busy", 1)]));
    }
    // Nothing else runs agents now, so whatever a killed run left behind can go.
    remove_leftovers(agent::WORKDIR_PREFIX);
    // An interrupted run may have left changes whose side effects never ran,
    // including rows whose agent was killed before storing their posters.
    changes::drain(&pool, true).await?;
    let processor = Arc::new(Processor {
        pool,
        stopping: stopping.clone(),
        wake: Wake::default(),
        stats: Mutex::default(),
        club_locks: Mutex::default(),
        publishers: Mutex::default(),
        fetch_paused_until: Mutex::default(),
        fetch_refusals_in_a_row: AtomicU32::default(),
        agents_paused_until: Mutex::default(),
        agent_failures_in_a_row: AtomicU64::default(),
        presort: Mutex::default(),
        club_logos: Mutex::new(ClubLogos::new(directory.join("club_logos.json"))),
        post_sweep: Mutex::default(),
        post_sweep_lanes: Mutex::new(Lanes::new(directory.join("post_sweep.json"))),
    });

    let lanes = |lane: Lane, count: usize| {
        (0..count)
            .map(|_| {
                let processor = Arc::clone(&processor);
                tokio::spawn(async move { processor.work(lane, wait_for_work).await })
            })
            .collect::<Vec<_>>()
    };

    if wait_for_work {
        let listener = Arc::clone(&processor);
        tokio::spawn(async move {
            let waker = Arc::clone(&listener);
            notify::listen_for_changes(
                &listener.pool.connect_options(),
                "ingestion_items",
                move |_| waker.wake.notify(),
                listener.stopping.clone(),
            )
            .await;
        });
        let mut tasks = lanes(Lane::Fetch, INGESTION.fetch_lanes);
        if INGESTION.presort_enabled {
            tasks.extend(lanes(Lane::Presort, 1));
        }
        tasks.extend(lanes(Lane::Process, INGESTION.parallel_agents));
        tasks.extend(lanes(Lane::ClubLogos, 1));
        // Every lane the sweep may grow to; those past its current count wait.
        tasks.extend((0..post_sweep::MAX_LANES).flat_map(|lane| lanes(Lane::PostSweep(lane), 1)));
        tasks.extend(lanes(Lane::SourcePosts, 1));
        tasks.push(tokio::spawn(source_checks::run(
            processor.pool.clone(),
            stopping.clone(),
        )));
        if INGESTION.labeler_enabled {
            tasks.push(tokio::spawn(labels::run(
                processor.pool.clone(),
                stopping.clone(),
            )));
        }
        if PREMIUM.career_labels.enabled {
            tasks.push(tokio::spawn(career_labels::run(
                processor.pool.clone(),
                stopping.clone(),
            )));
        }
        if !DISCORD_ANNOUNCEMENTS.channel_ids.is_empty() {
            tasks.push(tokio::spawn(discord::run(
                processor.pool.clone(),
                stopping.clone(),
            )));
        }
        for task in tasks {
            task.await?;
        }
        processor.give_back_presort().await?;
    } else {
        // A one-off run fetches and sorts everything first so agents see every post.
        for task in lanes(Lane::Fetch, INGESTION.fetch_lanes) {
            task.await?;
        }
        processor.presort_all().await?;
        for task in lanes(Lane::Process, INGESTION.parallel_agents) {
            task.await?;
        }
    }
    stopping.set();
    processor.wake.notify();
    let stats = processor.stats.lock().await.clone();
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use anyhow::anyhow;
    use chrono::{DateTime, TimeDelta, Utc};

    use super::super::items::Item;
    use super::{agent_pause, club_key, fetch_pause};
    use crate::claude::Limited;
    use crate::controlbox::INGESTION;

    fn limited(resets_at: Option<DateTime<Utc>>) -> anyhow::Error {
        Limited {
            agent: "Ingestion agent",
            message: "You've hit your 5-hour limit".into(),
            resets_at,
        }
        .into()
    }

    #[test]
    fn a_clubs_posts_and_announcements_take_turns() {
        let item = |source: &str, post, club_id, club_ig: Option<&str>| Item {
            source_url: "https://discord.com/channels/9/44/101".into(),
            school: "uwaterloo".into(),
            source: source.into(),
            post: Some(post),
            directory_source_id: None,
            attempts: 1,
            carousel_requested: false,
            club_id,
            club_ig: club_ig.map(str::to_owned),
        };
        let post = serde_json::json!({"ownerUsername": "@Chess.Club"});
        let none = serde_json::json!({});
        assert_eq!(
            club_key(&item("instagram", post, None, None)),
            "instagram:chess.club"
        );
        assert_eq!(
            club_key(&item("discord", none.clone(), Some(7), Some("chess.club"))),
            "instagram:chess.club"
        );
        assert_eq!(
            club_key(&item("discord", none.clone(), Some(7), None)),
            "club:7"
        );
        assert_eq!(
            club_key(&item("discord", none, None, None)),
            "url:/channels/9/44/101"
        );
    }

    #[test]
    fn each_refusal_in_a_row_waits_twice_as_long_up_to_the_longest_pause() {
        let first = Duration::from_secs(INGESTION.fetch_block_pause_seconds);
        let longest = Duration::from_secs(INGESTION.fetch_block_longest_pause_seconds);
        assert_eq!(fetch_pause(1), first);
        assert_eq!(fetch_pause(2), first * 2);
        assert_eq!(fetch_pause(3), first * 4);
        assert_eq!(fetch_pause(20), longest);
        assert_eq!(fetch_pause(u32::MAX), longest);
    }

    #[test]
    fn a_usage_limit_pauses_agents_until_it_resets() {
        let now: DateTime<Utc> = "2026-11-07T09:29:45Z".parse().unwrap();
        let reset = now + TimeDelta::minutes(41);
        assert_eq!(
            agent_pause(&limited(Some(reset)), 1, now),
            Some(Duration::from_secs(41 * 60))
        );
    }

    #[test]
    fn a_usage_limit_with_no_reset_ahead_pauses_for_the_control_box_time() {
        let now: DateTime<Utc> = "2026-11-07T09:29:45Z".parse().unwrap();
        let pause = Some(Duration::from_secs(INGESTION.agent_pause_seconds));
        assert_eq!(agent_pause(&limited(None), 1, now), pause);
        let passed = now - TimeDelta::seconds(5);
        assert_eq!(agent_pause(&limited(Some(passed)), 1, now), pause);
    }

    #[test]
    fn other_failures_pause_agents_only_once_they_come_in_a_streak() {
        let now = Utc::now();
        let failed = anyhow!("Ingestion agent failed (exit 1)");
        let streak = INGESTION.agent_failure_streak;
        assert_eq!(agent_pause(&failed, 1, now), None);
        assert_eq!(agent_pause(&failed, streak - 1, now), None);
        assert_eq!(
            agent_pause(&failed, streak, now),
            Some(Duration::from_secs(INGESTION.agent_pause_seconds))
        );
    }
}
