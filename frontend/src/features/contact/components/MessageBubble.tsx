import { Fragment, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import Image from "next/image";
import { ArrowUp, MessageCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import navLogo from "@/assets/wat2do-logo-nav.webp";
import { useUserEmail } from "@/features/auth/hooks/useAuthState";
import { useSiteMessages } from "@/features/contact/hooks/useSiteMessages";
import { controlBox } from "@/shared/config/controlBox";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Popover,
  PopoverBody,
  PopoverContent,
  PopoverHeader,
  PopoverTrigger,
} from "@/shared/ui/popover";
import { Spinner } from "@/shared/ui/spinner";
import { Textarea } from "@/shared/ui/textarea";
import { HIDDEN_BEHIND_OVERLAY_CLASS } from "@/shared/utils/openOverlay";

/** The bubble's own height: the panel opens over it, down to the same corner. */
const BUBBLE_SIZE_PX = 48;

function MessageLine({ from, ref, children }: { from: "us" | "visitor"; ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <p
      ref={ref}
      className={cn(
        "max-w-[85%] scroll-my-3 rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere",
        from === "us"
          ? "self-start rounded-bl-sm bg-secondary text-secondary-foreground"
          : "self-end rounded-br-sm bg-primary text-primary-foreground",
      )}
    >
      {children}
    </p>
  );
}

function scrollIntoPanel(line: HTMLElement | null) {
  line?.scrollIntoView({ block: "nearest" });
}

/** Enter sends, as in any chat; Shift+Enter starts a line, and Enter that ends an IME word only ends it. */
function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}

/**
 * The round button in the bottom-right corner, and the panel it opens to write
 * to the team. A person reads each message. The AI helper answers it at once,
 * or else one fixed line says that it arrived.
 */
export function MessageBubble() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const signedIn = useUserEmail() !== null;
  const { body, setBody, email, setEmail, sent, isSending, send } = useSiteMessages({ signedIn });
  const coarsePointer = useCoarsePointer();
  const textBox = useRef<HTMLTextAreaElement>(null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {/* The corner it sits in lets presses through, all but its buttons'. */}
        <Button
          size="icon-floating"
          aria-label={t("siteMessage.open")}
          className={cn("pointer-events-auto", HIDDEN_BEHIND_OVERLAY_CLASS)}
        >
          <MessageCircle />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={-BUBBLE_SIZE_PX}
        variant="panel"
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
        <PopoverBody role="log">
          <Stack gap={2} className="p-3">
            <MessageLine from="us">{t("siteMessage.prompt")}</MessageLine>
            {sent.map(({ body: message, reply }, index) => (
              <Fragment key={index}>
                <MessageLine from="visitor">{message}</MessageLine>
                <MessageLine ref={scrollIntoPanel} from="us">
                  {reply === null ? t("siteMessage.received") : (
                    <>
                      <span className="block text-xs font-semibold">{t("siteMessage.aiHelper")}</span>
                      {reply}
                    </>
                  )}
                </MessageLine>
              </Fragment>
            ))}
          </Stack>
        </PopoverBody>
        <form
          className="shrink-0 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Stack gap={2}>
            <Textarea
              ref={textBox}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={sendOnEnter}
              maxLength={controlBox.siteMessages.maximumBodyLength}
              readOnly={isSending}
              placeholder={t("siteMessage.placeholder")}
              aria-label={t("siteMessage.placeholder")}
            />
            <Stack direction="horizontal" gap={2} align="center" justify="end">
              {signedIn ? null : (
                <Input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder={t("siteMessage.email")}
                  aria-label={t("siteMessage.email")}
                />
              )}
              <Button type="submit" size="icon" disabled={isSending || !body.trim()} aria-label={t("siteMessage.send")}>
                {isSending ? <Spinner aria-hidden /> : <ArrowUp />}
              </Button>
            </Stack>
          </Stack>
        </form>
      </PopoverContent>
    </Popover>
  );
}
