import { undatedPositionCutoff } from "@/features/positions/lib/positionDates";
import type { ApiPositionResponse } from "@/shared/generated";
import type { Position, PositionType } from "@/shared/types";
import { toLocalDateTimeInput } from "@/shared/utils/date";

export function normalizePosition(raw: ApiPositionResponse): Position {
  return {
    ...raw,
    requirements: raw.requirements ?? [],
  };
}

/**
 * Filter the complete cached directory of one school, in `timeZone`, without
 * making requests. A position stays until its due date ends there.
 */
export function filterPositions(
  positions: Position[],
  filters: {
    search: string;
    positionType: PositionType | "all";
    addedSince: string | null;
  },
  timeZone: string,
  now = Date.now(),
): Position[] {
  const search = filters.search.trim().toLowerCase();
  const today = toLocalDateTimeInput(now, timeZone).slice(0, 10);
  const undatedCutoff = undatedPositionCutoff(now);
  return positions.filter((position) => {
    // A long-lived snapshot must not keep showing roles after their deadline.
    if (!position.is_active || (position.deadline_date && position.deadline_date < today)) {
      return false;
    }
    if (!position.deadline_date && Date.parse(position.added_at) < undatedCutoff) return false;
    if (filters.positionType !== "all" && position.position_type !== filters.positionType) {
      return false;
    }
    if (
      filters.addedSince &&
      !(Date.parse(position.announced_at ?? "") >= Date.parse(filters.addedSince))
    ) {
      return false;
    }
    return !search || [position.title, position.description, position.commitment, position.location]
      .some((value) => value?.toLowerCase().includes(search));
  });
}
