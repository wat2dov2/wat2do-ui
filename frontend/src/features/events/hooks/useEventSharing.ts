import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SharedLook } from "@/features/events/components/ShareLooks";
import { buildEventShareCard, eventShareLocale, eventSharePicturePath, eventStoryLooks } from "@/features/events/lib/eventShareCard";
import { buildEventShareMessage, eventShareHref, eventShareText, eventShareWords } from "@/features/events/lib/eventShareText";
import type { ShareApp } from "@/features/events/lib/shareApps";
import { resolveSchool } from "@/shared/constants/schools";
import { useCopyText } from "@/shared/hooks/useCopyText";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { tracker } from "@/shared/services/trackingService";
import type { Event } from "@/shared/types";

function openExternalShare(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** What an event is shared as (its words, its link and its pictures), and every way to send them. */
export function useEventSharing(event: Event, isTouch: boolean) {
  const { t, i18n } = useTranslation();
  const { schoolBySlug, getSchoolTimezone } = useSchoolDirectory();
  const { copied, copy } = useCopyText();
  const { copy: copyMessage } = useCopyText();
  const [weChatCodeOpen, setWeChatCodeOpen] = useState(false);
  const school = schoolBySlug.get(resolveSchool(event.school));
  const card = useMemo(() => (school ? buildEventShareCard(event, school) : null), [event, school]);
  const message = buildEventShareMessage(event, {
    timeZone: getSchoolTimezone(event.school),
    locale: eventShareLocale(i18n.language),
    cancelledLabel: t("common.cancelled"),
  });
  const looks: SharedLook[] = card
    ? eventStoryLooks(card).map((look) => ({ look, src: eventSharePicturePath(event.id, card, look) }))
    : [];
  const hasShareSheet = isTouch && typeof navigator.share === "function";
  const failed = t("events.shareDialog.copyFailed");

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

  function copyLink() {
    tracker.track(event.id, "share", { channel: "copy" });
    void copy(message.url, { failed });
  }

  async function shareWithSheet() {
    tracker.track(event.id, "share", { channel: "shareSheet" });
    if (!await openShareSheet()) await copy(message.url, { failed });
  }

  async function shareTo(app: ShareApp) {
    tracker.track(event.id, "share", { channel: app });
    switch (app) {
      case "wechat":
        if (!hasShareSheet || !await openShareSheet()) setWeChatCodeOpen(true);
        return;
      case "discord":
        void copyMessage(eventShareText(message), { copied: t("events.shareDialog.copiedForDiscord"), failed });
        openExternalShare("https://discord.com/channels/@me");
        return;
      case "messages":
      case "email":
        window.location.assign(eventShareHref(app, message));
        return;
      default:
        openExternalShare(eventShareHref(app, message));
    }
  }

  /** A story carries no text, so its link goes on as a sticker, pasted from here. */
  function copyLinkForStory() {
    void copy(message.url, { copied: t("events.shareDialog.storyHint"), failed });
  }

  return {
    message,
    looks,
    linkPictureSrc: card ? eventSharePicturePath(event.id, card, "link") : null,
    copied,
    copyLink,
    copyLinkForStory,
    shareTo,
    shareWithSheet: hasShareSheet ? shareWithSheet : null,
    weChatCodeOpen,
    closeWeChatCode: () => setWeChatCodeOpen(false),
  };
}

export type EventSharing = ReturnType<typeof useEventSharing>;
