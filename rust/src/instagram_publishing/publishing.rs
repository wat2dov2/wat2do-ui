//! Posting a claimed carousel (`service.py`). The emulator worker's Claude
//! sitting posts each school's ready draft for today in the Instagram app when
//! it is that school's turn (`prepare-draft`, then `record-post`), then does
//! everything after the post itself: the like, repost, comment, song, club
//! tags and the story of each event's original post. While `post_through_api`
//! is on, the morning post and `publish-draft` post it through the Graph API
//! instead. The admin's Publish button always posts one batch the API claimed
//! that way (`publish-batch`).
//!
//! A draft waits in review until it has `minimum_event_slides` events a
//! carousel posted at that moment is still in time for; its picks carry over
//! to the next day's draft (`drafts::carried_picks`).
//!
//! The slides are drawn from the events' live data at this moment, uploaded,
//! and handed to Meta as one carousel. Once posted, the batch keeps the
//! images it posted, and its song and story wait for the emulator worker. A
//! failed carousel is recorded on the batch, which an admin can publish
//! again.

use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use chrono::{DateTime, Utc};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::meta::{GRAPH_HOST, MetaClient, PublishingQuota, account_refused, post_refused};
use super::rendering::Renderer;
use super::stickers::{self, Ask};
use super::{Refused, error_message, isoformat, job_error};
use crate::api::events::model::Event;
use crate::api::events::store;
use crate::api::routes::instagram_publishing::batches::{
    self, Batch, DraftUpdate, KIND_EVENTS, STATUS_FAILED, STATUS_PUBLISHED, STATUS_PUBLISHING,
    STATUS_READY_FOR_REVIEW,
};
use crate::api::routes::instagram_publishing::credentials::load_account_credentials;
use crate::controlbox::INSTAGRAM_PUBLISHING;
use crate::settings::Settings;
use crate::storage::Storage;

/// The emulator worker adds a song to a carousel whose link it knows.
const MUSIC_PENDING: &str = "pending";
const MUSIC_FAILED: &str = "failed";
/// The emulator worker shares a published carousel's original posts to the story.
const STORY_PENDING: &str = "pending";

/// Where carousels go: the Graph API and Claude for missing stickers (each a
/// stand-in in tests), and the renderer.
pub struct Publisher<'a> {
    db: &'a PgPool,
    encryption_key: String,
    graph_host: String,
    poll_interval: Option<Duration>,
    ask_stickers: Ask,
    renderer: Renderer<'a>,
}

impl<'a> Publisher<'a> {
    pub fn new(db: &'a PgPool, settings: &Settings, storage: &'a Storage) -> Self {
        Self {
            db,
            encryption_key: settings.instagram_token_encryption_key.clone(),
            graph_host: GRAPH_HOST.to_owned(),
            poll_interval: None,
            ask_stickers: stickers::ask_claude,
            renderer: Renderer::new(settings, storage),
        }
    }

    /// Post to a Graph API stand-in, polling it without waiting, and never ask Claude.
    #[cfg(test)]
    pub fn with_graph(mut self, host: &str) -> Self {
        self.graph_host = host.to_owned();
        self.poll_interval = Some(Duration::ZERO);
        self.ask_stickers = stickers::no_answer;
        self
    }

    /// Choose missing stickers with `ask` instead of Claude.
    #[cfg(test)]
    pub fn with_stickers(mut self, ask: Ask) -> Self {
        self.ask_stickers = ask;
        self
    }

    fn graph(&self, access_token: &str) -> Result<MetaClient> {
        let client = MetaClient::with_host(&self.graph_host, access_token)?;
        Ok(match self.poll_interval {
            Some(interval) => client.poll_interval(interval).fetch_retry_delay(interval),
            None => client,
        })
    }

    /// `publish_batch`: post a batch the admin's Publish button claimed and
    /// return its status after. A batch that is not `publishing` is left alone.
    pub async fn publish_batch(&self, batch_id: Uuid) -> Result<String> {
        let batch = batches::get_batch(self.db, batch_id)
            .await
            .map_err(job_error)?;
        if batch.row.status != STATUS_PUBLISHING {
            tracing::warn!(
                "Instagram batch {batch_id} is {}, not publishing",
                batch.row.status
            );
            return Ok(batch.row.status);
        }
        self.publish_claimed(batch).await?;
        Ok(batches::get_batch(self.db, batch_id)
            .await
            .map_err(job_error)?
            .row
            .status)
    }

    /// The account's API posts in Instagram's rolling window and its limit; an
    /// account whose token cannot be used fails here, before any claim.
    pub async fn publishing_quota(&self, account_key: &str) -> Result<PublishingQuota> {
        let credentials =
            load_account_credentials(self.db, &self.encryption_key, account_key, Utc::now())
                .await
                .map_err(job_error)?;
        self.graph(&credentials.access_token)?
            .publishing_quota(&credentials.instagram_user_id)
            .await
    }

    /// `publish-draft`: post the school's events draft for today if it is
    /// still in review (a school's drafts are kept under its slug). A draft
    /// with too few slides still in time stays in review; one that cannot be claimed (an
    /// admin changed it meanwhile, or its account cannot post) is skipped.
    pub async fn publish_draft(&self, school: &str, now: DateTime<Utc>) -> Result<DraftOutcome> {
        let batch = match self.claim_draft(school, now).await? {
            Ok(batch) => batch,
            Err(outcome) => return Ok(outcome),
        };
        let batch_id = batch.row.id;
        let positions_left_out = self.publish_claimed(batch).await?;
        let posted = batches::get_batch(self.db, batch_id)
            .await
            .map_err(job_error)?
            .row;
        Ok(DraftOutcome::Posted {
            status: posted.status,
            batch_id,
            permalink: posted.permalink,
            positions_left_out,
        })
    }

