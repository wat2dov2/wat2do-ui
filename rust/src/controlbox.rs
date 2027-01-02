//! Typed views of the `backend/controlbox/*.json` files the Rust services use.
//!
//! The JSON is embedded at compile time, so a binary runs with the settings of
//! the checkout it was built from; `core.controlbox` in Python validates the
//! complete files, and these structs read only the fields Rust needs. Three files are
//! read again whenever they change, so they can be tuned while their service runs:
//! `instagram_account_guard.json` in the browser worker ([`instagram_account_guard`]), and
//! `post_sweep.json` ([`post_sweep`]) and `source_checks.json` ([`source_checks`]) in the
//! ingestion processor.

use std::collections::HashMap;
use std::sync::LazyLock;

use indexmap::IndexMap;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::constants::{
    NOTIFICATION_TYPE_EVENT_CHANGE, NOTIFICATION_TYPE_EVENT_REMINDER,
    NOTIFICATION_TYPE_MORNING_EMAIL,
};

fn parse<T: DeserializeOwned>(name: &str, json: &str) -> T {
    serde_json::from_str(json)
        .unwrap_or_else(|error| panic!("backend/controlbox/{name}.json: {error}"))
}

/// `controlbox/api_server.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApiServer {
    pub python_port: u16,
    pub python_keep_alive_seconds: u64,
    pub python_probe_interval_milliseconds: u64,
    pub python_probe_timeout_seconds: f64,
    pub python_shutdown_seconds: u64,
    pub shutdown_drain_seconds: u64,
    pub upstream_idle_seconds: u64,
    pub database_connections: u32,
    pub database_idle_seconds: u64,
    pub database_acquire_seconds: f64,
    pub database_statement_timeout_milliseconds: u64,
}

/// How long browsers and shared caches keep one response that is the same for
/// every visitor (`api::cache_control`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SharedCache {
    /// Browsers (`max-age`).
    pub max_age_seconds: u32,
    /// Shared caches such as CloudFront, in front of the website and `/api` (`s-maxage`).
    pub shared_max_age_seconds: u32,
    /// How much longer a shared cache still answers with it while it fetches the next.
    pub stale_while_revalidate_seconds: u32,
}

/// `controlbox/api_cache.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApiCache {
    pub event_stats: SharedCache,
    pub constants: SharedCache,
    pub public_catalog: SharedCache,
}

/// How many schools the directory may hold, in `controlbox/discovery_cache.json`.
#[derive(Debug, Deserialize)]
pub struct DiscoveryCache {
    pub maximum_school_count: i64,
}

/// `controlbox/authentication.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Authentication {
    pub session_cookie_days: i64,
    /// The readable cookie beside the refresh cookie: `1` while the browser
    /// holds a session, `0` once the API has found that it holds none.
    pub signed_in_cookie: String,
    pub verification_token_minutes: i64,
    pub access_token_minutes: i64,
    /// Wrong six-digit codes an address may try per window.
    pub code_guess_limit: usize,
    pub code_guess_window_minutes: i64,
    /// Login emails one address may be sent per window.
    pub code_send_limit: usize,
    pub code_send_window_minutes: i64,
    /// How many of an address's latest unexpired login emails still sign in.
    pub live_login_emails: i64,
    /// A just-rotated refresh token still returns its successor for this long.
    pub refresh_token_reuse_seconds: i64,
    /// The `iss` of every access token we sign and accept.
    pub token_issuer: String,
    pub google_client_id: String,
    pub legacy_frontend_origins: Vec<String>,
}

/// `controlbox/contact.json`: who receives contact and sponsor messages, and their limits.
#[derive(Debug, Deserialize)]
pub struct Contact {
    pub recipient_emails: Vec<String>,
    pub maximum_message_length: usize,
    pub business_support: BusinessSupport,
    pub rate_limit: RateLimit,
}

/// The sponsor nomination field limits in `controlbox/contact.json`.
#[derive(Debug, Deserialize)]
pub struct BusinessSupport {
    pub business_name: usize,
}

/// `controlbox/site_messages.json`: the limits on what a visitor sends from the message bubble
/// and on the AI that answers it.
#[derive(Debug, Deserialize)]
pub struct SiteMessages {
    pub maximum_body_length: usize,
    pub maximum_page_path_length: usize,
    /// How many events of one row of the events page a message can name.
    pub maximum_row_events: usize,
    /// How often one person gets an answer.
    pub rate_limit: RateLimit,
    /// How many messages one address can send at all.
    pub flood_limit: RateLimit,
    pub proof_of_work: ProofOfWork,
    pub ai: SiteMessagesAi,
}

/// `controlbox/poster_reading.json`: how the model reads the posters of the submit forms.
#[derive(Debug, Deserialize)]
pub struct PosterReading {
    pub reasoning_effort: String,
    pub service_tier: String,
    pub answer_timeout_seconds: u64,
}

/// `controlbox/danger_words.json`, every field: the words of somebody who may be
/// in danger, as patterns in any case.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DangerWords {
    pub patterns: Vec<String>,
    /// Taken out of the text before it is compared, such as "die laughing".
    pub harmless: Vec<String>,
}

/// `controlbox/campus_help.json`: who helps somebody in danger at each school, by slug.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CampusHelp {
    pub country: HelpCountry,
    pub counselling: Option<HelpOffice>,
    pub sexual_violence: Option<HelpOffice>,
    pub campus_security: Option<HelpOffice>,
}

/// The crisis line has the same number in both, and another name.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize, ToSchema)]
pub enum HelpCountry {
    #[serde(rename = "CA")]
    Canada,
    #[serde(rename = "US")]
    UnitedStates,
}

/// An office as its own page (`source`) gives it. It has a phone or an email address.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelpOffice {
    pub name: String,
    pub phone: Option<String>,
    pub extension: Option<String>,
    /// The phone number as the page writes it, with its extension.
    pub written: Option<String>,
    pub email: Option<String>,
    pub source: String,
}

/// What a browser computes before it sends a message: a counter between the
/// two bounds, each try costing `iterations` rounds of PBKDF2.
#[derive(Debug, Deserialize)]
pub struct ProofOfWork {
    pub iterations: u32,
    pub minimum_counter: u32,
    pub maximum_counter: u32,
    pub expires_seconds: i64,
}

/// The AI that answers the message bubble, and what it may cost.
#[derive(Debug, Deserialize)]
pub struct SiteMessagesAi {
    pub model: String,
    dollars_per_million_tokens: HashMap<String, TokenPrices>,
    pub credit: AiCredit,
    /// The newest messages of a conversation that the AI reads, the one it answers among them.
    pub maximum_turns: usize,
    /// How often one answer may ask for searches, and how many it gets in all.
    pub maximum_search_rounds: usize,
    pub maximum_searches: usize,
    pub maximum_reply_length: usize,
    pub maximum_output_tokens: i64,
    /// For one request to the Claude API, and for a whole answer with its searches.
    pub request_timeout_seconds: u64,
    pub answer_timeout_seconds: u64,
}

impl SiteMessagesAi {
    /// What `model` costs. `core.controlbox` refuses a model without prices.
    pub fn prices(&self) -> &TokenPrices {
        &self.dollars_per_million_tokens[&self.model]
    }
}

/// What a million tokens of one model cost, in dollars.
#[derive(Debug, Deserialize)]
pub struct TokenPrices {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    /// The highest price of input.
    pub cache_write: f64,
}

/// The Claude API credit we get each month, and where the AI stops to keep some of it.
#[derive(Debug, Deserialize)]
pub struct AiCredit {
    pub dollars: i64,
    /// A day every month has.
    pub renews_on_day: u32,
    pub stop_with_dollars_left: i64,
    /// For each UTC day.
    pub maximum_dollars_per_day: i64,
}

/// The read retry policy in `controlbox/database.json`.
#[derive(Debug, Deserialize)]
pub struct Database {
    pub read_attempts: u32,
    pub read_backoff_initial_seconds: f64,
    pub read_backoff_max_seconds: f64,
    pub read_backoff_jitter_seconds: f64,
}

/// One limiter's budget in `controlbox/rate_limits.json`.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct RateLimit {
    pub maximum_requests: usize,
    pub window_seconds: u64,
}

/// The request budgets in `controlbox/rate_limits.json`.
#[derive(Debug, Deserialize)]
pub struct RateLimits {
    pub default: RateLimit,
    pub authentication: RateLimit,
    pub sensitive_authentication: RateLimit,
    pub token_refresh: RateLimit,
    pub anonymous_interactions: RateLimit,
    pub qr_scans: RateLimit,
    pub reports: RateLimit,
    pub submissions: RateLimit,
    pub calendar_feed: RateLimit,
    pub maximum_saved_clubs_per_user: i64,
    pub maximum_saved_positions_per_user: i64,
}

