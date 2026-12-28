import { Skeleton, SkeletonLine } from "@/shared/ui/skeleton";
import { CLUB_CARD_CLASSES } from "@/features/clubs/components/ClubCard";
import { ClubFollowButtonPlaceholder } from "@/features/clubs/components/ClubFollowButton";

/**
 * The club card before the directory loads, box for box: logo and follow
 * button, a two-line name with its handle, then the category line and the counts line.
 */
export function ClubCardSkeleton() {
  return (
    <article data-club-card-skeleton data-skeleton-key="card" aria-hidden="true" className={CLUB_CARD_CLASSES.card}>
      <div className={CLUB_CARD_CLASSES.top} data-skeleton-key="card-top">
        {/* The card's logo is the default avatar size (36px). */}
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <div className={CLUB_CARD_CLASSES.action}>
          <Skeleton className="max-w-full rounded-xl">
            <ClubFollowButtonPlaceholder size="sm" className="invisible" />
          </Skeleton>
        </div>
      </div>
      <div className={CLUB_CARD_CLASSES.name}>
        <div className={CLUB_CARD_CLASSES.title}>
          <SkeletonLine />
          <SkeletonLine className="w-2/3" />
        </div>
        <div className={CLUB_CARD_CLASSES.handle}><SkeletonLine className="w-1/2" /></div>
      </div>
      <div className={CLUB_CARD_CLASSES.meta} data-skeleton-key="card-meta">
        <div><SkeletonLine className="w-1/2" /></div>
        <div><SkeletonLine className="w-2/3" /></div>
      </div>
    </article>
  );
}
