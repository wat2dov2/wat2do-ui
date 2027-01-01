//! The caption presort in front of the ingestion agents.
//!
//! Most fetched Instagram posts hold nothing to list, and each would cost a full
//! agent run with its images and database tools. So before a fetched post becomes
//! `ready`, one Claude call with no tools reads the captions of up to
//! `presort_batch_size` posts (`ingestion/presort.md` in the local prompts folder)
//! and marks each one KEEP or SKIP. A skipped post ends `not_event` with its post
//! stored, exactly as if its agent had found nothing; a kept one becomes `ready`.
//!
//! A batch goes once it is full or its first post has waited `presort_wait_seconds`.
//! Posts wait in memory, still claimed at the `fetch` stage, so a post the processor
//! never settled (it stopped) is fetched and sorted again once its claim runs out.
//! Every failure keeps the whole batch: no post is ever dropped because the presort
//! could not read it. Only Instagram posts are sorted, never one a club asked us to
//! feature in a carousel, and a post with almost no caption is kept without asking.

use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use tokio::time::Instant;

use super::items::{self, Item};
use crate::claude::{self, Agent};
use crate::controlbox::INGESTION;
use crate::prompts;

/// Inside the agents' prefix, so the processor's start clears what a killed call left.
const WORKDIR_PREFIX: &str = "wat2do-ingestion-presort-";
/// A caption shorter than this is kept without asking: its details must be in the image.
const SHORT_CAPTION_CHARACTERS: usize = 15;
/// How much of a caption the presort reads.
const CAPTION_CHARACTERS: usize = 1500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Keep,
    Skip,
}

/// Whether a fetched row goes through the presort before its agent.
pub fn applies(item: &Item) -> bool {
    INGESTION.presort_enabled && item.source == "instagram" && !item.carousel_requested
}

/// A fetched post waiting for its batch.
pub struct Waiting {
    pub item: Item,
    pub post: Value,
    since: Instant,
}

/// Fetched posts waiting for a presort batch, oldest first.
#[derive(Default)]
pub struct Batches {
    waiting: Vec<Waiting>,
}

impl Batches {
    /// Add a fetched post; one fetched again replaces its earlier copy.
    pub fn add(&mut self, item: Item, post: Value, now: Instant) {
        self.waiting
            .retain(|waiting| waiting.item.source_url != item.source_url);
        self.waiting.push(Waiting {
            item,
            post,
            since: now,
        });
    }

    /// The oldest batch, once it is full.
    pub fn take_full(&mut self) -> Option<Vec<Waiting>> {
        (self.waiting.len() >= INGESTION.presort_batch_size).then(|| self.take())
    }

    /// The oldest batch, once it is full or its first post has waited long enough.
    pub fn take_due(&mut self, now: Instant) -> Option<Vec<Waiting>> {
        let due = self.waiting.len() >= INGESTION.presort_batch_size
            || self.until_due(now) == Some(Duration::ZERO);
        due.then(|| self.take())
    }

    /// How long until the oldest batch is due, or `None` with nothing waiting.
    pub fn until_due(&self, now: Instant) -> Option<Duration> {
        let first = self.waiting.first()?;
        let due = first.since + Duration::from_secs(INGESTION.presort_wait_seconds);
        Some(due.saturating_duration_since(now))
    }

    /// Every post waiting, at once.
    pub fn take_all(&mut self) -> Vec<Waiting> {
        std::mem::take(&mut self.waiting)
    }

    fn take(&mut self) -> Vec<Waiting> {
        let size = self.waiting.len().min(INGESTION.presort_batch_size);
        self.waiting.drain(..size).collect()
    }
}

/// Every post kept, for a batch the presort could not read.
pub fn keep_all(posts: usize) -> Vec<Verdict> {
    vec![Verdict::Keep; posts]
}

/// Each post's verdict, in order. Posts with almost no caption are kept without
/// asking; an error means no post was judged, and the caller keeps them all.
pub async fn sort(posts: &[&Value]) -> Result<Vec<Verdict>> {
    let asked: Vec<usize> = (0..posts.len())
        .filter(|&index| caption(posts[index]).chars().count() >= SHORT_CAPTION_CHARACTERS)
        .collect();
    let mut verdicts = keep_all(posts.len());
    if asked.is_empty() {
        return Ok(verdicts);
    }
    let answer = ask(&batch_input(asked.iter().map(|&index| posts[index]))).await?;
    for (position, verdict) in read_answer(&answer, asked.len())?.into_iter().enumerate() {
        verdicts[asked[position]] = verdict;
    }
    Ok(verdicts)
}