/// `controlbox/ingestion.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ingestion {
    pub model: String,
    pub parallel_agents: usize,
    pub presort_enabled: bool,
    pub presort_model: String,
    pub presort_batch_size: usize,
    pub presort_wait_seconds: u64,
    pub presort_timeout_seconds: u64,
    pub labeler_enabled: bool,
    pub label_model: String,
    pub label_batch_size: usize,
    pub label_wait_seconds: u64,
    pub label_poll_seconds: u64,
    pub label_timeout_seconds: u64,
    pub label_retry_minutes: u64,
    pub fetch_lanes: usize,
    pub fetch_impersonate: String,
    pub fetch_block_pause_seconds: u64,
    pub fetch_block_longest_pause_seconds: u64,
    pub retry_backoff_seconds: u64,
    pub database_retry_seconds: f64,
    pub listener_probe_seconds: f64,
    pub directory_agents: usize,
    pub directory_items_per_run: usize,
    pub directory_horizon_days: u32,
    pub directory_listing_max_bytes: usize,
    pub directory_model_timeout_seconds: u64,
    pub directory_scrape_interval_seconds: u64,
    pub club_directory_scan_days: u64,
    pub club_directory_max_listing_pages: usize,
    pub club_directory_pages_per_run: usize,
    pub club_directory_page_delay_seconds: f64,
    pub club_directory_recheck_days: u64,
    pub claim_lease_seconds: i32,
    pub max_attempts: i32,
    pub agent_failure_streak: u64,
    pub agent_pause_seconds: u64,
    pub model_timeout_seconds: u64,
    pub max_images_per_item: usize,
    pub fetch_timeout_seconds: f64,
    pub club_logo_read_delay_seconds: f64,
    pub club_logo_retry_days: u64,
    pub club_logo_failed_retry_hours: u64,
    pub club_logo_relist_minutes: u64,
    pub profile_renderer: String,
    pub profile_render_wait_ms: u64,
    pub profile_render_timeout_seconds: f64,
    pub launch_agent_timeout_seconds: f64,
    pub title_svg_lanes: usize,
    pub title_svg_attempts: usize,
    /// An event none of whose drawings was kept is drawn again after this many
    /// minutes, a wait that doubles each time up to `title_svg_retry_hours`.
    pub title_svg_retry_minutes: u64,
    pub title_svg_retry_hours: u64,
    pub title_svg_poll_seconds: u64,
    /// Featured titles are drawn by this model at this Claude Code `--effort`, on the
    /// quality login, each within this many seconds.
    pub title_svg_model: String,
    pub title_svg_effort: String,
    pub title_svg_timeout_seconds: u64,
    pub university_event_schools: Vec<String>,
    pub club_directories: Vec<ClubDirectory>,
}

/// `controlbox/post_sweep.json`, every field: the logged-out post sweep, which the
/// processor reads live ([`post_sweep`]).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PostSweepControl {
    /// The ramp, slowest first.
    pub steps: Vec<PostSweepStep>,
    pub start_step: usize,
    /// The ceiling over every lane: read starts are at least a minute divided by this apart.
    pub max_reads_per_minute: f64,
    pub spike_refusals: usize,
    pub spike_hours: f64,
    pub calm_hours: f64,
    pub calm_refusals: usize,
    pub relist_minutes: u64,
    pub schedule: Vec<PostSweepTier>,
    pub dormant_read_every_hours: u64,
    pub failed_retry_hours: u64,
    pub min_post_days: i64,
    pub max_post_days: i64,
    pub older_post_days: i64,
    /// The nightly pass over every followed handle; none keeps the day's rules all day.
    #[serde(default)]
    pub night: Option<PostSweepNight>,
}

/// `controlbox/post_sweep.json` `night`: from `start` to `end` (Toronto time, the window
/// may wrap past midnight) every followed handle not read since the window began is due
/// (a quiet one every few nights), read on this ramp under this ceiling instead of the
/// day's.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PostSweepNight {
    /// False turns the night pass off: the day's rules hold around the clock.
    pub enabled: bool,
    /// "HH:MM", Toronto time.
    pub start: String,
    pub end: String,
    /// The night's ramp, slowest first.
    pub steps: Vec<PostSweepStep>,
    /// The step each night starts on.
    pub start_step: usize,
    pub max_reads_per_minute: f64,
    /// Steps up after this many calm hours (the day's spike and calm refusals still hold).
    pub calm_hours: f64,
    /// Handles whose newest post is unknown go after this many `schedule` tiers.
    pub unknown_after_tiers: usize,
    /// A club whose newest post is older than this many days is quiet and read once
    /// every `quiet_every_nights` nights (1: every night, like the others).
    pub quiet_after_days: i32,
    pub quiet_every_nights: i32,
    /// School by school, the biggest wat2do audience first; false mixes every school.
    #[serde(default = "yes")]
    pub by_school: bool,
    /// Tiers in reverse: dormant clubs first, clubs that posted most recently last, so
    /// they are read nearest the morning's carousel cutoff.
    #[serde(default)]
    pub active_last: bool,
    /// "HH:MM", Toronto time, inside the window: from then on the clubs of the first
    /// `schedule` tier go before every other handle until each was read once more.
    #[serde(default)]
    pub active_again_at: Option<String>,
}

fn yes() -> bool {
    true
}

/// `controlbox/source_checks.json`, every field: whether the addresses of events, roles
/// and clubs still answer, which the processor reads live ([`source_checks`]).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceChecksControl {
    pub enabled: bool,
    /// Off, misses are recorded and nothing is ever confirmed gone.
    pub hide_gone: bool,
    pub recheck_hours: i32,
    pub confirm_after_hours: i32,
    pub past_recheck_days: i32,
    pub posts_per_hour: f64,
    pub past_posts_per_hour: f64,
    pub look_again_minutes: u64,
    pub page_delay_seconds: f64,
    pub page_timeout_seconds: f64,
    pub page_hosts_at_once: usize,
    /// How long a host that refused us is left alone.
    pub refused_host_days: i32,
    /// Sites that closed themselves to us: `x.y` is that host, with or without `www.`,
    /// `*.x.y` everything under it too, and `x.y/path/` only what starts with that.
    pub hosts_not_asked: Vec<String>,
    pub reposts_asked: usize,
    pub repost_same_caption: f64,
    pub repost_min_shared_words: usize,
    pub repost_names_title: f64,
    pub guard_hours: i32,
    pub guard_min_answers: i64,
    pub guard_max_missing_share: f64,
    pub guard_host_missing: i64,
    pub hosts_confirmed_gone: Vec<String>,
}

/// One step of `controlbox/post_sweep.json` `steps`: how many lanes read, each one profile
/// at a time and `read_delay_seconds` apart.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PostSweepStep {
    pub lanes: usize,
    pub read_delay_seconds: f64,
}

/// One step of `controlbox/post_sweep.json` `schedule`: a handle whose newest post is
/// under `newest_post_within_days` old is read every `read_every_hours`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PostSweepTier {
    pub newest_post_within_days: i64,
    pub read_every_hours: u64,
}

/// One official club directory in `controlbox/ingestion.json` `club_directories`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClubDirectory {
    pub name: String,
    pub schools: Vec<String>,
    pub listings: Vec<ClubDirectoryListing>,
    #[serde(default)]
    pub notes: String,
}

/// One listing request; `{page}` in its URL or JSON body pages through it from 1.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClubDirectoryListing {
    pub url: String,
    pub body: Option<String>,
}

/// The event image and video limits, the thumbnail sizes and the claim proof
/// rules in `controlbox/uploads.json`.
#[derive(Debug, Deserialize)]
pub struct Uploads {
    pub event_image_allowed_mime_types: Vec<String>,
    pub event_image_max_size_bytes: usize,
    pub event_image_rendition_width_pixels: u32,
    pub event_image_rendition_quality: u8,
    pub event_image_thumbnail_width_pixels: u32,
    pub event_image_thumbnail_quality: u8,
    pub club_logo_thumbnail_size_pixels: u32,
    pub club_logo_thumbnail_quality: u8,
    pub thumbnail_suffix: String,
    pub event_video_max_size_bytes: usize,
    pub event_video_download_timeout_seconds: u64,
    /// Screenshots and screen recordings, shared verbatim with the claim form's picker.
    pub claim_proof_allowed_mime_types: Vec<String>,
    pub claim_proof_max_size_bytes: usize,
}

