import { memo, useState, type ReactNode } from "react";
import { Clock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChatAvatar } from "@/features/event-chat/components/ChatAvatar";
import { ChatBubble } from "@/features/event-chat/components/ChatBubble";
import { useChat } from "@/features/event-chat/components/ChatContext";
import { ChatMessageMenu } from "@/features/event-chat/components/ChatMessageMenu";
import { useLongPress } from "@/features/event-chat/hooks/useLongPress";
import type { OutgoingMessage, SendProblem } from "@/features/event-chat/lib/chatState";
import type { ApiEventChatMessage } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";

/** Where a message stands: the reader's own at the end of the line, everybody else's at its start, beside their picture. */
function MessageLine({ id, mine, leads, picture, heading, children }: {
  id: string;
  mine: boolean;
  leads: boolean;
  picture?: ReactNode;
  heading: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-slot="chat-message" data-message={id} className={cn("group/message flex gap-2 rounded-xl", leads ? "mt-4" : "mt-1", mine && "justify-end")}>
      {mine ? null : <div className="w-9 shrink-0">{picture}</div>}
      <div className={cn("flex max-w-[82%] min-w-0 flex-col", mine ? "items-end" : "items-start")}>
        {heading}
        {children}
      </div>
    </div>
  );
}

/** What stands in place of words nobody, or not this reader, can read. */
function GoneMessage({ message }: { message: ApiEventChatMessage }) {
  const { t } = useTranslation();
  const words = {
    shown: null,
    deleted: t(message.mine ? "eventChat.message.deletedByYou" : "eventChat.message.deleted"),
    removed: t("eventChat.message.removed"),
    held: t("eventChat.message.held"),
    blocked: t("eventChat.message.blocked"),
    reported: t("eventChat.message.reported"),
  }[message.state];
  return <p className="rounded-[18px] border border-border px-3.5 py-2 text-sm text-muted-foreground">{words}</p>;
}

/** Everybody's reactions, each with how many gave it. A press gives the same one, or takes it back. */
function Reactions({ message }: { message: ApiEventChatMessage }) {
  const { t } = useTranslation();
  const { session, canWrite, failed } = useChat();
  if (message.reactions.length === 0) return null;
  return (
    <Stack direction="horizontal" gap={1} wrap className="mt-1">
      {message.reactions.map(({ emoji, count, mine }) => (
        <Button
          key={emoji}
          variant={mine ? "secondary" : "outline"}
          size="sm"
          disabled={!canWrite}
          aria-pressed={mine}
          aria-label={t("eventChat.message.reactionCount", { emoji, count })}
          onClick={() => void session.react(message.id, emoji).catch(failed)}
          className={cn("h-7 gap-1 rounded-full px-2 text-xs tabular-nums disabled:opacity-100", mine && "border-foreground/35")}
        >
          <span aria-hidden="true" className="text-sm">{emoji}</span>
          {count}
        </Button>
      ))}
    </Stack>
  );
}

/** For Wat2Do's own team: others reported this, and it stays hidden until one of us says what it is. */
function Reported({ message }: { message: ApiEventChatMessage }) {
  const { t } = useTranslation();
  const { session, remove, failed } = useChat();
  return (
    <Stack direction="horizontal" gap={2} align="center" wrap className="mt-1 text-xs text-destructive">
      {t("eventChat.message.reports", { count: message.reports })}
      <Button variant="outline" size="sm" onClick={() => void session.approve(message.id).catch(failed)}>{t("eventChat.message.keep")}</Button>
      <Button variant="outline" size="sm" onClick={() => remove(message)}>{t("eventChat.message.remove")}</Button>
    </Stack>
  );
}

/** Why a message did not go, and what its writer can do about it. */
function NotSent({ message, problem }: { message: OutgoingMessage; problem: SendProblem }) {
  const { t } = useTranslation();
  const { session, edit } = useChat();
  return (
    <div role="alert" className="mt-1 flex flex-wrap items-center justify-end gap-x-3 px-1 text-[13px]">
      <span className="text-destructive">{t(`eventChat.problems.${problem}`)}</span>
      {problem === "unreachable" || problem === "name_needed"
        ? <Button variant="link" size="inline" className="font-semibold" onClick={() => session.retry(message.id)}>{t("common.tryAgain")}</Button>
        : <Button variant="link" size="inline" className="font-semibold" onClick={(press) => {
            // A laptop's press would take the focus back from the text box.
            press.preventDefault();
            edit(message);
          }}>{t("eventChat.message.change")}</Button>}
      <Button variant="link" size="inline" className="font-semibold" onClick={() => session.discard(message.id)}>{t("common.delete")}</Button>
    </div>
  );
}

/**
 * One message, there or still on its way. It looks the same in both: only a
 * wait is marked. And it is one component for both, so that nothing is drawn
 * anew as it arrives, which a screen reader would read out a second time.
 */
export const ChatMessageRow = memo(function ChatMessageRow({ message, leads }: { message: ApiEventChatMessage | OutgoingMessage; leads: boolean }) {
  const { t } = useTranslation();
  const { formatTime } = useChat();
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const { id, body } = message;
  const sent = "position" in message ? message : null;
  const outgoing = "position" in message ? null : message;
  const mine = sent?.mine ?? true;
  const author = sent?.author ?? null;
  const at = sent?.created_at ?? outgoing!.writtenAt;
  const name = mine ? t("eventChat.message.you") : author?.name ?? "";
  const badge = mine ? null : sent?.role === "host" ? t("eventChat.message.host") : sent?.role === "team" ? t("eventChat.message.team") : null;

  return (
    <MessageLine
      id={id}
      mine={mine}
      leads={leads}
      picture={leads && author ? <ChatAvatar name={author.name} photoUrl={author.photo_url} /> : null}
      heading={leads ? (
        <p className="mb-1 flex max-w-full items-center gap-1.5 px-1 text-xs text-muted-foreground">
          <span dir="auto" className={cn("truncate font-semibold text-foreground", mine && "sr-only")}>{name}</span>
          {badge ? <Badge variant="muted" size="md">{badge}</Badge> : null}
          <time dateTime={at} className="shrink-0">{formatTime(at)}</time>
        </p>
      ) : (
        <span className="sr-only">{name}</span>
      )}
    >
      {body === null ? (
        sent && <GoneMessage message={sent} />
      ) : (
        <div className={cn("flex max-w-full items-center gap-1", mine && "flex-row-reverse")}>
          <div {...(sent ? longPress : null)} className="relative max-w-full min-w-0 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]">
            <ChatBubble body={body} reply={message.reply} mine={mine} edited={Boolean(sent?.edited_at)} />
            {outgoing?.problem === null ? (
              // Only once it takes long enough to wonder, and beside the message, where it moves nothing.
              <Clock
                role="img"
                aria-label={t("eventChat.message.sending")}
                className="absolute end-full bottom-2.5 me-2 size-3.5 animate-in text-muted-foreground fade-in-0 fill-mode-both [animation-delay:1s]"
              />
            ) : null}
          </div>
          {sent
            ? <ChatMessageMenu message={{ ...sent, body }} open={menuOpen} onOpenChange={setMenuOpen} />
            // The room its menu takes, so that a long message keeps its lines.
            : <div className="w-8 shrink-0 pointer-coarse:hidden" />}
        </div>
      )}
      {sent ? <Reactions message={sent} /> : null}
      {sent && sent.reports > 0 && body !== null ? <Reported message={sent} /> : null}
      {outgoing?.problem ? <NotSent message={outgoing} problem={outgoing.problem} /> : null}
    </MessageLine>
  );
});
