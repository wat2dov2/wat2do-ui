import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Download, Share2 } from "lucide-react";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { toast } from "@/shared/hooks/use-toast";
import { Stack } from "@/shared/layout";
import { queryKeys } from "@/shared/lib/queryKeys";
import { Button } from "@/shared/ui/button";
import { LazyImage } from "@/shared/ui/lazy-image";
import { LoadingButton } from "@/shared/ui/loading-button";

/** Whether this is a phone whose share sheet takes a picture, which is the only way a page can hand one to Instagram. */
export function canSharePictures(isTouch: boolean): boolean {
  return isTouch
    && typeof navigator.canShare === "function"
    && navigator.canShare({ files: [new File([], "event.jpg", { type: "image/jpeg" })] });
}

async function fetchPicture(src: string, fileName: string): Promise<File> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Story picture request failed with status ${response.status}`);
  return new File([await response.blob()], fileName, { type: "image/jpeg" });
}

/** The event's story picture, sent to Instagram from a phone and saved from a computer. */
export function EventStoryShare({ eventId, pictureSrc, onBack }: { eventId: number; pictureSrc: string; onBack: () => void }) {
  const { t } = useTranslation();
  const isTouch = useCoarsePointer();
  const sharesPicture = canSharePictures(isTouch);
  const fileName = `wat2do-event-${eventId}.jpg`;
  // The share sheet opens only straight from a tap, so the file is ready before it.
  const file = useQuery({
    queryKey: queryKeys.events.sharePicture(pictureSrc),
    queryFn: () => fetchPicture(pictureSrc, fileName),
    enabled: sharesPicture,
    staleTime: Infinity,
  });

  async function sharePicture(picture: File) {
    try {
      await navigator.share({ files: [picture] });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Failed to share the story picture:", error);
      toast({ description: t("events.shareDialog.pictureFailed"), variant: "destructive" });
    }
  }

  return (
    <Stack align="center" gap={4} className="text-center">
      <LazyImage
        src={pictureSrc}
        alt=""
        loading="eager"
        className="aspect-[9/16] h-[min(48dvh,26rem)] shrink-0 rounded-2xl border border-border"
        fallback={<span className="px-6 text-sm">{t("events.shareDialog.pictureFailed")}</span>}
      />
      <p className="max-w-xs text-sm text-muted-foreground">
        {t(sharesPicture ? "events.shareDialog.storyHint" : "events.shareDialog.storyHintComputer")}
      </p>
      <Stack direction="horizontal" gap={2}>
        <Button variant="outline" onClick={onBack}>{t("common.back")}</Button>
        {sharesPicture ? (
          <LoadingButton isLoading={file.isFetching} onClick={() => void (file.data ? sharePicture(file.data) : file.refetch())}>
            <Share2 />
            {t("events.shareDialog.sharePicture")}
          </LoadingButton>
        ) : (
          <Button asChild>
            <a href={pictureSrc} download={fileName}>
              <Download />
              {t("events.shareDialog.downloadPicture")}
            </a>
          </Button>
        )}
      </Stack>
    </Stack>
  );
}
