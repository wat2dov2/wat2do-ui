"use client";

import { useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BadgeCheck, ExternalLink, HelpCircle, Instagram, UserCheck } from "lucide-react";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { DiscordIcon } from "@/shared/ui/platform-icons";
import { Button } from "@/shared/ui/button";
import { ClubDetailsSkeleton } from "@/features/clubs/components/ClubDetailsSkeleton";
import { ClubHeaderTitle } from "@/features/clubs/components/ClubHeaderTitle";
import { IconLink } from "@/shared/ui/link";
import { Separator } from "@/shared/ui/separator";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { ClaimClubModal } from "@/features/clubs/components/ClaimClubModal";
import { claimCampusPartner, isClaimRequested } from "@/features/clubs/lib/claimClub";
import { ClubVerifiedCheck } from "@/features/clubs/components/ClubVerifiedCheck";
import { ClubFollowButton } from "@/features/clubs/components/ClubFollowButton";
import { ClubCategoryBadges } from "@/features/clubs/components/ClubCategoryBadges";
import { CampusOfficeBadge } from "@/features/clubs/components/CampusOfficeBadge";
import { useIsCampusClub } from "@/features/clubs/hooks/useCampusClubs";
import { ClubEventsGrid } from "@/features/events/components/ClubEventsGrid";
import { ClubPositionsGrid } from "@/features/positions/components/ClubPositionsGrid";
import { getClubById } from "@/features/clubs/api/clubs.api";
import { useSavedClubsStore } from "@/features/clubs/store/savedClubs.store";
import { QP } from "@/shared/constants/queryParams";
import { ROUTES } from "@/shared/constants/routes";
import { Container, PageHeader, Section, Stack } from "@/shared/layout";
import { queryKeys } from "@/shared/lib/queryKeys";
import { usePageBack } from "@/shared/hooks/usePageBack";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Inert } from "@/shared/ui/inert";
import { sanitizeHref } from "@/shared/utils/url";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import type { Club } from "@/shared/types";

/** Activity lists arrive as server-rendered slots, one per tab. */
interface ClubActivitySlots {
  events: ReactNode;
  positions: ReactNode;
}

interface ClubDetailsPageProps extends ClubActivitySlots {
  clubId: number;
  initialClub: Club;
  schoolName: string;
}

interface ClubDetailsContentProps extends ClubActivitySlots {
  club: Club;
  schoolName: string;
  /** The page as someone outside the club sees it, as a picture: the club panel's preview. */
  preview?: boolean;
}

/** In the club panel's preview the page is a picture: only its tabs answer a press. */
function PreviewInert({ preview, children }: { preview: boolean; children: ReactNode }) {
  return preview ? <Inert>{children}</Inert> : children;
}