/// The directory image floor and Instagram's web app ID in `controlbox/scraping.json`.
#[derive(Debug, Deserialize)]
pub struct Scraping {
    pub directory_minimum_image_dimension_pixels: u32,
    pub instagram_web_app_id: String,
}

/// `controlbox/instagram_browser.json`, every field.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstagramBrowser {
    pub request_timeout_seconds: f64,
    pub apple_event_timeout_seconds: f64,
    pub navigation_interval_seconds: f64,
    pub rate_limit_backoff_seconds: f64,
    pub rate_limit_max_backoff_seconds: f64,
    pub rate_limit_recovery_seconds: f64,
    pub viewport_warm_timeout_seconds: f64,
    pub primary_minimum_viewport_width: u32,
    pub worker_window_height: u32,
    pub worker_window_idle_seconds: f64,
    pub worker_window_idle_wait_seconds: f64,
    pub login_recovery_timeout_seconds: f64,
    pub login_recovery_interval_seconds: f64,
    pub login_recovery_retry_seconds: f64,
    pub login_recovery_max_interval_seconds: f64,
    pub login_recovery_backoff_window_seconds: f64,
    pub account_login_daily_limit: usize,
    pub account_login_spacing_seconds: f64,
    pub login_from_school: String,
    pub login_keychain_service: String,
    pub login_code_email: String,
    pub login_code_keychain_service: String,
    pub login_code_imap_host: String,
    pub login_code_wait_seconds: f64,
    pub interaction_timeout_seconds: f64,
    pub account_transition_grace_seconds: f64,
    pub secondary_cleanup_timeout_seconds: f64,
    /// How soon a paused worker tries again to confirm an interrupted request settled.
    pub cancellation_confirm_retry_seconds: f64,
    /// How long an uncertain like or repost keeps the worker paused before it settles
    /// the tabs and resumes by itself.
    pub uncertain_engagement_hold_seconds: f64,
    pub poll_interval_seconds: f64,
    pub worker_poll_interval_seconds: f64,
    pub job_timeout_seconds: f64,
    pub result_timeout_seconds: f64,
    pub source_poll_interval_seconds: f64,
    pub source_page_size: usize,
    pub engagement_interval_seconds: f64,
    pub engagement_max_wait_seconds: f64,
    /// Following list reads: accounts per page, the random pause before a list's next
    /// page and before a new list, the reads allowed within any hour, and how long a
    /// finished read is kept for the crawl to collect.
    pub following_page_size: usize,
    pub following_page_delay_min_seconds: f64,
    pub following_page_delay_max_seconds: f64,
    pub following_list_delay_min_seconds: f64,
    pub following_list_delay_max_seconds: f64,
    pub following_requests_per_hour: usize,
    pub following_result_retention_seconds: f64,
    pub bootstrap_profile_school: String,
    /// School slug to the name Brave's account switcher shows, in the file's order.
    pub school_switcher_username_overrides: IndexMap<String, String>,
    pub actions: Vec<String>,
    pub parallel_tabs: usize,
    pub tab_health_interval_seconds: f64,
    pub profile_post_limit: usize,
    pub ingestion_retry_limit: i64,
    pub bridge_retry_limit: usize,
    pub storage_busy_timeout_seconds: f64,
    pub storage_retry_limit: usize,
    pub storage_retry_interval_seconds: f64,
    pub worker_log_max_bytes: u64,
    pub worker_log_backup_count: usize,
}

/// `controlbox/instagram_publishing.json`, every field. The API's carousel
/// routes and the carousel jobs (`instagram_publishing`) read it, and so does
/// the Python emulator worker, which posts each school's carousel and adds
/// its song, tags and stories.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstagramPublishing {
    pub graph_api_version: String,
    pub generation_timezone: String,
    pub fallback_window_hours: i64,
    pub minimum_lead_hours: i64,
    pub maximum_lead_days: i64,
    pub maximum_event_slides: usize,
    /// A carousel shows at most this many events read from one Instagram post
    /// with the same poster (`instagram_publishing::source_posts`).
    pub maximum_slides_per_post: usize,
    /// ...and at most this many from one post whose events have separate posters.
    pub maximum_slides_per_post_separate_posters: usize,
    /// A carousel with fewer event slides is never posted, whoever asks.
    pub minimum_event_slides: usize,
    pub status_poll_interval_seconds: f64,
    pub meta_poll_attempts: u32,
    pub meta_poll_interval_seconds: f64,
    pub meta_request_timeout_seconds: f64,
    pub token_lifetime_days: i64,
    pub token_refresh_lead_days: i64,
    pub cover_body_character_limit: usize,
    /// A curated slide carries at least this many stickers.
    pub minimum_stickers_per_event: usize,
    pub maximum_stickers_per_event: usize,
    pub sticker_line_character_limit: usize,
    pub sticker_maximum_lines: usize,
    pub sticker_shape_count: usize,
    /// The only sticker labels a slide may carry, by school language.
    pub sticker_labels: HashMap<String, Vec<String>>,
    /// Events one Claude call chooses stickers for, where curation did not.
    pub sticker_batch_size: usize,
    pub sticker_parallel_calls: usize,
    pub sticker_timeout_seconds: u64,
    pub curation_model: String,
    pub curation_parallel_agents: usize,
    pub curation_attempts: u32,
    pub curation_timeout_seconds: f64,
    pub curation_poster_pixels: u32,
    pub curation_hours: Vec<u32>,
    pub curation_minute: u32,
    /// Whether a ready draft goes up by itself. Off, only the admin page's
    /// Publish button posts one.
    pub post_drafts_automatically: bool,
    /// How a draft that goes up by itself is posted: through the Graph API (the
    /// morning post, and `ig post` in a sitting), or, off, by each school's
    /// sitting in the Instagram app. The Publish button always uses the API.
    pub post_through_api: bool,
    /// The morning post (`publish-all`), while `post_through_api` is on, puts
    /// every school's ready draft up at this Toronto time, this many at a time,
    /// each started this many seconds after the last.
    pub publish_hour: u32,
    pub publish_minute: u32,
    pub publish_parallel_posts: usize,
    pub publish_start_spacing_seconds: f64,
    /// The agent that checks each saved draft against the promotion rules.
    pub draft_audit_model: String,
    pub draft_audit_timeout_seconds: f64,
    /// The audit's poster check (the same model, with each poster to look at):
    /// a poster must show what the event is and its date or time.
    pub poster_check_timeout_seconds: f64,
    /// The Claude login (`CLAUDE_CONFIG_DIR`) the draft audit and the curation
    /// quality test run on, never the one ingestion runs on.
    pub quality_claude_config_dir: String,
    pub poster_timeout_seconds: f64,
    pub launch_agent_timeout_seconds: f64,
    pub music_model: String,
    pub music_agent_timeout_seconds: f64,
    pub music_max_age_hours: i64,
    pub music_attempts: u32,
    pub gif_comments: bool,
    pub gif_recent_searches: usize,
    pub music_retry_minutes: i64,
    /// After a carousel publishes, the emulator worker shares each of its
    /// events' original posts to the account's story, in slide order.
    pub share_event_posts_to_story: bool,
    pub story_max_age_hours: i64,
    pub carousel_edit_attempts: i64,
    pub carousel_edit_retry_minutes: i64,
    pub stats_media_limit: usize,
    pub stats_history_days: i64,
    pub asian_song_schools: Vec<String>,
    /// French-language campuses, the only ones that play the songs marked
    /// French, and only those (read by the Mac's music step).
    pub french_song_schools: Vec<String>,
    /// When not empty, the `asian_song_schools` play only these songs, in
    /// place of the ones marked Asian or K-pop (read by the Mac's music step).
    pub asian_song_override: Vec<String>,
    /// Songs only these schools play, on top of their usual songs, keyed by
    /// school slug (read by the Mac's music step).
    pub school_songs: std::collections::BTreeMap<String, Vec<String>>,
}

/// `controlbox/instagram_digest.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstagramDigest {
    pub endpoint_url: String,
    pub operation_name: String,
    pub client_doc_id: String,
    pub web_app_id: String,
    pub maximum_pages: i64,
    /// Which browser the worker reads digests with.
    pub digest_engine: DigestEngine,
    /// The off switch: post and digest notifications are not processed while the post
    /// sweep keeps up (`instagram_notifications::digest_switch`).
    pub sweep_replaces_digests: bool,
    /// Digests are read again while the sweep had this many refusals in `fallback_hours`.
    pub fallback_refusals: i64,
    pub fallback_hours: i64,
    /// ...or read fewer profiles than this in this hour and the last.
    pub fallback_min_sweep_reads: i64,
}

