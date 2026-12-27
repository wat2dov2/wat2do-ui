import { useEffect, useState } from "react";

/**
 * Whether the screen matches `query`, followed as it changes.
 *
 * Resolved synchronously on the first client render, not in an effect. Callers
 * gate mount-time behaviour on this - React applies `autoFocus` during the
 * initial commit, so a value that only arrives in an effect lands after the
 * decision it was meant to inform has already been made.
 *
 * Server renders get `false`, since the screen is unknowable there. Markup that
 * is server-rendered and depends on this therefore hydrates from that branch;
 * surfaces that mount client-side, such as drawer content, get the real value
 * immediately.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const media = window.matchMedia(query);
    if (media.matches !== matches) {
      setMatches(media.matches);
    }

    const listener = (event: MediaQueryListEvent) => {
      setMatches(event.matches);
    };

    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
    // Sync once on mount and then follow the media query; re-subscribing on
    // every value change would tear down the listener that reported it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  return matches;
}
