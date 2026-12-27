import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { clearNarrowingFilterState, storeStatesToFilterState } from "@/features/search/api/filterService";
import { useSearchStore } from "@/features/search/store/search.store";
import { QP } from "@/shared/constants/queryParams";
import { dropQueryParam } from "@/shared/utils/url";

/**
 * A link to the events an email named (`/events?emailed=41,42`, where the
 * morning email and its notification lead) opens the list on exactly those.
 * Not the New filter: the email names what was added since the last one, and
 * New is what clubs announced within the last day.
 * Like any applied filter, it brings the list into view under the filter bar
 * (FilterBar), past the featured row; an ordinary visit keeps its place.
 * The marker then leaves the address, so a reload is an ordinary visit and
 * the same link works again from this page.
 */
export function useEmailedEventsLink() {
  const emailed = useSearchParams().get(QP.EMAILED_EVENTS);
  useEffect(() => {
    if (emailed === null) return;
    const store = useSearchStore.getState();
    store.setFilterState({
      ...clearNarrowingFilterState(storeStatesToFilterState(store)),
      emailedEventIds: emailed.split(",").map(Number),
    });
    dropQueryParam(QP.EMAILED_EVENTS);
  }, [emailed]);
}