/// `controlbox/notification_retry.json`, every field.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationRetry {
    pub interval_minutes: u32,
    pub launch_agent_timeout_seconds: f64,
    pub github_repo: String,
    pub workflow_name: String,
    pub lookback_hours: u32,
    pub reruns_per_pass: usize,
    pub reruns_per_day: usize,
    pub max_reruns_per_run: i64,
    pub rerun_spacing_minutes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DigestEngine {
    Brave,
    Lightpanda,
}

/// `controlbox/instagram_lightpanda.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstagramLightpanda {
    /// The pinned release, its download and the SHA-256 of that download.
    pub version: String,
    pub download_url: String,
    pub sha256: String,
    pub startup_timeout_seconds: f64,
    pub navigation_timeout_seconds: f64,
    pub shutdown_timeout_seconds: f64,
    pub login_wait_seconds: f64,
    pub login_poll_seconds: f64,
    /// At most this many accounts log in to Lightpanda for the first time a day.
    pub new_login_daily_limit: usize,
    /// Most Lightpanda processes open at once on the Mac, across every wat2do process.
    pub max_sessions: usize,
    /// A worker session closes after this long without a job, or this long after it opened.
    pub session_idle_seconds: f64,
    pub session_max_seconds: f64,
    /// Brave reads what the Lightpanda lane claimed once its heartbeat is this old.
    pub lane_stale_seconds: f64,
    /// A lane digest's whole deadline, opening its session included; Brave takes a
    /// digest the lane has left waiting `lane_digest_wait_seconds`.
    pub lane_digest_timeout_seconds: f64,
    pub lane_digest_wait_seconds: f64,
    /// A lane Following read's whole deadline, opening its session included.
    pub lane_following_timeout_seconds: f64,
    /// The worker logs one more account in to Lightpanda at most this often: the
    /// accounts with the most digests in the last `ramp_lookback_days` first, and
    /// `ramp_last_accounts` last.
    pub ramp_interval_minutes: f64,
    pub ramp_lookback_days: f64,
    /// The ramp leaves the day's last this many logins to Brave.
    pub ramp_reserved_logins: usize,
    pub ramp_last_accounts: Vec<String>,
    pub shadow_lookback_hours: f64,
    pub shadow_jobs_per_account: usize,
    pub shadow_digest_pause_seconds: f64,
    pub shadow_account_pause_seconds: f64,
}

/// `controlbox/instagram_account_guard.json`: how much each school account may read
/// Following lists, how long a refusal holds it and when its breaker opens
/// (`instagram_notifications::account_guard`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstagramAccountGuard {
    /// A refusal holds the account's Following reads this long, each refusal in a row
    /// `refusal_backoff_factor` times longer, at most `refusal_max_hold_hours`.
    pub refusal_hold_hours: f64,
    pub refusal_backoff_factor: f64,
    pub refusal_max_hold_hours: f64,
    /// A read that goes well this long after the last refusal ends the run of refusals.
    pub refusal_streak_reset_hours: f64,
    /// This many refusals in a row open the account's breaker.
    pub breaker_refusal_streak: u32,
    /// Following reads a day and an hour for a large, established account, scaled down
    /// by `follower_tiers` and `new_account_factor`, never below the minimum a day.
    pub daily_following_reads: f64,
    pub hourly_following_reads: f64,
    pub minimum_daily_following_reads: f64,
    /// The first tier whose `below` exceeds the account's followers scales its reads.
    pub follower_tiers: Vec<FollowerTier>,
    /// An account first seen less than this long ago reads this share.
    pub new_account_days: f64,
    pub new_account_factor: f64,
    /// Brave reads as one account this long, spreading the account's hourly share over
    /// the visit, then switches to the saved account that read longest ago.
    pub brave_visit_minutes: f64,
    /// A day's Following reads for named accounts, in place of the scaled number.
    pub account_daily_following_reads: HashMap<String, f64>,
    /// How often the worker reads the accounts' follower counts again.
    pub size_refresh_hours: f64,
}

/// One step of `InstagramAccountGuard::follower_tiers`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FollowerTier {
    pub below: u64,
    pub factor: f64,
}

/// The new window, campus seasons, map views and map geocoding in `controlbox/event_discovery.json`.
#[derive(Debug, Deserialize)]
pub struct EventDiscovery {
    /// How long an event stays new once it is announced (`announced_at!`).
    pub new_event_window_hours: i64,
    /// How long an occurrence without an end stays listed after it starts.
    pub event_without_end_visibility_minutes: i64,
    pub campus_seasons: CampusSeasons,
    pub map_geocoding: MapGeocoding,
    pub views: EventViews,
    pub highlights: EventHighlights,
}

/// The events page's featured row, which the title worker keeps drawn.
#[derive(Debug, Deserialize)]
pub struct EventHighlights {
    /// The row's length: a school with fewer featured events tops it up.
    pub featured_count: i64,
    /// How soon an event that tops the row up must start.
    pub featured_window_days: i64,
}

/// The map views' campus centers (`[longitude, latitude]` per school).
#[derive(Debug, Deserialize)]
pub struct EventViews {
    pub map_campus_centers: HashMap<String, (f64, f64)>,
}

#[derive(Debug, Deserialize)]
pub struct CampusSeasons {
    pub definitions: HashMap<String, SeasonDefinition>,
    pub schools: HashMap<String, SchoolSeasons>,
}

#[derive(Debug, Deserialize)]
pub struct SeasonDefinition {
    /// Per language, in the file's order (the schools API lists them so).
    pub labels: IndexMap<String, String>,
    pub instructions: String,
}

#[derive(Debug, Deserialize)]
pub struct SchoolSeasons {
    pub instructions: String,
    pub seasons: Vec<SchoolSeason>,
}

#[derive(Debug, Deserialize)]
pub struct SchoolSeason {
    pub id: String,
    pub instructions: String,
    pub display_windows: Vec<DisplayWindow>,
}

/// When a season shows as a discovery filter; `filter_id` names a narrower
/// filter (Thanksgiving within holidays) that shares the season's tagging.
#[derive(Debug, Deserialize)]
pub struct DisplayWindow {
    pub start_date: chrono::NaiveDate,
    pub end_date: chrono::NaiveDate,
    #[serde(default)]
    pub filter_id: Option<String>,
}

/// `controlbox/club_management.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClubManagement {
    pub directory_page_size: u32,
    pub invite_expiration_days: i64,
    pub initial_render_count: u32,
    /// Python's cache of a school's clubs for name lookups; the events routes
    /// also reuse school lookups and directory logos this long.
    pub school_lookup_cache_seconds: f64,
    pub duplicate_names: DuplicateNames,
}

/// How a submitted club's name is matched against its school's clubs
/// (`api::routes::clubs::duplicates`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DuplicateNames {
    /// Never tell two clubs apart ("the", "of"): always dropped.
    pub function_words: Vec<String>,
    /// Say what kind of group it is ("club", "student"), singular: dropped to
    /// compare, but names that differ only in these are asked about, not refused.
    pub club_words: Vec<String>,
    /// A name of at least this many words, all in a listed club's name, which
    /// has at most `similar_extra_words` more, is asked about.
    pub similar_minimum_words: usize,
    pub similar_extra_words: usize,
    /// Words this long that are one letter apart read as a typo of each other.
    pub typo_minimum_letters: usize,
}

/// The fields of `controlbox/instagram_follow.json` Rust reads (Python's
/// `InstagramFollowControl` validates it all).
#[derive(Debug, Deserialize)]
pub struct InstagramFollow {
    /// Each school's other names and abbreviations ("uoft", "waterloo"), besides its slug.
    pub school_names: std::collections::HashMap<String, Vec<String>>,
}

/// The server-side limits in `controlbox/discovery_queries.json`.
#[derive(Debug, Deserialize)]
pub struct DiscoveryQueries {
    pub excluded_account_emails: Vec<String>,
    pub maximum_search_length: usize,
    pub maximum_page_url_length: usize,
    pub maximum_filters_bytes: usize,
    pub rate_limit: RateLimit,
}

/// `controlbox/reading_map.json`: the pages whose reading is counted, each with
/// its sections from top to bottom.
#[derive(Debug, Deserialize)]
pub struct ReadingMap {
    pub pages: HashMap<String, Vec<String>>,
    pub maximum_section_seconds: u32,
    pub rate_limit: RateLimit,
}

