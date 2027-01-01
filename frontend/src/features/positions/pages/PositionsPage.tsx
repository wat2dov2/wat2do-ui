"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PaginatedPositionsResponse } from "@/features/positions/api/positions.api";
import { PositionList } from "@/features/positions/components/PositionList";
import { usePositionsPage } from "@/features/positions/hooks/usePositionsPage";
import { PositionsPageHeader } from "@/features/positions/components/PositionsPageHeader";
import { Stack } from "@/shared/layout";
import type { Position } from "@/shared/types";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/feedback/empty-state";
import { PositionDetailsDrawer } from "@/features/positions/components/PositionDetailsDrawer";
import { useRestoreDrawerAfterSignIn } from "@/features/auth/hooks/useSignupPrompt";

interface PositionsPageProps {
  initialDirectory: PaginatedPositionsResponse | null;
  initialSchool: string;
}

export function PositionsPage({
  initialDirectory,
  initialSchool,
}: PositionsPageProps) {
  const { t } = useTranslation();
  const positionsPage = usePositionsPage({ initialDirectory, initialSchool });
  const [hasOpenedDetails, setHasOpenedDetails] = useState(false);
  const openDetails = (position: Position) => {
    setHasOpenedDetails(true);
    positionsPage.openPosition(position);
  };
  useRestoreDrawerAfterSignIn("positionsPageDrawer", positionsPage.selectedPosition?.id ?? null, (positionId) => {
    const position = positionsPage.positions.find((item) => item.id === positionId);
    if (position) openDetails(position);
  });

  return (
    <Stack gap={2}>
      <PositionsPageHeader
        state={positionsPage}
        count={positionsPage.isLoading ? null : positionsPage.total}
        updatedAtMs={positionsPage.updatedAtMs}
        latest={positionsPage.latestAddedPosition ? { item: positionsPage.latestAddedPosition, onSelect: positionsPage.searchLatest } : positionsPage.latestAddedKnown ? undefined : null}
        disabled={positionsPage.filtersDisabled}
        suggestions={{ school: initialSchool, positions: positionsPage.listed, past: positionsPage.past, onPositionClick: openDetails }}
      />

      {positionsPage.isError ? (
        <EmptyState
          role="alert"
          title={t("errorBoundary.title")}
          action={
            <Button variant="outline" onClick={positionsPage.retry}>
              {t("common.tryAgain")}
            </Button>
          }
        />
      ) : (
        <PositionList
          // Each list mounts its own way, so switching starts a new one.
          key={positionsPage.past ? "past" : "open"}
          positions={positionsPage.positions}
          isLoading={positionsPage.isLoading}
          // The open list is the server's whole page; the past one can run to a thousand.
          progressiveKey={positionsPage.past ? positionsPage.appliedQueryKey : undefined}
          emptyTitle={positionsPage.past ? t("positions.pastEmptyTitle") : undefined}
          emptyDescription={positionsPage.past ? t("positions.pastEmptyDescription") : undefined}
          emptyAction={
            positionsPage.canReset || !positionsPage.past ? (
              <Stack direction="horizontal" gap={2} justify="center" wrap>
                {positionsPage.canReset ? (
                  <Button variant="outline" onClick={positionsPage.resetFilters}>
                    {t("events.clearAllFilters")}
                  </Button>
                ) : null}
                {positionsPage.past ? null : (
                  <Button variant="outline" onClick={() => positionsPage.setPast(true)}>
                    {t("positions.seePast")}
                  </Button>
                )}
              </Stack>
            ) : undefined
          }
          onPositionClick={openDetails}
        />
      )}

      {hasOpenedDetails ? (
        <PositionDetailsDrawer
          positions={positionsPage.positions}
          onSelect={positionsPage.openPosition}
          position={positionsPage.selectedPosition}
          onClose={positionsPage.closePosition}
          />
      ) : null}
    </Stack>
  );
}
