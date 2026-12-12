import { useSyncExternalStore } from "react";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { SIDE_BY_SIDE_MEDIA, showsSideBySideMap } from "@/features/events/lib/sideBySideMap";

function subscribeToWidth(onChange: () => void) {
  const media = window.matchMedia(SIDE_BY_SIDE_MEDIA);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const isWide = () => window.matchMedia(SIDE_BY_SIDE_MEDIA).matches;
// The server cannot know the width (or the reader): its page is the one every reader gets.
const serverIsWide = () => false;

/** Whether the events page shows its grid beside `school`'s 3D campus map now (`showsSideBySideMap`), following the window's width. */
export function useSideBySideMap(school: string): boolean {
  const wide = useSyncExternalStore(subscribeToWidth, isWide, serverIsWide);
  const { sideBySideMap } = useAuthState();
  return showsSideBySideMap({ wide, school, allowed: sideBySideMap });
}