/// `controlbox/promoter_program.json` (Python's `PromoterProgramControl`
/// validates it; the fields Rust reads are here).
#[derive(Debug, Clone, Deserialize)]
pub struct PromoterProgram {
    pub enabled: bool,
    pub rate_cents: i64,
    pub maximum_active_posters: i64,
    pub landing_confirmation_seconds: i64,
    pub confirmation_token_minutes: i64,
    pub quiet_poster_days: i64,
    pub map_coordinate_decimal_places: i32,
    /// The most confirmed visitors a map cell may have to read as none, low and medium.
    pub map_visitor_bucket_maximums: [i64; 3],
    pub risk_rules_version: String,
    pub rapid_distinct_visitors: usize,
    pub rapid_window_seconds: i64,
    pub rapid_rule_points: i64,
    pub hold_score_threshold: i64,
    pub tos_version: String,
    pub approved_templates: Vec<PromoterTemplate>,
}

/// `controlbox/ticketing.json`, every field (Python's `TicketingControl`
/// validates it): club tickets, free and paid.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ticketing {
    /// Free tickets are always on; paid ones wait for Stripe to be configured.
    pub paid_tickets_enabled: bool,
    /// A school's country ("CA", "US") to its ticket currency ("cad", "usd").
    pub currency_by_country: HashMap<String, String>,
    pub minimum_price_cents: i32,
    pub maximum_price_cents: i32,
    /// A release's tickets, per date of an event.
    pub maximum_capacity: i32,
    /// Releases one event's tickets can go on sale in.
    pub maximum_releases: usize,
    pub maximum_tickets_per_order: i32,
    pub checkout_minutes: i64,
    pub reservation_grace_minutes: i64,
    /// The door admits a ticket from this long before its date starts until
    /// this long after it ends.
    pub check_in_opens_hours_before: i64,
    pub check_in_closes_hours_after: i64,
    /// Per person, across taking free tickets and starting checkouts.
    pub rate_limit: RateLimit,
    pub stripe_api_version: String,
    pub stripe_timeout_seconds: f64,
    pub stripe_network_retries: u32,
    pub webhook_tolerance_seconds: i64,
}

/// `controlbox/premium.json`, every field (Python's `PremiumControl` validates
/// it): the career tier.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Premium {
    /// Until it is open, only the preview accounts can tell it exists, and only
    /// Stripe's test key is used.
    pub open: bool,
    /// SHA-256 of each preview account's trimmed, lower-cased email address.
    pub preview_email_hashes: Vec<String>,
    /// What Stripe calls it on the checkout page and the receipts.
    pub product_name: String,
    pub company_product_name: String,
    pub prices: PremiumPrices,
    /// A membership goes on this long past its paid time, while Stripe takes
    /// the next payment.
    pub late_payment_days: i64,
    /// What a visitor without a membership sees of a list.
    pub free_items: i64,
    pub page_size: i64,
    /// A position that names no deadline is taken for filled this long after its post.
    pub undated_position_days: i64,
    /// Per person, across checkout, billing and the portal, which all ask Stripe.
    pub billing_rate_limit: RateLimit,
    /// Visits by an advertised link, per client IP.
    pub visit_rate_limit: RateLimit,
    pub data_api: PremiumDataApi,
    pub career_labels: CareerLabels,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PremiumPrices {
    pub month_cents: i64,
    pub term_cents: i64,
    pub term_months: i64,
    pub company_month_cents: i64,
}

/// `controlbox/event_chats.json`, every field (Python's `EventChatsControl`
/// validates it): the chat on every event.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventChats {
    /// Until it is open, only the preview accounts can tell it exists.
    pub open: bool,
    /// SHA-256 of each preview account's trimmed, lower-cased email address.
    pub preview_email_hashes: Vec<String>,
    pub maximum_body_length: usize,
    pub minimum_name_length: usize,
    pub maximum_name_length: usize,
    /// Messages read at once.
    pub page_size: i64,
    /// Somebody who missed more changes than this reads the newest page instead.
    pub maximum_missed_messages: i64,
    /// Nobody writes this long after the event's last date.
    pub read_only_after_days: i64,
    /// The chat is deleted this long after it became read only.
    pub delete_after_days: i64,
    /// A report's copy of the message goes this long after we settled it.
    pub resolved_reports_kept_days: i64,
    /// This many different people's reports hide a message until we have looked.
    pub reports_that_hide: i64,
    /// A younger account cannot send links.
    pub links_after_account_days: i64,
    /// The same words this many times in a row are refused.
    pub same_text_limit: i64,
    /// What a host can choose between: the seconds between two messages of one person.
    pub slow_mode_seconds: Vec<i32>,
    pub reactions: Vec<String>,
    /// Per person, messages.
    pub send_rate_limit: RateLimit,
    /// Per person, everything else that changes a chat.
    pub action_rate_limit: RateLimit,
    pub typing_rate_limit: RateLimit,
    /// How often a page says that its person is typing.
    pub typing_seconds: u64,
    pub stream: EventChatStream,
    /// Names nobody can take, in lower case.
    pub reserved_names: Vec<String>,
    /// SHA-256 of each refused word as `event_chats::rules` spells it, so that the
    /// words themselves stand nowhere.
    pub refused_word_hashes: Vec<String>,
}

/// The open connections that hear of new messages.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventChatStream {
    /// A quiet connection says this often that it is alive; CloudFront and
    /// Cloudflare end one that says nothing for 60 and 100 seconds.
    pub ping_seconds: u64,
    /// A connection ends after this long and the page opens another, with a
    /// sign-in that is checked again.
    pub maximum_minutes: u64,
    pub maximum_listeners: usize,
    pub maximum_listeners_per_person: usize,
    /// A connection this many changes behind is ended, and catches up when it is back.
    pub waiting_changes: usize,
}

/// What one key to the company data may ask for.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PremiumDataApi {
    pub page_size: i64,
    pub rate_limit: RateLimit,
    pub requests_per_month: i64,
    pub keys_per_month: i64,
}

/// The pass that labels career events and positions (`ingestion/career_labels.rs`).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CareerLabels {
    pub enabled: bool,
    pub model: String,
    /// Rows in one Claude call, and in one run.
    pub batch: usize,
    pub per_run: usize,
    pub minutes_between_runs: u64,
    pub timeout_seconds: u64,
}

/// One approved poster template of the promoter program.
#[derive(Debug, Clone, Deserialize)]
pub struct PromoterTemplate {
    pub id: String,
    pub asset_path: String,
    /// "global" or one school's slug.
    pub eligible_school: String,
    pub available_for_creation: bool,
}

/// What the admin outreach page writes into each claim email (`controlbox/outreach.json`).
#[derive(Debug, Deserialize)]
pub struct Outreach {
    /// A club's page, with `{school}` and `{club_id}` filled in.
    pub club_url_template: String,
    /// A lead's claim link, with `{school}` and `{token}` filled in.
    pub claim_url_template: String,
    /// The club payout terms page each email links, with `{school}` filled in.
    pub payout_terms_url_template: String,
}

/// The businesses in `controlbox/partners.json` (Python's `PartnersControl`
/// validates it; the fields the ingestion prompt reads are here).
#[derive(Debug, Deserialize)]
pub struct Partners {
    pub partners: Vec<Partner>,
}

/// A business whose events are listed at its `schools` although a business runs them.
#[derive(Debug, Deserialize)]
pub struct Partner {
    /// Lower case, without "@", as `events.ig_handle` stores it.
    pub instagram_handle: String,
    pub name: String,
    pub schools: Vec<String>,
}

/// `controlbox/team_photos.json`: the photos varsity games without a picture show.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TeamPhotosLibrary {
    pub teams: Vec<TeamPhotos>,
}

/// One varsity team's photos, in our own storage.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TeamPhotos {
    /// The school's slug.
    pub school: String,
    /// As the school's schedule names it, without whose team it is: "Track & Field".
    pub sport: String,
    pub players: Players,
    pub photos: Vec<String>,
}

/// Whose team it is; `Any` when the schedule does not say.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Players {
    Men,
    Women,
    Any,
}

/// `controlbox/positions.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Positions {
    /// An undated position stays listed this many months after it is added.
    pub undated_visibility_months: u32,
}

/// Clubs' announcements in our own Discord server (`ingestion::discord`).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscordAnnouncements {
    /// Our channels that follow clubs' announcement channels; none turns the reader off.
    pub channel_ids: Vec<String>,
    pub read_interval_seconds: u64,
    pub request_timeout_seconds: f64,
    /// How far back every read goes, so that an announcement edited since is read again.
    pub reread_days: i64,
    pub link_max_bytes: usize,
    pub link_delay_seconds: f64,
    /// How long a message waits for a linked page that does not answer.
    pub link_retry_hours: f64,
    /// How new a message must be for a short link with no preview to count.
    pub short_link_hours: f64,
}

