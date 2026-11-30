"use client";

import { useCallback, type PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { fetchEventById } from "@/features/events/api/events.api";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { controlBox } from "@/shared/config/controlBox";
import { usePressIntent } from "@/shared/hooks/usePressIntent";
import { queryKeys } from "@/shared/lib/queryKeys";
import { preloadDrawer } from "@/shared/ui/drawer";

/**
 * Start loading an event when its card is pressed rather than when the press
 * ends: its details, the drawer and the event page's route. A press on a link
 * in the card that leads elsewhere (its club's badge) loads nothing here, so
 * that page's own loading has the press to itself.
 */
export function usePrefetchEventOnPress(eventId: number) {
  const queryClient = useQueryClient();
  const router = useRouter();

  const prefetch = useCallback(() => {
    void queryClient.prefetchQuery({
      queryKey: queryKeys.events.detail(eventId),
      queryFn: () => fetchEventById(eventId),
      staleTime: controlBox.clientCache.liveEventDataStaleMs,
    });
    void preloadDrawer();
    router.prefetch(eventPagePath(eventId));
  }, [eventId, queryClient, router]);

  const pressesLinkElsewhere = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      return link !== null && link !== event.currentTarget && link.getAttribute("href") !== eventPagePath(eventId);
    },
    [eventId],
  );

  return usePressIntent(prefetch, pressesLinkElsewhere);
}
