import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type ReactNode, type Ref } from "react";
import { ArrowDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChatMessageRow } from "@/features/event-chat/components/ChatMessageRow";
import { useChat } from "@/features/event-chat/components/ChatContext";
import { useChatScroll } from "@/features/event-chat/hooks/useChatScroll";
import { chatRows } from "@/features/event-chat/lib/chatRows";
import { unreadMessages, type ChatState } from "@/features/event-chat/lib/chatState";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";
import { dateLocales, dateTimeFormat } from "@/shared/utils/dateTimeFormat";
import { edgeFadeMask } from "@/shared/utils/edgeFade";

/** How long a message that was jumped to stays marked. */
const MARK_MS = 1200;

export interface ChatMessageListHandle {
  /** Shows a message, loading what lies between. */
  show: (messageId: string) => Promise<void>;
  focus: () => void;
}

/** "Today", "Yesterday", then the day itself. */
function useDayLabel() {
  const { i18n } = useTranslation();
  return useMemo(() => {
    const relative = new Intl.RelativeTimeFormat(dateLocales(i18n.language), { numeric: "auto" });
    const day = dateTimeFormat(i18n.language, { weekday: "long", month: "short", day: "numeric" });
    return (at: string) => {
      const date = new Date(at);
      const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
      const daysAgo = Math.round((midnight(new Date()) - midnight(date)) / 86_400_000);
      const label = daysAgo <= 1 ? relative.format(-Math.max(0, daysAgo), "day") : day.format(date);
      return label.charAt(0).toLocaleUpperCase(i18n.language) + label.slice(1);
    };
  }, [i18n.language]);
}

/**
 * What has been said, scrolling on its own between the panel's title and its
 * text box. It opens where the reader left off, and stays wherever they are.
 */
export function ChatMessageList({ state, covered, empty, handle }: {
  state: ChatState;
  /** Another page lies over it, so nobody sees what comes. */
  covered: boolean;
  /** What stands here until somebody writes. */
  empty: ReactNode;
  handle: Ref<ChatMessageListHandle>;
}) {
  const { t } = useTranslation();
  const { session, failed } = useChat();
  const dayLabel = useDayLabel();
  const { messages, outgoing, earlier, viewer } = state;
  // The line stays where it was as the chat opened, so that it can be found again after scrolling past it.
  const [readUntil] = useState(() => (unreadMessages(state).length > 0 ? viewer?.read_position ?? null : null));
  const rows = useMemo(() => chatRows(messages, outgoing, readUntil), [messages, outgoing, readUntil]);
  const unseen = unreadMessages(state);
  const [earlierFailed, setEarlierFailed] = useState(false);

  const loadEarlier = useCallback(async () => {
    setEarlierFailed(false);
    try {
      await session.loadEarlier();
    } catch (error) {
      console.error("Earlier messages did not load:", error);
      setEarlierFailed(true);
    }
  }, [session]);

  const { scroller, content, start, atEnd, goToEnd, onScroll } = useChatScroll({
    firstId: messages[0]?.id,
    lastId: rows.at(-1)?.key,
    lastIsOwn: outgoing.length > 0,
    unseenId: unseen[0]?.id,
    onNearStart: earlier && !earlierFailed ? loadEarlier : null,
  });

  const lastPosition = messages.at(-1)?.position ?? 0;
  useEffect(() => {
    if (!atEnd || covered) return;
    const see = () => {
      if (document.visibilityState === "visible") session.seen(lastPosition);
    };
    see();
    document.addEventListener("visibilitychange", see);
    return () => document.removeEventListener("visibilitychange", see);
  }, [atEnd, covered, lastPosition, session]);

  useImperativeHandle(handle, () => ({
    focus: () => scroller.current?.focus({ preventScroll: true }),
    show: async (messageId) => {
      const find = () => scroller.current?.querySelector<HTMLElement>(`[data-message="${CSS.escape(messageId)}"]`);
      try {
        while (!find() && session.getState().earlier) {
          const first = session.getState().messages[0]?.id;
          await session.loadEarlier();
          if (session.getState().messages[0]?.id === first) break;
          // Drawn before it is looked for again.
          await new Promise(requestAnimationFrame);
        }
      } catch (error) {
        failed(error);
      }
      const line = find();
      if (!line) return;
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      line.scrollIntoView({ block: "center", behavior: still ? "instant" : "smooth" });
      line.animate([{ backgroundColor: "var(--secondary)" }, { backgroundColor: "transparent" }], { duration: MARK_MS, easing: "ease-in" });
    },
  }), [scroller, session, failed]);


  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        role="log"
        aria-label={t("eventChat.title")}
        tabIndex={0}
        onScroll={onScroll}
        className="no-visible-scrollbar relative size-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <div ref={content} className="flex min-h-full flex-col justify-end px-3 pt-3 pb-4">
          {rows.length === 0 ? empty : null}
          {earlier ? (
            <div ref={start} className="flex h-10 items-center justify-center">
              {earlierFailed ? (
                <Button variant="link" size="inline" onClick={() => void loadEarlier()}>{t("eventChat.earlierFailed")}</Button>
              ) : (
                <Spinner className="text-muted-foreground motion-reduce:animate-none" />
              )}
            </div>
          ) : null}
          {rows.map((row) => {
            switch (row.kind) {
              case "day":
                return <p key={row.key} className="mt-5 text-center text-xs font-medium text-muted-foreground first:mt-1">{dayLabel(row.at)}</p>;
              case "unread":
                return (
                  <p key={row.key} data-slot="chat-unread-line" className="mt-4 flex items-center gap-3 text-xs font-semibold text-destructive before:h-px before:flex-1 before:bg-destructive/40 after:h-px after:flex-1 after:bg-destructive/40">
                    {t("eventChat.unread")}
                  </p>
                );
              case "message":
                return <ChatMessageRow key={row.key} message={row.message} leads={row.leads} />;
            }
          })}
        </div>
      </div>
      {/* What is said fades out into the text box instead of stopping at a line. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-surface-elevated"
        style={{ maskImage: edgeFadeMask("top"), WebkitMaskImage: edgeFadeMask("top") }}
      />
      {atEnd ? null : (
        <Button
          variant="outline"
          size="sm"
          aria-label={unseen.length > 0 ? undefined : t("eventChat.newest")}
          onClick={() => goToEnd(window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth")}
          className="absolute end-3 bottom-3 h-9 min-w-9 rounded-full px-2.5 shadow-md dark:border-border-hover dark:bg-muted dark:hover:bg-muted-hover motion-safe:animate-in motion-safe:fade-in-0"
        >
          {unseen.length > 0 ? t("eventChat.newMessages", { count: unseen.length }) : null}
          <ArrowDown />
        </Button>
      )}
    </div>
  );
}
