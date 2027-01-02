import { useEffect, useRef } from "react";

import { useAuthReady } from "@/app/client-providers";
import { getUserProfile } from "@/features/auth";
import { SectionReading, isOnScreen } from "@/features/reading-map/lib/sectionReading";
import { ROLE_ADMIN } from "@/shared/constants/roles";
import { sendReadingReport } from "@/shared/services/trackingService";
import { optionalCookiesAccepted, useCookieChoice } from "@/shared/store/cookieChoice.store";
import readingMap from "../../../../../backend/controlbox/reading_map.json";

/** A page whose reading is counted: a key of `pages` in controlbox/reading_map.json. */
export type MeasuredPage = keyof typeof readingMap.pages;

/** Twentieths, so a section taller than the screen is noticed soon after it fills half of it. */
const THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

/** Marks the element of a page that holds one of its sections. */
export const SECTION_ATTRIBUTE = "data-reading-section";

/**
 * Counts how far this visitor reads `page` and which sections they have on
 * screen, for the admin's reading map. Each section's element carries
 * `data-reading-section` with its name from controlbox/reading_map.json.
 *
 * Only for visitors who accepted optional cookies, and never for an admin. An
 * observer notices sections come and go, so scrolling runs none of our code,
 * and one report is sent as the page is left: navigation, a closed tab, or the
 * tab going to the back, which is the last a phone tells us. Someone who comes
 * back and reads on sends what is new then.
 */
export function useReadingMap(page: MeasuredPage, enabled = true): void {
  const accepted = useCookieChoice() === "accepted";
  // Until the sign-in check is over we cannot tell whether the visitor is one of us.
  const authReady = useAuthReady();
  const visitorKnown = useRef(false);
  useEffect(() => {
    visitorKnown.current = authReady;
  }, [authReady]);

  const measuring = enabled && accepted;
  useEffect(() => {
    if (!measuring) return;
    const reading = new SectionReading(readingMap.pages[page], {
      seenAfterSeconds: readingMap.seen_after_seconds,
      maximumSeconds: readingMap.maximum_section_seconds,
    });
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const section = entry.target.getAttribute(SECTION_ATTRIBUTE)!;
        const onScreen = isOnScreen(
          entry.intersectionRect.height,
          entry.boundingClientRect.height,
          entry.rootBounds?.height ?? window.innerHeight,
        );
        if (onScreen) reading.show(section, entry.time);
        else reading.hide(section, entry.time);
      }
    }, { threshold: THRESHOLDS });
    document.querySelectorAll(`[${SECTION_ATTRIBUTE}]`).forEach(element => observer.observe(element));

    const send = () => {
      // Asked as it leaves, so signing in on the page counts too. The API checks the account as well.
      if (!visitorKnown.current || getUserProfile()?.role === ROLE_ADMIN || !optionalCookiesAccepted()) return;
      const sections = reading.take(performance.now());
      if (sections.length > 0) sendReadingReport({ page, sections });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        reading.pause(performance.now());
        send();
      } else {
        reading.resume(performance.now());
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", send);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", send);
      observer.disconnect();
      send();
    };
  }, [measuring, page]);
}
