import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BadgeMask } from "@/shared/ui/badge-mask";
import { EventImageCutout, useEventImageCutouts } from "@/shared/ui/event-image-cutout";
import { Calendar, Star } from "lucide-react";
import { Badge } from "@/shared/ui/badge";
import { TapTooltip } from "@/shared/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/ui/dialog";
import { ClubBadgeLink } from "@/features/clubs/components/ClubBadgeLink";
import { useEventHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { useCurrentTime, useGoingEvents } from "@/features/events/hooks/useGoingEvents";
import {
  formatStartsIn,
  hasEventEnded,
  isEventHappeningNow,
  minutesUntilSoonStart,
} from "@/shared/utils/date";
import { getEventImageStatus } from "@/shared/utils/event";
import { cn } from "@/shared/lib/utils";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event } from "@/shared/types";
import { EVENT_CARD_IMAGE_HEIGHT } from "@/shared/constants/ui";

interface EventCardImageProps {
  event: Event;
  /**
   * `card` is the grid card's fixed-height header; `detail` is the square
   * poster, which opens full size and plays the event's video.
   */
  variant: "card" | "detail";
  /**
   * Renders the club badge and the featured star inert. The submit form's live
   * preview shows the club badge but must not let its menu filter the feed and
   * leave the form.
   */
  interactive?: boolean;
  /** Runs after the club badge applies its feed filter. */
  onClubNavigate?: () => void;
  /** Load this poster immediately because it can be an initial LCP candidate. */
  priority?: boolean;
}

/** The featured badge is a gold star with no word (Tony, 2026-12-26), so a hover, focus or tap says what it means. */
function FeaturedBadge({ interactive }: { interactive: boolean }) {
  const { t } = useTranslation();
  const label = t("events.featured");
  const star = <Star aria-hidden="true" className="fill-current stroke-none" />;
  if (!interactive) {
    return <Badge variant="featured" size="icon" role="img" aria-label={label} data-settle="">{star}</Badge>;
  }
  return (
    <TapTooltip content={label}>
      <Badge asChild variant="featured" size="icon" data-settle="">
        <button type="button" aria-label={label}>{star}</button>
      </Badge>
    </TapTooltip>
  );
}

/**
 * Event poster with its corner badges: Notify me on (Subscribed), featured or
 * new; live, starts in (within 6 hours) or past; and club.
 *
 * Every surface that shows an event's artwork shows the same badges in the same
 * corners, so the grid card, the details drawer, and the event page all render
 * this one component instead of repeating the badge row beside the poster.
 */