/// Map location lookups: campus buildings, then OpenStreetMap's Nominatim (`map_locations`).
#[derive(Debug, Deserialize)]
pub struct MapGeocoding {
    pub search_url: String,
    /// What every site is told reads it when wat2do asks for a page by name.
    pub user_agent: String,
    pub request_interval_seconds: f64,
    pub request_timeout_seconds: f64,
    pub search_radius_degrees: f64,
    /// Results of one street address this far apart mean a mailing address
    /// several campus buildings share, which never places one of them.
    pub shared_address_metres: f64,
    /// How far from the campus centre a venue of the campus can be.
    pub campus_radius_metres: f64,
    /// How far from the town a map location names its venue can be.
    pub town_radius_metres: f64,
    /// Results of one name this far apart are namesakes, which place nothing.
    pub same_place_metres: f64,
    pub candidate_count: u32,
    pub not_found_retry_days: i64,
    pub claim_lease_seconds: i32,
    pub idle_poll_seconds: f64,
    pub feed_refresh_seconds: f64,
    /// Per school, place name to `[longitude, latitude]`, in the file's order: places
    /// its building table (`campus_buildings`) does not name.
    pub known_places: HashMap<String, IndexMap<String, (f64, f64)>>,
    /// Per school, building code to building name, in the file's order.
    pub building_codes: HashMap<String, IndexMap<String, String>>,
}

/// `controlbox/public_attendance.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicAttendance {
    pub maximum_shown_people: usize,
}

/// `controlbox/interaction_ingestion.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InteractionIngestion {
    pub maximum_batch_size: usize,
    pub maximum_metadata_bytes: usize,
    pub maximum_duplicates_per_window: usize,
    pub deduplication_window_minutes: i64,
    pub maximum_user_interactions_per_window: usize,
    pub maximum_anonymous_clicks_per_ip_per_event: usize,
}

/// `controlbox/morning_email.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MorningEmail {
    pub local_send_hour: u32,
    /// Catch-up for skipped scheduled runs: send any time from `local_send_hour`
    /// through this hour, once per local day.
    pub last_local_send_hour: u32,
    pub new_event_window_hours: i64,
    pub provider_attempts: u32,
    pub card_image_px: u32,
    pub image_download_concurrency: usize,
    pub club_logo_px: u32,
}

/// The inbox's size and how long it keeps a notification, from
/// `controlbox/notification_inbox.json` (its `refresh_seconds` is the site's).
#[derive(Debug, Deserialize)]
pub struct NotificationInbox {
    /// The most notifications the bell's list shows, newest first.
    pub page_size: i64,
    /// Older notifications leave the inbox.
    pub retention_days: i32,
}

/// `controlbox/event_reminder.json`, every field.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventReminder {
    pub lead_minutes: i64,
    /// Before the midnight a day without an hour begins: 6 hours is 6 PM the evening before.
    pub day_without_hour_lead_minutes: i64,
    pub early_tolerance_minutes: i64,
    pub late_tolerance_minutes: i64,
    pub provider_attempts: u32,
}

/// The sending and image limits in `controlbox/email_delivery.json`.
#[derive(Debug, Deserialize)]
pub struct EmailDelivery {
    pub provider_timeout_seconds: f64,
    pub team_sender: String,
    /// The notice version recorded with each preference choice.
    pub notification_consent_version: String,
    pub image_timeout_seconds: f64,
    pub image_max_bytes: usize,
    pub image_quality: u8,
    pub hero_image_px: u32,
}

/// `controlbox/notification_defaults.json`: whether a type is on before a user chooses.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationDefaults {
    pub morning_email: bool,
    pub event_reminder: bool,
    pub event_change: bool,
}

impl NotificationDefaults {
    /// `NOTIFICATION_DEFAULT_ENABLED.get(notification_type, False)`.
    pub fn enabled(&self, notification_type: &str) -> bool {
        match notification_type {
            NOTIFICATION_TYPE_MORNING_EMAIL => self.morning_email,
            NOTIFICATION_TYPE_EVENT_REMINDER => self.event_reminder,
            NOTIFICATION_TYPE_EVENT_CHANGE => self.event_change,
            _ => false,
        }
    }
}

pub static API_SERVER: LazyLock<ApiServer> = LazyLock::new(|| {
    parse(
        "api_server",
        include_str!("../../backend/controlbox/api_server.json"),
    )
});
pub static API_CACHE: LazyLock<ApiCache> = LazyLock::new(|| {
    parse(
        "api_cache",
        include_str!("../../backend/controlbox/api_cache.json"),
    )
});
pub static DISCOVERY_CACHE: LazyLock<DiscoveryCache> = LazyLock::new(|| {
    parse(
        "discovery_cache",
        include_str!("../../backend/controlbox/discovery_cache.json"),
    )
});
pub static AUTHENTICATION: LazyLock<Authentication> = LazyLock::new(|| {
    parse(
        "authentication",
        include_str!("../../backend/controlbox/authentication.json"),
    )
});
pub static CONTACT: LazyLock<Contact> = LazyLock::new(|| {
    parse(
        "contact",
        include_str!("../../backend/controlbox/contact.json"),
    )
});
pub static SITE_MESSAGES: LazyLock<SiteMessages> = LazyLock::new(|| {
    parse(
        "site_messages",
        include_str!("../../backend/controlbox/site_messages.json"),
    )
});
pub static POSTER_READING: LazyLock<PosterReading> = LazyLock::new(|| {
    parse(
        "poster_reading",
        include_str!("../../backend/controlbox/poster_reading.json"),
    )
});
pub static DANGER_WORDS: LazyLock<DangerWords> = LazyLock::new(|| {
    parse(
        "danger_words",
        include_str!("../../backend/controlbox/danger_words.json"),
    )
});
pub static CAMPUS_HELP: LazyLock<HashMap<String, CampusHelp>> = LazyLock::new(|| {
    parse(
        "campus_help",
        include_str!("../../backend/controlbox/campus_help.json"),
    )
});
pub static DATABASE: LazyLock<Database> = LazyLock::new(|| {
    parse(
        "database",
        include_str!("../../backend/controlbox/database.json"),
    )
});
pub static RATE_LIMITS: LazyLock<RateLimits> = LazyLock::new(|| {
    parse(
        "rate_limits",
        include_str!("../../backend/controlbox/rate_limits.json"),
    )
});
pub static INGESTION: LazyLock<Ingestion> = LazyLock::new(|| {
    parse(
        "ingestion",
        include_str!("../../backend/controlbox/ingestion.json"),
    )
});
pub static DISCORD_ANNOUNCEMENTS: LazyLock<DiscordAnnouncements> = LazyLock::new(|| {
    parse(
        "discord_announcements",
        include_str!("../../backend/controlbox/discord_announcements.json"),
    )
});
pub static UPLOADS: LazyLock<Uploads> = LazyLock::new(|| {
    parse(
        "uploads",
        include_str!("../../backend/controlbox/uploads.json"),
    )
});
pub static SCRAPING: LazyLock<Scraping> = LazyLock::new(|| {
    parse(
        "scraping",
        include_str!("../../backend/controlbox/scraping.json"),
    )
});
pub static INSTAGRAM_BROWSER: LazyLock<InstagramBrowser> = LazyLock::new(|| {
    parse(
        "instagram_browser",
        include_str!("../../backend/controlbox/instagram_browser.json"),
    )
});
pub static INSTAGRAM_PUBLISHING: LazyLock<InstagramPublishing> = LazyLock::new(|| {
    parse(
        "instagram_publishing",
        include_str!("../../backend/controlbox/instagram_publishing.json"),
    )
});
pub static INSTAGRAM_DIGEST: LazyLock<InstagramDigest> = LazyLock::new(|| {
    parse(
        "instagram_digest",
        include_str!("../../backend/controlbox/instagram_digest.json"),
    )
});
pub static NOTIFICATION_RETRY: LazyLock<NotificationRetry> = LazyLock::new(|| {
    parse(
        "notification_retry",
        include_str!("../../backend/controlbox/notification_retry.json"),
    )
});
pub static INSTAGRAM_LIGHTPANDA: LazyLock<InstagramLightpanda> = LazyLock::new(|| {
    parse(
        "instagram_lightpanda",
        include_str!("../../backend/controlbox/instagram_lightpanda.json"),
    )
});
pub static EVENT_DISCOVERY: LazyLock<EventDiscovery> = LazyLock::new(|| {
    parse(
        "event_discovery",
        include_str!("../../backend/controlbox/event_discovery.json"),
    )
});

