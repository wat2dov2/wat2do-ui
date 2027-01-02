import { useTranslation } from "react-i18next";

import type { ChatState } from "@/features/event-chat/lib/chatState";

/** Three dots that take turns; still ones for who asked for less motion. */
function TypingDots() {
  return (
    <span aria-hidden="true" className="flex gap-1">
      {[0, 1, 2].map((dot) => (
        <span key={dot} className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" style={{ animationDelay: `${dot * 200}ms` }} />
      ))}
    </span>
  );
}

/**
 * The one line over the text box: the connection while something is wrong with
 * it, else who is typing. Its room is always kept, so it moves nothing.
 */
export function ChatStatusLine({ state: { online, link, typing, ended }, note }: {
  state: ChatState;
  /** What is said when nothing else is, such as how long slow mode still takes. */
  note: string | null;
}) {
  const { t } = useTranslation();
  const [first, second] = typing;
  const trouble = ended ? null : !online ? t("eventChat.status.offline") : link === "lost" ? t("eventChat.status.lost") : null;
  const typingNow = !first
    ? null
    : typing.length > 2
      ? t("eventChat.status.typingMany")
      : second
        ? t("eventChat.status.typingTwo", { first: first.name, second: second.name })
        : t("eventChat.status.typingOne", { name: first.name });

  return (
    <div className="flex h-6 items-center gap-2 px-4 text-xs text-muted-foreground">
      {/* A screen reader hears of a lost connection, not of every second of waiting or start of typing. */}
      <span role="status" className="truncate empty:hidden">{trouble}</span>
      {trouble ? null : note ? <span className="truncate">{note}</span> : typingNow ? (
        <span className="flex min-w-0 items-center gap-2 motion-safe:animate-in motion-safe:fade-in-0">
          <TypingDots />
          <span dir="auto" className="truncate">{typingNow}</span>
        </span>
      ) : null}
    </div>
  );
}
