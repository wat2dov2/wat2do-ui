import { useTranslation } from "react-i18next";
import { PageShellHeader } from "@/shared/layout/page-shell-header";
import { ROUTES } from "@/shared/constants/routes";
import { BarChart3, Building2, Users, Calendar, Handshake, Instagram, Mail, Megaphone, MessageCircle, Settings } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { AdminCard } from "@/shared/ui/AdminCard";
import { Stack } from "@/shared/layout/stack";
import { FormGrid } from "@/shared/layout/form-grid";
import { useAdminPanel } from "@/features/admin/hooks/useAdminPanel";
import { POST_ALERTS_RECORDED, QUIET_NOTIFICATION_HOURS } from "@/features/admin/lib/socialAccounts";
import { type AdminRouteKey } from "@/shared/constants/routes";

interface AdminPanelProps {
  onNavigate: (page: AdminRouteKey) => void;
}

export function AdminPanel({ onNavigate }: AdminPanelProps) {
  const { t } = useTranslation();
  const { counts, loadFailed, retry } = useAdminPanel();

  return (
    <Stack gap={5}>
      <PageShellHeader route={ROUTES.ADMIN} />
      {loadFailed ? (
        <Stack align="start" gap={2} role="alert">
          <p>{t("admin.pendingCountsError")}</p>
          <Button variant="outline" onClick={retry}>{t("common.tryAgain")}</Button>
        </Stack>
      ) : null}
      <FormGrid columns={3}>
        <AdminCard icon={Calendar} title={t("navigation.events")} description={t("admin.manageEventsDesc")}
          pendingCounts={[
            { label: t("admin.eventSubmissions"), count: counts.eventSubmissions },
            { label: t("admin.eventReports"), count: counts.eventReports },
          ]}
          onClick={() => onNavigate("admin-events")} />
        <AdminCard icon={Building2} title={t("navigation.clubs")} description={t("admin.manageClubsDescAlt")}
          pendingCounts={[
            { label: t("admin.clubSubmissions"), count: counts.clubSubmissions },
            { label: t("admin.claimRequests"), count: counts.claims },
          ]}
          onClick={() => onNavigate("admin-clubs")} />
        <AdminCard icon={Users} title={t("navigation.positions")} description={t("positions.searchPlaceholder")}
          pendingCounts={[{ label: t("positions.submissions"), count: counts.positionSubmissions }]}
          onClick={() => onNavigate("admin-positions")} />
        <AdminCard icon={Megaphone} title={t("admin.posters")} description={t("admin.managePostersDescAlt")}
          pendingCounts={[{ label: t("admin.posterPayouts.tabs.payouts"), count: counts.payouts }]}
          onClick={() => onNavigate("admin-posters")} />
        <AdminCard icon={Building2} title={t("admin.sponsors.title")} description={t("admin.sponsors.description")}
          pendingCounts={[{ label: t("admin.sponsors.submissions"), count: counts.sponsorSubmissions }]}
          onClick={() => onNavigate("admin-sponsors")} />
        <AdminCard icon={MessageCircle} title={t("admin.painPoints.title")} description={t("admin.painPoints.cardDescription")}
          onClick={() => onNavigate("admin-pain-points")} />
        <AdminCard icon={Mail} title={t("admin.outreach.title")} description={t("admin.outreach.cardDescription")}
          onClick={() => onNavigate("admin-outreach")} />
        <AdminCard icon={Handshake} title={t("admin.campusPartners.title")} description={t("admin.campusPartners.cardDescription")}
          onClick={() => onNavigate("admin-partners")} />
        <AdminCard icon={Instagram} title={t("admin.instagramPublishing.title")} description={t("admin.instagramPublishing.cardDescription")}
          onClick={() => onNavigate("admin-instagram")} />
        <AdminCard icon={BarChart3} title={t("admin.socialAccounts.title")} description={t("admin.socialAccounts.cardDescription")}
          alerts={[
            { label: t("admin.socialAccounts.summary.restricted"), count: counts.restrictedSocialAccounts },
            ...(POST_ALERTS_RECORDED ? [{ label: t("admin.socialAccounts.summary.quietNotifications", { hours: QUIET_NOTIFICATION_HOURS }), count: counts.quietSocialAccounts }] : []),
          ]}
          onClick={() => onNavigate("admin-social")} />
        <AdminCard icon={Settings} title={t("admin.diagnostics.title")} description={t("admin.diagnostics.cardDescription")}
          onClick={() => onNavigate("admin-diagnostics")} />
      </FormGrid>
    </Stack>
  );
}
