import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { useHorizontalScrollFade } from "@/shared/hooks/useHorizontalScrollFade";
import { Button } from "@/shared/ui/button";
import { HorizontalScrollFade } from "@/shared/ui/horizontal-scroll-fade";
import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";

interface FilterBarProps {
  children: ReactNode;
  refreshKey?: unknown;
  /** Changes only when the reader applies a search or filter, never when results refresh. */
  appliedQueryKey?: string;
  disabled?: boolean;
  /**
   * Given while the page's search or filters differ from its defaults: a reset
   * button then sits pinned over the row's end and starts them over.
   */
  onReset?: () => void;
  /** A control that stays in view next to the scrolling chips, however many there are. */
  beside?: ReactNode;
  "aria-label"?: string;
  "data-testid"?: string;
}

/** The listing header a filter bar sits in; a sticky one pins at the top of the page's scroller. */
const LISTING_HEADER_SELECTOR = '[data-slot="page-header"]';

/**
 * Where an element would sit in its scroller if nothing pinned it. A sticky
 * element reports where it is pinned, so it is measured as a plain one for a moment.
 */
function restingOffset(element: HTMLElement, root: HTMLElement): number {
  const { position } = element.style;
  element.style.position = "relative";
  const offset = element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
  element.style.position = position;
  return Math.round(offset);
}

/**
 * Brings a new search or filter's results into view: the scroller moves to
 * where the header pins, so the results start right under it. It never goes to
 * the top of the page, so whatever sits above the header (a page's highlights)
 * stays where it was, a scroll up away. A bar floating over its results (the 3D
 * map) already shows them while it is on screen, so then the page stays put
 * instead of jolting the map under it.
 */
function showNewResults(bar: HTMLElement) {
  const root = bar.closest<HTMLElement>(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
  if (!root) return;
  const header = bar.closest<HTMLElement>(LISTING_HEADER_SELECTOR);
  if (header?.matches("[data-overlays-content]")) {
    const shown = bar.getBoundingClientRect(), page = root.getBoundingClientRect();
    if (shown.top >= page.top && shown.bottom <= page.bottom) return;
  }
  root.scrollTo({ top: restingOffset(header ?? bar, root), behavior: "instant" });
}

const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

/** How wide the pinned reset button is, kept current as its label or font changes; 0 while it is not shown. */
function useResetWidth(shown: boolean) {
  const resetRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Measured before paint, so the row's end room and fade arrive with the button.
  useLayoutEffect(() => {
    const reset = resetRef.current;
    if (!shown || !reset) return;
    const measure = () => setWidth(reset.offsetWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(reset);
    return () => observer.disconnect();
  }, [shown]);
  return { resetRef, resetWidth: shown ? width : 0 };
}

/**
 * One scrolling filter row: every control, dropdowns included, scrolls with
 * the rest. The one thing pinned is the reset button, over the row's end while
 * the filters differ from the defaults: the chips fade out just before it and
 * scroll under it, and the row ends with room for it, so scrolled to the end
 * the last chip shows in full beside it. A row given `beside` keeps that
 * control next to its chips, always in view, and the reset button after it.
 */
export function FilterBar({ children, refreshKey, appliedQueryKey, disabled = false, onReset, beside, ...props }: FilterBarProps) {
  const { t } = useTranslation();
  const barRef = useRef<HTMLFieldSetElement>(null);
  const previousQueryKey = useRef(appliedQueryKey);
  useEffect(() => {
    if (previousQueryKey.current === appliedQueryKey) return;
    previousQueryKey.current = appliedQueryKey;
    if (barRef.current) showNewResults(barRef.current);
  }, [appliedQueryKey]);

  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const unavailable = disabled || !hydrated;
  const { scrollRef, scrollEndRef, showScrollFade, syncScrollFade,
    syncScrollFadeAfterWheel, dragScrollProps } = useHorizontalScrollFade({ refreshKey });
  const { resetRef, resetWidth } = useResetWidth(Boolean(onReset) && !beside);
  const chips = (
    // Clips sideways only: a row stretched past an end by a drag slides under its own edges.
    <div className="relative min-w-0 overflow-x-clip" style={{ "--filter-bar-reset": `${resetWidth}px` } as CSSProperties}>
      <HorizontalScrollFade
        ref={scrollRef}
        visible={showScrollFade}
        coveredEnd={beside ? 0 : resetWidth || undefined}
        {...dragScrollProps}
        {...props}
        role="group"
        onScroll={syncScrollFade}
        onWheel={syncScrollFadeAfterWheel}
        onTouchEnd={syncScrollFade}
        className="no-visible-scrollbar flex min-w-0 cursor-grab flex-nowrap items-center gap-2 overflow-x-auto pb-1 active:cursor-grabbing"
      >
        {children}
        {/* The row's end: as wide as the reset button over it, so the last chip scrolls clear of it. */}
        <span ref={scrollEndRef} aria-hidden="true" className="h-px w-(--filter-bar-reset) min-w-px shrink-0" />
      </HorizontalScrollFade>
      {onReset && !beside ? (
        <div ref={resetRef} className="absolute end-0 top-0 bottom-1 flex items-center animate-in fade-in-0 zoom-in-(--motion-enter-scale) duration-(--motion-base) ease-out motion-reduce:animate-none">
          {/* A chip-sized control: the hit area gives it a fingertip's 44px on touch screens. */}
          <Button activation="click" variant="outline" size="sm" className="hit-area" aria-label={t("filters.resetFilters")} onClick={onReset}>
            <RotateCcw aria-hidden="true" />
            {t("filters.reset")}
          </Button>
        </div>
      ) : null}
    </div>
  );
  return (
    <fieldset ref={barRef} data-skeleton-key="filter-bar" data-activation="click" disabled={unavailable} aria-busy={unavailable} className="min-w-0 border-0 p-0 disabled:pointer-events-none">
      {beside ? (
        <div className="flex min-w-0 items-start gap-2">
          {chips}
          <div className="shrink-0">{beside}</div>
          {onReset ? (
            <Button activation="click" variant="outline" size="sm" className="hit-area ms-auto" aria-label={t("filters.resetFilters")} onClick={onReset}>
              <RotateCcw aria-hidden="true" />
              {/* A phone's row has no room for the word beside the chips. */}
              <span className="max-sm:hidden">{t("filters.reset")}</span>
            </Button>
          ) : null}
        </div>
      ) : chips}
    </fieldset>
  );
}
