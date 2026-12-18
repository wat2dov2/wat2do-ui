"use client";

import { useCallback, useMemo, useState } from "react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { BadgeCheck, Building2, CalendarDays, Search } from "lucide-react";
import { PartnerClubList } from "@/features/clubs/components/PartnerClubList";
import { useCampusPartnerPage } from "@/features/clubs/hooks/useCampusPartnerPage";
import { EventDetailsModal } from "@/features/events/components/EventDetailsModal";
import { EventCarouselRow } from "@/features/events/components/EventHighlightSections";
import { controlBox } from "@/shared/config/controlBox";
import { ROUTES } from "@/shared/constants/routes";
import { EmptyState } from "@/shared/feedback";
import { Container, FormGrid, PageHeader, Section, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { StatCard } from "@/shared/ui/stat-card";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import type { Event } from "@/shared/types";

/** The week's soonest events, as many as an events page row holds. */
const WEEK_EVENTS_SHOWN = controlBox.eventDiscovery.highlights.rowCardCount;

interface CampusPartnerPageProps {
  school: string;
  slug: string;
}

/**
 * "Wat2Do x <partner>": the page a school's clubs office (or residence life, or
 * orientation) shares with every club. Clubs find themselves and claim their
 * page, credited to the partner; students see what is on this week.
 */
export function CampusPartnerPage({ school, slug }: CampusPartnerPageProps) {
  const { t } = useTranslation();
  const page = useCampusPartnerPage(school, slug);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const shownEvents = useMemo(() => page.weekEvents?.slice(0, WEEK_EVENTS_SHOWN) ?? [], [page.weekEvents]);
  const selectedEvent = useMemo(
    () => shownEvents.find((event) => event.id === selectedEventId) ?? null,
    [shownEvents, selectedEventId],
  );
  const openEvent = useCallback((event: Event) => setSelectedEventId(event.id), []);

  if (page.partnerMissing) {
    return (
      <Container size="lg">
        <EmptyState
          icon={<Building2 />}
          title={t("clubs.campusPartners.missingTitle")}
          description={t("clubs.campusPartners.missingDescription")}
          action={<Button asChild variant="outline"><NextLink href={ROUTES.CLUBS}>{t("clubs.allClubs")}</NextLink></Button>}
        />
      </Container>
    );
  }

  return (
    <Container size="lg">
      <Stack gap={6}>
        <PageHeader
          title={t("clubs.campusPartners.pageTitle", { partner: page.partner?.name ?? "" })}
          description={t("clubs.campusPartners.pageDescription", { school: page.schoolName })}
        />
        <FormGrid columns={3}>
          <StatCard icon={Building2} label={t("clubs.campusPartners.clubsOnWat2do", { school: page.schoolName })} value={page.clubCount} />
          <StatCard icon={BadgeCheck} label={t("clubs.campusPartners.clubsClaimed")} value={page.claimedCount} />
          <StatCard icon={CalendarDays} label={t("clubs.campusPartners.eventsThisWeek")} value={page.weekEvents?.length ?? null} />
        </FormGrid>

        <Section
          title={t("clubs.campusPartners.findYourClub")}
          description={t("clubs.campusPartners.findYourClubDescription", { partner: page.partner?.name ?? "" })}
        >
          <Stack gap={3}>
            <Stack direction="horizontal" align="center" gap={3} wrap>
              <Tabs value={page.tab} onValueChange={(value) => page.setTab(value === "claimed" ? "claimed" : "unclaimed")}>
                <TabsList>
                  <TabsTrigger value="unclaimed">{t("clubs.campusPartners.tabUnclaimed")}</TabsTrigger>
                  <TabsTrigger value="claimed">{t("clubs.campusPartners.tabClaimed")}</TabsTrigger>
                </TabsList>
              </Tabs>
              <Input
                type="search"
                size="compact"
                aria-label={t("clubs.campusPartners.searchClubs")}
                placeholder={t("clubs.campusPartners.searchClubs")}
                value={page.search}
                onChange={(event) => page.setSearch(event.target.value)}
              />
            </Stack>
            {!page.clubsLoading && page.clubs.length === 0 ? (
              <EmptyState icon={<Search />} title={t("clubs.campusPartners.noClubs")} />
            ) : (
              <PartnerClubList clubs={page.clubs} school={school} partnerSlug={slug} resetKey={`${page.tab}:${page.search}`} />
            )}
          </Stack>
        </Section>

        {page.weekEvents !== null && page.weekEvents.length === 0 ? (
          <Section title={t("clubs.campusPartners.thisWeek", { school: page.schoolName })}>
            <EmptyState icon={<CalendarDays />} title={t("clubs.campusPartners.noEventsThisWeek")} />
          </Section>
        ) : (
          <EventCarouselRow
            title={t("clubs.campusPartners.thisWeek", { school: page.schoolName })}
            events={page.weekEvents === null ? null : shownEvents}
            eventStats={page.eventStats}
            onEventClick={openEvent}
          />
        )}
      </Stack>
      <EventDetailsModal
        eventId={selectedEventId}
        event={selectedEvent}
        onClose={() => setSelectedEventId(null)}
        allEvents={shownEvents}
      />
    </Container>
  );
}
