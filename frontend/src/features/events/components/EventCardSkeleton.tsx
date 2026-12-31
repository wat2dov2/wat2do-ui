import { useTranslation } from "react-i18next";
import { CardImageSkeleton } from "@/shared/ui/card-image-skeleton";
import { EventCardContentFrame, EventCardContentSkeleton } from "@/shared/ui/event-card-content";

/** The event card before its event loads, box for box; `companies` where the list's cards have a line for them. */
export function EventCardSkeleton({ companies = false }: { companies?: boolean }) {
  const { t } = useTranslation();
  return (
    <article
      data-event-card-skeleton
      data-skeleton-key="card"
      className="flex h-full w-full flex-col rounded-xl"
    >
      <CardImageSkeleton badge={{ corner: "top-left", label: t("events.new") }} />
      <EventCardContentFrame>
        <EventCardContentSkeleton metadataLines={companies ? 4 : 3} />
      </EventCardContentFrame>
    </article>
  );
}