    /// The school's draft for today, claimed for posting, or what kept it in
    /// review: no draft, too few slides, or a claim refused.
    ///
    /// Curation chose the events hours ago, so one that has passed since, or
    /// now starts within `minimum_lead_hours`, leaves the draft here, and with
    /// it the cover's line, which may name it. With too few left the draft is
    /// not touched: it stays in review and its picks carry over. `now` only
    /// says which day's draft is meant.
    async fn claim_draft(
        &self,
        school: &str,
        now: DateTime<Utc>,
    ) -> Result<Result<Batch, DraftOutcome>> {
        let draft: Option<(Uuid, i64)> = sqlx::query_as(
            "SELECT b.id, \
                 (SELECT count(*) FROM public.instagram_publish_items i WHERE i.batch_id = b.id) \
             FROM public.instagram_publish_batches b \
             WHERE b.account_key = $1 AND b.batch_kind = $2 AND b.local_date = $3 \
               AND b.status = $4",
        )
        .bind(school)
        .bind(KIND_EVENTS)
        .bind(super::drafts::local_date(now))
        .bind(STATUS_READY_FOR_REVIEW)
        .fetch_optional(self.db)
        .await?;
        let Some((batch_id, slides)) = draft else {
            return Ok(Err(DraftOutcome::NoDraft));
        };
        let draft = batches::get_batch(self.db, batch_id)
            .await
            .map_err(job_error)?;
        let posting_at = Utc::now();
        let kept: Vec<i64> = draft
            .items
            .iter()
            .filter_map(|item| item.event.as_ref())
            .filter(|event| batches::in_time(event, posting_at))
            .map(|event| event.id)
            .collect();
        if kept.len() < INSTAGRAM_PUBLISHING.minimum_event_slides {
            return Ok(Err(DraftOutcome::TooFewEvents { batch_id }));
        }
        let claimed = async {
            let mut version = i64::from(draft.row.version);
            if (kept.len() as i64) < slides {
                let trimmed = batches::update_batch(
                    self.db,
                    batch_id,
                    DraftUpdate {
                        version,
                        caption_intro: draft.row.caption_intro.clone(),
                        cover_body: String::new(),
                        event_ids: kept,
                    },
                )
                .await?;
                version = i64::from(trimmed.row.version);
            }
            batches::claim_batch(self.db, &self.encryption_key, batch_id, version).await
        }
        .await;
        Ok(claimed.map_err(|error| DraftOutcome::Skipped {
            error: error_message(&job_error(error)),
        }))
    }

    /// `prepare-draft`: claim the school's ready draft for today and draw its
    /// slides, for the sitting agent to post by hand in the Instagram app
    /// (Tony, 2026-12-02: "posts included"). The batch stays `publishing`, so
    /// no admin edit or other post reaches it, until `record_post` records the
    /// post or `release` hands it back to review.
    pub async fn prepare_draft(&self, school: &str, now: DateTime<Utc>) -> Result<PrepareOutcome> {
        let batch = match self.claim_draft(school, now).await? {
            Ok(batch) => batch,
            Err(outcome) => return Ok(PrepareOutcome::NotClaimed(outcome)),
        };
        let batch_id = batch.row.id;
        let drawn = async {
            self.drop_unselected(&batch).await?;
            self.render_slides(&batch, now).await
        }
        .await;
        match drawn {
            Ok(drawn) => Ok(PrepareOutcome::Prepared(Prepared {
                batch_id,
                caption: batch.row.caption.clone(),
                slides: drawn.in_order().into_iter().map(str::to_owned).collect(),
                asset_urls: drawn.events,
                prepared_at: now,
            })),
            Err(error) => {
                self.mark_failed(batch_id, &error).await?;
                Ok(PrepareOutcome::Failed {
                    batch_id,
                    error: error_message(&error),
                })
            }
        }
    }

    /// `record-post`: record the carousel the agent posted by hand from
    /// `prepared`, as `post` records one it posted through the API: the
    /// media ID and link Instagram's API lists for it (the newest carousel
    /// since the draft was prepared, the one at `permalink` when given), the
    /// slides it posted, and its song and story waiting. Returns its link.
    pub async fn record_post(
        &self,
        prepared: &Prepared,
        permalink: Option<&str>,
    ) -> Result<String> {
        let batch = batches::get_batch(self.db, prepared.batch_id)
            .await
            .map_err(job_error)?;
        if batch.row.status != STATUS_PUBLISHING {
            return Err(Refused(format!(
                "This carousel is {}, not waiting for a post made by hand",
                batch.row.status
            ))
            .into());
        }
        let credentials = load_account_credentials(
            self.db,
            &self.encryption_key,
            &batch.row.account_key,
            Utc::now(),
        )
        .await
        .map_err(job_error)?;
        let media = self
            .graph(&credentials.access_token)?
            .list_recent_media(RECENT_MEDIA)
            .await?;
        let Some(found) = posted_media(&media, prepared.prepared_at, permalink) else {
            return Err(Refused(
                "Instagram's API lists no carousel posted since the draft was prepared yet; \
                 try again in a minute"
                    .into(),
            )
            .into());
        };
        let Some(drawn) = prepared.drawn() else {
            return Err(Refused("The prepared draft is missing slides".into()).into());
        };
        let mut items: Vec<&batches::Item> = batch.items.iter().collect();
        items.sort_by_key(|item| item.row.position);
        self.record_published(
            &batch,
            &items,
            PostedCarousel {
                media_id: found.id,
                permalink: Some(found.permalink.clone()),
                drawn,
                published_at: found.posted_at,
            },
        )
        .await?;
        crate::revalidation::revalidate_schools(&schools_of(&batch), &["events"]).await;
        Ok(found.permalink)
    }

    /// `release-draft`: hand a prepared draft that was never posted back to
    /// review, so its picks carry over or an admin can post it; false when it is
    /// no longer being posted by hand.
    pub async fn release(&self, batch_id: Uuid) -> Result<bool> {
        let released = sqlx::query(
            "UPDATE public.instagram_publish_batches \
             SET status = $2, version = version + 1, updated_at = now() \
             WHERE id = $1 AND status = $3",
        )
        .bind(batch_id)
        .bind(STATUS_READY_FOR_REVIEW)
        .bind(STATUS_PUBLISHING)
        .execute(self.db)
        .await?;
        Ok(released.rows_affected() == 1)
    }

