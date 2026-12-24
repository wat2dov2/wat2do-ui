import { useTranslation } from "react-i18next";
import { memo, useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { X } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import { CoverSlideTemplate, EventSlideTemplate, OutroSlideTemplate, type SlidePosterProps } from "@/features/admin/components/instagram/slides/SlideTemplates";
import { LazyImage } from "@/shared/ui/lazy-image";
import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  buildCoverSlideModel,
  buildEventSlideModel,
  buildOutroSlideModel,
  buildPositionsSlideModel,
  fitEventSlidePoster,
  type EventSlideModel,
} from "@/features/admin/lib/instagramSlides";
import { promotedOccurrence } from "@/features/admin/lib/instagramCarousel";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { ApiInstagramPositionPostResponse } from "@/shared/generated";
import type { Event } from "@/shared/types";
import type { SchoolColors } from "@/shared/lib/schoolBranding";

interface CarouselSlidePreviewProps {
  onRemove?: () => void;
  onPositionChange?: (position: number) => void;
  disabled?: boolean;
  removeDisabled?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  /** Slide 0 is the cover; the rest are event slides in carousel order. */
  slideIndex: number;
  slideCount: number;
  /** The slide's event, or `null` on the cover and on an unloadable slide. */
  event: Event | null;
  stickerLabels?: string[];
  cover: Omit<Parameters<typeof buildCoverSlideModel>[0], "colors">;
  coverColors: SchoolColors | null;
  /** Set on the outro: the scrape's other events it lists. */
  outroEvents?: Event[];
  /** Set on the positions slide: the recruiting posts it lists. */
  positionPosts?: ApiInstagramPositionPostResponse[];
  /**
   * The PNG this slide published as, once the run is live.
   *
   * A published slide is history, so it shows the image Instagram was given
   * instead of re-rendering an event that has since moved on.
   */
  publishedAssetUrl?: string | null;
}

const COVER_INDEX = 0;
/** On-screen width of the preview column, matching a feed card. */
const PREVIEW_WIDTH = 288;

type SlideCanvasProps = Pick<
  CarouselSlidePreviewProps,
  "slideIndex" | "event" | "stickerLabels" | "cover" | "coverColors" | "outroEvents" | "positionPosts" | "publishedAssetUrl"
>;

/**
 * The rendered slide image: the scaled template or its published PNG.
 *
 * Memoized so editing copy or selecting another slide, which re-renders the
 * drawer, does not re-render every slide's template. It only re-renders when the
 * data it draws from changes, so its inputs must stay referentially stable
 * (`cover` and `coverColors` are memoized by the drawer; `outroEvents` and
 * `positionPosts` come from the batch as they are).
 */
