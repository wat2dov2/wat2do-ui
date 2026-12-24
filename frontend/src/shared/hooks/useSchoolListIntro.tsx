import type { ReactNode } from "react";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { buildSchoolListIntro, formatListUpdatedOn, type SchoolListPage } from "@/shared/lib/seo";
import { Skeleton } from "@/shared/ui/skeleton";

interface SchoolListIntro {
  /** The page's H1: the school's name and what the page lists. */
  title: string;
  /** The lead sentence under it, ending with the day the list was updated. */
  description: ReactNode;
}

/**
 * A list page's title and lead sentence on `school`'s site, as `PageHeader`
 * takes them. `updatedAtMs` is when the list's data was read; a loading state
 * has none yet, so it holds the day's place under a placeholder (the list is
 * read at least hourly, so that is almost always the day it then shows).
 */
export function useSchoolListIntro(
  page: SchoolListPage,
  school: string,
  updatedAtMs: number | null,
): SchoolListIntro {
  const { schoolBySlug } = useSchoolDirectory();
  const schoolRecord = schoolBySlug.get(school) ?? null;
  const { heading, leadBefore, leadAfter } = buildSchoolListIntro(page, school, schoolRecord);
  const pageClock = usePageClock();
  const updatedOn = formatListUpdatedOn(updatedAtMs ?? pageClock(), schoolRecord);

  return {
    title: heading,
    description: (
      <>
        {leadBefore}
        {/* The day never breaks across lines, so the placeholder and the day wrap the sentence alike. */}
        {updatedAtMs === null ? (
          <span aria-hidden="true" className="relative whitespace-nowrap">
            <span className="invisible">{updatedOn}</span>
            <Skeleton className="absolute inset-x-0 top-1/2 h-[1cap] -translate-y-1/2" />
          </span>
        ) : (
          <time dateTime={new Date(updatedAtMs).toISOString()} className="whitespace-nowrap">
            {updatedOn}
          </time>
        )}
        {leadAfter}
      </>
    ),
  };
}
