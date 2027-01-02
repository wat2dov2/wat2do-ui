import { lazy, Suspense } from "react";

import { EventChatSkeleton } from "@/features/event-chat/components/EventChatSkeleton";
import { useEventChatShown } from "@/features/event-chat/hooks/useEventChatShown";
import type { Event } from "@/shared/types";

const EventChatSection = lazy(() =>
  import("@/features/event-chat/components/EventChatSection").then((module) => ({ default: module.EventChatSection })),
);

/** An event's chat, for whoever has it (`useEventChatShown`). Everybody else's browser loads and asks for nothing. */
export function EventChat({ event }: { event: Event }) {
  const shown = useEventChatShown();
  if (!shown) return null;
  return (
    <Suspense fallback={<EventChatSkeleton />}>
      <EventChatSection key={event.id} event={event} />
    </Suspense>
  );
}
