import type { components } from "@/shared/generated/api-types";
import { controlBox } from "@/shared/config/controlBox";
import { getSchoolFromRequestHost } from "@/shared/constants/schools";

/** All of a message but its proof of work, which is made as it is sent. */
export type SiteMessage = Omit<components["schemas"]["SiteMessageCreate"], "proof">;

export type SiteMessageAnswer = components["schemas"]["SiteMessageResponse"];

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