    /// `publish_claimed_batch`: post a claimed batch; any failure marks it
    /// failed with the reason. Returns why it went up without its positions
    /// slide, if it did.
    async fn publish_claimed(&self, batch: Batch) -> Result<Option<String>> {
        match self.try_publish(&batch).await {
            Ok(positions_left_out) => Ok(positions_left_out),
            Err(error) => {
                self.mark_failed(batch.row.id, &error).await?;
                Ok(None)
            }
        }
    }

    async fn mark_failed(&self, batch_id: Uuid, error: &anyhow::Error) -> Result<()> {
        tracing::error!("Instagram batch {batch_id} failed to publish: {error:#}");
        sqlx::query(
            "UPDATE public.instagram_publish_batches \
             SET status = $2, error_message = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(batch_id)
        .bind(STATUS_FAILED)
        .bind(error_message(error))
        .bind(Utc::now())
        .execute(self.db)
        .await?;
        Ok(())
    }

    async fn try_publish(&self, batch: &Batch) -> Result<Option<String>> {
        let credentials = load_account_credentials(
            self.db,
            &self.encryption_key,
            &batch.row.account_key,
            Utc::now(),
        )
        .await
        .map_err(job_error)?;
        if batch.row.instagram_user_id.as_deref() != Some(credentials.instagram_user_id.as_str()) {
            return Err(
                Refused("Instagram account credentials no longer match this batch".into()).into(),
            );
        }
        self.drop_unselected(batch).await?;
        let result = self.post(&credentials.access_token, batch).await;
        // The feeds show which events were posted, whatever happened after.
        if result.is_ok() || result.as_ref().is_err_and(|(posted, _)| *posted) {
            crate::revalidation::revalidate_schools(&schools_of(batch), &["events"]).await;
        }
        result.map_err(|(_, error)| error)
    }

    /// The claim locks out edits; history keeps exactly the slides posted.
    async fn drop_unselected(&self, batch: &Batch) -> Result<()> {
        let selected: Vec<i32> = batch
            .items
            .iter()
            .filter_map(|item| item.row.event_id)
            .collect();
        sqlx::query(
            "DELETE FROM public.instagram_publish_items WHERE batch_id = $1 \
             AND published_at IS NULL AND (event_id IS NULL OR NOT event_id = ANY($2))",
        )
        .bind(batch.row.id)
        .bind(&selected)
        .execute(self.db)
        .await?;
        Ok(())
    }

    /// `_publish_claimed_batch`: draw the slides, post the carousel and keep
    /// what was posted. Returns why it has no positions slide, if one was left
    /// out. The error says whether Instagram already has the post.
    async fn post(
        &self,
        access_token: &str,
        batch: &Batch,
    ) -> Result<Option<String>, (bool, anyhow::Error)> {
        let before = |error: anyhow::Error| (false, error);
        let client = self.graph(access_token).map_err(before)?;
        let row = &batch.row;
        let user_id = row.instagram_user_id.as_deref().unwrap_or_default();
        let mut items: Vec<&batches::Item> = batch.items.iter().collect();
        items.sort_by_key(|item| item.row.position);
        let mut drawn = self
            .render_slides(batch, Utc::now())
            .await
            .map_err(before)?;
        let media_id = post_drawn(&client, user_id, &mut drawn, &row.caption)
            .await
            .map_err(before)?;
        let positions_left_out = drawn.positions_left_out.clone();
        let published_at = Utc::now();
        let permalink = match client.get_permalink(&media_id).await {
            Ok(permalink) => Some(permalink),
            Err(_) => {
                // Already posted: a missing link only means no song is added.
                tracing::warn!("Instagram did not return the permalink for media {media_id}");
                None
            }
        };
        self.record_published(
            batch,
            &items,
            PostedCarousel {
                media_id,
                permalink,
                drawn,
                published_at,
            },
        )
        .await
        .map_err(|error| (true, error))?;
        Ok(positions_left_out)
    }

    /// Every slide drawn from the events and positions as they are now and
    /// uploaded, each event on the occurrence a carousel posted `now` promotes
    /// and with stickers, chosen now for one that has none.
    async fn render_slides(&self, batch: &Batch, now: DateTime<Utc>) -> Result<Drawn> {
        let row = &batch.row;
        let chosen = stickers::complete(self.db, self.ask_stickers, batch, now).await;
        let mut items: Vec<&batches::Item> = batch.items.iter().collect();
        items.sort_by_key(|item| item.row.position);
        let mut events = Vec::new();
        for item in &items {
            let event = item
                .event
                .as_ref()
                .ok_or_else(|| anyhow!("slide {} has no event", item.row.id))?;
            events.push(event_slide(self.db, &chosen, event, now).await?);
        }
        let cover = self
            .renderer
            .cover(
                &events,
                &row.school,
                &row.cover_body,
                &row.local_date.to_string(),
                batch.new_event_count,
                &row.batch_kind,
            )
            .await?;
        let mut event_slides = Vec::new();
        for event in &events {
            let slide = self.renderer.event(event).await?;
            event_slides.push((event["id"].as_i64().unwrap_or_default(), slide.url));
        }
        let mut others = Vec::new();
        // An event that ended since the batch was read has no date left to list.
        for event in &batch.other_events {
            if batches::promoted_occurrence(event, now).is_some() {
                others.push(Value::Object(slide_payload(self.db, event, now).await?));
            }
        }
        let outro = self
            .renderer
            .outro(&others, &row.school, &row.batch_kind)
            .await?;
        let mut drawn = Drawn {
            cover: cover.url,
            events: event_slides,
            outro: outro.url,
            positions: None,
            positions_left_out: None,
        };
        if !batch.position_posts.is_empty() {
            let slide = self
                .renderer
                .positions(&batch.position_posts, &row.school)
                .await;
            match slide {
                Ok(slide) => drawn.positions = Some(slide.url),
                Err(error) => drawn.leave_out_positions(&error),
            }
        }
        Ok(drawn)
    }

    /// The slides are history now: the batch keeps the images it posted
    /// while the events behind them move on.
    async fn record_published(
        &self,
        batch: &Batch,
        items: &[&batches::Item],
        posted: PostedCarousel,
    ) -> Result<()> {
        for item in items {
            let asset_url = item.row.event_id.and_then(|id| {
                posted
                    .drawn
                    .events
                    .iter()
                    .find(|(event_id, _)| *event_id == i64::from(id))
                    .map(|(_, url)| url.clone())
            });
            sqlx::query(
                "UPDATE public.instagram_publish_items \
                 SET published_at = $2, published_asset_url = $3, updated_at = $2 WHERE id = $1",
            )
            .bind(item.row.id)
            .bind(posted.published_at)
            .bind(asset_url)
            .execute(self.db)
            .await?;
        }
        let story_status = INSTAGRAM_PUBLISHING
            .share_event_posts_to_story
            .then_some(STORY_PENDING);
        let (music_status, music_error) = match posted.permalink {
            Some(_) => (MUSIC_PENDING, None),
            None => (
                MUSIC_FAILED,
                Some("Instagram did not return the post's link"),
            ),
        };
        sqlx::query(
            "UPDATE public.instagram_publish_batches SET status = $2, meta_media_id = $3, \
             permalink = $4, music_status = $5, music_error = $6, published_cover_url = $7, \
             published_outro_url = $8, published_positions_url = $9, published_at = $10, \
             updated_at = $10, error_message = NULL, story_status = $11, story_error = NULL \
             WHERE id = $1",
        )
        .bind(batch.row.id)
        .bind(STATUS_PUBLISHED)
        .bind(&posted.media_id)
        .bind(&posted.permalink)
        .bind(music_status)
        .bind(music_error)
        .bind(&posted.drawn.cover)
        .bind(&posted.drawn.outro)
        .bind(&posted.drawn.positions)
        .bind(posted.published_at)
        .bind(story_status)
        .execute(self.db)
        .await?;
        Ok(())
    }
}

/// What `publish_draft` did with a school's draft for today.
#[derive(Debug, PartialEq, Eq)]
pub enum DraftOutcome {
    /// The school has no draft for today in review.
    NoDraft,
    /// Too few slides still in time to post: the draft stays in review.
    TooFewEvents { batch_id: Uuid },
    /// The draft could not be claimed, for this reason.
    Skipped { error: String },
    /// Claimed and posted: the batch's status after (`published`, or
    /// `failed` with the reason recorded on it) and the post's link.
    Posted {
        status: String,
        batch_id: Uuid,
        permalink: Option<String>,
        /// Why it went up without its positions slide, if it did.
        positions_left_out: Option<String>,
    },
}

impl DraftOutcome {
    /// The line `wat2do-instagram publish-draft` prints.
    pub fn to_json(&self) -> Value {
        match self {
            Self::NoDraft => json!({"status": "none"}),
            Self::TooFewEvents { batch_id } => {
                json!({"status": "too_few_events", "batch_id": batch_id})
            }
            Self::Skipped { error } => json!({"status": "skipped", "error": error}),
            Self::Posted {
                status,
                batch_id,
                permalink,
                positions_left_out,
            } => {
                let mut line =
                    json!({"status": status, "batch_id": batch_id, "permalink": permalink});
                if let Some(reason) = positions_left_out {
                    line["positions_left_out"] = json!(reason);
                }
                line
            }
        }
    }
}

/// A carousel's drawn slides, each image by what it shows.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Drawn {
    cover: String,
    /// Each event's slide, by event ID, in carousel order.
    events: Vec<(i64, String)>,
    outro: String,
    /// The slide of new positions, when a club is recruiting.
    positions: Option<String>,
    /// Why the carousel goes up without that slide though a club is recruiting.
    positions_left_out: Option<String>,
}

