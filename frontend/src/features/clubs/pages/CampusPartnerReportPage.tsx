"use client";

import { useTranslation } from "react-i18next";
import { BadgeCheck, CalendarDays, ChevronLeft, ChevronRight, FileBarChart, Printer, Ticket, Users } from "lucide-react";
import type { CampusPartnerReport } from "@/features/clubs/api/clubs.api";
import { useCampusPartnerReport } from "@/features/clubs/hooks/useCampusPartnerReport";
import { formatMonth, monthChange, shiftMonth } from "@/features/clubs/lib/campusPartners";
import { EmptyState } from "@/shared/feedback";
import { Container, FormGrid, PageHeader, Section, Stack } from "@/shared/layout";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { Button } from "@/shared/ui/button";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { StatCard } from "@/shared/ui/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableSkeletonRows } from "@/shared/ui/table";

type Totals = CampusPartnerReport["current"];

const STATS: { key: keyof Totals; icon: typeof Users }[] = [
  { key: "clubs_onboarded", icon: BadgeCheck },
  { key: "events_listed", icon: CalendarDays },
  { key: "rsvps", icon: Users },
  { key: "check_ins", icon: Ticket },
];

interface CampusPartnerReportPageProps {
  token: string;
}

/**
 * A campus partner's monthly report: the clubs it onboarded, what they listed,
 * the RSVPs and check-ins at their events, its most active clubs, and how the
 * month compares with the one before. Printing it (or saving it as a PDF) shows
 * only the report.
 */
export function CampusPartnerReportPage({ token }: CampusPartnerReportPageProps) {
  const { t, i18n } = useTranslation();
  const page = useCampusPartnerReport(token);
  const report = page.report;

  if (page.isError) {
    return (
      <Container size="lg">
        <EmptyState
          icon={<FileBarChart />}
          title={t("clubs.campusPartners.report.missingTitle")}
          description={t("clubs.campusPartners.report.missingDescription")}
          action={<Button variant="outline" onClick={page.retry}>{t("common.tryAgain")}</Button>}
        />
      </Container>
    );
  }

  const month = report ? formatMonth(report.month, i18n.language) : "";
  const previousMonth = report ? formatMonth(shiftMonth(report.month, -1), i18n.language) : "";
  const changeNote = (key: keyof Totals) => {
    if (!report) return null;
    const change = monthChange(report.current[key], report.previous[key]);
    if (change.kind === "same") return t("clubs.campusPartners.report.same", { month: previousMonth });
    const values = { number: change.delta, month: previousMonth, percent: change.percent };
    if (change.kind === "up") {
      return change.percent === null
        ? t("clubs.campusPartners.report.upFromNone", values)
        : t("clubs.campusPartners.report.up", values);
    }
    return t("clubs.campusPartners.report.down", values);
  };

  return (
    <Container size="lg">
      <Stack gap={6}>
        <PageHeader
          title={t("clubs.campusPartners.pageTitle", { partner: report?.partner.name ?? "" })}
          description={
            report
              ? t(report.month_to_date ? "clubs.campusPartners.report.subtitleToDate" : "clubs.campusPartners.report.subtitle", { month })
              : null
          }
          actions={
            <>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t("clubs.campusPartners.report.previousMonth")}
                disabled={!page.hasPreviousMonth}
                onClick={() => page.goToMonth(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t("clubs.campusPartners.report.nextMonth")}
                disabled={!page.hasNextMonth}
                onClick={() => page.goToMonth(1)}
              >
                <ChevronRight />
              </Button>
              <Button variant="outline" size="sm" disabled={!report} onClick={() => window.print()}>
                <Printer />
                {t("clubs.campusPartners.report.print")}
              </Button>
            </>
          }
        />

        <FormGrid columns={4}>
          {STATS.map(({ key, icon }) => (
            <StatCard
              key={key}
              icon={icon}
              label={t(`clubs.campusPartners.report.stats.${key}`)}
              value={report ? report.current[key] : null}
              note={changeNote(key)}
            />
          ))}
        </FormGrid>

        {report ? (
          <Section
            variant="surface"
            title={t(report.month_to_date ? "clubs.campusPartners.report.onboardedSoFar" : "clubs.campusPartners.report.onboardedToDate", { number: report.clubs.length, partner: report.partner.name, month })}
            description={t("clubs.campusPartners.report.schoolClaimed", { claimed: report.school_clubs_claimed, total: report.school_clubs })}
          />
        ) : null}

        <Section
          title={t("clubs.campusPartners.report.activeClubs")}
          description={t("clubs.campusPartners.report.activeClubsDescription", { month })}
        >
          {report && report.clubs.length === 0 ? (
            <EmptyState icon={<BadgeCheck />} title={t("clubs.campusPartners.report.noClubs")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("clubs.campusPartners.report.club")}</TableHead>
                  <TableHead>{t("clubs.campusPartners.report.stats.events_listed")}</TableHead>
                  <TableHead>{t("clubs.campusPartners.report.stats.rsvps")}</TableHead>
                  <TableHead>{t("clubs.campusPartners.report.stats.check_ins")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report ? report.clubs.map((club) => (
                  <TableRow key={club.club_id}>
                    <TableCell>
                      <Stack direction="horizontal" align="center" gap={3}>
                        <AvatarStack size="default" avatars={[{ src: club.logo_url ?? "", name: club.club_name }]} />
                        <ItemContent>
                          <ItemTitle>{club.club_name}</ItemTitle>
                          <ItemDescription>
                            {t("clubs.campusPartners.report.onboardedOn", {
                              date: new Date(club.onboarded_at).toLocaleDateString(i18n.language, { month: "short", day: "numeric", year: "numeric" }),
                            })}
                          </ItemDescription>
                        </ItemContent>
                      </Stack>
                    </TableCell>
                    <TableCell>{club.events_listed}</TableCell>
                    <TableCell>{club.rsvps}</TableCell>
                    <TableCell>{club.check_ins}</TableCell>
                  </TableRow>
                )) : <TableSkeletonRows columns={4} />}
              </TableBody>
            </Table>
          )}
        </Section>
      </Stack>
    </Container>
  );
}
