import type { EventBrowseView } from "@/shared/types/filter.types";
import { ROUTES } from "@/shared/constants/routes";

/**
 * Which buttons a page has in its bottom-right corner. On the events page only
 * the grid view has any (Tony 2026-12-08): the map and calendar fill their own
 * box, so they would only cover them. An admin has no one to write to.
 */
export function cornerControls(pathname: string, eventsView: EventBrowseView) {
  const covers = pathname === ROUTES.EVENTS && eventsView !== "grid";
  const admin = pathname === ROUTES.ADMIN || pathname.startsWith(`${ROUTES.ADMIN}/`);
  return { backToTop: !covers, messageBubble: !covers && !admin };
}
