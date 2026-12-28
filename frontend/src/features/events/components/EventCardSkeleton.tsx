import { useTranslation } from "react-i18next";
import { CardImageSkeleton } from "@/shared/ui/card-image-skeleton";
import { EventCardContentFrame, EventCardContentSkeleton } from "@/shared/ui/event-card-content";

/** The event card before its event loads, box for box. */
export function EventCardSkeleton() {
  const { t } = useTranslation();
  return (
    <article
      data-event-card-skeleton
      data-skeleton-key="card"
      className="flex h-full w-full flex-col rounded-xl"
    >
      <CardImageSkeleton badge={{ corner: "top-left", label: t("events.new") }} />
      <EventCardContentFrame>
        <EventCardContentSkeleton />
      </EventCardContentFrame>
    </article>
  );
}