/// Store each fetched post and move its row on: `not_event` when the presort
/// skipped it, else `ready` for its agent.
pub async fn settle(pool: &PgPool, batch: &[Waiting], verdicts: &[Verdict]) -> Result<()> {
    for (waiting, verdict) in batch.iter().zip(verdicts) {
        let (status, note) = match verdict {
            Verdict::Keep => ("ready", None),
            Verdict::Skip => ("not_event", Some("Skipped by the caption check")),
        };
        items::settle_fetched(pool, &waiting.item, &waiting.post, status, note).await?;
    }
    Ok(())
}

fn caption(post: &Value) -> &str {
    post.get("caption")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
}

/// One JSON line per post, numbered from 0: who posted it, what kind of post it is,
/// how many images a carousel has, the day it went up and its caption.
fn batch_input<'a>(posts: impl Iterator<Item = &'a Value>) -> String {
    let lines: Vec<String> = posts
        .enumerate()
        .map(|(index, post)| {
            let posted = post.get("timestamp").and_then(Value::as_str).unwrap_or("");
            json!({
                "i": index,
                "account": post.get("ownerUsername").and_then(Value::as_str).unwrap_or(""),
                "type": post.get("type").and_then(Value::as_str).unwrap_or(""),
                "images": post.get("childPosts").and_then(Value::as_array).map_or(0, Vec::len),
                "posted": posted.get(..10).unwrap_or(posted),
                "caption": caption(post).chars().take(CAPTION_CHARACTERS).collect::<String>(),
            })
            .to_string()
        })
        .collect();
    format!("Posts (one JSON per line):\n{}", lines.join("\n"))
}

async fn ask(input: &str) -> Result<Map<String, Value>> {
    let system_prompt = prompts::read("ingestion/presort.md")?;
    let schema = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["decisions"],
        "properties": {
            "decisions": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["i", "d"],
                    "properties": {
                        "i": {"type": "integer"},
                        "d": {"enum": ["KEEP", "SKIP"]},
                    },
                },
            },
        },
    });
    let workdir = tempfile::Builder::new().prefix(WORKDIR_PREFIX).tempdir()?;
    claude::run_agent(
        input,
        workdir.path(),
        Agent {
            name: "Ingestion presort",
            job: "ingestion-presort",
            model: &INGESTION.presort_model,
            effort: None,
            system_prompt: Some(&system_prompt),
            tools: &[],
            allowed_tools: &[],
            schema: &schema,
            timeout: Duration::from_secs(INGESTION.presort_timeout_seconds),
            env: claude::claude_environment(),
        },
    )
    .await
}

