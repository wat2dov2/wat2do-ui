import { useState } from "react";

import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { rateSiteMessage, submitSiteMessage } from "@/features/contact/api/contact.api";
import { prefetchList } from "@/features/contact/hooks/useListTotal";
import { sendFailure, type SendFailure } from "@/features/contact/lib/sendFailure";
import { buildSiteMessage, rowsOnPage, type SiteMessageAnswer, type SiteMessageRating, type SiteMessageRows } from "@/features/contact/lib/siteMessage";
import { paceSteps, type SiteMessageStep } from "@/features/contact/lib/steps";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { controlBox } from "@/shared/config/controlBox";
import { getCurrentSchool } from "@/shared/constants/schools";
import { getQueryClient } from "@/shared/lib/queryClient";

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

interface Chat {
  /** What the API knows the conversation by. */
  id: string;
  /** What the box holds. */
  body: string;
  exchanges: SiteMessageExchange[];
  /** Why the last message did not go out, until another one is sent. */
  failure: SendFailure | null;
  /** They tried to send the next message while this one is being answered. */
  isHeld: boolean;
}

const newChat = (): Chat => ({ id: crypto.randomUUID(), body: "", exchanges: [], failure: null, isHeld: false });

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
 * The message bubble's draft and the conversation since the page loaded, or
 * since its account signed out: signing in goes on with it, but whoever uses the
 * computer next never reads it. A message shows as soon as it is sent; one that
 * did not reach us goes back to the box, before anything typed since.
 */
export function useSiteMessages() {
  const { userEmail } = useAuthState();
  const [chat, setChat] = useState(newChat);
  const [account, setAccount] = useState(userEmail);
  const nonClubs = useNonClubHosts(getCurrentSchool());
  if (account !== userEmail) {
    setAccount(userEmail);
    if (account !== null) setChat(newChat());
  }
  const { id: conversationId, body, exchanges, failure, isHeld } = chat;
  const isWaiting = exchanges.at(-1)?.answer === null;

  /** Changes this conversation, and not one that has taken its place meanwhile. */
  const change = (news: (chat: Chat) => Partial<Chat>) =>
    setChat((shown) => (shown.id === conversationId ? { ...shown, ...news(shown) } : shown));

  /** Sends what the box holds, or a tapped `question`, which leaves the box as it is. */
  const send = async (question?: string) => {
    const message = buildSiteMessage({ conversationId, body: question ?? body }, window.location);
    if (!message) return;
    if (isWaiting) {
      change(() => ({ isHeld: true }));
      return;
    }

    change((shown) => ({
      body: question === undefined ? "" : shown.body,
      exchanges: [...shown.exchanges, { body: message.body, step: null, answer: null, rating: null }],
      failure: null,
    }));
    const updateNewest = (news: Partial<SiteMessageExchange>) =>
      change((shown) => ({ exchanges: [...shown.exchanges.slice(0, -1), { ...shown.exchanges.at(-1)!, ...news }] }));
    const steps = paceSteps((step) => updateNewest({ step }));
    steps.add({ type: "reading" });
    try {
      const rows = await readRows(message.school, nonClubs);
      const answer = await submitSiteMessage({ ...message, ...rows }, (step) => {
        steps.add(step);
        if (step.type === "searching") prefetchList(step.listing, message.school);
      });
      steps.stop();
      updateNewest({ answer });
    } catch (error) {
      console.error("A site message did not go out:", error);
      steps.stop();
      change((shown) => ({
        body: shown.body ? `${message.body}\n${shown.body}` : message.body,
        exchanges: shown.exchanges.slice(0, -1),
        failure: sendFailure(error),
      }));
    }
    change(() => ({ isHeld: false }));
  };

  /** Keeps what the visitor thinks of the answer to a message; null takes it back. */
  const rate = async (messageId: string, rating: SiteMessageRating | null) => {
    await rateSiteMessage(messageId, { conversation_id: conversationId, rating });
    change((shown) => ({
      exchanges: shown.exchanges.map((exchange) => (exchange.answer?.message_id === messageId ? { ...exchange, rating } : exchange)),
    }));
  };

  return {
    body,
    setBody: (typed: string) => change(() => ({ body: typed })),
    exchanges,
    failure,
    isHeld,
    // A message that came back can be too long with what was typed since.
    canSend: body.trim() !== "" && body.length <= controlBox.siteMessages.maximumBodyLength,
    send,
    rate,
  };
}
