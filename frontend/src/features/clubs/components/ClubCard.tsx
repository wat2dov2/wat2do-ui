import { memo, useMemo, useCallback } from "react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/utils";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { ClubVerifiedCheck } from "@/features/clubs/components/ClubVerifiedCheck";
import { ClubFollowButton } from "@/features/clubs/components/ClubFollowButton";
import { NonClubHostIcon } from "@/features/clubs/components/NonClubHostIcon";
import type { NonClubKind } from "@/features/clubs/lib/nonClubHosts";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { getClubCategoryConfig } from "@/shared/data/clubCategoryStyles";
import { translateCategory } from "@/shared/utils/event";
import {
  useCardMouseDownActivate,
  useMobileClickActivation,
} from "@/shared/hooks";
import {
  getClubCountBadges,
  getClubSocialHandle,
} from "@/features/clubs/utils/clubCardContent";
import type { Club } from "@/shared/types";
import { clubPagePath } from "@/shared/constants/routes";

/** The card's layout, shared with its loading skeleton so both take the same boxes. */
export const CLUB_CARD_CLASSES = {
  // The card's cell in the directory, where hundreds are mounted at once: the browser skips the ones
  // off screen, holding their exact height. A cell cuts off what reaches past its edge, so the one
  // with the keyboard's focus stops skipping and shows its whole ring.
  cell: "h-full min-w-0 [content-visibility:auto] [contain-intrinsic-height:auto_214px] focus-within:[content-visibility:visible]",
  card: "group relative flex h-full flex-col gap-4 rounded-2xl border border-border bg-surface p-4 text-foreground",
  // The logo and a compact follow button share the first row. When the button's label cannot fit
  // beside the logo (a narrow phone in a long language), it wraps under the logo instead of
  // spilling past the card's edge.
  top: "flex flex-wrap items-center justify-between gap-x-1.5 gap-y-3",
  action: "flex min-w-0 max-w-full",
  // Room for a two-line name and its handle (2 x 22px + 4px + 20px), so short names keep the card's height.
  name: "flex min-h-[4.25rem] min-w-0 flex-col gap-1",
  title: "line-clamp-2 text-base leading-snug font-medium tracking-[-0.01em] text-balance",
  handleRow: "flex items-center gap-1.5",
  handle: "truncate text-sm text-muted-foreground",
  // Two lines on every card, the category above the counts (2 x 20px + 4px): side by side, a narrow
  // card cut the counts off mid-word and left one letter of the category.
  meta: "mt-auto flex min-h-11 min-w-0 flex-col justify-end gap-1 text-sm text-muted-foreground",
  // One line: a count that cannot fit whole wraps out of sight, so the card keeps its exact height.
  counts: "flex h-5 flex-wrap gap-x-2 overflow-hidden",
};

/** Controls inside the card act on their own and never open the club. */
const CARD_ACTION_SELECTOR = "[data-club-card-action]";

interface ClubCardProps {
  club: Club;
  isSaved?: boolean;
  /** Why it is not a student club (`nonClubKind`): the icon its events' badges have stands under its name, where a long name never hides it. */
  nonClub?: NonClubKind | null;
  onClubClick?: (club: Club) => void;
  onCategoryClick?: (category: string) => void;
  /** The card is on the first screen, so its logo loads with the page. */
  logoPriority?: boolean;
}

