import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { claimClubHref } from "@/features/clubs/lib/claimClub";
import { ClubVerifiedCheck } from "@/features/clubs/components/ClubVerifiedCheck";
import { controlBox } from "@/shared/config/controlBox";
import { clubPagePath } from "@/shared/constants/routes";
import { useProgressiveList } from "@/shared/hooks/useProgressiveList";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { Button } from "@/shared/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/shared/ui/item";
import type { Club } from "@/shared/types";

interface PartnerClubListProps {
  clubs: Club[];
  school: string;
  /** The slug of the partner whose page lists them, which each claim link carries. */
  partnerSlug: string;
  /** The reader's tab and search; only a change here returns the list to its first batch. */
  resetKey: string;
}

/**
 * The school's clubs on a campus partner's page: a club nobody runs yet links to
 * its claim form, credited to the partner; a club already run links to its page.
 */
export function PartnerClubList({ clubs, school, partnerSlug, resetKey }: PartnerClubListProps) {
  const { t } = useTranslation();
  const { visibleItems, hasMore, loadMoreRef } = useProgressiveList(
    clubs,
    controlBox.clubManagement.initialRenderCount,
    resetKey,
  );

  return (
    <>
    <ItemGroup role="list" aria-label={t("clubs.resultsLabel", { count: clubs.length })}>
      {visibleItems.map((club) => (
        <Item key={club.id} size="sm" role="listitem">
          <ItemMedia>
            <AvatarStack avatars={[{ src: club.logo_url ?? "", name: club.club_name }]} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {club.club_name}
              {club.verified ? <ClubVerifiedCheck clubName={club.club_name} size="title" /> : null}
            </ItemTitle>
            <ItemDescription>
              {club.verified ? t("clubs.campusPartners.runByTeam") : t("clubs.campusPartners.notClaimed")}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            {club.verified ? (
              <Button asChild variant="ghost" size="sm">
                <NextLink href={clubPagePath(club.id)}>{t("clubs.campusPartners.viewClub")}</NextLink>
              </Button>
            ) : (
              <Button asChild size="sm">
                <NextLink href={claimClubHref(club, school, partnerSlug)}>{t("clubs.campusPartners.claim")}</NextLink>
              </Button>
            )}
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
    {hasMore ? <div ref={loadMoreRef} aria-hidden="true" /> : null}
    </>
  );
}