function ClubDetailsContent({
  club,
  schoolName,
  events,
  positions,
  preview = false,
}: ClubDetailsContentProps) {
  const { t } = useTranslation();
  const back = usePageBack({ href: ROUTES.CLUBS, label: t("clubs.allClubs") });
  const { clubs } = useAuthState();
  // A link to the club's positions (`?tab=positions`, an approved position's notification) opens on them.
  const searchParams = useSearchParams();
  const openTab = searchParams.get(QP.TAB) === "positions" ? "positions" : "events";
  const router = useRouter();
  const pathname = usePathname();
  const [showClaimModal, setShowClaimModal] = useState(false);
  const savedClubIds = useSavedClubsStore(
    (state) => state.savedClubIds,
  );
  // The preview shows the page to someone outside the club who has not followed it yet.
  const isSaved = !preview && savedClubIds.includes(club.id);
  // Whoever created or claimed a club joins its team, and the API lets its team manage it.
  const managesClub = !preview && clubs.some((managedClub) => managedClub.id === club.id);
  // A page the campus runs is a simpler campus office page: no claim, team or positions, only what is to come.
  const campusOffice = useIsCampusClub(club.id, club.school);
  const clubPageHref = sanitizeHref(club.club_page);
  const discordHref = sanitizeHref(club.discord ?? "");
  // A claim link (`?claim=1`, offered after sending an event for this club) opens the claim form.
  const claimRequested = !preview && !managesClub && !campusOffice && isClaimRequested(searchParams);
  // From a campus partner's page (`&partner=<slug>`), a claim of a club nobody runs yet names the partner.
  const campusPartner = claimRequested && !club.verified ? claimCampusPartner(searchParams) : null;
  const closeClaimModal = () => {
    setShowClaimModal(false);
    if (!claimRequested) return;
    const rest = new URLSearchParams(searchParams.toString());
    rest.delete(QP.CLAIM_CLUB);
    rest.delete(QP.CAMPUS_PARTNER);
    router.replace(rest.size > 0 ? `${pathname}?${rest}` : pathname, { scroll: false });
  };

  return (
    <>
      <Container size="lg" data-slot="club-details">
        <Stack gap={6}>
          <PreviewInert preview={preview}>
            <PageHeader
              back={back}
              title={
                <ClubHeaderTitle
                  logo={
                    <AvatarStack
                      size="lg"
                      loading="eager"
                      avatars={[{ src: club.logo_url ?? "", name: club.club_name }]}
                    />
                  }
                >
                  {club.club_name}
                  {club.verified ? <ClubVerifiedCheck clubName={club.club_name} size="heading" /> : null}
                </ClubHeaderTitle>
              }
              badge={campusOffice ? <CampusOfficeBadge /> : undefined}
              description={schoolName}
              actionsPlacement="heading"
              actions={
                <Stack
                  direction="horizontal"
                  gap={2}
                  align="center"
                  wrap
                  justify="end"
                >
                  <ClubFollowButton club={club} isSaved={isSaved} managesClub={managesClub} />
                  {managesClub || campusOffice ? null : (
                    <Button
                      type="button"
                      variant="outline"
                      // The form is open to everyone; it asks for sign-in when it is sent. A club
                      // someone already runs takes requests to join its team instead of claims.
                      onClick={() => setShowClaimModal(true)}
                    >
                      {club.verified ? <UserCheck /> : <BadgeCheck />}
                      {club.verified ? t("clubs.memberRequest.open") : t("clubs.claimClub")}
                    </Button>
                  )}
                </Stack>
              }
            />
          </PreviewInert>

          <PreviewInert preview={preview}>
            <Stack gap={3} data-skeleton-key="club-meta">
              <ClubCategoryBadges
                categories={club.categories}
                badgeClassName="text-xs px-2.5"
              />

              <Stack direction="horizontal" gap={4} align="center" wrap>
                {clubPageHref ? (
                  <IconLink href={clubPageHref} target="_blank" rel="noopener noreferrer" icon={<ExternalLink />}>
                    {club.club_page}
                  </IconLink>
                ) : null}
                {club.ig ? (
                  <IconLink
                    href={`https://instagram.com/${club.ig}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    icon={<Instagram />}
                  >
                    @{club.ig}
                  </IconLink>
                ) : null}
                {discordHref ? (
                  <IconLink href={discordHref} target="_blank" rel="noopener noreferrer" icon={<DiscordIcon />}>
                    {t("clubPanel.joinDiscord")}
                  </IconLink>
                ) : null}
              </Stack>

              {club.status !== "approved" ? (
                <div className="flex items-center gap-2 rounded-lg border border-warning/20 bg-warning/10 px-3 py-2 text-sm text-warning">
                  <HelpCircle className="size-4 shrink-0" />
                  <span>
                    {club.status === "rejected"
                      ? t("clubs.reviewRejected")
                      : t("clubs.awaitingReview")}
                  </span>
                </div>
              ) : null}
            </Stack>
          </PreviewInert>

          <Separator />

          {campusOffice ? (
            <Section variant="plain" title={t("clubs.upcomingEvents")} data-slot="club-upcoming-events">
              <PreviewInert preview={preview}>{events}</PreviewInert>
            </Section>
          ) : <Tabs defaultValue={openTab}>
            <TabsList data-skeleton-key="club-tabs" aria-label={t("clubs.activityTabsLabel")}>
              <TabsTrigger value="events">{t("navigation.events")}</TabsTrigger>
              <TabsTrigger value="positions">
                {t("navigation.positions")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="events" className="mt-6">
              <PreviewInert preview={preview}>{events}</PreviewInert>
            </TabsContent>
            <TabsContent value="positions" className="mt-6">
              <PreviewInert preview={preview}>{positions}</PreviewInert>
            </TabsContent>
          </Tabs>}
        </Stack>
      </Container>

      <ClaimClubModal
        isOpen={showClaimModal || claimRequested}
        onClose={closeClaimModal}
        club={club}
        campusPartner={campusPartner}
      />
    </>
  );
}

export function ClubDetailsPage({
  clubId,
  initialClub,
  schoolName,
  events,
  positions,
}: ClubDetailsPageProps) {
  const { t } = useTranslation();
  const back = usePageBack({ href: ROUTES.CLUBS, label: t("clubs.allClubs") });
  const {
    data: club,
    isPending,
  } = useQuery({
    queryKey: queryKeys.clubs.detail(clubId),
    queryFn: () => getClubById(clubId),
    enabled: Number.isInteger(clubId) && clubId > 0,
    initialData: initialClub,
  });

  if (!club) {
    if (isPending) return <ClubDetailsSkeleton />;
    return (
      <Container size="lg">
        <Stack gap={6}>
          <PageHeader
            back={back}
          />
          <p role="alert">{t("clubs.loadFailed")}</p>
        </Stack>
      </Container>
    );
  }

  return (
    <ClubDetailsContent
      club={club}
      schoolName={schoolName}
      events={events}
      positions={positions}
    />
  );
}

/**
 * The club's page as someone outside the club sees it, for the club panel's
 * preview: the same page with the team's controls swapped for a visitor's,
 * its events and positions read here, and nothing but its tabs working.
 */
export function ClubPagePreview({ club }: { club: Club }) {
  const { getSchoolName } = useSchoolDirectory();
  return (
    <ClubDetailsContent
      club={club}
      schoolName={getSchoolName(club.school)}
      events={<ClubEventsGrid clubId={club.id} school={club.school} />}
      positions={<ClubPositionsGrid clubId={club.id} school={club.school} />}
      preview
    />
  );
}
