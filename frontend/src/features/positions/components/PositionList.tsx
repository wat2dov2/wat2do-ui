import { usePositionStats } from "@/features/positions/hooks/usePositionStats";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useProgressiveList } from "@/shared/hooks/useProgressiveList";
import { CardEntrance } from "@/shared/ui/card-entrance";
import { CardImageSkeleton } from "@/shared/ui/card-image-skeleton";
import { EventCardContentFrame, EventCardContentSkeleton } from "@/shared/ui/event-card-content";
import { EmptyState } from "@/shared/feedback/empty-state";
import { CARD_GRID_CLASS } from "@/shared/constants/ui";
import { PositionCard } from "@/features/positions/components/PositionCard";
import type { Position } from "@/shared/types";
import { controlBox } from "@/shared/config/controlBox";
import imageDelivery from "../../../../../backend/controlbox/image_delivery.json" with { type: "json" };

interface PositionListProps {
  positions: Position[];
  isLoading: boolean;
  onPositionClick: (position: Position) => void;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  /**
   * Mounts a long list a screen at a time as the reader scrolls, and names the
   * query it answers: a change returns it to the first screen. Without it the
   * whole list is mounted at once.
   */
  progressiveKey?: string;
}

/** The position card before it loads: artwork, a one-line title, its stats line and description. */
export function PositionCardSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full w-full flex-col rounded-xl" data-skeleton-key="card">
      {/* A position's deadline, or that it closed, is in its top-right corner. */}
      <CardImageSkeleton badge={{ corner: "top-right", label: t("positions.closed") }} />
      <EventCardContentFrame>
        <EventCardContentSkeleton titleLines={1} descriptionLines={2} metadataLines={0} />
      </EventCardContentFrame>
    </div>
  );
}

/** The grid's loading face, also used while a server-streamed list arrives. */
export function PositionListSkeleton() {
  return (
    <div className={CARD_GRID_CLASS} aria-busy="true">
      {Array.from({ length: controlBox.eventDiscovery.initialRenderCount }, (_, index) => (
        <PositionCardSkeleton key={index} />
      ))}
    </div>
  );
}

export function PositionList({
  positions,
  isLoading,
  onPositionClick,
  emptyTitle,
  emptyDescription,
  emptyAction,
  progressiveKey,
}: PositionListProps) {
  const { t } = useTranslation();
  const { data: stats } = usePositionStats(positions[0]?.school ?? "");
  const { visibleItems, loadMoreRef } = useProgressiveList(positions, controlBox.eventDiscovery.initialRenderCount, progressiveKey);
  const shown = progressiveKey === undefined ? positions : visibleItems;
  if (isLoading) {
    return <PositionListSkeleton />;
  }

  if (positions.length === 0) {
    return (
      <EmptyState
        variant="page"
        title={emptyTitle ?? t("positions.emptyTitle")}
        description={emptyDescription ?? t("positions.emptyDescription")}
        action={emptyAction}
      />
    );
  }

  return (
    <div
      data-slot="card-grid"
      data-scroll-date-group="positions"
      className={CARD_GRID_CLASS}
      role="list"
      aria-label={t("positions.resultsLabel", { count: positions.length })}
    >
      {shown.map((position, index) => (
        <CardEntrance
          key={position.id}
          entryKey={`position-${position.id}`}
          role="listitem"
          className="h-full min-w-0"
        >
          <PositionCard
            position={position}
            onPositionClick={onPositionClick}
            clickCount={stats?.[String(position.id)]?.click_count}
            imagePriority={index < imageDelivery.first_row_image_count}
          />
        </CardEntrance>
      ))}
      {shown.length < positions.length && <div key={shown.length} ref={loadMoreRef} data-testid="position-list-sentinel"><PositionCardSkeleton /></div>}
    </div>
  );
}