impl Drawn {
    /// An extra slide never costs the school its post: go on without it.
    fn leave_out_positions(&mut self, error: &anyhow::Error) {
        tracing::warn!("The carousel goes up without its positions slide: {error:#}");
        self.positions = None;
        self.positions_left_out = Some(error_message(error));
    }

    /// Every image in posting order: the cover, the events, the outro, the positions.
    fn in_order(&self) -> Vec<&str> {
        std::iter::once(&self.cover)
            .chain(self.events.iter().map(|(_, url)| url))
            .chain([&self.outro])
            .chain(&self.positions)
            .map(String::as_str)
            .collect()
    }
}

/// Why Instagram has no post from a carousel it was offered.
struct Unposted {
    error: anyhow::Error,
    /// Instagram had been asked to publish it, not only to take its slides.
    asked_to_publish: bool,
}

impl Unposted {
    /// Whether other slides may be offered instead: only when nothing can have
    /// gone up (the school would have two posts) and Instagram did not refuse
    /// the account itself.
    fn may_offer_again(&self) -> bool {
        if self.asked_to_publish {
            post_refused(&self.error)
        } else {
            !account_refused(&self.error)
        }
    }
}

/// Offer Instagram a carousel of `slides`, each in a new container (one that
/// is already in a carousel is refused), and publish it. Returns its media ID.
async fn offer(
    client: &MetaClient,
    user_id: &str,
    slides: &[&str],
    caption: &str,
) -> Result<String, Unposted> {
    let carousel = async {
        let mut child_ids = Vec::new();
        for (index, slide) in slides.iter().enumerate() {
            // Name the slide Meta refused, so a failed batch says which image it was.
            let child = async {
                let child = client.create_image_container(user_id, slide).await?;
                client.wait_until_ready(&child).await?;
                anyhow::Ok(child)
            }
            .await
            .with_context(|| format!("slide {} of {} ({slide})", index + 1, slides.len()))?;
            child_ids.push(child);
        }
        let carousel = client
            .create_carousel_container(user_id, &child_ids, caption)
            .await?;
        client.wait_until_ready(&carousel).await?;
        anyhow::Ok(carousel)
    }
    .await
    .map_err(|error| Unposted {
        error,
        asked_to_publish: false,
    })?;
    client
        .publish(user_id, &carousel)
        .await
        .map_err(|error| Unposted {
            error,
            asked_to_publish: true,
        })
}