function ClubCardComponent({
  club,
  isSaved = false,
  nonClub = null,
  onClubClick,
  onCategoryClick,
  logoPriority = false,
}: ClubCardProps) {
  const { t } = useTranslation();
  const { clubs } = useAuthState();
  const managesClub = clubs.some((managedClub) => managedClub.id === club.id);
  // An office with no page yet has nothing to link to or follow; its card opens its events.
  const hasPage = club.status !== "preview";
  const preferClickPress = useMobileClickActivation();

  const category = club.categories[0] ?? "";
  const categoryColor = getClubCategoryConfig(category).color;
  const socialHandle = useMemo(() => getClubSocialHandle(club), [club]);
  // Many clubs are named by their handle; the handle line only adds something when it differs.
  const showHandle = socialHandle !== undefined && socialHandle !== club.club_name;
  const counts = useMemo(() => getClubCountBadges(club, t).map((badge) => badge.text), [club, t]);

  const handleCardActivate = useCallback(() => onClubClick?.(club), [onClubClick, club]);
  const runMouseDownActivate = useCardMouseDownActivate(handleCardActivate, CARD_ACTION_SELECTOR);

  const handleCardMouseDown = useCallback(
    (mouseEvent: React.MouseEvent<HTMLElement>) => {
      if (!preferClickPress) runMouseDownActivate(mouseEvent);
    },
    [preferClickPress, runMouseDownActivate],
  );

  const handleCardClick = useCallback(
    (mouseEvent: React.MouseEvent<HTMLElement>) => {
      if (preferClickPress) {
        runMouseDownActivate(mouseEvent);
        return;
      }
      if (mouseEvent.target instanceof Element && mouseEvent.target.closest("a")) return;
      mouseEvent.preventDefault();
    },
    [runMouseDownActivate, preferClickPress],
  );

  // Card controls keep their own presses: the card opens on mouse down, so they stop it there too.
  const stopCardActivation = {
    onMouseDown: preferClickPress ? undefined : (event: React.MouseEvent) => event.stopPropagation(),
    onClick: (event: React.MouseEvent) => event.stopPropagation(),
  };

  return (
    <article
      data-club-card
      data-skeleton-key="card"
      data-club-id={club.id}
      role="button"
      tabIndex={0}
      aria-label={t("clubs.cardLabel", { name: club.club_name })}
      onMouseDown={handleCardMouseDown}
      onClick={handleCardClick}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleCardActivate();
        }
      }}
      className={cn(CLUB_CARD_CLASSES.card, "press-feedback cursor-pointer hover:border-border-hover")}
    >

      <div className={CLUB_CARD_CLASSES.top} data-skeleton-key="card-top">
        <AvatarStack
          size="default"
          loading={logoPriority ? "eager" : "lazy"}
          avatars={[{ src: club.logo_url ?? "", name: club.club_name }]}
        />
        {hasPage ? (
          <div data-club-card-action className={CLUB_CARD_CLASSES.action} {...stopCardActivation}>
            <ClubFollowButton club={club} isSaved={isSaved} managesClub={managesClub} size="sm" />
          </div>
        ) : null}
      </div>

      <div className={CLUB_CARD_CLASSES.name}>
        <h3 className={CLUB_CARD_CLASSES.title}>
          {hasPage ? (
            <NextLink href={clubPagePath(club.id)} className="outline-none">
              {club.club_name}
            </NextLink>
          ) : club.club_name}
          {club.verified ? <>{" "}<ClubVerifiedCheck clubName={club.club_name} size="title" /></> : null}
        </h3>
        {nonClub || showHandle ? (
          <div className={CLUB_CARD_CLASSES.handleRow}>
            {nonClub ? (
              <span data-club-card-action>
                <NonClubHostIcon kind={nonClub} badgeFocused={false} />
              </span>
            ) : null}
            {showHandle ? (
              <p data-slot="club-card-handle" className={CLUB_CARD_CLASSES.handle}>
                {socialHandle}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div data-skeleton-key="card-meta" className={CLUB_CARD_CLASSES.meta}>
        {category ? (
          <button
            type="button"
            data-club-card-action
            {...stopCardActivation}
            onClick={(event) => {
              event.stopPropagation();
              onCategoryClick?.(category);
            }}
            className="flex max-w-full cursor-pointer items-center gap-1.5 self-start transition-colors hover:text-foreground"
          >
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: categoryColor }} />
            <span className="truncate">{translateCategory(category, t)}</span>
          </button>
        ) : null}
        {counts.length > 0 ? (
          <div className={CLUB_CARD_CLASSES.counts}>
            {counts.map((count) => (
              <span key={count} className="whitespace-nowrap">{count}</span>
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export const ClubCard = memo(ClubCardComponent);
ClubCard.displayName = "ClubCard";
