import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { QP } from "@/shared/constants/queryParams";
import { dropQueryParam } from "@/shared/utils/url";

/**
 * A link to the events page's results (`/events?results=1`), such as a card of
 * Minnie's for the map or a list, which has set the page's view and filters by
 * then. Returns whether the address still carries the marker: part of the filter
 * bar's key, so as the marker leaves, the bar brings the results into view as a
 * new filter does.
 * It leaves at once, so going back keeps the reader's place and the same link
 * works again from this page.
 */
export function useResultsLink(): boolean {
  const isMarked = useSearchParams().has(QP.RESULTS);
  useEffect(() => {
    if (isMarked) dropQueryParam(QP.RESULTS);
  }, [isMarked]);
  return isMarked;
}
