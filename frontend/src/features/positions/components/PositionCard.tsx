import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PositionCardImage } from "@/features/positions/components/PositionCardImage";
import {
  createAdaptivePressHandlers,
  useMobileClickActivation,
} from "@/shared/hooks";
import {
  EventCardContent,
  EventCardContentFrame,
} from "@/shared/ui/event-card-content";
import type { Position } from "@/shared/types";

interface PositionCardProps {
  position: Position;
  onPositionClick: (position: Position) => void;
  imagePriority?: boolean;
  clickCount?: number;
  /** The position's school, on a list of many schools. */
  note?: ReactNode;
}

function PositionCardComponent({
  position,
  onPositionClick,
  imagePriority = false,
  clickCount = 0,
  note,
}: PositionCardProps) {
  const { t } = useTranslation();
  const preferClick = useMobileClickActivation();
  const pressHandlers = createAdaptivePressHandlers({
    onClick: () => onPositionClick(position),
    preferClick,
  });

  return (
    <article
      data-skeleton-key="card"
      {...pressHandlers}
      role="button"
      tabIndex={0}
      aria-label={t("positions.openDetails", { title: position.title })}
      onKeyDown={(event) => {
        // A key pressed on a control inside the card (the club badge or its menu) is that control's.
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPositionClick(position);
        }
      }}
      className="group isolate flex h-full w-full cursor-pointer flex-col rounded-xl press-feedback"
    >
      <PositionCardImage position={position} variant="card" priority={imagePriority} />
      <EventCardContentFrame>
        <EventCardContent
          title={position.title}
          description={position.description}
          note={note}
          statsLabel={clickCount > 0 ? t("events.clickCount", { count: clickCount }) : undefined}
          reserveStatsLine
        />
      </EventCardContentFrame>
    </article>
  );
}

export const PositionCard = memo(PositionCardComponent);
PositionCard.displayName = "PositionCard";
