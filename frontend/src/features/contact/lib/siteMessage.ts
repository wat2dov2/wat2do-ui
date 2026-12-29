import type { components } from "@/shared/generated/api-types";
import { controlBox } from "@/shared/config/controlBox";
import { getHostnameSchoolStatus } from "@/shared/constants/schools";

/** All of a message but its proof of work, which is made as it is sent. */
export type SiteMessage = Omit<components["schemas"]["SiteMessageCreate"], "proof">;

interface SiteMessageDraft {
  conversationId: string;
  body: string;
  /** Blank when the visitor gave none; an account needs none. */
  email: string;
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

  const email = draft.email.trim();
  // wat2do.io itself is no school's site.
  const { school, candidate } = getHostnameSchoolStatus(page.hostname);
  return {
    conversation_id: draft.conversationId,
    body,
    page_path: page.pathname.slice(0, controlBox.siteMessages.maximumPagePathLength),
    ...(candidate ? { school } : null),
    ...(email ? { email } : null),
  };
}
