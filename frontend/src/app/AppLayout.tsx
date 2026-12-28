import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { CookieChoiceBox } from "@/app/CookieChoiceBox";
import { SiteFooter } from "@/app/SiteFooter";
import { TopNav } from "@/app/TopNav";
import { useScrollTopOnNavigate } from "@/app/hooks/useScrollTopOnNavigate";
import { BackToTopButton } from "@/shared/ui/back-to-top-button";
import { PageFrame } from "@/shared/layout";
import { ROUTES } from "@/shared/constants/routes";
import { useSearchStore } from "@/features/search/store/search.store";

interface AppLayoutProps {
  children: ReactNode;
  /** The bar and footer of a school's site, unless the page belongs to none (`UnknownSchoolPage`). */
  nav?: ReactNode;
  footer?: ReactNode;
}

export function AppLayout({ children, nav = <TopNav />, footer = <SiteFooter /> }: AppLayoutProps) {
  useScrollTopOnNavigate();
  // On the events page the arrow shows only in the grid view (Tony 2026-12-08):
  // the map and calendar fill their own box, so it would only cover them.
  const pathname = usePathname();
  const eventsView = useSearchStore((state) => state.view);
  const backToTopHidden = pathname === ROUTES.EVENTS && eventsView !== "grid";

  return (
    <div className="group/app flex h-dvh flex-col overflow-hidden">
      {nav}

      {/* `relative` makes the scroller the containing block, so absolutely
          positioned content (e.g. Highlighter's drawn annotations) scrolls with
          the page instead of staying pinned to the viewport. A band under the
          navigation starts the scroller at the top of the window. */}
      <PageFrame
        className="main-content-grid relative mt-12 min-h-0 flex-1 overflow-x-hidden overflow-y-auto has-[[data-under-nav]]:mt-0"
        footer={footer}
      >
        {children}
      </PageFrame>

      {/* Flex, so the wrapper has no line box and is always exactly its
          button's size. As a plain block it took the line height and font
          metrics it inherits, and the corner moved as they settled.
          A panel that holds the bottom-right corner while it shows (the 3D
          map's place card and sheet, the cookie box on a phone) marks itself
          data-hides-back-to-top. */}
      <div className="pointer-events-none fixed right-2 bottom-4 z-50 flex sm:right-4 group-has-[[data-hides-back-to-top]]/app:hidden">
        <BackToTopButton hidden={backToTopHidden} />
      </div>
      <CookieChoiceBox />
    </div>
  );
}