/// Post the drawn carousel and return its media ID. Meta's guide allows twenty
/// images, but its error list still has one for more than ten (code 100,
/// subcode 2207028), so a carousel refused with its positions slide is offered
/// once more without it (Tony, 2026-12-24).
async fn post_drawn(
    client: &MetaClient,
    user_id: &str,
    drawn: &mut Drawn,
    caption: &str,
) -> Result<String> {
    match offer(client, user_id, &drawn.in_order(), caption).await {
        Err(refused) if drawn.positions.is_some() && refused.may_offer_again() => {
            drawn.leave_out_positions(&refused.error);
            offer(client, user_id, &drawn.in_order(), caption).await
        }
        offered => offered,
    }
    .map_err(|unposted| unposted.error)
}

/// How many of the account's newest posts `record_post` looks through.
const RECENT_MEDIA: usize = 10;
/// A post made by hand is listed with Instagram's clock; it may read a little
/// before the moment the draft was prepared on the Mac's.
const CLOCK_SLACK_MINUTES: i64 = 2;

/// The slides `prepare-draft` drew for a carousel the agent posts by hand, and
/// what `record-post` needs to record it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Prepared {
    pub batch_id: Uuid,
    pub caption: String,
    /// Every slide's image in posting order (`Drawn::in_order`).
    pub slides: Vec<String>,
    /// Each event's slide image, by event ID.
    pub asset_urls: Vec<(i64, String)>,
    pub prepared_at: DateTime<Utc>,
}

impl Prepared {
    /// The slides by what they show, or `None` when one is missing.
    fn drawn(&self) -> Option<Drawn> {
        let mut slides = self.slides.iter().cloned();
        let cover = slides.next()?;
        let mut closing = slides.skip(self.asset_urls.len());
        Some(Drawn {
            cover,
            events: self.asset_urls.clone(),
            outro: closing.next()?,
            positions: closing.next(),
            positions_left_out: None,
        })
    }
}

/// What `prepare_draft` did with a school's draft for today.
#[derive(Debug)]
pub enum PrepareOutcome {
    /// No draft was claimed, as `publish_draft` would say.
    NotClaimed(DraftOutcome),
    Prepared(Prepared),
    /// Claimed, but a slide could not be drawn: the batch is marked failed.
    Failed {
        batch_id: Uuid,
        error: String,
    },
}

impl PrepareOutcome {
    /// The line `wat2do-instagram prepare-draft` prints.
    pub fn to_json(&self) -> Value {
        match self {
            Self::NotClaimed(outcome) => outcome.to_json(),
            Self::Prepared(prepared) => {
                let mut line = json!({"status": "prepared"});
                if let (Value::Object(line), Ok(Value::Object(fields))) =
                    (&mut line, serde_json::to_value(prepared))
                {
                    line.extend(fields);
                }
                line
            }
            Self::Failed { batch_id, error } => {
                json!({"status": "failed", "batch_id": batch_id, "error": error})
            }
        }
    }
}

/// A carousel Instagram's API lists for the account.
#[derive(Debug, PartialEq, Eq)]
pub struct PostedMedia {
    pub id: String,
    pub permalink: String,
    pub posted_at: DateTime<Utc>,
}

/// The newest carousel in `media` (the API's `/me/media` list) posted since
/// `since`, the one at `permalink` when given.
pub fn posted_media(
    media: &[Value],
    since: DateTime<Utc>,
    permalink: Option<&str>,
) -> Option<PostedMedia> {
    let wanted = permalink.map(shortcode);
    let earliest = since - chrono::Duration::minutes(CLOCK_SLACK_MINUTES);
    media
        .iter()
        .filter_map(|item| {
            if item["media_type"].as_str() != Some("CAROUSEL_ALBUM") {
                return None;
            }
            let link = item["permalink"].as_str()?;
            let posted_at =
                DateTime::parse_from_str(item["timestamp"].as_str()?, "%Y-%m-%dT%H:%M:%S%z")
                    .ok()?
                    .with_timezone(&Utc);
            let matches = wanted.as_ref().is_none_or(|code| *code == shortcode(link));
            (posted_at >= earliest && matches).then(|| PostedMedia {
                id: item["id"].as_str().unwrap_or_default().to_owned(),
                permalink: link.to_owned(),
                posted_at,
            })
        })
        .filter(|found| !found.id.is_empty())
        .max_by_key(|found| found.posted_at)
}

/// A post link's shortcode ("https://www.instagram.com/p/ABC/?igsh=x" is "ABC").
fn shortcode(link: &str) -> String {
    let path = link.split(['?', '#']).next().unwrap_or_default();
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    parts
        .by_ref()
        .find(|part| matches!(*part, "p" | "reel" | "reels" | "tv"));
    parts.next().unwrap_or(path).to_owned()
}

/// The schools whose feeds show the carousel's events.
fn schools_of(batch: &Batch) -> Vec<String> {
    let mut schools = vec![batch.row.school.clone()];
    schools.extend(
        batch
            .items
            .iter()
            .filter_map(|item| item.event.as_ref()?.school.clone()),
    );
    schools
}

/// What `refresh_slide` drew for a posted carousel's corrected event.
#[derive(Debug, Serialize)]
pub struct RefreshedSlide {
    /// The slide's place in the posted carousel, the cover being 0.
    pub slide: usize,
    /// How many slides the carousel has, cover, outro and positions included.
    pub slides: usize,
    /// The corrected slide's image.
    pub url: String,
    /// The carousel's caption, rebuilt from its events as they are now.
    pub caption: String,
}

