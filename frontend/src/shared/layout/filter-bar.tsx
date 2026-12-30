import { Children, isValidElement, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { useHorizontalScrollFade } from "@/shared/hooks/useHorizontalScrollFade";
import { FILTER_ROW_CONTROL_SLOT, fitFilterRow, fitFilterRowInitScript } from "@/shared/layout/fitFilterRow";
import { MoreFiltersButton } from "@/shared/layout/more-filters-button";
import { Stack } from "@/shared/layout/stack";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { HorizontalScrollFade } from "@/shared/ui/horizontal-scroll-fade";
import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";

/** What More filters holds besides the controls the row has no room for. */
interface MoreFilters {
  /** How many of the page's filters are on, in the row or not. */
  count: number;
  /** Filters that are only there. */
  children?: ReactNode;
  /** Keys of the row's controls that `children` offers too, so they are never listed twice. */
  holds?: readonly string[];
  /** Given by a page that opens it from elsewhere as well. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface FilterBarProps {
  children: ReactNode;
  refreshKey?: unknown;
  /** Changes only when the reader applies a search or filter, never when results refresh. */
  appliedQueryKey?: string;
  disabled?: boolean;
  /** Given while the page's search or filters differ from its defaults: a reset button then starts them over. */
  onReset?: () => void;
  more?: MoreFilters;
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
 * map) already shows them while it is in the upper half of the screen, so then
 * the page stays put instead of jolting the map under it.
 */
function showNewResults(bar: HTMLElement) {
  const root = bar.closest<HTMLElement>(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
  if (!root) return;
  const header = bar.closest<HTMLElement>(LISTING_HEADER_SELECTOR);
  if (header?.matches("[data-overlays-content]")) {
    const shown = bar.getBoundingClientRect(), page = root.getBoundingClientRect();
    if (shown.top >= page.top && shown.bottom <= (page.top + page.bottom) / 2) return;
  }
  root.scrollTo({ top: restingOffset(header ?? bar, root), behavior: "instant" });
}

const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

/** How many of the row's controls stand on its line. Null until the browser has drawn the row. */
function useControlsThatFit(barRef: RefObject<HTMLElement | null>, rowRef: RefObject<HTMLDivElement | null>, controlKeys: string): number | null {
  const [fit, setFit] = useState<number | null>(null);
  useLayoutEffect(() => {
    const bar = barRef.current, row = rowRef.current;
    if (!bar || !row || typeof ResizeObserver === "undefined") return;
    const measure = () => setFit(fitFilterRow(row));
    measure();
    // The bar's width changes with the window, a control's with its label or font. The row's own follows from both.
    const observer = new ResizeObserver(measure);
    for (const element of [bar, ...row.children]) observer.observe(element);
    return () => observer.disconnect();
  }, [barRef, rowRef, controlKeys]);
  return fit;
}

/**
 * One filter row that shows as many controls as its width holds, in order; the
 * rest are listed under More filters, right after the last one (Tony, 2026-12-30).
 * A phone's row holds two screens of them, scrolled with a swipe, and there More
 * filters stays at the screen's edge. Wrapping decides what fits, so the server's
 * page already shows the right ones and nothing moves when the browser takes over.
 * While the filters differ from the defaults a reset button shows beside More
 * filters, in room the bar always keeps for it.
 */
export function FilterBar({ children, refreshKey, appliedQueryKey, disabled = false, onReset, more, ...props }: FilterBarProps) {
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

  const rowRef = useRef<HTMLDivElement>(null);
  const controls = Children.toArray(children).filter(isValidElement);
  const fit = useControlsThatFit(barRef, rowRef, controls.map((control) => control.key).join());
  const moved = fit === null ? [] : controls.slice(fit).filter((control) => !more?.holds?.some((key) => control.key === `.$${key}`));
  const [ownOpen, setOwnOpen] = useState(false);
  return (
    <fieldset ref={barRef} data-skeleton-key="filter-bar" data-activation="click" disabled={unavailable} aria-busy={unavailable} className="min-w-0 border-0 p-0 disabled:pointer-events-none">
      {/* Clips sideways only: a row stretched past an end by a drag slides under its own edges. */}
      <div className="flex min-w-0 items-center gap-2 overflow-x-clip">
        <HorizontalScrollFade
          ref={scrollRef}
          visible={showScrollFade}
          {...dragScrollProps}
          {...props}
          role="group"
          onScroll={syncScrollFade}
          onWheel={syncScrollFadeAfterWheel}
          onTouchEnd={syncScrollFade}
          className="no-visible-scrollbar relative -mb-2 min-w-0 flex-1 sm:-me-1.5 sm:flex-initial overflow-x-auto overflow-y-hidden max-sm:cursor-grab max-sm:active:cursor-grabbing"
        >
          {/* The row clips what wraps off its line. It reaches past its controls, over room the scroller gives back, so their shadows are never cut. */}
          <div ref={rowRef} data-slot="filter-bar-row" suppressHydrationWarning className="relative flex h-11 w-max max-w-[200%] flex-wrap content-start pt-0.5 sm:pe-1.5 items-center gap-x-2 gap-y-4 overflow-hidden sm:max-w-full">
            {controls.map((control, index) => (
              <div key={control.key} data-slot={FILTER_ROW_CONTROL_SLOT} className={cn("flex shrink-0", fit !== null && index >= fit && "invisible")}>
                {control}
              </div>
            ))}
            <span ref={scrollEndRef} aria-hidden="true" className="absolute end-0 top-0 size-px" />
          </div>
        </HorizontalScrollFade>
        <div className={cn("shrink-0 max-sm:order-1", fit !== null && moved.length === 0 && !more?.children && "invisible")}>
          <MoreFiltersButton open={more?.open ?? ownOpen} onOpenChange={more?.onOpenChange ?? setOwnOpen} filterCount={more?.count ?? 0}>
            {moved.length > 0 ? <Stack direction="horizontal" gap={2} className="flex-wrap">{moved}</Stack> : null}
            {more?.children}
          </MoreFiltersButton>
        </div>
        <Button
          activation="click"
          variant="ghost"
          size="icon-sm"
          className={cn("shrink-0 transition-opacity duration-(--motion-base)", !onReset && "invisible opacity-0")}
          aria-label={t("filters.resetFilters")}
          onClick={onReset}
        >
          <RotateCcw aria-hidden="true" />
        </Button>
      </div>
      <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: fitFilterRowInitScript }} />
    </fieldset>
  );
}
