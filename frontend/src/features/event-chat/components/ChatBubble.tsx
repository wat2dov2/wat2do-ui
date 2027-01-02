import { useState } from "react";
import { useTranslation } from "react-i18next";

import { isLargeEmoji, textParts } from "@/features/event-chat/lib/messageText";
import { useChat } from "@/features/event-chat/components/ChatContext";
import type { ApiEventChatReply } from "@/shared/generated";
import { cn } from "@/shared/lib/utils";

/** A message longer than this, in characters or lines, shows its beginning first. */
const LONG_CHARACTERS = 500;
const LONG_LINES = 12;

/** The message that another one answers, over it: who wrote it and how it begins. A press goes there. */
function RepliedTo({ reply, mine }: { reply: ApiEventChatReply; mine: boolean }) {
  const { t } = useTranslation();
  const { jumpTo } = useChat();
  return (
    <button
      type="button"
      onClick={() => jumpTo(reply)}
      className={cn(
        "mb-1.5 block w-full cursor-pointer rounded-sm border-s-2 ps-2 text-start text-[13px]/snug outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        mine ? "border-chat-own-foreground/40 text-chat-own-foreground/80" : "border-secondary-foreground/30 text-muted-foreground",
      )}
    >
      {reply.body === null ? (
        t("eventChat.message.replyGone")
      ) : (
        <>
          <span dir="auto" className="block truncate font-semibold">{reply.name}</span>
          <span dir="auto" className="line-clamp-2 wrap-anywhere">{reply.body}</span>
        </>
      )}
    </button>
  );
}

/** What somebody wrote: its links open, three emoji alone are drawn large, and a very long text shows its beginning. */
export function ChatBubble({ body, reply, mine, edited = false }: {
  body: string;
  reply: ApiEventChatReply | null;
  mine: boolean;
  edited?: boolean;
}) {
  const { t } = useTranslation();
  const [whole, setWhole] = useState(false);
  const isLong = body.length > LONG_CHARACTERS || body.split("\n").length > LONG_LINES;

  if (!reply && isLargeEmoji(body)) return <p className="py-0.5 text-[2.5rem]/[1.2]">{body}</p>;

  return (
    <div
      className={cn(
        "w-fit max-w-full min-w-0 rounded-[18px] px-3.5 py-2 text-[15px]/[1.4]",
        mine ? "bg-chat-own text-chat-own-foreground" : "bg-secondary text-secondary-foreground",
      )}
    >
      {reply ? <RepliedTo reply={reply} mine={mine} /> : null}
      <p dir="auto" className={cn("text-start whitespace-pre-wrap wrap-anywhere", isLong && !whole && "line-clamp-10")}>
        {textParts(body).map(({ text, href }, index) =>
          href ? (
            <a
              key={index}
              href={href}
              target="_blank"
              rel="nofollow ugc noopener noreferrer"
              className="rounded-sm underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {text}
            </a>
          ) : (
            text
          ),
        )}
      </p>
      {isLong && !whole ? (
        <button type="button" onClick={() => setWhole(true)} className="mt-1 cursor-pointer text-[13px] font-semibold underline-offset-2 hover:underline">
          {t("eventChat.message.showAll")}
        </button>
      ) : null}
      {edited ? <span className={cn("block text-[11px]/snug", mine ? "text-end text-chat-own-foreground/65" : "text-muted-foreground")}>{t("eventChat.message.edited")}</span> : null}
    </div>
  );
}
