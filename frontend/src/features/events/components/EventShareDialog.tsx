import { useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Check, Link as LinkIcon, X } from "lucide-react";
import { ShareApps } from "@/features/events/components/ShareApps";
import { ShareLooks } from "@/features/events/components/ShareLooks";
import { ShareStoryButton } from "@/features/events/components/ShareStoryButton";
import { useEventSharing, type EventSharing } from "@/features/events/hooks/useEventSharing";
import { eventShareWindowUrl } from "@/features/events/lib/eventUrls";
import { shareApps } from "@/features/events/lib/shareApps";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { useMediaQuery } from "@/shared/hooks/useMediaQuery";
import { DrawerBody, Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import type { Event } from "@/shared/types";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/shared/ui/drawer";
import { IconSwap } from "@/shared/ui/icon-swap";
import { LazyImage } from "@/shared/ui/lazy-image";

/** Room for a picture beside what to do with it, both rows of apps in view; anything smaller gets the phone's sheet. */
const SIDE_BY_SIDE_MEDIA = "(min-width: 57rem) and (min-height: 37rem)";
/** How many apps the sheet's first row shows before "More", and the computer's window in all. */
const SHEET_APPS = 4;
const STAGE_APPS = 8;

interface EventShareDialogProps {
  event: Event;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ShareLayoutProps {
  event: Event;
  sharing: EventSharing;
  isTouch: boolean;
  /** Which of the looks is in the middle. */
  active: number;
  onActiveChange: (index: number) => void;
  onClose: () => void;
}

function CloseButton({ onClose, className }: { onClose: () => void; className: string }) {
  const { t } = useTranslation();
  return (
    <Button variant="secondary" size="icon-round" className={className} aria-label={t("common.close")} onClick={onClose}>
      <X />
    </Button>
  );
}

/** "Copy link", which turns into "Copied" for a moment in the same place. */
function CopyLinkButton({ sharing, icon, ...button }: { sharing: EventSharing; icon?: ReactNode } & Pick<ComponentProps<typeof Button>, "variant" | "size">) {
  const { t } = useTranslation();
  return (
    <>
      <Button {...button} onClick={sharing.copyLink}>
        <IconSwap
          showAlternate={sharing.copied}
          icon={<span className="flex items-center gap-2">{icon}{t("events.shareDialog.copyLink")}</span>}
          alternate={<span className="flex items-center gap-2"><Check />{t("common.copied")}</span>}
        />
      </Button>
      <span role="status" className="sr-only">{sharing.copied ? t("common.copied") : null}</span>
    </>
  );
}

/** WeChat has no address to open on a message, so its own scanner takes the link from here. */
function WeChatCode({ url, onBack }: { url: string; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <Stack align="center" gap={4} className="m-auto p-6 text-center">
      <div data-slot="wechat-share-qr" className="rounded-xl border border-border bg-white p-3">
        <QRCodeSVG value={url} size={176} level="M" />
      </div>
      <Stack align="center" gap={1}>
        <h3 className="text-sm font-semibold text-foreground">{t("events.shareDialog.wechatQrTitle")}</h3>
        <p className="max-w-xs text-xs text-muted-foreground">{t("events.shareDialog.wechatQrDescription")}</p>
      </Stack>
      <Button variant="outline" size="sm" onClick={onBack}>{t("common.back")}</Button>
    </Stack>
  );
}

/**
 * What arrives when the link is sent: its own picture over the event's name.
 * In a low window it is narrower, so its picture is only as tall as the rest
 * of the column (29.5rem, the window's margins included) leaves it.
 */
function LinkPreview({ event, pictureSrc }: { event: Event; pictureSrc: string | null }) {
  const { t } = useTranslation();
  return (
    <div data-slot="share-preview" className="max-w-[calc((100dvh-29.5rem)*40/21)] shrink-0 overflow-hidden rounded-[16px] bg-secondary">
      <LazyImage
        src={pictureSrc}
        alt=""
        loading="eager"
        className="aspect-[40/21] w-full"
        fallback={<span className="px-6 text-center text-sm">{t("events.shareDialog.pictureFailed")}</span>}
      />
      <div className="px-3.5 pt-2.5 pb-3 text-sm leading-snug">
        <p dir="auto" className="truncate font-bold text-foreground">{event.title}</p>
        {event.club ? <p dir="auto" className="truncate text-muted-foreground">{event.club}</p> : null}
      </div>
    </div>
  );
}

/** The phone's window: the looks to swipe, then every way to send one. */
function ShareSheet({ event, sharing, isTouch, active, onActiveChange, onClose }: ShareLayoutProps) {
  const { t } = useTranslation();
  const [showsAllApps, setShowsAllApps] = useState(false);
  const { looks, message, shareWithSheet } = sharing;
  const apps = shareApps(isTouch, navigator);

  function handleMore() {
    // The rest of the apps wait under the phone's own share sheet, for whoever closes it without finding theirs.
    setShowsAllApps(true);
    void shareWithSheet?.();
  }

  return (
    <>
      <CloseButton onClose={onClose} className="absolute end-4 top-4" />
      <DrawerHeader className="gap-0.5 px-16 pt-3.5 pb-0 md:gap-0.5">
        <DrawerTitle size="lg">{t("events.shareDialog.title")}</DrawerTitle>
        <DrawerDescription dir="auto" className="truncate">{event.title}</DrawerDescription>
      </DrawerHeader>
      <DrawerBody
        className={cn(
          "no-visible-scrollbar gap-0 px-0 pt-4.5 pb-[max(--spacing(7.5),env(safe-area-inset-bottom))] sm:px-0 sm:pt-4.5 sm:pb-7.5",
          // The looks take the height the rest of the sheet leaves them.
          showsAllApps ? "[--look-height:clamp(13rem,100dvh-27rem,25.75rem)]" : "[--look-height:clamp(13rem,100dvh-23.5rem,25.75rem)]",
        )}
      >
        {sharing.weChatCodeOpen ? <WeChatCode url={message.url} onBack={sharing.closeWeChatCode} /> : (
          <>
            {looks.length > 0 ? <ShareLooks looks={looks} active={active} onActiveChange={onActiveChange} layout="sheet" /> : null}
            <div className="relative flex shrink-0 flex-wrap gap-2.5 px-4.5 pt-4.5 *:flex-1">
              {looks.length > 0 ? (
                <ShareStoryButton eventId={event.id} picture={looks[active]} isTouch={isTouch} size="cta-lg" onCopyLink={sharing.copyLinkForStory} />
              ) : null}
              <CopyLinkButton sharing={sharing} variant="secondary" size="cta-lg" icon={<LinkIcon />} />
            </div>
            <Stack gap={4} className="px-3 pt-5">
              <ShareApps apps={apps.slice(0, SHEET_APPS)} size="lg" onShare={(app) => void sharing.shareTo(app)} onMore={handleMore} />
              {showsAllApps ? <ShareApps apps={apps.slice(SHEET_APPS)} size="lg" onShare={(app) => void sharing.shareTo(app)} /> : null}
            </Stack>
          </>
        )}
      </DrawerBody>
    </>
  );
}

/** The computer's window: the looks on a stage of the event's own colour, and beside it the link and where to send it. */
function ShareStage({ event, sharing, isTouch, active, onActiveChange, onClose }: ShareLayoutProps) {
  const { t } = useTranslation();
  const [ground, setGround] = useState("var(--secondary)");
  const { looks, message } = sharing;
  return (
    <>
      <div
        style={{ "--ground": ground } as CSSProperties}
        className="relative flex min-w-0 flex-col items-center justify-center bg-[color-mix(in_srgb,var(--ground)_30%,var(--surface))] transition-colors duration-200 [--look-height:min(29.25rem,100dvh-13rem)]"
      >
        {looks.length > 0 ? (
          <>
            <ShareLooks looks={looks} active={active} onActiveChange={onActiveChange} layout="stage" onGround={setGround} />
            <Stack direction="horizontal" align="center" gap={4} className="relative mt-4">
              <ShareStoryButton eventId={event.id} picture={looks[active]} isTouch={isTouch} size="cta" onCopyLink={sharing.copyLinkForStory} />
              {isTouch ? null : (
                <Stack direction="horizontal" align="center" gap={2} data-slot="share-phone-qr">
                  <div className="rounded-[10px] bg-white p-1.5">
                    <QRCodeSVG value={eventShareWindowUrl(message.url)} size={64} level="L" />
                  </div>
                  <p className="max-w-24 text-[13px] leading-snug font-medium text-balance text-foreground">{t("events.shareDialog.fromYourPhone")}</p>
                </Stack>
              )}
            </Stack>
          </>
        ) : null}
      </div>
      <div className="no-visible-scrollbar relative flex min-w-0 flex-col overflow-y-auto overscroll-contain px-9 pt-11 pb-7.5">
        <CloseButton onClose={onClose} className="absolute end-5 top-9" />
        <DialogTitle size="lg" className="pe-12">{t("events.shareDialog.title")}</DialogTitle>
        <DialogDescription className="sr-only">{event.title}</DialogDescription>
        {sharing.weChatCodeOpen ? <WeChatCode url={message.url} onBack={sharing.closeWeChatCode} /> : (
          <>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">{t("events.shareDialog.linkPreview")}</p>
            <LinkPreview event={event} pictureSrc={sharing.linkPictureSrc} />
            <div className="mt-3.5 mb-5 flex shrink-0 items-center gap-2.5 rounded-[18px] border border-border p-1 ps-3.5">
              <span dir="ltr" className="min-w-0 flex-1 truncate text-[15px] text-muted-foreground">
                {message.url.replace("https://", "")}
              </span>
              <CopyLinkButton sharing={sharing} size="cta" />
            </div>
            <ShareApps apps={shareApps(isTouch, navigator).slice(0, STAGE_APPS)} size="sm" onShare={(app) => void sharing.shareTo(app)} />
          </>
        )}
      </div>
    </>
  );
}

/** "Invite friends": an event's story in each of its looks, its link, and the apps to send it to. */
export function EventShareDialog({ event, open, onOpenChange }: EventShareDialogProps) {
  const isTouch = useCoarsePointer();
  const sideBySide = useMediaQuery(SIDE_BY_SIDE_MEDIA);
  const sharing = useEventSharing(event, isTouch);
  // Opens on the poster as a print, the look between the other two; without a poster there is one look.
  const [turned, setTurned] = useState<number | null>(null);
  const layout: ShareLayoutProps = {
    event,
    sharing,
    isTouch,
    active: turned ?? Math.max(0, sharing.looks.findIndex(({ look }) => look === "print")),
    onActiveChange: setTurned,
    onClose: () => onOpenChange(false),
  };

  return sideBySide ? (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent variant="split" showCloseButton={false}>
        <ShareStage {...layout} />
      </DialogContent>
    </Dialog>
  ) : (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="sheet">
        <ShareSheet {...layout} />
      </DrawerContent>
    </Drawer>
  );
}
