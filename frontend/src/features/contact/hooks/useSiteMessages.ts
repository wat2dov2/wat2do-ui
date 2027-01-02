import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { rateSiteMessage, submitSiteMessage } from "@/features/contact/api/contact.api";
import { prefetchList } from "@/features/contact/hooks/useListTotal";
import { buildSiteMessage, rowsOnPage, type SiteMessageAnswer, type SiteMessageRating, type SiteMessageRows } from "@/features/contact/lib/siteMessage";
import { paceSteps, type SiteMessageStep } from "@/features/contact/lib/steps";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { getCurrentSchool } from "@/shared/constants/schools";
import { toast } from "@/shared/hooks/use-toast";
import { getQueryClient } from "@/shared/lib/queryClient";
import { getApiErrorMessage } from "@/shared/services/apiClient";

/** One message and what came back for it. */
export interface SiteMessageExchange {
  body: string;
  /** What is being done about it, or was last; null while there is nothing to say yet. */
  step: SiteMessageStep | null;
  /** Null until the answer is there. */
  answer: SiteMessageAnswer | null;
  /** What the visitor thinks of the answer, once it is kept. */
  rating: SiteMessageRating | null;
}

/** An answer never waits longer than this for the page's rows. */
const ROWS_WAIT_MS = 2_000;

/**
 * The rows at the top of `school`'s events page, for Minnie, from the snapshot
 * that page reads; none when it is not there in time.
 */
async function readRows(school: string, nonClubs: NonClubHosts | null): Promise<SiteMessageRows> {
  const feed = await Promise.race([
    getQueryClient().ensureQueryData(eventFeedQueryOptions(school)).catch(() => null),
    new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), ROWS_WAIT_MS); }),
  ]);
  return feed ? rowsOnPage(feed.items, Date.now(), nonClubs) : {};
}

/**
 * The message bubble's draft and the conversation since the page loaded. A
 * message shows as soon as it is sent; one that did not reach us goes back to
 * the box, before anything typed since.
 */
export function useSiteMessages() {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const [conversationId] = useState(() => crypto.randomUUID());
  const [exchanges, setExchanges] = useState<SiteMessageExchange[]>([]);
  const nonClubs = useNonClubHosts(getCurrentSchool());
  const isWaiting = exchanges.at(-1)?.answer === null;

  /** Sends what the box holds, or a tapped `question`, which leaves the box as it is. */
  const send = async (question?: string) => {
    const message = buildSiteMessage({ conversationId, body: question ?? body }, window.location);
    if (!message || isWaiting) return;

    if (question === undefined) setBody("");
    setExchanges((earlier) => [...earlier, { body: message.body, step: null, answer: null, rating: null }]);
    const updateNewest = (news: Partial<SiteMessageExchange>) =>
      setExchanges((shown) => shown.map((exchange, index) => (index === shown.length - 1 ? { ...exchange, ...news } : exchange)));
    const steps = paceSteps((step) => updateNewest({ step }));
    // Said from the start, so the API's own "reading" adds nothing.
    steps.add({ type: "reading" });
    try {
      const rows = await readRows(message.school, nonClubs);
      const answer = await submitSiteMessage({ ...message, ...rows }, (step) => {
        if (step.type !== "reading") steps.add(step);
        if (step.type === "searching") prefetchList(step.listing, message.school);
      });
      steps.stop();
      updateNewest({ answer });
    } catch (error) {
      steps.stop();
      setExchanges((shown) => shown.slice(0, -1));
      setBody((typed) => (typed ? `${message.body}\n${typed}` : message.body));
      toast({
        description: getApiErrorMessage(error, t("contact.form.error")),
        variant: "destructive",
        // The panel holds the bottom corner, with the message back in its box.
        position: "top-center",
      });
    }
  };

  /** Keeps what the visitor thinks of the answer to a message; null takes it back. */
  const rate = async (messageId: string, rating: SiteMessageRating | null) => {
    await rateSiteMessage(messageId, { conversation_id: conversationId, rating });
    setExchanges((shown) => shown.map((exchange) => (exchange.answer?.message_id === messageId ? { ...exchange, rating } : exchange)));
  };

  return { body, setBody, exchanges, canSend: !isWaiting && body.trim() !== "", send, rate };
}
