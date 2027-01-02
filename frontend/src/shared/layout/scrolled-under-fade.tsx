import { useEffect, useRef, useState } from "react";

import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";
import { cn } from "@/shared/lib/utils";
import { edgeFadeMask } from "@/shared/utils/edgeFade";

/**
 * The lower edge of a sticky header, its parent: what scrolls under the header
 * fades out into it, as the message bubble's conversation does into its box
 * (Tony, 2027-01-01). Until something is under the header it stays hidden, so
 * it never pales the first row of a page that has not moved.
 */
export function ScrolledUnderFade() {
  const fade = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const header = fade.current?.parentElement;
    const root = header?.closest<HTMLElement>(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
    if (!header || !root) return;
    const sync = () => {
      const content = header.nextElementSibling;
      setShown(content !== null && content.getBoundingClientRect().top < header.getBoundingClientRect().bottom);
    };
    sync();
    root.addEventListener("scroll", sync, { passive: true });
    return () => root.removeEventListener("scroll", sync);
  }, []);

  return (
    <div
      ref={fade}
      aria-hidden="true"
      data-slot="scrolled-under-fade"
      data-shown={shown}
      className={cn(
        "pointer-events-none absolute top-full left-1/2 h-14 w-screen -translate-x-1/2 bg-background transition-opacity duration-150",
        !shown && "opacity-0",
      )}
      style={{ maskImage: edgeFadeMask("bottom"), WebkitMaskImage: edgeFadeMask("bottom") }}
    />
  );
}
