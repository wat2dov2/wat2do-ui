import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useAccountAction } from "@/features/auth/hooks/useSignupPrompt";
import { EventChatSkeleton } from "@/features/event-chat/components/EventChatSkeleton";
import { useEventChat, useUnsentMessages } from "@/features/event-chat/hooks/useEventChat";
import { unreadMessages } from "@/features/event-chat/lib/chatState";
import { openQuestions } from "@/features/event-chat/lib/openQuestions";
import type { ApiEventChatMessage } from "@/shared/generated";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { isApiError } from "@/shared/services/apiClient";
import type { Event } from "@/shared/types";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { cn } from "@/shared/lib/utils";

const loadPanel = () => import("@/features/event-chat/components/EventChatPanel");
const EventChatPanel = lazy(() => loadPanel().then((module) => ({ default: module.EventChatPanel })));

/** The newest words, one line each, or two for the only ones. */
function NewestMessages({ messages }: { messages: readonly ApiEventChatMessage[] }) {
  return messages.map(({ id, author, body, mine }) => (
    <span key={id} className={cn("block", messages.length > 1 ? "truncate" : "line-clamp-2")}>
      {mine ? null : <span dir="auto" className="me-1.5 font-semibold text-foreground">{author?.name}</span>}
      <span dir="auto">{body}</span>
    </span>
  ));
}

/**
 * The chat on the event's page: quiet, one height whatever it holds, and never
 * an empty room. Before the first message it offers the questions the event
 * leaves open; after that the newest words.
 */
export function EventChatSection({ event }: { event: Event }) {
  const { t } = useTranslation();
  const pageClock = usePageClock();
  const { userId } = useAuthState();
  const { data: chat, dataUpdatedAt, isPending, error, refetch } = useEventChat(event.id);
  useUnsentMessages(event.id, chat, dataUpdatedAt);
  /** What the open panel's text box begins with; kept while it closes. */
  const [start, setStart] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const show = useCallback((words: string | null) => {
    setStart(words);
    setOpen(true);
  }, []);
  const ask = useAccountAction({ kind: "openChat", eventId: event.id }, {
    ready: Boolean(chat?.viewer),
    isDone: () => false,
    resume: () => show(null),
  });

  // It opens at the first press: what it needs is here before that.
  useEffect(() => void loadPanel(), []);

  if (isApiError(error) && error.status === 404) return null;
  if (!chat) {
    if (isPending) return <EventChatSkeleton />;
    return (
      <Card data-slot="event-chat" className="flex-row items-center justify-between gap-3 p-4 text-sm text-muted-foreground">
        {t("eventChat.loadFailed")}
        <Button variant="outline" size="sm" onClick={() => void refetch()}>{t("common.tryAgain")}</Button>
      </Card>
    );
  }

  const { room, viewer, messages } = chat;
  const newest = messages.filter(({ body }) => body !== null).slice(-2);
  // Nobody wrote while they could: there is nothing to read and nothing to do.
  if (room.over && room.message_count === 0) return null;
  const unread = unreadMessages(chat).length;
  const isEmpty = newest.length === 0;

  return (
    <Card data-slot="event-chat" className="gap-3 p-4">
      <div className="flex h-5 items-center gap-2 text-sm font-semibold">
        <MessagesSquare aria-hidden="true" className="size-4 text-muted-foreground" />
        <h2>{t(room.message_count === 0 ? "eventChat.ask" : "eventChat.title")}</h2>
        {room.message_count > 0 ? <span className="font-medium text-muted-foreground tabular-nums">{room.message_count}</span> : null}
        {unread > 0 ? <Badge variant="default" size="md" className="ms-auto">{t("eventChat.newMessages", { count: unread })}</Badge> : null}
      </div>
      {isEmpty ? (
        <div className="no-visible-scrollbar -mx-4 flex h-12 items-center gap-2 overflow-x-auto px-4">
          {openQuestions(event, pageClock()).map((key) => (
            <Button key={key} variant="outline" size="question" className="shrink-0 whitespace-nowrap" onClick={() => ask(() => show(t(`eventChat.questions.${key}`)))}>
              {t(`eventChat.questions.${key}`)}
            </Button>
          ))}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => ask(() => show(null))}
          className="h-12 w-full cursor-pointer overflow-hidden rounded-md text-start text-sm/6 text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <NewestMessages messages={newest} />
        </button>
      )}
      <Button ref={opener} variant="secondary" className="h-10 w-full justify-start rounded-full px-4 font-normal text-muted-foreground" onClick={() => ask(() => show(null))}>
        {t(!viewer ? "eventChat.signInToRead" : room.over ? "eventChat.read" : isEmpty ? "eventChat.compose.ask" : "eventChat.compose.write")}
      </Button>
      {viewer && userId ? (
        <Suspense fallback={null}>
          {/* Another event in the same drawer is another chat, and so is another account's. */}
          <EventChatPanel key={`${userId}/${event.id}`} open={open} onClose={() => setOpen(false)} returnsFocusTo={opener} event={event} userId={userId} response={chat} readAtMs={dataUpdatedAt} start={start} />
        </Suspense>
      ) : null}
    </Card>
  );
}
