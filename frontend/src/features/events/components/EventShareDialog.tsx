import { useMemo, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Check, Mail, MessageCircle, Share2 } from "lucide-react";
import {
  DiscordIcon,
  FacebookIcon,
  InstagramIcon,
  LineIcon,
  LinkedInIcon,
  WeChatIcon,
  WhatsAppIcon,
  XIcon,
} from "@/shared/ui/platform-icons";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";
import { Button } from "@/shared/ui/button";
import { LazyImage } from "@/shared/ui/lazy-image";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { useCopyText } from "@/shared/hooks/useCopyText";
import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { DrawerBody, Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { tracker } from "@/shared/services/trackingService";
import { resolveSchool } from "@/shared/constants/schools";
import { EventStoryShare, canSharePictures } from "@/features/events/components/EventStoryShare";
import { buildEventShareCard, eventShareLocale, eventSharePicturePath } from "@/features/events/lib/eventShareCard";
import {
  buildEventShareMessage,
  eventShareHref,
  eventShareText,
  eventShareWords,
  type EventShareMessage,
  type LinkedShareApp,
} from "@/features/events/lib/eventShareText";
import type { Event } from "@/shared/types";

interface EventShareDialogProps {
  event: Event;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type ShareChannelId = LinkedShareApp | "instagramStory" | "discord" | "wechat";

interface ShareChannel {
  id: ShareChannelId;
  Icon: ComponentType<{ className?: string }>;
  bgClass: string;
}

/** The apps students share to, most used first. */
const CHANNELS: ShareChannel[] = [
  { id: "messages", Icon: MessageCircle, bgClass: "bg-[#34C759]" },
  { id: "whatsapp", Icon: WhatsAppIcon, bgClass: "bg-[#25D366]" },
  { id: "instagramStory", Icon: InstagramIcon, bgClass: "bg-linear-to-tr from-[#F58529] via-[#DD2A7B] to-[#8134AF]" },
  { id: "x", Icon: XIcon, bgClass: "bg-black dark:bg-white dark:text-black" },
  { id: "linkedin", Icon: LinkedInIcon, bgClass: "bg-[#0A66C2]" },
  { id: "discord", Icon: DiscordIcon, bgClass: "bg-[#5865F2]" },
  { id: "facebook", Icon: FacebookIcon, bgClass: "bg-[#1877F2]" },
  { id: "email", Icon: Mail, bgClass: "bg-zinc-600" },
  { id: "wechat", Icon: WeChatIcon, bgClass: "bg-[#07C160]" },
  { id: "line", Icon: LineIcon, bgClass: "bg-[#06C755]" },
];

/** Phones and Macs have a Messages app to open; elsewhere its link does nothing. */
function opensMessages(isTouch: boolean): boolean {
  return isTouch || /Macintosh/.test(navigator.userAgent);
}

function openExternalShare(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function ShareChannelButton({ channel: { id, Icon, bgClass }, onShare }: { channel: ShareChannel; onShare: (id: ShareChannelId) => void }) {
  const { t } = useTranslation();
  const label = t(`events.shareDialog.channels.${id}`);
  return (
    <button
      type="button"
      {...createAdaptivePressHandlers({ onClick: () => onShare(id) })}
      className="flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-1 py-2 transition-colors hover:bg-secondary-hover"
      aria-label={t("events.shareDialog.shareOn", { channel: label })}
    >
      <span className={cn("flex size-11 items-center justify-center rounded-full text-white", bgClass)}>
        <Icon className="size-5" />
      </span>
      <span className="max-w-full text-center text-[11px] font-medium leading-tight text-foreground">{label}</span>
    </button>
  );
}

/** What arrives when the event is shared: the link's own picture over the words sent with it. */
function SharePreview({ message, pictureSrc }: { message: EventShareMessage; pictureSrc: string | null }) {
  const { t } = useTranslation();
  return (
    <div data-slot="share-preview" className="shrink-0 overflow-hidden rounded-2xl border border-border bg-surface">
      <LazyImage
        src={pictureSrc}
        alt=""
        loading="eager"
        className="aspect-[40/21] w-full"
        fallback={<span className="px-6 text-center text-sm">{t("events.shareDialog.pictureFailed")}</span>}
      />
      <Stack gap={1} className="p-3 text-sm">
        <p dir="auto" className="font-semibold text-foreground">{message.title}</p>
        {message.facts.map((fact, index) => (
          <p key={index} dir="auto" className="text-muted-foreground">{fact}</p>
        ))}
      </Stack>
    </div>
  );
}

export function EventShareDialog({
  event,
  open,
  onOpenChange,
}: EventShareDialogProps) {
  const { t, i18n } = useTranslation();
  const { schoolBySlug, getSchoolTimezone } = useSchoolDirectory();
  const { copied, copy } = useCopyText();
  const isTouch = useCoarsePointer();
  const [panel, setPanel] = useState<"apps" | "wechatQr" | "story">("apps");
  const school = schoolBySlug.get(resolveSchool(event.school));
  const card = useMemo(() => (school ? buildEventShareCard(event, school) : null), [event, school]);
  const message = buildEventShareMessage(event, {
    timeZone: getSchoolTimezone(event.school),
    locale: eventShareLocale(i18n.language),
    cancelledLabel: t("common.cancelled"),
  });
  const hasShareSheet = isTouch && typeof navigator.share === "function";

  function copyLink() {
    return copy(message.url, {
      copied: t("events.shareDialog.linkCopied"),
      failed: t("events.shareDialog.copyFailed"),
    });
  }

  /** The device's own share sheet; false when it could not open, so another way can take its place. */
  async function openShareSheet(): Promise<boolean> {
    try {
      await navigator.share({ title: message.title, text: eventShareWords(message), url: message.url });
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return true;
      console.error("Failed to open the share sheet:", error);
      return false;
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) setPanel("apps");
    onOpenChange(nextOpen);
  }

  function handleCopy() {
    tracker.track(event.id, "share", { channel: "copy" });
    void copyLink();
  }

  async function handleShareSheet() {
    tracker.track(event.id, "share", { channel: "shareSheet" });
    if (!await openShareSheet()) await copyLink();
  }

  async function handleShare(channel: ShareChannelId) {
    tracker.track(event.id, "share", { channel });
    switch (channel) {
      case "instagramStory":
        // A story carries no text, so its link goes on as a sticker, pasted from here.
        if (canSharePictures(isTouch)) void copyLink();
        setPanel("story");
        return;
      case "wechat":
        if (!hasShareSheet || !await openShareSheet()) setPanel("wechatQr");
        return;
      case "discord":
        void copy(eventShareText(message), {
          copied: t("events.shareDialog.copiedForDiscord"),
          failed: t("events.shareDialog.copyFailed"),
        });
        openExternalShare("https://discord.com/channels/@me");
        return;
      case "messages":
      case "email":
        window.location.assign(eventShareHref(channel, message));
        return;
      default:
        openExternalShare(eventShareHref(channel, message));
    }
  }

  return (
    <Drawer open={open} onOpenChange={handleOpenChange}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{t("common.share")}</DrawerTitle>
          <DrawerDescription className="sr-only">
            {t("events.shareDialog.description")}
          </DrawerDescription>
        </DrawerHeader>

        {/* A scrollbar would push the body out of line with the link below it. */}
        <DrawerBody className="no-visible-scrollbar mx-auto w-full max-w-md gap-4 pb-1 pt-0 sm:pb-1 sm:pt-0">
          {panel === "story" && card ? (
            <EventStoryShare
              eventId={event.id}
              pictureSrc={eventSharePicturePath(event.id, card, "story.jpg")}
              onBack={() => setPanel("apps")}
            />
          ) : panel === "wechatQr" ? (
            <Stack align="center" gap={4} className="py-2 text-center">
              <div
                data-slot="wechat-share-qr"
                className="rounded-xl border border-border bg-white p-3"
              >
                <QRCodeSVG value={message.url} size={176} level="M" />
              </div>
              <Stack align="center" gap={1}>
                <h3 className="text-sm font-semibold text-foreground">
                  {t("events.shareDialog.wechatQrTitle")}
                </h3>
                <p className="max-w-xs text-xs text-muted-foreground">
                  {t("events.shareDialog.wechatQrDescription")}
                </p>
              </Stack>
              <Button variant="outline" size="sm" onClick={() => setPanel("apps")}>
                {t("common.back")}
              </Button>
            </Stack>
          ) : (
            <>
              <SharePreview
                message={message}
                pictureSrc={card ? eventSharePicturePath(event.id, card, "share.jpg") : null}
              />
              {hasShareSheet ? (
                <Button size="lg" onClick={() => void handleShareSheet()}>
                  <Share2 />
                  {t("common.share")}
                </Button>
              ) : null}
              <div className="grid shrink-0 grid-cols-5">
                {CHANNELS.filter(({ id }) => (id !== "messages" || opensMessages(isTouch)) && (id !== "instagramStory" || card)).map((channel) => (
                  <ShareChannelButton key={channel.id} channel={channel} onShare={(id) => void handleShare(id)} />
                ))}
              </div>
            </>
          )}
        </DrawerBody>

        {/* The link stays in reach however far the rest scrolls. */}
        <DrawerFooter className="mx-auto w-full max-w-md sm:py-4">
          <div className="flex items-center gap-2 rounded-xl border border-border bg-secondary/50 p-1.5 ps-3">
            <span dir="ltr" className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              {message.url.replace("https://", "")}
            </span>
            <Button size="sm" onClick={handleCopy}>
              {copied && <Check className="animate-success-pulse" />}
              {t("events.shareDialog.copyLink")}
            </Button>
          </div>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
