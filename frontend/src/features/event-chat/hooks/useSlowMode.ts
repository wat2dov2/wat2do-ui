import { useEffect, useState } from "react";

import type { EventChatSession } from "@/features/event-chat/lib/chatSession";
import type { ChatState } from "@/features/event-chat/lib/chatState";

/** The seconds until the reader can write again while the hosts slow the chat down; 0 when they can. */
export function useSlowMode(session: EventChatSession, { room, viewer, messages, outgoing }: ChatState): number {
  const [nowMs, setNowMs] = useState(Date.now);
  const slowMs = viewer?.role === "person" ? room.slow_seconds * 1000 : 0;
  // After a reload only the message itself says when it was; the server's clock can be off from this one.
  const lastOwn = messages.findLast(({ mine }) => mine);
  const sentMs = session.lastSentMs || (lastOwn ? Date.parse(lastOwn.created_at) : 0);
  const isSending = outgoing.some(({ problem }) => problem === null);
  const leftMs = slowMs === 0 ? 0 : isSending ? slowMs : Math.min(slowMs, sentMs + slowMs - nowMs);
  const waits = leftMs > 0;

  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [waits]);

  return waits ? Math.ceil(leftMs / 1000) : 0;
}
