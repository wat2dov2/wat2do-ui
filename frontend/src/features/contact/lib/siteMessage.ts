import type { ApiEventPublicResponse } from "@/shared/generated";
import type { components } from "@/shared/generated/api-types";
import { controlBox } from "@/shared/config/controlBox";
import { getHostnameSchoolStatus } from "@/shared/constants/schools";

/** All of a message but its proof of work, which is made as it is sent. */
export type SiteMessage = Omit<components["schemas"]["SiteMessageCreate"], "proof">;

/** What the API answers a message with. Written by hand until the generated `SiteMessageResponse` has these fields. */
export interface SiteMessageAnswer {
  /** The AI's words, or null when only a person will answer. */
  reply: string | null;
  /** The events it names, best first. */
  events: ApiEventPublicResponse[];
  /** The open roles it names. */
  positions: { id: number; title: string; club: string | null }[];
  /** Whether we have an address to write back to, from the account or typed earlier. */
  can_write_back: boolean;
}

interface SiteMessageDraft {
  conversationId: string;
  body: string;
}

/**
 * What the message bubble sends, or null while there is nothing to send. The
 * page is its path alone: a query can hold codes and searches.
 */
export function buildSiteMessage(
  draft: SiteMessageDraft,
  page: Pick<Location, "hostname" | "pathname">,
): SiteMessage | null {
  const body = draft.body.trim();
  if (!body) return null;

  // wat2do.io itself is no school's site.
  const { school, candidate } = getHostnameSchoolStatus(page.hostname);
  return {
    conversation_id: draft.conversationId,
    body,
    page_path: page.pathname.slice(0, controlBox.siteMessages.maximumPagePathLength),
    ...(candidate ? { school } : null),
  };
}
