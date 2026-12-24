import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { FormGrid, Stack } from "@/shared/layout";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { cn } from "@/shared/lib/utils";
import type { Event } from "@/shared/types";
import { LazyImage } from "@/shared/ui/lazy-image";
import { formatCardDate } from "@/shared/utils/date";
import instagramPublishingControl from "../../../../../../backend/controlbox/instagram_publishing.json";

interface InstagramEventPickerProps {
  events: Event[];
  /** The carousel's events, in slide order. */
  pickedIds: number[];
  disabled: boolean;
  onToggle: (event: Event) => void;
}

/** The school's new events as posters to tap; a picked one shows its slide number. */
export function InstagramEventPicker({ events, pickedIds, disabled, onToggle }: InstagramEventPickerProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const slideOf = useMemo(() => new Map(pickedIds.map((id, index) => [id, index + 1])), [pickedIds]);
  const full = pickedIds.length >= instagramPublishingControl.maximum_event_slides;

  if (events.length === 0) {
    return <p className="py-12 text-center text-sm text-muted-foreground">{t("admin.instagramPublishing.pickNone")}</p>;
  }

  return (
    <Stack gap={4}>
      <p className="text-sm text-muted-foreground">
        {t("admin.instagramPublishing.pickHelp", { count: instagramPublishingControl.maximum_event_slides })}
      </p>
      <FormGrid columns="thumbnails" className="gap-3">
        {events.map((event) => {
          const slide = slideOf.get(event.id);
          return (
            <button
              key={event.id}
              type="button"
              aria-pressed={slide !== undefined}
              disabled={disabled || (full && slide === undefined)}
              onClick={() => onToggle(event)}
              className="flex min-w-0 flex-col gap-2 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <span
                className={cn(
                  "relative block aspect-[4/5] w-full overflow-hidden rounded-xl border border-border bg-surface",
                  slide !== undefined && "ring-2 ring-primary",
                )}
              >
                <LazyImage src={event.source_image_url} alt="" className="absolute inset-0" />
                <span
                  aria-hidden
                  className={cn(
                    "absolute right-2 top-2 flex size-7 items-center justify-center rounded-full border-2 border-white text-sm font-semibold",
                    slide === undefined ? "bg-black/30" : "bg-primary text-primary-foreground",
                  )}
                >
                  {slide}
                </span>
              </span>
              <span className="min-w-0 px-1">
                <span className="line-clamp-2 text-sm font-medium">{event.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[formatCardDate(event, getSchoolTimezone(event.school), i18n.language), event.club]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </button>
          );
        })}
      </FormGrid>
    </Stack>
  );
}
