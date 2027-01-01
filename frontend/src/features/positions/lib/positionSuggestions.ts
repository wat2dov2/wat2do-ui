import { filterPositions } from "@/features/positions/api/positionService";
import { NO_POSITION_FILTERS } from "@/features/positions/store/positionFilters.store";
import type { Position } from "@/shared/types";
import { findable, type Findable } from "@/shared/utils/searchSuggestions";

/**
 * The positions the page lists before its search and other filters, in its
 * order: the open ones, or with `past` the closed ones. They are found by their
 * titles and the clubs they are at.
 */
export function findablePositions(positions: Position[], past: boolean, timeZone: string, nowMs: number): Findable<Position>[] {
  return filterPositions(positions, { ...NO_POSITION_FILTERS, search: "", past }, timeZone, nowMs)
    .map((position) => findable(position, position.title, [
      position.club_name, position.club_ig, ...(position.cohosts ?? []).flatMap((club) => [club.club_name, club.ig]),
    ]));
}