export function EventCardImage({
  event,
  variant,
  interactive = true,
  onClubNavigate,
  priority = false,
}: EventCardImageProps) {
  const { t, i18n } = useTranslation();
  const [imageOpen, setImageOpen] = useState(false);
  const eagerImage = variant === "detail" || priority;
  const { surfaceRef, registerCorner, cutouts, box } = useEventImageCutouts();
  const { hosts, nonClub } = useEventHosts(event);
  // With no poster, a directory's or the campus's event shows its host's own picture, never a drawn one (Tony, 2026-12-25).
  const isProfileFallback = !event.source_image_url && (event.is_directory_event || nonClub);
  const imageSrc = isProfileFallback ? event.club_logo_url : event.source_image_url;
  const canExpandImage = variant === "detail" && imageSrc && !event.source_video_url && !isProfileFallback;

  // Null on the server and while hydrating: cached HTML must never carry a stale
  // countdown, so it appears after mount and ticks with the clock from then on.
  const nowMs = useCurrentTime(event.occurrences);
  const pageClock = usePageClock();
  const drawnAt = new Date(nowMs ?? pageClock());
  const isLive = isEventHappeningNow(event, drawnAt);
  // Ended events are listed only where the reader asked for history (a club page, a start before now).
  const isPast = hasEventEnded(event, drawnAt.getTime());
  const { getSchoolTimezone } = useSchoolDirectory();
  const startsInMinutes =
    nowMs === null ? null : minutesUntilSoonStart(event, getSchoolTimezone(event.school), nowMs);

  const { data: goingSelections } = useGoingEvents();
  const isGoing = useMemo(
    () => (goingSelections ?? []).some((selection) => selection.event_id === event.id),
    [goingSelections, event.id],
  );
  const status = getEventImageStatus(event, isGoing, drawnAt);
  // Pulse the Subscribed badge only when the reader turns Notify me on here, not
  // for events it was already on for when the selections loaded.
  const selectionsLoaded = goingSelections !== undefined;
  const [previous, setPrevious] = useState({ isGoing, selectionsLoaded });
  const [justWentGoing, setJustWentGoing] = useState(false);
  if (previous.isGoing !== isGoing || previous.selectionsLoaded !== selectionsLoaded) {
    setPrevious({ isGoing, selectionsLoaded });
    setJustWentGoing(isGoing && previous.selectionsLoaded);
  }

  return (
    <>
      <div
        ref={surfaceRef}
        data-slot="event-card-image"
        data-skeleton-key={variant === "card" ? "card-image" : "event-poster"}
        data-variant={variant}
        className={cn(
          "relative shrink-0 overflow-hidden",
          variant === "card" && "rounded-t-xl rounded-br-xl",
          variant === "detail" && "aspect-square w-full rounded-xl",
        )}
        style={variant === "card" ? { height: EVENT_CARD_IMAGE_HEIGHT } : undefined}
      >
        {/* Masked face: notches are real holes, so the page backdrop shows through. */}
        <EventImageCutout
          backgroundColor="var(--surface-elevated)"
          imageSrc={imageSrc}
          imageVariant={isProfileFallback ? "profile" : "poster"}
          videoSrc={variant === "detail" ? event.source_video_url : undefined}
          imageAlt={event.title}
          imageLoading={eagerImage ? "eager" : "lazy"}
          imageFallback={
            <div data-slot="event-poster-fallback" className="flex size-full flex-col items-center justify-center gap-3 px-8 py-10 text-center">
              <Calendar aria-hidden="true" className="size-8 text-primary" />
              <span dir="auto" className="line-clamp-3 text-lg font-semibold leading-tight text-foreground">{event.title}</span>
            </div>
          }
          cutouts={cutouts}
          box={box}
          className="absolute inset-0"
        >
          {canExpandImage ? (
            <button
              type="button"
              className="absolute inset-0 cursor-zoom-in"
              aria-label={t("events.viewFullImage")}
              onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
              onClick={(mouseEvent) => {
                mouseEvent.stopPropagation();
                setImageOpen(true);
              }}
            />
          ) : null}
        </EventImageCutout>

        {status && (
          <BadgeMask variant="top-left" cutout containerRef={registerCorner("top-left")}>
            {status === "featured" ? (
              <FeaturedBadge interactive={interactive} />
            ) : (
              <Badge
                variant={status}
                size="md"
                data-settle=""
                className={cn(justWentGoing && status === "going" && "animate-success-pulse")}
              >
                {t(`events.${status}`)}
              </Badge>
            )}
          </BadgeMask>
        )}

        {isLive && (
          <BadgeMask variant="top-right" cutout containerRef={registerCorner("top-right")}>
            <Badge variant="live" size="md" className="flex items-center" data-settle="">
              {t("common.live")}
            </Badge>
          </BadgeMask>
        )}

        {startsInMinutes !== null && (
          <BadgeMask variant="top-right" cutout containerRef={registerCorner("top-right")}>
            <Badge variant="starts" size="md" data-settle="">
              {t("events.startsIn", { time: formatStartsIn(startsInMinutes, i18n.language) })}
            </Badge>
          </BadgeMask>
        )}

        {isPast && (
          <BadgeMask variant="top-right" cutout containerRef={registerCorner("top-right")}>
            <Badge variant="muted" size="md" data-settle="">
              {t("events.past")}
            </Badge>
          </BadgeMask>
        )}

        {hosts.club && !(variant === "detail" && event.source_video_url) && (
          <BadgeMask variant="bottom-left" cutout containerRef={registerCorner("bottom-left")}>
            <ClubBadgeLink
              clubId={hosts.club_id}
              clubName={hosts.club}
              clubLogoUrl={hosts.club_logo_url}
              cohosts={hosts.cohosts}
              verified={hosts.verified}
              nonClub={nonClub}
              disabled={!interactive}
              logoLoading={eagerImage ? "eager" : "lazy"}
              onNavigate={onClubNavigate}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            />
          </BadgeMask>
        )}
      </div>

      {canExpandImage ? (
        <Dialog open={imageOpen} onOpenChange={setImageOpen}>
          <DialogContent size="xl" className="p-2">
            <DialogTitle className="sr-only">{t("events.viewFullImage")}</DialogTitle>
            <DialogDescription className="sr-only">
              {t("events.fullImageDescription", { title: event.title })}
            </DialogDescription>
            <img
              src={imageSrc}
              alt={event.title}
              className="max-h-[85dvh] w-full rounded-lg object-contain"
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