const SlideCanvas = memo(function SlideCanvas({
  slideIndex,
  event,
  stickerLabels,
  cover,
  coverColors,
  outroEvents,
  positionPosts,
  publishedAssetUrl,
}: SlideCanvasProps) {
  const { t } = useTranslation();
  const { getSchoolTimezone, schoolBySlug } = useSchoolDirectory();
  const school = schoolBySlug.get(event?.school ?? cover.school);
  const [posterResult, setPosterResult] = useState<{ src: string; width: number; height: number } | null>(null);
  const poster = posterResult?.src === event?.source_image_url ? posterResult : undefined;
  const isCover = slideIndex === COVER_INDEX;
  const isOutro = outroEvents !== undefined;
  const isPositions = positionPosts !== undefined;
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewWidth, setPreviewWidth] = useState(PREVIEW_WIDTH);
  const previewScale = previewWidth / SLIDE_WIDTH;
  const [modelResult, setModelResult] = useState<{
    event: Event; language: typeof cover.language; school: typeof school; poster: typeof poster; stickerLabels: typeof stickerLabels; model: EventSlideModel | null;
  } | null>(null);
  const currentResult = modelResult?.event === event && modelResult?.language === cover.language && modelResult.school === school && modelResult.poster === poster && modelResult.stickerLabels === stickerLabels ? modelResult : null;
  const slideModel = currentResult?.model;
  const modelError = currentResult && !slideModel;
  const renderPoster = ({ src, width, height, fallback }: SlidePosterProps) => (
    <div style={{ position: "relative", width, height }}>
      <LazyImage
        src={src}
        alt=""
        fallback={fallback}
        fit={src === event?.source_image_url ? "contain" : "cover"}
        onLoad={image => { if (src === event?.source_image_url && (!poster || poster.width !== image.naturalWidth || poster.height !== image.naturalHeight)) setPosterResult({ src, width: image.naturalWidth, height: image.naturalHeight }); }}
        className="absolute inset-0"
      />
    </div>
  );

  useEffect(() => {
    if (isCover || publishedAssetUrl || !event || !school) return;
    let active = true;
    // Publishing prints the occurrence the carousel promotes, as here.
    buildEventSlideModel({ ...event, ...promotedOccurrence(event), id: event.id, sticker_labels: stickerLabels, tz: getSchoolTimezone(event.school) }, cover.language, undefined, undefined, { school, poster: poster ? fitEventSlidePoster(poster.width, poster.height) : undefined }).then(
      model => { if (active) setModelResult({ event, language: cover.language, school, poster, stickerLabels, model }); },
      () => { if (active) setModelResult({ event, language: cover.language, school, poster, stickerLabels, model: null }); },
    );
    return () => { active = false; };
  }, [event, cover.language, getSchoolTimezone, isCover, publishedAssetUrl, school, poster, stickerLabels]);

  useEffect(() => {
    const node = previewRef.current;
    if (!node) return;
    const measure = () => setPreviewWidth(node.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={previewRef} className="w-full">
      {publishedAssetUrl || ((isCover || isOutro || isPositions) && coverColors) || (!isCover && slideModel) ? (
        <div
          className="relative overflow-hidden rounded-xl border border-border bg-surface"
          style={{ width: "100%", height: SLIDE_HEIGHT * previewScale }}
        >
          {publishedAssetUrl ? (
            <LazyImage src={publishedAssetUrl} alt="" className="absolute inset-0" />
          ) : <div
            style={{
              width: SLIDE_WIDTH,
              height: SLIDE_HEIGHT,
              transform: `scale(${previewScale})`,
              transformOrigin: "top left",
            }}
          >
            {isCover && coverColors
              ? <CoverSlideTemplate model={buildCoverSlideModel({ ...cover, colors: coverColors })} renderPoster={renderPoster} />
              : isOutro && coverColors
                ? <OutroSlideTemplate model={buildOutroSlideModel({
                  school: cover.school,
                  language: cover.language,
                  colors: coverColors,
                  batchKind: cover.batchKind,
                  // Publishing lists each event on the occurrence the carousel promotes, as event slides do.
                  events: outroEvents.map(event => ({ ...event, ...promotedOccurrence(event), id: event.id, tz: getSchoolTimezone(event.school) })),
                })} renderPoster={renderPoster} />
                : isPositions && coverColors
                  ? <OutroSlideTemplate model={buildPositionsSlideModel({
                    school: cover.school,
                    language: cover.language,
                    colors: coverColors,
                    posts: positionPosts,
                  })} renderPoster={renderPoster} />
                  : slideModel ? <EventSlideTemplate model={slideModel} renderPoster={renderPoster} /> : null}
          </div>}
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {modelError ? t("common.error") : isCover || isOutro || isPositions || event
            ? t("common.loading")
            : t("admin.instagramPublishing.slideEventUnavailable")}
        </p>
      )}
    </div>
  );
});

/** Drafts preview the exact published template; published assets remain historical. */
export function CarouselSlidePreview({
  slideIndex,
  slideCount,
  event,
  stickerLabels,
  cover,
  coverColors,
  outroEvents,
  positionPosts,
  publishedAssetUrl,
  selected,
  onSelect,
  onRemove,
  onPositionChange,
  disabled,
  removeDisabled,
}: CarouselSlidePreviewProps) {
  const { t } = useTranslation();
  const isCover = slideIndex === COVER_INDEX;
  const caption = isCover ? "coverSlide" : outroEvents ? "outroSlide" : positionPosts ? "positionsSlide" : null;

  return (
    <div className="relative isolate flex max-w-full flex-col gap-2" style={{ width: PREVIEW_WIDTH }}>
      {!isCover && onRemove && (
        <div className="absolute right-2 top-2 z-20" onPointerDown={(event) => event.stopPropagation()}>
          <Button variant="outline" size="icon-sm" disabled={disabled || removeDisabled}
            aria-label={t("admin.instagramPublishing.removeSlide")} onClick={onRemove}>
            <X />
          </Button>
        </div>
      )}
    <figure
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-pressed={selected}
      onClick={onSelect}
      onKeyDown={(event) => { if (onSelect && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onSelect(); } }}
      className={cn("relative z-0 flex max-w-full flex-col items-center gap-2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring", onSelect && "cursor-pointer", selected && "ring-2 ring-primary")}
      style={{ width: "100%" }}
    >
      <SlideCanvas
        slideIndex={slideIndex}
        event={event}
        stickerLabels={stickerLabels}
        cover={cover}
        coverColors={coverColors}
        outroEvents={outroEvents}
        positionPosts={positionPosts}
        publishedAssetUrl={publishedAssetUrl}
      />
      {caption && (
        <figcaption className="text-xs text-muted-foreground">
          {t(`admin.instagramPublishing.${caption}`)}
        </figcaption>
      )}
    </figure>
      {!isCover && onPositionChange && (
        <Input
          key={slideIndex}
          format="integer"
          defaultValue={slideIndex}
          disabled={disabled}
          aria-label={t("admin.instagramPublishing.slideOf", { index: slideIndex, count: slideCount - 1 })}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const position = Number(event.currentTarget.value);
            if (position >= 1 && position < slideCount && position !== slideIndex) {
              onPositionChange(position);
            }
            event.currentTarget.value = String(slideIndex);
          }}
        />
      )}
    </div>
  );
}
