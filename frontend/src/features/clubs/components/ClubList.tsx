import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useProgressiveList } from "@/shared/hooks/useProgressiveList";
import { controlBox } from "@/shared/config/controlBox";
import { CARD_GRID_CLASS } from "@/shared/constants/ui";
import { CardEntrance } from "@/shared/ui/card-entrance";
import { CLUB_CARD_CLASSES, ClubCard } from "@/features/clubs/components/ClubCard";
import { ClubCardSkeleton } from "@/features/clubs/components/ClubCardSkeleton";
import { isCampusHost, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import type { Club } from "@/shared/types";

interface ClubListProps {
  clubs: Club[];
  savedClubIds: number[];
  /** The school's hosts that are not student clubs, as the reader may see them (`useNonClubHosts`). */
  nonClubs?: NonClubHosts | null;
  isLoading?: boolean;
  onClubClick?: (club: Club) => void;
  onCategoryClick?: (category: string) => void;
  /** The reader's query; only a change here returns the list to its first batch. */
  resetKey?: string;
}

export function ClubList({
  clubs,
  savedClubIds,
  nonClubs = null,
  isLoading = false,
  onClubClick,
  onCategoryClick,
  resetKey,
}: ClubListProps) {
  const { t } = useTranslation();
  const savedSet = useMemo(() => new Set(savedClubIds), [savedClubIds]);
  const { visibleItems, hasMore, loadMoreRef } = useProgressiveList(clubs, controlBox.clubManagement.initialRenderCount, resetKey);

  if (isLoading) {
    return (
      <div className={CARD_GRID_CLASS} aria-busy="true">
        {Array.from({ length: controlBox.clubManagement.initialRenderCount }, (_, index) => (
          <ClubCardSkeleton key={index} />
        ))}
      </div>
    );
  }

  if (clubs.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="card-grid"
      className={CARD_GRID_CLASS}
      role="list"
      aria-label={t("clubs.resultsLabel", { count: clubs.length })}
    >
      {visibleItems.map((club, index) => (
        <CardEntrance
          key={club.id}
          entryKey={`club-${club.id}`}
          role="listitem"
          className={CLUB_CARD_CLASSES.cell}
        >
          <ClubCard
            club={club}
            isSaved={savedSet.has(club.id)}
            nonClub={isCampusHost(club.id, nonClubs)}
            onClubClick={onClubClick}
            onCategoryClick={onCategoryClick}
            // The first batch is the server-rendered first screen.
            logoPriority={index < controlBox.clubManagement.initialRenderCount}
          />
        </CardEntrance>
      ))}
      {hasMore && <div key={visibleItems.length} ref={loadMoreRef} data-testid="club-list-sentinel"><ClubCardSkeleton /></div>}
    </div>
  );
}
