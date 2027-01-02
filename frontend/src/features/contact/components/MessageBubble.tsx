import { useRef, useState } from "react";
import Image from "next/image";
import { MessageCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import navLogo from "@/assets/wat2do-logo-nav.webp";
import { MessageBoxNote } from "@/features/contact/components/MessageBoxNote";
import { MessageConversation } from "@/features/contact/components/MessageConversation";
import { useSiteMessages } from "@/features/contact/hooks/useSiteMessages";
import { sendFailureText } from "@/features/contact/lib/sendFailure";
import { controlBox } from "@/shared/config/controlBox";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { useKeyboardCover } from "@/shared/hooks/useKeyboardCover";
import { useMediaQuery } from "@/shared/hooks/useMediaQuery";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { MessageBox } from "@/shared/ui/message-box";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/shared/ui/popover";
import { HIDDEN_BEHIND_OVERLAY_CLASS } from "@/shared/utils/openOverlay";
import { edgeFadeMask } from "@/shared/utils/edgeFade";

/** The bubble's own height: the panel opens over it, down to the same corner. */
const BUBBLE_SIZE_PX = 48;
/** Kept between the panel and the window's edges. */
const WINDOW_EDGE_PX = 8;

/**
 * The round button in the bottom-right corner, and the chat it opens. Minnie,
 * an AI, answers each message and a person reads it too; what the AI cannot
 * answer waits for that person, and a line of ours says why. Where the page has
 * no room for it (`hidden`), it closes and keeps the conversation, which a card
 * can leave for the map; an answer that comes while it is closed puts a dot on
 * the button.
 */
export function MessageBubble({ hidden }: { hidden: boolean }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const { body, setBody, exchanges, failure, isHeld, canSend, send, rate } = useSiteMessages();
  const answers = exchanges.filter(({ answer }) => answer !== null).length;
  const [seenAnswers, setSeenAnswers] = useState(0);
  // A chat that began again has fewer than were seen.
  if (seenAnswers !== answers && (open || answers < seenAnswers)) setSeenAnswers(answers);
  const hasNewAnswer = !open && answers > seenAnswers;
  const coarsePointer = useCoarsePointer();
  const coversPage = useMediaQuery("(max-width: 639px)");
  const keyboardCover = useKeyboardCover();
  const textBox = useRef<HTMLTextAreaElement>(null);
  if (hidden && open) setOpen(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {/* The corner it sits in lets presses through, all but its buttons'. */}
        <Button
          size="icon-floating"
          aria-label={hasNewAnswer ? t("siteMessage.openNew") : t("siteMessage.open")}
          className={cn("pointer-events-auto", HIDDEN_BEHIND_OVERLAY_CLASS, hidden && "hidden")}
        >
          <MessageCircle />
          {hasNewAnswer ? <span aria-hidden="true" className="absolute end-0 top-0 size-3.5 rounded-full border-2 border-background bg-destructive" /> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={keyboardCover - BUBBLE_SIZE_PX}
        collisionPadding={WINDOW_EDGE_PX}
        variant="chat"
        aria-label={t("siteMessage.title")}
        onOpenAutoFocus={(event) => {
          // On a phone, focusing the box would raise the keyboard over the panel.
          if (coarsePointer) return;
          event.preventDefault();
          textBox.current?.focus();
        }}
      >
        <PopoverHeader>
          <Stack direction="horizontal" gap={2} align="center" justify="between">
            <Stack direction="horizontal" gap={2} align="center">
              <Image alt="" width={34} height={24} className="h-6 w-[34px] object-contain" src={navLogo} />
              {t("siteMessage.title")}
            </Stack>
            <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={() => setOpen(false)}>
              <X />
            </Button>
          </Stack>
        </PopoverHeader>
        <MessageConversation
          exchanges={exchanges}
          // The page it opens lies behind the panel on a phone.
          onFollow={() => { if (coversPage) setOpen(false); }}
          onAsk={(question) => {
            void send(question);
            // The tapped question is gone: the box takes over, unless that brings up a phone's keyboard.
            if (!coversPage) textBox.current?.focus();
          }}
          onRate={rate}
        />
        {/* The conversation fades out into the box instead of stopping at a line. */}
        <div className="relative shrink-0 px-3 pb-3">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-full h-6 bg-surface"
            style={{ maskImage: edgeFadeMask("top"), WebkitMaskImage: edgeFadeMask("top") }}
          />
          {failure ? <Alert className="mb-2"><p className="col-span-full">{sendFailureText(failure, t, i18n.language)}</p></Alert> : null}
          <MessageBox
            textRef={textBox}
            value={body}
            onChange={setBody}
            onSend={() => {
              // The answer needs the room that a phone's keyboard takes.
              if (coarsePointer) textBox.current?.blur();
              void send();
            }}
            canSend={canSend}
            label={t("siteMessage.placeholder")}
            sendLabel={t("siteMessage.send")}
            maxLength={controlBox.siteMessages.maximumBodyLength}
          />
          <MessageBoxNote length={body.length} isHeld={isHeld} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