impl Publisher<'_> {
    /// Draw a posted carousel's slide for `event_id` again from the event as it is now
    /// (after a club's correction), keep it as the slide's image, and rebuild the
    /// caption from the carousel's events. Instagram's post itself is left to the
    /// emulator, the one place a posted carousel can be edited.
    pub async fn refresh_slide(&self, batch_id: Uuid, event_id: i32) -> Result<RefreshedSlide> {
        let batch = batches::get_batch(self.db, batch_id)
            .await
            .map_err(job_error)?;
        if batch.row.status != STATUS_PUBLISHED {
            return Err(anyhow!("batch {batch_id} is not posted"));
        }
        let mut items: Vec<&batches::Item> = batch.items.iter().collect();
        items.sort_by_key(|item| item.row.position);
        let (index, item) = items
            .iter()
            .enumerate()
            .find(|(_, item)| item.row.event_id == Some(event_id))
            .ok_or_else(|| anyhow!("event {event_id} is not on batch {batch_id}"))?;
        let event = item
            .event
            .as_ref()
            .ok_or_else(|| anyhow!("event {event_id} is gone"))?;
        // The slide and caption keep the dates the carousel promoted when it went up.
        let posted_at = batch.row.published_at.unwrap_or_else(Utc::now);
        let slide = self
            .renderer
            .event(&event_slide(self.db, &batch.sticker_selections, event, posted_at).await?)
            .await?;
        sqlx::query(
            "UPDATE public.instagram_publish_items \
             SET published_asset_url = $2, updated_at = now() WHERE id = $1",
        )
        .bind(item.row.id)
        .bind(&slide.url)
        .execute(self.db)
        .await?;
        let events: Vec<&Event> = items
            .iter()
            .filter_map(|item| item.event.as_ref())
            .collect();
        let caption = batches::caption_for(
            self.db,
            &events,
            &batch.row.school,
            &batch.row.caption_intro,
            posted_at,
        )
        .await
        .map_err(job_error)?;
        sqlx::query(
            "UPDATE public.instagram_publish_batches SET caption = $2, updated_at = now() \
             WHERE id = $1",
        )
        .bind(batch_id)
        .bind(&caption)
        .execute(self.db)
        .await?;
        Ok(RefreshedSlide {
            slide: index + 1,
            slides: items.len() + 2 + usize::from(batch.row.published_positions_url.is_some()),
            url: slide.url,
            caption,
        })
    }
}

/// One event's slide as the renderer reads it in a carousel posted `now`,
/// with its stickers from `chosen`, the batch's.
async fn event_slide(
    db: &PgPool,
    chosen: &IndexMap<String, Vec<String>>,
    event: &Event,
    now: DateTime<Utc>,
) -> Result<Value> {
    let mut payload = slide_payload(db, event, now).await?;
    if let Some(labels) = chosen.get(&event.id.to_string()) {
        let labels: Vec<&String> = labels
            .iter()
            .take(INSTAGRAM_PUBLISHING.maximum_stickers_per_event)
            .collect();
        payload.insert("sticker_labels".into(), serde_json::json!(labels));
    }
    Ok(Value::Object(payload))
}

/// What Instagram now shows for a batch.
struct PostedCarousel {
    media_id: String,
    permalink: Option<String>,
    drawn: Drawn,
    published_at: DateTime<Utc>,
}

