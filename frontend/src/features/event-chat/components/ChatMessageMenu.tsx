import { useRef } from "react";
import { Ban, Copy, Flag, MessageCircleOff, MoreHorizontal, Pencil, Reply, Trash2, MessageCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useChat } from "@/features/event-chat/components/ChatContext";
import { chatToast } from "@/features/event-chat/lib/chatToast";
import { controlBox } from "@/shared/config/controlBox";
import type { ApiEventChatMessage } from "@/shared/generated";
import { Button } from "@/shared/ui/button";
import { useDrawerPortalContainer } from "@/shared/ui/drawer-portal-context";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Separator } from "@/shared/ui/separator";
import { cn } from "@/shared/lib/utils";

/**
 * Everything that can be done with one message. A mouse finds its button beside
 * the message, a finger holds the message itself, and a screen reader reads the
 * button out on either.
 */
export function ChatMessageMenu({ message, open, onOpenChange }: {
  message: ApiEventChatMessage & { body: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { session, role, canWrite, mutedPeople, reply, edit, remove, report, block, focusText, failed } = useChat();
  /** What was chosen goes on in the text box. */
  const movesFocus = useRef(false);
  const panel = useDrawerPortalContainer();
  const { author, mine } = message;
  const moderates = role !== "person";
  const isMuted = author !== null && mutedPeople.includes(author.id);

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.body);
      chatToast(t("common.copied"));
    } catch {
      chatToast(t("common.copyFailed"), "destructive");
    }
  }

  const write = (start: (message: ApiEventChatMessage) => void) => () => {
    movesFocus.current = true;
    start(message);
  };

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("eventChat.message.more")}
          className={cn(
            "rounded-full text-muted-foreground opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
            // A finger holds the message instead, and only a screen reader meets the button: a line along the message's
            // outer edge, so that the menu opens over or under what it is about. Along one taller than the screen it
            // stays with the part in sight.
            "pointer-coarse:sticky pointer-coarse:inset-y-2 pointer-coarse:order-first pointer-coarse:h-auto pointer-coarse:max-h-40 pointer-coarse:w-px pointer-coarse:self-stretch pointer-coarse:overflow-hidden pointer-coarse:p-0 pointer-coarse:[clip-path:inset(50%)]",
            mine ? "pointer-coarse:-ms-1.25" : "pointer-coarse:-me-1.25",
          )}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={mine ? "end" : "start"}
        // The panel cuts off what reaches past it.
        collisionBoundary={panel}
        collisionPadding={8}
        className="w-60"
        onCloseAutoFocus={(event) => {
          // The menu holds the focus until it is gone.
          if (!movesFocus.current) return;
          movesFocus.current = false;
          event.preventDefault();
          focusText();
        }}
      >
        {canWrite ? (
          <>
            <div role="group" aria-label={t("eventChat.message.react")} className="flex justify-between">
              {controlBox.eventChats.reactions.map((emoji) => (
                <DropdownMenuItem
                  key={emoji}
                  aria-label={t("eventChat.message.reactWith", { emoji })}
                  className="size-11 justify-center rounded-full p-0 text-[22px] aria-checked:bg-secondary"
                  onSelect={() => void session.react(message.id, emoji).catch(failed)}
                >
                  {emoji}
                </DropdownMenuItem>
              ))}
            </div>
            <Separator className="my-1" />
            <DropdownMenuItem onSelect={write(reply)}><Reply className="rtl:-scale-x-100" />{t("eventChat.message.reply")}</DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => void copy()}><Copy />{t("common.copy")}</DropdownMenuItem>
        {mine ? (
          <>
            {canWrite ? <DropdownMenuItem onSelect={write(edit)}><Pencil />{t("common.edit")}</DropdownMenuItem> : null}
            <DropdownMenuItem variant="destructive" onSelect={() => remove(message)}><Trash2 />{t("common.delete")}</DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onSelect={() => report(message)}><Flag />{t("common.report")}</DropdownMenuItem>
            {author ? (
              <DropdownMenuItem onSelect={() => block(message)}>
                <Ban /><span dir="auto" className="truncate">{t("eventChat.message.block", { name: author.name })}</span>
              </DropdownMenuItem>
            ) : null}
            {moderates ? (
              <>
                <Separator className="my-1" />
                {author && message.role === "person" ? (
                  <DropdownMenuItem onSelect={() => void session.mute(author.id, !isMuted).catch(failed)}>
                    {isMuted ? <MessageCircle /> : <MessageCircleOff />}
                    <span dir="auto" className="truncate">{t(isMuted ? "eventChat.message.unmute" : "eventChat.message.mute", { name: author.name })}</span>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem variant="destructive" onSelect={() => remove(message)}><Trash2 />{t("eventChat.message.remove")}</DropdownMenuItem>
              </>
            ) : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
