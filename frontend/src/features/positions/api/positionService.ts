import { isPositionOpen, undatedPositionCutoff } from "@/features/positions/lib/positionDates";
import type { ApiLatestAddedItem, ApiPositionResponse } from "@/shared/generated";
import type { Position, PositionType } from "@/shared/types";
import { isWithinNewWindow } from "@/shared/utils/date";
import { textSearch } from "@/shared/utils/textSearch";

export function normalizePosition(raw: ApiPositionResponse): Position {
  return {
    ...raw,
    requirements: raw.requirements ?? [],
  };
}

/**
 * Filter one school's positions, in `timeZone`, without making requests: the open
 * ones, or with `past` only the closed ones. A position stays open until its
 * deadline: its exact time when it states one, else the end of its day there.
 */
export function filterPositions(
  positions: Position[],
  filters: {
    search: string;
    positionType: PositionType | "all";
    addedSince: string | null;
    past: boolean;
  },
  timeZone: string,
  now = Date.now(),
): Position[] {
  const matchesSearch = textSearch(filters.search);
  const undatedCutoff = undatedPositionCutoff(now);
  return positions.filter((position) => {
    // A long-lived snapshot must not keep showing roles after their deadline.
    if (isPositionOpen(position, timeZone, now, undatedCutoff) === filters.past) return false;
    if (filters.positionType !== "all" && position.position_type !== filters.positionType) {
      return false;
    }
    if (
      filters.addedSince &&
      !(Date.parse(position.announced_at ?? "") >= Date.parse(filters.addedSince))
    ) {
      return false;
    }
    return matchesSearch([position.title, position.club_name], [position.description, position.commitment, position.location]);
  });
}

/** The position the page's "New" line names: of those announced within the new window, the one added last, or null when none was. */
export function newestAnnouncedPosition(positions: Position[], nowMs: number): ApiLatestAddedItem | null {
  const now = new Date(nowMs);
  const newest = positions.reduce<Position | null>(
    (found, position) => isWithinNewWindow(position.announced_at, now)
      && (!found || Date.parse(position.added_at) > Date.parse(found.added_at)) ? position : found,
    null,
  );
  return newest && { title: newest.title, added_at: newest.added_at, club_name: newest.club_name, club_logo_url: newest.club_logo_url };
}
