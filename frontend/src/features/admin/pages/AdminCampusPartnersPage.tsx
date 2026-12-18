import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { BadgeCheck, Copy, ExternalLink, Handshake, Plus, Users } from "lucide-react";
import { createCampusPartner, getCampusPartners, type CampusPartnerCreate } from "@/features/admin/api/admin.api";
import { CreateCampusPartnerDialog } from "@/features/admin/components/partners/CreateCampusPartnerDialog";
import { AdminEmptyState } from "@/features/admin/components/shared/AdminEmptyState";
import { AdminTable } from "@/features/admin/components/shared/AdminTable";
import { campusPartnerTotals } from "@/features/admin/lib/campusPartners";
import { campusPartnerPageUrl, campusPartnerReportUrl } from "@/features/clubs/lib/campusPartners";
import { ROUTES } from "@/shared/constants/routes";
import { useCopyText } from "@/shared/hooks/useCopyText";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { toast } from "@/shared/hooks/use-toast";
import { FormGrid, Stack } from "@/shared/layout";
import { PageShellHeader } from "@/shared/layout/page-shell-header";
import { queryKeys } from "@/shared/lib/queryKeys";
import { isApiError } from "@/shared/services/apiClient";
import { Button } from "@/shared/ui/button";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { StatCard } from "@/shared/ui/stat-card";
import { TableCell, TableRow } from "@/shared/ui/table";

/**
 * Campus partners (Tony, 2026-12-17, after Ramp's accounting-firm partners): the
 * office at a school that reaches every club. Admins add one, copy its
 * co-branded page link and report link, and see how many clubs each onboarded.
 */
export function AdminCampusPartnersPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { getSchoolName } = useSchoolDirectory();
  const { copy } = useCopyText();
  const [creating, setCreating] = useState(false);
  const partners = useQuery({ queryKey: queryKeys.campusPartners.list(), queryFn: getCampusPartners });
  const totals = useMemo(() => campusPartnerTotals(partners.data ?? []), [partners.data]);
  const create = useMutation({
    mutationFn: (partner: CampusPartnerCreate) => createCampusPartner(partner),
    onSuccess: (partner) => {
      setCreating(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.campusPartners.all });
      toast({ description: t("admin.campusPartners.created", { name: partner.name }), variant: "success" });
    },
    onError: (error) => {
      toast({
        description: isApiError(error) && error.status === 409 ? t("admin.campusPartners.nameTaken") : t("admin.campusPartners.createFailed"),
        variant: "destructive",
      });
    },
  });
  const copyMessages = { copied: t("admin.campusPartners.linkCopied"), failed: t("admin.campusPartners.copyFailed") };

  return (
    <Stack gap={5}>
      <PageShellHeader
        route={ROUTES.ADMIN_PARTNERS}
        actions={<Button onClick={() => setCreating(true)}><Plus />{t("admin.campusPartners.add")}</Button>}
      />
      <FormGrid columns={3}>
        <StatCard icon={Handshake} label={t("admin.campusPartners.stats.partners")} value={partners.isPending ? null : totals.partners} />
        <StatCard icon={BadgeCheck} label={t("admin.campusPartners.stats.clubsOnboarded")} value={partners.isPending ? null : totals.clubsOnboarded} />
        <StatCard
          icon={Users}
          label={t("admin.campusPartners.stats.clubsPerPartner")}
          value={partners.isPending ? null : totals.clubsPerPartner}
          note={t("admin.campusPartners.stats.clubsPerPartnerNote")}
        />
      </FormGrid>
      {partners.isError ? <Button variant="outline" onClick={() => void partners.refetch()}>{t("common.tryAgain")}</Button>
        : !partners.isPending && partners.data.length === 0
          ? <AdminEmptyState icon={Handshake} title={t("admin.campusPartners.emptyTitle")} description={t("admin.campusPartners.emptyDescription")} />
          : <AdminTable
            isLoading={partners.isPending}
            count={partners.data?.length ?? 0}
            label={partners.data?.length === 1 ? t("admin.campusPartners.titleOne") : t("admin.campusPartners.title")}
            headers={[
              { label: t("admin.campusPartners.partner") },
              { label: t("admin.campusPartners.stats.clubsOnboarded"), align: "right" },
              { label: t("admin.campusPartners.claimsPending"), align: "right" },
              { label: t("common.actions") },
            ]}
          >
            {partners.data?.map((partner) => (
              <TableRow key={partner.id}>
                <TableCell>
                  <ItemContent>
                    <ItemTitle>{t("clubs.campusPartners.pageTitle", { partner: partner.name })}</ItemTitle>
                    <ItemDescription>{[getSchoolName(partner.school), t(`admin.campusPartners.kinds.${partner.kind}`)].join(" · ")}</ItemDescription>
                  </ItemContent>
                </TableCell>
                <TableCell className="text-right">{partner.clubs_onboarded}</TableCell>
                <TableCell className="text-right">{partner.claims_pending}</TableCell>
                <TableCell>
                  <Stack direction="horizontal" gap={2}>
                    <Button variant="outline" size="sm" onClick={() => void copy(campusPartnerPageUrl(partner), copyMessages)}>
                      <Copy />{t("admin.campusPartners.copyPageLink")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void copy(campusPartnerReportUrl(partner, partner.report_token), copyMessages)}>
                      <Copy />{t("admin.campusPartners.copyReportLink")}
                    </Button>
                    <Button asChild variant="ghost" size="sm">
                      <a href={campusPartnerReportUrl(partner, partner.report_token)} target="_blank" rel="noopener noreferrer">
                        <ExternalLink />{t("admin.campusPartners.openReport")}
                      </a>
                    </Button>
                  </Stack>
                </TableCell>
              </TableRow>
            ))}
          </AdminTable>}
      <CreateCampusPartnerDialog
        isOpen={creating}
        isCreating={create.isPending}
        onClose={() => setCreating(false)}
        onCreate={(partner) => create.mutate(partner)}
      />
    </Stack>
  );
}
