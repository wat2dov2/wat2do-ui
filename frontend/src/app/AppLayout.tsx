import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SiteFooter } from "@/app/SiteFooter";
import { TopNav } from "@/app/TopNav";
import { useScrollTopOnNavigate } from "@/app/hooks/useScrollTopOnNavigate";
import { BackToTopButton } from "@/shared/ui/back-to-top-button";
import { PageFrame } from "@/shared/layout";
import { ROUTES } from "@/shared/constants/routes";
import { useSearchStore } from "@/features/search/store/search.store";

interface AppLayoutProps {
  children: ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  useScrollTopOnNavigate();
  // On the events page the arrow shows only in the grid view (Tony 2026-12-08):
  // the map and calendar fill their own box, so it would only cover them.
  const pathname = usePathname();
  const eventsView = useSearchStore((state) => state.view);
  const backToTopHidden = pathname === ROUTES.EVENTS && eventsView !== "grid";

  return (
    // On paper the page runs its full length: the window-high shell and its scroller let it.
    <div className="group/app flex h-dvh flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
      <TopNav />

      {/* `relative` makes the scroller the containing block, so absolutely
          positioned content (e.g. Highlighter's drawn annotations) scrolls with
          the page instead of staying pinned to the viewport. A band under the
          navigation starts the scroller at the top of the window. */}
      <PageFrame
        className="main-content-grid relative mt-12 min-h-0 flex-1 overflow-x-hidden overflow-y-auto has-[[data-under-nav]]:mt-0 print:mt-0 print:overflow-visible"
        footer={<SiteFooter />}
      >
        {children}
      </PageFrame>

      {/* Flex, so the wrapper has no line box and is always exactly its
          button's size. As a plain block it took the line height and font
          metrics it inherits, and the corner moved as they settled.
          A panel that holds the bottom-right corner while it shows (the 3D
          map's place card and sheet) marks itself data-hides-back-to-top. */}
      <div className="pointer-events-none fixed right-2 bottom-4 z-50 flex sm:right-4 group-has-[[data-hides-back-to-top]]/app:hidden print:hidden">
        <BackToTopButton hidden={backToTopHidden} />
      </div>
    </div>
  );
}