/// The verdicts for `posts` posts: SKIP only where the answer says so for that
/// post and nowhere says KEEP; a post the answer leaves out is kept.
fn read_answer(answer: &Map<String, Value>, posts: usize) -> Result<Vec<Verdict>> {
    let decisions = answer
        .get("decisions")
        .and_then(Value::as_array)
        .context("Ingestion presort gave no decisions")?;
    let mut skipped = vec![false; posts];
    let mut kept = vec![false; posts];
    for decision in decisions {
        let Some(index) = decision
            .get("i")
            .and_then(Value::as_u64)
            .and_then(|index| usize::try_from(index).ok())
            .filter(|&index| index < posts)
        else {
            continue;
        };
        match decision.get("d").and_then(Value::as_str) {
            Some("SKIP") => skipped[index] = true,
            _ => kept[index] = true,
        }
    }
    Ok((0..posts)
        .map(|index| {
            if skipped[index] && !kept[index] {
                Verdict::Skip
            } else {
                Verdict::Keep
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::{Value, json};
    use tokio::time::Instant;

    use super::{Batches, Verdict, applies, batch_input, read_answer, sort};
    use crate::controlbox::INGESTION;
    use crate::ingestion::items::Item;

    fn item(number: usize, source: &str) -> Item {
        Item {
            source_url: format!("https://www.instagram.com/p/post{number}/"),
            school: "uwaterloo".into(),
            source: source.into(),
            post: None,
            directory_source_id: None,
            attempts: 1,
            carousel_requested: false,
            club_id: None,
            club_ig: None,
        }
    }

    fn urls(batch: &[super::Waiting]) -> Vec<String> {
        batch
            .iter()
            .map(|waiting| waiting.item.source_url.clone())
            .collect()
    }

    #[test]
    fn the_control_box_turns_the_presort_on_in_batches_of_twenty() {
        assert!(INGESTION.presort_enabled);
        assert_eq!(INGESTION.presort_model, "claude-haiku-5-5");
        assert_eq!(INGESTION.presort_batch_size, 20);
        assert_eq!(INGESTION.presort_wait_seconds, 60);
        assert!(
            INGESTION.presort_wait_seconds + INGESTION.presort_timeout_seconds
                < INGESTION.claim_lease_seconds as u64
        );
    }

    #[test]
    fn only_instagram_posts_no_club_asked_to_feature_are_presorted() {
        assert!(applies(&item(1, "instagram")));
        assert!(!applies(&item(1, "directory")));
        assert!(!applies(&item(1, "dm")));
        let requested = Item {
            carousel_requested: true,
            ..item(1, "instagram")
        };
        assert!(!applies(&requested));
    }

    #[test]
    fn a_batch_goes_once_it_is_full() {
        let now = Instant::now();
        let mut batches = Batches::default();
        for number in 0..INGESTION.presort_batch_size - 1 {
            batches.add(item(number, "instagram"), json!({}), now);
            assert!(batches.take_full().is_none());
        }
        // A post fetched again does not count twice.
        batches.add(item(0, "instagram"), json!({}), now);
        assert!(batches.take_full().is_none());
        batches.add(item(99, "instagram"), json!({}), now);
        batches.add(item(100, "instagram"), json!({}), now);
        let batch = batches.take_full().unwrap();
        assert_eq!(batch.len(), INGESTION.presort_batch_size);
        assert_eq!(batch[0].item.source_url, item(1, "instagram").source_url);
        assert_eq!(
            urls(&batches.take_all()),
            vec![item(100, "instagram").source_url]
        );
    }

    #[test]
    fn a_lone_post_goes_after_the_wait() {
        let now = Instant::now();
        let wait = Duration::from_secs(INGESTION.presort_wait_seconds);
        let mut batches = Batches::default();
        assert_eq!(batches.until_due(now), None);
        assert!(batches.take_due(now).is_none());
        batches.add(item(1, "instagram"), json!({}), now);
        batches.add(
            item(2, "instagram"),
            json!({}),
            now + Duration::from_secs(5),
        );
        assert_eq!(batches.until_due(now), Some(wait));
        assert!(
            batches
                .take_due(now + wait - Duration::from_secs(1))
                .is_none()
        );
        let batch = batches.take_due(now + wait).unwrap();
        assert_eq!(batch.len(), 2);
        assert_eq!(batches.until_due(now + wait), None);
    }

    #[test]
    fn each_post_is_one_numbered_line_with_its_caption_cut_short() {
        let long = "a".repeat(2000);
        let posts = [
            json!({
                "ownerUsername": "gamesclub",
                "type": "Sidecar",
                "timestamp": "2026-11-28T18:00:00+00:00",
                "caption": "  Games night Friday 7pm SLC  ",
                "childPosts": [{}, {}, {}],
                "displayUrl": "https://cdn.example/1.jpg",
            }),
            json!({"type": "Video", "caption": long}),
        ];
        let input = batch_input(posts.iter());
        let lines: Vec<&str> = input.lines().collect();
        assert_eq!(lines[0], "Posts (one JSON per line):");
        let first: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(
            first,
            json!({
                "i": 0,
                "account": "gamesclub",
                "type": "Sidecar",
                "images": 3,
                "posted": "2026-11-28",
                "caption": "Games night Friday 7pm SLC",
            })
        );
        let second: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(second["i"], 1);
        assert_eq!(second["images"], 0);
        assert_eq!(second["caption"].as_str().unwrap().len(), 1500);
    }

    #[test]
    fn only_a_clear_skip_skips_a_post() {
        let answer = json!({"decisions": [
            {"i": 0, "d": "SKIP"},
            {"i": 1, "d": "KEEP"},
            {"i": 3, "d": "SKIP"},
            {"i": 3, "d": "KEEP"},
            {"i": 9, "d": "SKIP"},
        ]});
        let verdicts = read_answer(answer.as_object().unwrap(), 5).unwrap();
        // Post 2 was left out, post 3 got both answers, and there is no post 9.
        assert_eq!(
            verdicts,
            vec![
                Verdict::Skip,
                Verdict::Keep,
                Verdict::Keep,
                Verdict::Keep,
                Verdict::Keep
            ]
        );
    }

    #[test]
    fn an_answer_without_decisions_is_an_error() {
        for answer in [json!({}), json!({"decisions": "SKIP"})] {
            assert!(read_answer(answer.as_object().unwrap(), 2).is_err());
        }
    }

    #[tokio::test]
    async fn posts_with_almost_no_caption_are_kept_without_asking() {
        // No Claude call is made: none of these captions is long enough to judge.
        let posts = [
            json!({"caption": ""}),
            json!({"caption": "  link in bio  "}),
            json!({}),
        ];
        let posts: Vec<&Value> = posts.iter().collect();
        assert_eq!(sort(&posts).await.unwrap(), vec![Verdict::Keep; 3]);
    }
}
