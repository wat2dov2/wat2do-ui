import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { EventStoryLook } from "@/features/events/lib/eventShareCard";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { LazyImage } from "@/shared/ui/lazy-image";

export interface SharedLook {
  look: EventStoryLook;
  src: string;
}

interface ShareLooksProps {
  looks: SharedLook[];
  /** Which of them is in the middle. */
  active: number;
  onActiveChange: (index: number) => void;
  /**
   * `sheet`: swiped, the next look showing at each side. `stage`: one look at a
   * time, turned with arrows at the sides of the positioned stage around it.
   */
  layout: "sheet" | "stage";
  /** The colour the event's pictures are drawn on, once one has loaded. */
  onGround?: (colour: string) => void;
}

const LAYOUTS = {
  sheet: {
    row: "gap-0.5 px-[calc(50%-var(--look-height)*9/32)]",
    slot: "",
    picture: "rounded-[20px]",
  },
  stage: { row: "", slot: "w-full", picture: "rounded-[18px]" },
} as const;

/** A colour from the top left corner of a loaded picture, which every look but the full poster leaves plain. */
function cornerColour(image: HTMLImageElement): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${red} ${green} ${blue})`;
}

/** How far the look at `index` is from the middle of its row, in pixels, whichever way the page reads. */
function distanceFromMiddle(row: HTMLElement, index: number): number {
  const around = row.getBoundingClientRect();
  const look = row.children[index].getBoundingClientRect();
  return (look.left + look.right - around.left - around.right) / 2;
}

/** The looks an event's story comes in, as tall as the `--look-height` around them. */
export function ShareLooks({ looks, active, onActiveChange, layout, onGround }: ShareLooksProps) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  const styles = LAYOUTS[layout];

  function bringToMiddle(index: number, behavior: ScrollBehavior) {
    const row = rowRef.current;
    if (row) row.scrollBy({ left: distanceFromMiddle(row, index), behavior });
  }

  // A row opens at its first look; this one opens at the look it was left at.
  useLayoutEffect(() => {
    bringToMiddle(active, "instant");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function turnTo(index: number) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bringToMiddle(index, reducedMotion ? "instant" : "smooth");
  }

  function handleScroll() {
    const row = rowRef.current;
    if (!row) return;
    const distances = looks.map((_, index) => Math.abs(distanceFromMiddle(row, index)));
    const middle = distances.indexOf(Math.min(...distances));
    if (middle !== active) onActiveChange(middle);
  }

  function handleLoad(look: EventStoryLook, image: HTMLImageElement) {
    if (!onGround || look === "poster") return;
    const colour = cornerColour(image);
    if (colour) onGround(colour);
  }

  const turns = looks.length > 1;
  return (
    <div className="w-full">
      {/* The room over and under the row is its pictures' shadow's, which the scrolling box would clip. */}
      <div
        ref={rowRef}
        onScroll={handleScroll}
        data-slot="share-looks"
        className={cn("no-visible-scrollbar -mt-4.5 -mb-12 flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain pt-4.5 pb-12", styles.row)}
      >
        {looks.map(({ look, src }, index) => (
          <div key={look} className={cn("flex shrink-0 snap-center justify-center", styles.slot)}>
            <button
              type="button"
              // The arrows turn a stage, whose looks out of sight take no focus.
              tabIndex={turns && layout === "sheet" ? undefined : -1}
              aria-label={t("events.shareDialog.look", { index: index + 1, total: looks.length })}
              aria-current={index === active}
              data-elevation={index === active ? "picture" : undefined}
              onClick={() => turnTo(index)}
              className={cn(
                "outline-none transition-transform duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none aria-[current=false]:scale-[0.897]",
                styles.picture,
              )}
            >
              <LazyImage
                src={src}
                alt=""
                loading="eager"
                onLoad={(image) => handleLoad(look, image)}
                className={cn("aspect-[9/16] h-(--look-height)", styles.picture)}
                fallback={<span className="px-6 text-sm">{t("events.shareDialog.pictureFailed")}</span>}
              />
            </button>
          </div>
        ))}
      </div>
      {turns ? (
        <div aria-hidden="true" className="mt-5 flex justify-center gap-1.5">
          {looks.map(({ look }, index) => (
            <span
              key={look}
              className={cn("h-[7px] rounded-full transition-[width,background-color] duration-200 ease-out", index === active ? "w-5 bg-foreground" : "w-[7px] bg-foreground/20")}
            />
          ))}
        </div>
      ) : null}
      {turns && layout === "stage" ? (
        <>
          <Button
            variant="outline"
            size="icon-round"
            className="absolute start-4 top-1/2 -translate-y-1/2"
            aria-label={t("common.scrollBack")}
            onClick={() => turnTo((active + looks.length - 1) % looks.length)}
          >
            <ChevronLeft className="size-5 rtl:rotate-180" />
          </Button>
          <Button
            variant="outline"
            size="icon-round"
            className="absolute end-4 top-1/2 -translate-y-1/2"
            aria-label={t("common.scrollForward")}
            onClick={() => turnTo((active + 1) % looks.length)}
          >
            <ChevronRight className="size-5 rtl:rotate-180" />
          </Button>
        </>
      ) : null}
    </div>
  );
}