pub static CLUB_MANAGEMENT: LazyLock<ClubManagement> = LazyLock::new(|| {
    parse(
        "club_management",
        include_str!("../../backend/controlbox/club_management.json"),
    )
});
pub static INSTAGRAM_FOLLOW: LazyLock<InstagramFollow> = LazyLock::new(|| {
    parse(
        "instagram_follow",
        include_str!("../../backend/controlbox/instagram_follow.json"),
    )
});
pub static DISCOVERY_QUERIES: LazyLock<DiscoveryQueries> = LazyLock::new(|| {
    parse(
        "discovery_queries",
        include_str!("../../backend/controlbox/discovery_queries.json"),
    )
});
pub static READING_MAP: LazyLock<ReadingMap> = LazyLock::new(|| {
    parse(
        "reading_map",
        include_str!("../../backend/controlbox/reading_map.json"),
    )
});
pub static PROMOTER_PROGRAM: LazyLock<PromoterProgram> = LazyLock::new(|| {
    parse(
        "promoter_program",
        include_str!("../../backend/controlbox/promoter_program.json"),
    )
});
pub static TICKETING: LazyLock<Ticketing> = LazyLock::new(|| {
    parse(
        "ticketing",
        include_str!("../../backend/controlbox/ticketing.json"),
    )
});
pub static EVENT_CHATS: LazyLock<EventChats> = LazyLock::new(|| {
    parse(
        "event_chats",
        include_str!("../../backend/controlbox/event_chats.json"),
    )
});
pub static PREMIUM: LazyLock<Premium> = LazyLock::new(|| {
    parse(
        "premium",
        include_str!("../../backend/controlbox/premium.json"),
    )
});
pub static OUTREACH: LazyLock<Outreach> = LazyLock::new(|| {
    parse(
        "outreach",
        include_str!("../../backend/controlbox/outreach.json"),
    )
});
pub static PARTNERS: LazyLock<Partners> = LazyLock::new(|| {
    parse(
        "partners",
        include_str!("../../backend/controlbox/partners.json"),
    )
});
pub static TEAM_PHOTOS: LazyLock<TeamPhotosLibrary> = LazyLock::new(|| {
    parse(
        "team_photos",
        include_str!("../../backend/controlbox/team_photos.json"),
    )
});
pub static POSITIONS: LazyLock<Positions> = LazyLock::new(|| {
    parse(
        "positions",
        include_str!("../../backend/controlbox/positions.json"),
    )
});
pub static MORNING_EMAIL: LazyLock<MorningEmail> = LazyLock::new(|| {
    parse(
        "morning_email",
        include_str!("../../backend/controlbox/morning_email.json"),
    )
});
pub static EVENT_REMINDER: LazyLock<EventReminder> = LazyLock::new(|| {
    parse(
        "event_reminder",
        include_str!("../../backend/controlbox/event_reminder.json"),
    )
});
pub static EMAIL_DELIVERY: LazyLock<EmailDelivery> = LazyLock::new(|| {
    parse(
        "email_delivery",
        include_str!("../../backend/controlbox/email_delivery.json"),
    )
});
pub static NOTIFICATION_INBOX: LazyLock<NotificationInbox> = LazyLock::new(|| {
    parse(
        "notification_inbox",
        include_str!("../../backend/controlbox/notification_inbox.json"),
    )
});
pub static NOTIFICATION_DEFAULTS: LazyLock<NotificationDefaults> = LazyLock::new(|| {
    parse(
        "notification_defaults",
        include_str!("../../backend/controlbox/notification_defaults.json"),
    )
});
pub static PUBLIC_ATTENDANCE: LazyLock<PublicAttendance> = LazyLock::new(|| {
    parse(
        "public_attendance",
        include_str!("../../backend/controlbox/public_attendance.json"),
    )
});
pub static INTERACTION_INGESTION: LazyLock<InteractionIngestion> = LazyLock::new(|| {
    parse(
        "interaction_ingestion",
        include_str!("../../backend/controlbox/interaction_ingestion.json"),
    )
});

/// The guard controls as built, read again from the checkout this binary was built
/// from whenever that file changes (see [`instagram_account_guard`]).
pub static INSTAGRAM_ACCOUNT_GUARD: LazyLock<InstagramAccountGuard> = LazyLock::new(|| {
    parse(
        "instagram_account_guard",
        include_str!("../../backend/controlbox/instagram_account_guard.json"),
    )
});

/// `controlbox/instagram_browser.json`. A test may replace it for itself and the
/// threads the code under test starts (see [`InheritedControls`]).
#[cfg(not(test))]
pub fn instagram_browser() -> &'static InstagramBrowser {
    &INSTAGRAM_BROWSER
}

/// `controlbox/instagram_account_guard.json`, read live: its values protect the school
/// accounts from Instagram, so they are tuned while the worker runs (editing the runtime
/// checkout's file is enough; see [`live`]).
#[cfg(not(test))]
pub fn instagram_account_guard() -> std::sync::Arc<InstagramAccountGuard> {
    static LIVE: live::LiveControl<InstagramAccountGuard> = live::LiveControl::new(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../backend/controlbox/instagram_account_guard.json"
        ),
        || INSTAGRAM_ACCOUNT_GUARD.clone(),
    );
    LIVE.current()
}

/// Tests always use the built-in values.
#[cfg(test)]
pub fn instagram_account_guard() -> std::sync::Arc<InstagramAccountGuard> {
    std::sync::Arc::new(INSTAGRAM_ACCOUNT_GUARD.clone())
}

/// The post sweep controls as built, read again like the guard's (see [`post_sweep`]).
pub static POST_SWEEP: LazyLock<PostSweepControl> = LazyLock::new(|| {
    parse(
        "post_sweep",
        include_str!("../../backend/controlbox/post_sweep.json"),
    )
});

/// `controlbox/post_sweep.json`, read live: the sweep's ramp, ceiling and schedule are
/// tuned while the processor runs (editing the runtime checkout's file is enough; see
/// [`live`]).
#[cfg(not(test))]
pub fn post_sweep() -> std::sync::Arc<PostSweepControl> {
    static LIVE: live::LiveControl<PostSweepControl> = live::LiveControl::new(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../backend/controlbox/post_sweep.json"
        ),
        || POST_SWEEP.clone(),
    );
    LIVE.current()
}

/// Tests always use the built-in values.
#[cfg(test)]
pub fn post_sweep() -> std::sync::Arc<PostSweepControl> {
    std::sync::Arc::new(POST_SWEEP.clone())
}

/// The source check controls as built, read again like the guard's (see [`source_checks`]).
pub static SOURCE_CHECKS: LazyLock<SourceChecksControl> = LazyLock::new(|| {
    parse(
        "source_checks",
        include_str!("../../backend/controlbox/source_checks.json"),
    )
});

/// `controlbox/source_checks.json`, read live: the checks are slowed, stopped or let hide
/// things while the processor runs (see [`live`]).
#[cfg(not(test))]
pub fn source_checks() -> std::sync::Arc<SourceChecksControl> {
    static LIVE: live::LiveControl<SourceChecksControl> = live::LiveControl::new(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../backend/controlbox/source_checks.json"
        ),
        || SOURCE_CHECKS.clone(),
    );
    LIVE.current()
}

/// Tests always use the built-in values, and hide what is gone.
#[cfg(test)]
pub fn source_checks() -> std::sync::Arc<SourceChecksControl> {
    std::sync::Arc::new(SourceChecksControl {
        hide_gone: true,
        ..SOURCE_CHECKS.clone()
    })
}

