import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PositionTile } from "@/features/positions/components/PositionTile";
import { closingSoonest, positionDeadlineLabel } from "@/features/positions/lib/positionDates";
import { findablePositions } from "@/features/positions/lib/positionSuggestions";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Position } from "@/shared/types";
import { DatedLine } from "@/shared/ui/dated-line";
import { useSearchBox } from "@/shared/ui/search-box-context";
import { SearchSuggestions } from "@/shared/ui/search-suggestions";

export interface PositionSuggestionsProps {
  school: string;
  /** The school's positions as the page holds them. */
  positions: Position[];
  /** The page lists the closed positions instead of the open ones. */
  past: boolean;
  /** Opens the position as its card does. */
  onPositionClick: (position: Position) => void;
}

/**
 * The positions page's suggestions, from the positions the page already holds:
 * what matches the typed text, and before a letter the open ones that close first.
 */
export function PositionSuggestions({ school, positions, past, onPositionClick }: PositionSuggestionsProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const { used } = useSearchBox();
  const timeZone = getSchoolTimezone(school);
  const findable = useMemo(
    () => used ? findablePositions(positions, past, timeZone, pageClock()) : [],
    [used, positions, past, timeZone, pageClock],
  );
  const closing = useMemo(() => past ? [] : closingSoonest(findable.map(({ item }) => item)), [past, findable]);

  return (
    <SearchSuggestions
      findable={findable}
      starters={{ heading: t("positions.nextDeadlines"), items: closing }}
      onSelect={onPositionClick}
      row={(position) => ({
        image: <PositionTile position={position} />,
        title: position.title,
        line: <DatedLine date={positionDeadlineLabel(position, { t, locale: i18n.language, timeZone, now: pageClock(), inWords: true })} text={position.club_name} />,
      })}
    />
  );
}