/// `_slide_payload`: the event as the renderer reads it, flattened onto the
/// occurrence a carousel posted `now` promotes ([`batches::promoted_occurrence`]),
/// with the school's zone (slides print local times).
pub async fn slide_payload(
    db: &PgPool,
    event: &Event,
    now: DateTime<Utc>,
) -> Result<serde_json::Map<String, Value>> {
    let occurrence = batches::promoted_occurrence(event, now)
        .ok_or_else(|| anyhow!("event {} has no date to come", event.id))?;
    let Value::Object(mut payload) = serde_json::to_value(event.summary())? else {
        return Err(anyhow!("an event summary is an object"));
    };
    payload.shift_remove("occurrences");
    payload.insert(
        "dtstart_utc".into(),
        isoformat(&occurrence.dtstart_utc).into(),
    );
    payload.insert(
        "dtend_utc".into(),
        occurrence
            .dtend_utc
            .as_ref()
            .map_or(Value::Null, |end| isoformat(end).into()),
    );
    let tz = store::school_timezone(db, event.school.as_deref())
        .await
        .map_err(job_error)?;
    payload.insert("tz".into(), tz.into());
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instagram_publishing::fake_http::{FakeServer, Recorded, Reply, json_reply, serve};
    use crate::pyjson::dumps_sorted;

    #[test]
    fn publish_draft_prints_one_line_of_what_it_did() {
        let batch_id = Uuid::nil();
        let printed = |outcome: DraftOutcome| dumps_sorted(&outcome.to_json(), None);
        assert_eq!(printed(DraftOutcome::NoDraft), r#"{"status": "none"}"#);
        assert_eq!(
            printed(DraftOutcome::TooFewEvents { batch_id }),
            r#"{"batch_id": "00000000-0000-0000-0000-000000000000", "status": "too_few_events"}"#
        );
        assert_eq!(
            printed(DraftOutcome::Skipped {
                error: "Instagram account requires reauthorization".into()
            }),
            r#"{"error": "Instagram account requires reauthorization", "status": "skipped"}"#
        );
        assert_eq!(
            printed(DraftOutcome::Posted {
                status: "published".into(),
                batch_id,
                permalink: Some("https://www.instagram.com/p/ABC123/".into()),
                positions_left_out: None,
            }),
            r#"{"batch_id": "00000000-0000-0000-0000-000000000000", "permalink": "https://www.instagram.com/p/ABC123/", "status": "published"}"#
        );
        // A post that failed is recorded on the batch, which has no link.
        assert_eq!(
            printed(DraftOutcome::Posted {
                status: "failed".into(),
                batch_id,
                permalink: None,
                positions_left_out: None,
            }),
            r#"{"batch_id": "00000000-0000-0000-0000-000000000000", "permalink": null, "status": "failed"}"#
        );
        let line = DraftOutcome::Posted {
            status: "published".into(),
            batch_id,
            permalink: None,
            positions_left_out: Some("Invalid parameter".into()),
        }
        .to_json();
        assert_eq!(line["positions_left_out"], "Invalid parameter");
    }

    fn media(id: &str, kind: &str, code: &str, timestamp: &str) -> Value {
        json!({
            "id": id,
            "media_type": kind,
            "permalink": format!("https://www.instagram.com/p/{code}/"),
            "timestamp": timestamp,
        })
    }

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn a_post_made_by_hand_is_the_newest_carousel_since_the_draft_was_prepared() {
        let listed = [
            media("3", "IMAGE", "STORYPIC", "2026-12-02T14:50:00+0000"),
            media("2", "CAROUSEL_ALBUM", "TODAY", "2026-12-02T14:44:00+0000"),
            media(
                "1",
                "CAROUSEL_ALBUM",
                "YESTERDAY",
                "2026-12-01T14:40:00+0000",
            ),
        ];
        let found = posted_media(&listed, at("2026-12-02T14:40:00Z"), None).unwrap();
        assert_eq!(
            found,
            PostedMedia {
                id: "2".into(),
                permalink: "https://www.instagram.com/p/TODAY/".into(),
                posted_at: at("2026-12-02T14:44:00Z"),
            }
        );
        // Instagram's clock may read a minute behind the Mac's.
        assert!(posted_media(&listed, at("2026-12-02T14:45:00Z"), None).is_some());
        // Nothing posted since: yesterday's carousel is never taken for today's.
        assert_eq!(
            posted_media(&listed, at("2026-12-02T14:50:00Z"), None),
            None
        );
    }

    #[test]
    fn a_given_link_picks_its_own_post_whatever_its_share_parameters() {
        let listed = [
            media("5", "CAROUSEL_ALBUM", "OTHER", "2026-12-02T15:00:00+0000"),
            media("4", "CAROUSEL_ALBUM", "MINE", "2026-12-02T14:44:00+0000"),
        ];
        let since = at("2026-12-02T14:40:00Z");
        let mine = posted_media(
            &listed,
            since,
            Some("https://www.instagram.com/p/MINE/?igsh=abc123"),
        );
        assert_eq!(mine.unwrap().id, "4");
        assert_eq!(
            posted_media(&listed, since, Some("https://www.instagram.com/p/GONE/")),
            None
        );
    }

    #[test]
    fn prepare_draft_prints_the_slides_to_post_by_hand() {
        let batch_id = Uuid::nil();
        let prepared = Prepared {
            batch_id,
            caption: "Fresh events 👀\n🗓 Fri".into(),
            slides: vec![
                "https://media.test/cover.jpg".into(),
                "https://media.test/7.jpg".into(),
                "https://media.test/outro.jpg".into(),
            ],
            asset_urls: vec![(7, "https://media.test/7.jpg".into())],
            prepared_at: at("2026-12-02T14:40:00Z"),
        };
        let line = PrepareOutcome::Prepared(prepared.clone()).to_json();
        assert_eq!(line["status"], "prepared");
        assert_eq!(line["slides"][2], "https://media.test/outro.jpg");
        // record-post reads the same line back from the file the sitting saved.
        assert_eq!(serde_json::from_value::<Prepared>(line).unwrap(), prepared);
        assert_eq!(
            PrepareOutcome::NotClaimed(DraftOutcome::NoDraft).to_json(),
            json!({"status": "none"})
        );
    }

    /// A full carousel's drawn slides: the cover, eight events and the outro,
    /// then `positions`.
    fn drawn(positions: Option<&str>) -> Drawn {
        Drawn {
            cover: "cover".into(),
            events: (1..=8).map(|id| (id, format!("event-{id}"))).collect(),
            outro: "outro".into(),
            positions: positions.map(Into::into),
            positions_left_out: None,
        }
    }

    #[test]
    fn a_prepared_draft_tells_its_outro_from_its_positions_slide() {
        let prepared = |drawn: &Drawn| Prepared {
            batch_id: Uuid::nil(),
            caption: String::new(),
            slides: drawn.in_order().into_iter().map(str::to_owned).collect(),
            asset_urls: drawn.events.clone(),
            prepared_at: at("2026-12-24T14:40:00Z"),
        };
        let full = drawn(Some("positions"));
        assert_eq!(full.in_order().len(), 11);
        assert_eq!(full.in_order()[9..], ["outro", "positions"]);
        assert_eq!(prepared(&full).drawn(), Some(full));
        let without = drawn(None);
        assert_eq!(prepared(&without).drawn(), Some(without));
        // A list cut short has no outro to record.
        let mut short = prepared(&drawn(None));
        short.slides.pop();
        assert_eq!(short.drawn(), None);
    }

    /// A Graph API stand-in that numbers its containers and answers through
    /// `refuse` first, which is told how many children the carousel offered
    /// has (none while its slides are still being taken).
    async fn graph(
        refuse: impl Fn(&Recorded, usize) -> Option<Reply> + Send + Sync + 'static,
    ) -> FakeServer {
        let made = std::sync::atomic::AtomicUsize::new(0);
        let children = std::sync::atomic::AtomicUsize::new(0);
        serve(move |request| {
            use std::sync::atomic::Ordering::SeqCst;
            let body = request.text();
            if body.starts_with("media_type=CAROUSEL") {
                children.store(body.matches("%2C").count() + 1, SeqCst);
            } else if body.starts_with("image_url=") {
                children.store(0, SeqCst);
            }
            if let Some(reply) = refuse(request, children.load(SeqCst)) {
                return reply;
            }
            if request.method == "GET" {
                return json_reply(json!({"status_code": "FINISHED"}));
            }
            if is_publish(request) {
                return json_reply(json!({"id": "media-1"}));
            }
            json_reply(json!({"id": format!("c{}", made.fetch_add(1, SeqCst))}))
        })
        .await
    }

    fn error(status: u16, code: i64, message: &str) -> Reply {
        let body = json!({"error": {"message": message, "code": code}});
        (status, "application/json", body.to_string().into_bytes())
    }

    async fn post_to(graph: &FakeServer, drawn: &mut Drawn) -> Result<String> {
        let client = MetaClient::with_host(&graph.url, "token")
            .unwrap()
            .poll_interval(Duration::ZERO)
            .fetch_retry_delay(Duration::ZERO);
        post_drawn(&client, "1784", drawn, "Hi").await
    }

    /// The children of each carousel Instagram was offered, in order.
    fn offered(graph: &FakeServer) -> Vec<Vec<String>> {
        let children = |body: String| {
            let rest = body.strip_prefix("media_type=CAROUSEL&children=")?;
            let ids = rest.split('&').next()?.split("%2C");
            Some(ids.map(str::to_owned).collect())
        };
        graph
            .recorded()
            .iter()
            .filter_map(|request| children(request.text()))
            .collect()
    }

    fn publishes(graph: &FakeServer) -> usize {
        graph.recorded().iter().filter(|r| is_publish(r)).count()
    }

    fn is_publish(request: &Recorded) -> bool {
        request.target.ends_with("/media_publish")
    }

    #[tokio::test]
    async fn eleven_slides_go_up_as_they_are_when_instagram_takes_them() {
        let graph = graph(|_, _| None).await;
        let mut full = drawn(Some("positions"));
        assert_eq!(post_to(&graph, &mut full).await.unwrap(), "media-1");
        assert_eq!(full, drawn(Some("positions")));
        assert_eq!(offered(&graph)[0].len(), 11);
        assert_eq!((offered(&graph).len(), publishes(&graph)), (1, 1));
    }

    #[tokio::test]
    async fn a_carousel_refused_with_its_positions_slide_goes_up_without_it() {
        const TOO_MANY: &str = "Your post won't work as a carousel.";
        // Refused as a container, once it is processed, or when it is published.
        let as_container = graph(|request, children| {
            let carousel = request.text().starts_with("media_type=CAROUSEL");
            (carousel && children > 10).then(|| error(400, 100, TOO_MANY))
        })
        .await;
        let once_processed = graph(|request, children| {
            let failed = json!({"status_code": "ERROR", "status": TOO_MANY});
            (request.method == "GET" && children > 10).then(|| json_reply(failed))
        })
        .await;
        let when_published = graph(|request, children| {
            (is_publish(request) && children > 10).then(|| error(400, 100, TOO_MANY))
        })
        .await;
        for (graph, asked) in [(as_container, 1), (once_processed, 1), (when_published, 2)] {
            let mut full = drawn(Some("positions"));
            assert_eq!(post_to(&graph, &mut full).await.unwrap(), "media-1");
            assert_eq!(full.positions, None);
            assert!(full.positions_left_out.unwrap().contains(TOO_MANY));
            let offered = offered(&graph);
            assert_eq!([offered[0].len(), offered[1].len()], [11, 10]);
            // A child already in a carousel is refused, so none is offered twice.
            assert!(offered[1].iter().all(|id| !offered[0].contains(id)));
            assert_eq!((offered.len(), publishes(&graph)), (2, asked));
        }
    }

    #[tokio::test]
    async fn a_positions_image_instagram_cannot_take_leaves_the_post_without_it() {
        let graph = graph(|request, _| {
            let positions = request.text().starts_with("image_url=positions");
            positions.then(|| error(400, 36003, "Invalid aspect ratio"))
        })
        .await;
        let mut full = drawn(Some("positions"));
        assert_eq!(post_to(&graph, &mut full).await.unwrap(), "media-1");
        assert_eq!(full.positions, None);
        assert_eq!(offered(&graph)[0].len(), 10);
        assert_eq!((offered(&graph).len(), publishes(&graph)), (1, 1));
    }

    #[tokio::test]
    async fn a_post_that_may_be_up_is_never_offered_again() {
        // No word from Instagram, or trouble on its side: the post may still go up.
        for reply in [
            (502, "text/html", b"<html>".to_vec()),
            error(500, 2, "Please retry your request later."),
            error(400, -1, "Instagram server error"),
        ] {
            let graph = graph(move |request, _| is_publish(request).then(|| reply.clone())).await;
            let mut full = drawn(Some("positions"));
            assert!(post_to(&graph, &mut full).await.is_err());
            assert_eq!((offered(&graph).len(), publishes(&graph)), (1, 1));
        }
    }

    #[tokio::test]
    async fn an_account_instagram_refuses_is_not_pushed_with_a_second_carousel() {
        for code in [4, 9, 25, 190] {
            let refusal = move || error(400, code, "We restrict certain activity");
            let first_slide =
                graph(move |request, _| request.text().starts_with("image_url=").then(refusal))
                    .await;
            let published = graph(move |request, _| is_publish(request).then(refusal)).await;
            for (graph, asked) in [(first_slide, 0), (published, 1)] {
                let mut full = drawn(Some("positions"));
                assert!(post_to(&graph, &mut full).await.is_err());
                assert_eq!(publishes(&graph), asked);
                assert!(offered(&graph).len() <= 1);
            }
        }
    }

    #[tokio::test]
    async fn a_carousel_without_positions_fails_as_it_did() {
        let graph =
            graph(|request, _| is_publish(request).then(|| error(400, 100, "Invalid parameter")))
                .await;
        let mut plain = drawn(None);
        let error = post_to(&graph, &mut plain).await.unwrap_err();
        assert_eq!(error.to_string(), "Invalid parameter");
        assert_eq!((offered(&graph).len(), publishes(&graph)), (1, 1));
        assert_eq!(plain, drawn(None));
    }
}
