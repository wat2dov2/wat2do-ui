import admin from "../../../../backend/controlbox/admin.json" with { type: "json" };
import clientCache from "../../../../backend/controlbox/client_cache.json" with { type: "json" };
import contact from "../../../../backend/controlbox/contact.json" with { type: "json" };
import type eventChatsControl from "../../../../backend/controlbox/event_chats.json";
import type eventDiscoveryControl from "../../../../backend/controlbox/event_discovery.json";
import interactionTracking from "../../../../backend/controlbox/interaction_tracking.json" with { type: "json" };
import clubManagement from "../../../../backend/controlbox/club_management.json" with { type: "json" };
import publicAttendance from "../../../../backend/controlbox/public_attendance.json" with { type: "json" };
import siteMessages from "../../../../backend/controlbox/site_messages.json" with { type: "json" };
import socialPreviews from "../../../../backend/controlbox/social_previews.json" with { type: "json" };
import ticketing from "../../../../backend/controlbox/ticketing.json" with { type: "json" };
import uploads from "../../../../backend/controlbox/uploads.json" with { type: "json" };

const serializedEventDiscovery = process.env.NEXT_PUBLIC_EVENT_DISCOVERY;
if (!serializedEventDiscovery) {
  throw new Error("NEXT_PUBLIC_EVENT_DISCOVERY is required");
}
const eventDiscovery = JSON.parse(serializedEventDiscovery) as Omit<
  typeof eventDiscoveryControl,
  "campus_seasons"
>;

const serializedEventChats = process.env.NEXT_PUBLIC_EVENT_CHATS;
if (!serializedEventChats) {
  throw new Error("NEXT_PUBLIC_EVENT_CHATS is required");
}
/** Without who previews them and the words they look out for, which stay on the server. */
const eventChats = JSON.parse(serializedEventChats) as Pick<
  typeof eventChatsControl,
  | "open"
  | "maximum_body_length"
  | "minimum_name_length"
  | "maximum_name_length"
  | "read_only_after_days"
  | "delete_after_days"
  | "slow_mode_seconds"
  | "reactions"
  | "typing_seconds"
> & { ping_seconds: number };

const secondsToMilliseconds = (seconds: number): number => seconds * 1000;
const minutesToMilliseconds = (minutes: number): number => minutes * 60 * 1000;
const hoursToMilliseconds = (hours: number): number => hours * 60 * 60 * 1000;

export const controlBox = {
  contact: {
    maximumMessageLength: contact.maximum_message_length,
  },
  siteMessages: {
    maximumBodyLength: siteMessages.maximum_body_length,
    maximumPagePathLength: siteMessages.maximum_page_path_length,
    maximumRowEvents: siteMessages.maximum_row_events,
  },
  eventChats: {
    /** Everybody has them; until then the preview account alone. */
    open: eventChats.open,
    maximumBodyLength: eventChats.maximum_body_length,
    minimumNameLength: eventChats.minimum_name_length,
    maximumNameLength: eventChats.maximum_name_length,
    /** From the event's end: first nobody can write any more, then it is deleted. */
    deletedDaysAfterEnd: eventChats.read_only_after_days + eventChats.delete_after_days,
    slowModeSeconds: eventChats.slow_mode_seconds,
    reactions: eventChats.reactions,
    typingMs: secondsToMilliseconds(eventChats.typing_seconds),
    pingMs: secondsToMilliseconds(eventChats.ping_seconds),
  },
  eventDiscovery: {
    newEventWindowHours: eventDiscovery.new_event_window_hours,
    newEventWindowMs: hoursToMilliseconds(
      eventDiscovery.new_event_window_hours,
    ),
    startsInWindowMs: hoursToMilliseconds(eventDiscovery.starts_in_window_hours),
    eventWithoutEndVisibilityMs: minutesToMilliseconds(
      eventDiscovery.event_without_end_visibility_minutes,
    ),
    initialRenderCount: eventDiscovery.initial_render_count,
    serverFeedPageSize: eventDiscovery.server_feed_page_size,
    campusEventsPerDay: eventDiscovery.campus_events_per_day,
    /** Whether the Clubs only host choice lists varsity games too. */
    varsityGamesWithClubs: eventDiscovery.varsity_games_with_clubs,
    highlights: {
      featuredCount: eventDiscovery.highlights.featured_count,
      featuredWindowMs: hoursToMilliseconds(eventDiscovery.highlights.featured_window_days * 24),
      rowCardCount: eventDiscovery.highlights.row_card_count,
    },
    views: eventDiscovery.views,
  },
  clubManagement: {
    initialRenderCount: clubManagement.initial_render_count,
    directoryPageSize: clubManagement.directory_page_size,
  },
  clientCache: {
    discoveryPrefetchIdleTimeoutMs: clientCache.discovery_prefetch_idle_timeout_ms,
    defaultQueryStaleMs: secondsToMilliseconds(
      clientCache.default_query_stale_seconds,
    ),
    defaultQueryGarbageCollectionMs: secondsToMilliseconds(
      clientCache.default_query_garbage_collection_seconds,
    ),
    liveEventDataStaleMs: secondsToMilliseconds(
      clientCache.live_event_data_stale_seconds,
    ),
    profileStaleMs: secondsToMilliseconds(
      clientCache.profile_stale_seconds,
    ),
    adminStaleMs: secondsToMilliseconds(
      clientCache.admin_stale_seconds,
    ),
    eventFeedRetries: clientCache.event_feed_retries,
  },
  interactionTracking: {
    flushDebounceMs: interactionTracking.flush_debounce_milliseconds,
  },
  admin: {
    itemsPerPage: admin.items_per_page,
  },
  uploads: {
    eventImageAllowedMimeTypes: uploads.event_image_allowed_mime_types,
    eventImageMaxSizeBytes: uploads.event_image_max_size_bytes,
    eventImageWidthPixels: uploads.event_image_rendition_width_pixels,
    eventImageQuality: uploads.event_image_rendition_quality,
    claimProofAllowedMimeTypes: uploads.claim_proof_allowed_mime_types,
    claimProofMaxSizeBytes: uploads.claim_proof_max_size_bytes,
  },
  publicAttendance: {
    maximumShownPeople: publicAttendance.maximum_shown_people,
  },
  socialPreviews: {
    width: socialPreviews.width,
    height: socialPreviews.height,
    cacheMaxAgeSeconds: socialPreviews.cache_max_age_seconds,
    eventStory: {
      width: socialPreviews.event_story_width,
      height: socialPreviews.event_story_height,
      maxBytes: socialPreviews.event_story_max_bytes,
    },
    eventImageMaxBytes: socialPreviews.event_image_max_bytes,
    eventImageSourceTimeoutMs: socialPreviews.event_image_source_timeout_ms,
    eventImageCurrentMaxAgeSeconds: socialPreviews.event_image_current_max_age_seconds,
    eventImageStaleMaxAgeSeconds: socialPreviews.event_image_stale_max_age_seconds,
    titleMaxCharacters: socialPreviews.title_max_characters,
    descriptionMinCharacters: socialPreviews.description_min_characters,
    descriptionMaxCharacters: socialPreviews.description_max_characters,
    eventStructuredDataMaxDates: socialPreviews.event_structured_data_max_dates,
    eventStructuredDataCampusRadiusMetres: socialPreviews.event_structured_data_campus_radius_metres,
  },
  ticketing: {
    minimumPriceCents: ticketing.minimum_price_cents,
    maximumPriceCents: ticketing.maximum_price_cents,
    maximumCapacity: ticketing.maximum_capacity,
    maximumReleases: ticketing.maximum_releases,
  },
} as const;