/// A control file read live: the file beside the crate this binary was built from is
/// read again at most every `RECHECK_SECONDS` once it changes; a missing or invalid file
/// keeps the last good values, the built-in ones at first.
#[cfg(not(test))]
mod live {
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant, SystemTime};

    use serde::de::DeserializeOwned;

    const RECHECK_SECONDS: u64 = 10;

    struct Live<T> {
        checked: Instant,
        modified: Option<SystemTime>,
        control: Arc<T>,
    }

    pub struct LiveControl<T> {
        path: &'static str,
        built: fn() -> T,
        state: Mutex<Option<Live<T>>>,
    }

    impl<T: DeserializeOwned> LiveControl<T> {
        pub const fn new(path: &'static str, built: fn() -> T) -> Self {
            Self {
                path,
                built,
                state: Mutex::new(None),
            }
        }

        pub fn current(&self) -> Arc<T> {
            let mut live = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let state = live.get_or_insert_with(|| Live {
                checked: Instant::now() - Duration::from_secs(RECHECK_SECONDS),
                modified: None,
                control: Arc::new((self.built)()),
            });
            if state.checked.elapsed() >= Duration::from_secs(RECHECK_SECONDS) {
                state.checked = Instant::now();
                let modified = std::fs::metadata(self.path)
                    .and_then(|meta| meta.modified())
                    .ok();
                if modified.is_some() && modified != state.modified {
                    state.modified = modified;
                    match read(Path::new(self.path)) {
                        Ok(control) => state.control = Arc::new(control),
                        Err(error) => tracing::warn!(
                            "Keeping the last control values: {} could not be read: {error}",
                            self.path
                        ),
                    }
                }
            }
            state.control.clone()
        }
    }

    fn read<T: DeserializeOwned>(path: &Path) -> anyhow::Result<T> {
        Ok(serde_json::from_str(&std::fs::read_to_string(path)?)?)
    }
}

/// `controlbox/notification_retry.json`, replaceable like [`instagram_browser`].
#[cfg(not(test))]
pub fn notification_retry() -> &'static NotificationRetry {
    &NOTIFICATION_RETRY
}

#[cfg(test)]
pub fn instagram_browser() -> std::sync::Arc<InstagramBrowser> {
    overrides::BROWSER
        .with(|current| current.borrow().clone())
        .unwrap_or_else(|| overrides::DEFAULT_BROWSER.clone())
}

#[cfg(test)]
pub fn notification_retry() -> std::sync::Arc<NotificationRetry> {
    overrides::RETRY
        .with(|current| current.borrow().clone())
        .unwrap_or_else(|| overrides::DEFAULT_RETRY.clone())
}

/// The controls a thread runs with, carried into the threads it starts.
pub struct InheritedControls {
    #[cfg(test)]
    browser: Option<std::sync::Arc<InstagramBrowser>>,
    #[cfg(test)]
    retry: Option<std::sync::Arc<NotificationRetry>>,
}

impl InheritedControls {
    pub fn capture() -> Self {
        Self {
            #[cfg(test)]
            browser: overrides::BROWSER.with(|current| current.borrow().clone()),
            #[cfg(test)]
            retry: overrides::RETRY.with(|current| current.borrow().clone()),
        }
    }

    pub fn install(self) {
        #[cfg(test)]
        {
            overrides::BROWSER.with(|current| *current.borrow_mut() = self.browser);
            overrides::RETRY.with(|current| *current.borrow_mut() = self.retry);
        }
    }
}

/// Per-test replacements of the controls.
#[cfg(test)]
pub mod overrides {
    use std::cell::RefCell;
    use std::sync::{Arc, LazyLock};

    use super::{INSTAGRAM_BROWSER, InstagramBrowser, NOTIFICATION_RETRY, NotificationRetry};

    pub(super) static DEFAULT_BROWSER: LazyLock<Arc<InstagramBrowser>> =
        LazyLock::new(|| Arc::new(INSTAGRAM_BROWSER.clone()));
    pub(super) static DEFAULT_RETRY: LazyLock<Arc<NotificationRetry>> =
        LazyLock::new(|| Arc::new(NOTIFICATION_RETRY.clone()));

    thread_local! {
        pub(super) static BROWSER: RefCell<Option<Arc<InstagramBrowser>>> = const { RefCell::new(None) };
        pub(super) static RETRY: RefCell<Option<Arc<NotificationRetry>>> = const { RefCell::new(None) };
    }

    /// Change this test's `instagram_browser` controls.
    pub fn instagram_browser(change: impl FnOnce(&mut InstagramBrowser)) {
        let mut control = (*super::instagram_browser()).clone();
        change(&mut control);
        BROWSER.with(|current| *current.borrow_mut() = Some(Arc::new(control)));
    }

    /// Change this test's `notification_retry` controls.
    pub fn notification_retry(change: impl FnOnce(&mut NotificationRetry)) {
        let mut control = (*super::notification_retry()).clone();
        change(&mut control);
        RETRY.with(|current| *current.borrow_mut() = Some(Arc::new(control)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_control_file_parses() {
        assert!(API_SERVER.database_connections > 0);
        assert!(
            API_CACHE.constants.shared_max_age_seconds
                > API_CACHE.event_stats.shared_max_age_seconds
        );
        assert!(DISCOVERY_CACHE.maximum_school_count > 0);
        assert!(AUTHENTICATION.access_token_minutes > 0);
        assert!(!CONTACT.recipient_emails.is_empty());
        assert!(CONTACT.business_support.business_name > 0);
        assert!(SITE_MESSAGES.maximum_body_length > 0);
        assert!(SITE_MESSAGES.ai.prices().output > 0.0);
        assert!(SITE_MESSAGES.ai.credit.stop_with_dollars_left < SITE_MESSAGES.ai.credit.dollars);
        assert!(POSTER_READING.answer_timeout_seconds > 0);
        assert!(DATABASE.read_attempts > 0);
        assert!(RATE_LIMITS.default.maximum_requests > 0);
        assert!(RATE_LIMITS.maximum_saved_positions_per_user > 0);
        assert!(INGESTION.parallel_agents > 0);
        assert!(DISCORD_ANNOUNCEMENTS.read_interval_seconds > 0);
        assert!(UPLOADS.event_image_max_size_bytes > 0);
        assert!(UPLOADS.claim_proof_max_size_bytes > 0);
        assert!(SCRAPING.directory_minimum_image_dimension_pixels > 0);
        assert!(!EVENT_DISCOVERY.campus_seasons.schools.is_empty());
        assert!(MORNING_EMAIL.local_send_hour <= MORNING_EMAIL.last_local_send_hour);
        assert!(EVENT_REMINDER.lead_minutes > 0);
        // Its reminder says "tomorrow".
        assert!((1..24 * 60).contains(&EVENT_REMINDER.day_without_hour_lead_minutes));
        assert!(NOTIFICATION_INBOX.page_size > 0);
        assert!(NOTIFICATION_INBOX.retention_days > 0);
        assert!(!EMAIL_DELIVERY.team_sender.is_empty());
        assert!(!EMAIL_DELIVERY.notification_consent_version.is_empty());
        assert!(
            INSTAGRAM_PUBLISHING.minimum_event_slides <= INSTAGRAM_PUBLISHING.maximum_event_slides
        );
        assert!(CLUB_MANAGEMENT.invite_expiration_days > 0);
        assert!(CLUB_MANAGEMENT.duplicate_names.similar_minimum_words > 0);
        assert!(INSTAGRAM_FOLLOW.school_names.contains_key("uwaterloo"));
        assert!(DISCOVERY_QUERIES.maximum_filters_bytes > 0);
        assert!(READING_MAP.pages.contains_key("/about"));
        assert!(!PROMOTER_PROGRAM.tos_version.is_empty());
        assert!(TICKETING.maximum_tickets_per_order > 0);
        assert!(PREMIUM.free_items <= PREMIUM.page_size);
        assert!(EVENT_CHATS.minimum_name_length <= EVENT_CHATS.maximum_name_length);
        assert!(POSITIONS.undated_visibility_months > 0);
        assert!(
            PARTNERS
                .partners
                .iter()
                .all(|partner| !partner.schools.is_empty())
        );
        assert!(TEAM_PHOTOS.teams.iter().all(|team| !team.photos.is_empty()));
        assert!(OUTREACH.club_url_template.contains("{club_id}"));
        assert!(OUTREACH.payout_terms_url_template.contains("{school}"));
        assert!(!NOTIFICATION_DEFAULTS.enabled("unknown_type"));

        assert!(INSTAGRAM_BROWSER.parallel_tabs >= 2);
        assert!(
            INSTAGRAM_BROWSER.following_page_delay_min_seconds
                <= INSTAGRAM_BROWSER.following_page_delay_max_seconds
        );
        assert!(INSTAGRAM_BROWSER.following_requests_per_hour > 0);
        assert!(!SCRAPING.instagram_web_app_id.is_empty());
        assert!(INSTAGRAM_DIGEST.maximum_pages > 0);
        assert!(NOTIFICATION_RETRY.max_reruns_per_run > 0);
        assert!(PUBLIC_ATTENDANCE.maximum_shown_people > 0);
        assert!(INTERACTION_INGESTION.maximum_batch_size > 0);
        assert_eq!(INSTAGRAM_LIGHTPANDA.sha256.len(), 64);
        assert!(INSTAGRAM_ACCOUNT_GUARD.breaker_refusal_streak > 0);
    }
}
