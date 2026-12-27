import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import type { SharedLook } from "@/features/events/components/ShareLooks";
import { toast } from "@/shared/hooks/use-toast";
import { queryKeys } from "@/shared/lib/queryKeys";
import { tracker } from "@/shared/services/trackingService";
import { Button } from "@/shared/ui/button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { InstagramIcon } from "@/shared/ui/platform-icons";

/** Whether this is a phone whose share sheet takes a picture, which is the only way a page can hand one to Instagram. */
function canSharePictures(isTouch: boolean): boolean {
  return isTouch
    && typeof navigator.canShare === "function"
    && navigator.canShare({ files: [new File([], "event.jpg", { type: "image/jpeg" })] });
}

async function fetchPicture(src: string, fileName: string): Promise<File> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Story picture request failed with status ${response.status}`);
  return new File([await response.blob()], fileName, { type: "image/jpeg" });
}

interface ShareStoryButtonProps {
  eventId: number;
  picture: SharedLook;
  isTouch: boolean;
  size: "cta" | "cta-lg";
  /** Puts the event's link on the clipboard, for the story's link sticker. */
  onCopyLink: () => void;
}

/** Sends an event's story picture to Instagram from a phone, and saves it everywhere else. */
export function ShareStoryButton({ eventId, picture: { look, src }, isTouch, size, onCopyLink }: ShareStoryButtonProps) {
  const { t } = useTranslation();
  const sharesPicture = canSharePictures(isTouch);
  const fileName = `wat2do-event-${eventId}.jpg`;
  // The share sheet opens only straight from a tap, so the file is ready before it.
  const file = useQuery({
    queryKey: queryKeys.events.sharePicture(src),
    queryFn: () => fetchPicture(src, fileName),
    enabled: sharesPicture,
    staleTime: Infinity,
  });

  async function addToStory(picture: File) {
    tracker.track(eventId, "share", { channel: "instagramStory", look });
    onCopyLink();
    try {
      await navigator.share({ files: [picture] });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Failed to share the story picture:", error);
      toast({ description: t("events.shareDialog.pictureFailed"), variant: "destructive" });
    }
  }

  if (sharesPicture) {
    const label = t("events.shareDialog.addToStory");
    return (
      <LoadingButton
        size={size}
        isLoading={file.isFetching}
        loadingText={label}
        onClick={() => void (file.data ? addToStory(file.data) : file.refetch())}
      >
        <InstagramIcon />
        {label}
      </LoadingButton>
    );
  }
  return (
    <Button asChild size={size} onClick={() => tracker.track(eventId, "share", { channel: "savePicture", look })}>
      <a href={src} download={fileName}>
        <Download />
        {t("events.shareDialog.savePicture")}
      </a>
    </Button>
  );
}
