import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { buildEventHighlights } from "@/features/events/lib/eventHighlights";
import type { components } from "@/shared/generated/api-types";
import { controlBox } from "@/shared/config/controlBox";
import { getSchoolFromRequestHost } from "@/shared/constants/schools";
import type { Event } from "@/shared/types";

/** All of a message but its proof of work, which is made as it is sent. */
export type SiteMessage = Omit<components["schemas"]["SiteMessageCreate"], "proof">;

/** The events in the rows at the top of the events page, which only the page knows. */
export type SiteMessageRows = Pick<SiteMessage, "featured_event_ids" | "new_event_ids">;

type SiteMessageResponse = components["schemas"]["SiteMessageResponse"];

/** Why there is no answer: what the API says, or `lost` when the connection broke before it came. */
export type SiteMessageUnanswered = NonNullable<SiteMessageResponse["unanswered"]> | { type: "lost"; seconds: null };
/** With neither a reply nor a reason, an older API left the message to a person. */
export type SiteMessageAnswer = Omit<SiteMessageResponse, "unanswered"> & { unanswered: SiteMessageUnanswered | null };
/** What an answer shows besides its words, its events and its roles. */
export type SiteMessageCards = components["schemas"]["SiteMessageCards"];
/** A list of the site, as the search that narrows it. */
export type SiteMessageList = components["schemas"]["SiteMessageSearch"];
export type SiteMessagePlace = components["schemas"]["SiteMessagePlace"];
/** What a visitor thinks of an answer. */
export type SiteMessageRating = components["schemas"]["SiteMessageRating"];

/** The featured and new rows the events page cuts from `events` at `nowMs`, in their order. */
export function rowsOnPage(events: readonly Event[], nowMs: number, nonClubs: NonClubHosts | null): SiteMessageRows {
  const { featured, fresh } = buildEventHighlights(events, nowMs, nonClubs);
  const ids = (row: Event[]) => row.map((event) => event.id).slice(0, controlBox.siteMessages.maximumRowEvents);
  return { featured_event_ids: ids(featured), new_event_ids: ids(fresh) };
}

interface SiteMessageDraft {
  conversationId: string;
  body: string;
}

/**
 * What the message bubble sends, or null while there is nothing to send. The
 * page is its path alone: a query can hold codes and searches. The school is
 * the one the page shows, which every address has: wat2do.io itself shows the
 * default one.
 */
export function buildSiteMessage(
  draft: SiteMessageDraft,
  page: Pick<Location, "hostname" | "pathname">,
): SiteMessage | null {
  const body = draft.body.trim();
  if (!body) return null;

  return {
    conversation_id: draft.conversationId,
    body,
    page_path: page.pathname.slice(0, controlBox.siteMessages.maximumPagePathLength),
    school: getSchoolFromRequestHost(page.hostname),
  };
}
