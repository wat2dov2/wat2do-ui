import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Lock } from "lucide-react";
import { Badge } from "@/shared/ui/badge";
import { BadgeMask } from "@/shared/ui/badge-mask";
import { ClubBadgeLink } from "@/features/clubs/components/ClubBadgeLink";
import {
  EventImageCutout,
  useEventImageCutouts,
} from "@/shared/ui/event-image-cutout";
import { EVENT_CARD_IMAGE_HEIGHT } from "@/shared/constants/ui";
import { SavePositionBadge } from "@/features/positions/components/SavePositionButton";
import { formatPositionDeadlineBadge, isPositionOpen, positionUrgencyKey } from "@/features/positions/lib/positionDates";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { getRecencyBadge } from "@/shared/utils/date";
import type { Position } from "@/shared/types";

interface PositionCardImageProps {
  position: Position;
  variant: "card" | "detail";
  onClubNavigate?: () => void;
  priority?: boolean;
}

export function PositionCardImage({
  position,
  variant,
  onClubNavigate,
  priority = false,
}: PositionCardImageProps) {
  const imageSrc = position.source_image_url || position.club_logo_url;
  const usesProfileImage = Boolean(imageSrc && imageSrc === position.club_logo_url);
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const { surfaceRef, registerCorner, cutouts, box } = useEventImageCutouts();
  const timeZone = getSchoolTimezone(position.school);
  const deadlineDate = useMemo(
    () => formatPositionDeadlineBadge(position, i18n.language, timeZone),
    [i18n.language, position, timeZone],
  );
  const urgency = positionUrgencyKey(position, timeZone, pageClock());
  const isClosed = !isPositionOpen(position, timeZone, pageClock());
  // Quick UI: a deadline a day away is said in words, with an icon.
  const quickUi = useQuickUi();
  // Nothing about a closed position is new to a reader who could no longer apply.
  const recencyStatus = isClosed
    ? undefined
    : getRecencyBadge({ announcedAt: position.announced_at, addedAt: position.added_at, updatedAt: position.updated_at }, new Date(pageClock()));
  return (
    <div
      ref={surfaceRef}
      data-slot="position-card-image"
      data-skeleton-key={variant === "card" ? "card-image" : "position-poster"}
      data-variant={variant}
      className={
        variant === "card"
          ? "relative shrink-0 overflow-hidden rounded-t-xl rounded-br-xl"
          : "relative aspect-square w-full overflow-hidden rounded-xl"
      }
      style={
        variant === "card" ? { height: EVENT_CARD_IMAGE_HEIGHT } : undefined
      }
    >
      <EventImageCutout
        backgroundColor="var(--surface-elevated)"
        imageSrc={imageSrc}
        imageVariant={usesProfileImage ? "profile" : "poster"}
        videoSrc={variant === "detail" ? position.source_video_url : undefined}
        imageAlt={position.title}
        imageLoading={variant === "detail" || priority ? "eager" : "lazy"}
        cutouts={cutouts}
        box={box}
        className="absolute inset-0"
      />

      {variant === "card" && recencyStatus ? (
        <BadgeMask variant="top-left" cutout containerRef={registerCorner("top-left")}>
          <Badge variant={recencyStatus} size="md">{t(`events.${recencyStatus}`)}</Badge>
        </BadgeMask>
      ) : null}

      {variant === "detail" ? (
        <BadgeMask
          variant="top-left"
          cutout
          containerRef={registerCorner("top-left")}
        >
          <Badge variant="category" size="md">
            {t(`positions.types.${position.position_type}`)}
          </Badge>
        </BadgeMask>
      ) : null}

      {isClosed || deadlineDate ? (
        <BadgeMask
          variant="top-right"
          cutout
          containerRef={registerCorner("top-right")}
        >
          {isClosed ? (
            <Badge variant="muted" size="md">
              <Lock aria-hidden="true" />
              {/* One closed before its deadline has no day to name. */}
              {urgency === "positions.closed" ? t("positions.closedOn", { date: deadlineDate }) : t("positions.closed")}
            </Badge>
          ) : quickUi && urgency ? (
            <Badge variant="soon" size="md">
              {/* A phone's card has room beside a New badge for the words alone. */}
              {variant === "card" && recencyStatus ? null : <Clock aria-hidden="true" />}
              {t(urgency)}
            </Badge>
          ) : (
            <Badge variant="soon" size="md">
              {t("positions.due", { date: deadlineDate })}
            </Badge>
          )}
        </BadgeMask>
      ) : null}

      {variant === "card" ? (
        <BadgeMask variant="bottom-right" cutout containerRef={registerCorner("bottom-right")}>
          <SavePositionBadge positionId={position.id} />
        </BadgeMask>
      ) : null}

      {variant === "detail" && position.source_video_url ? null : <BadgeMask
        variant="bottom-left"
        cutout
        containerRef={registerCorner("bottom-left")}
        // On a card the save badge holds the bottom-right corner, so a long club name
        // truncates before it instead of running under it.
        className={variant === "card" ? "max-w-[calc(100%-4.5rem)]" : undefined}
      >
        <ClubBadgeLink
          clubId={position.club_id}
          clubName={position.club_name}
          clubLogoUrl={position.club_logo_url}
          cohosts={position.cohosts}
          onNavigate={onClubNavigate}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        />
      </BadgeMask>}
    </div>
  );
}
