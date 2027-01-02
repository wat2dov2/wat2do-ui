import { useTranslation } from "react-i18next";
import { ReadingMapSections } from "@/features/admin/components/readingMap/ReadingMapSections";
import { useReadingMapReport } from "@/features/admin/hooks/useReadingMapReport";
import { summarizeReading } from "@/features/admin/lib/readingMap";
import { ROUTES } from "@/shared/constants/routes";
import { Stack } from "@/shared/layout";
import { PageShellHeader } from "@/shared/layout/page-shell-header";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { LoadingPage } from "@/shared/ui/loading-page";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";

/** Below this, a handful of visits still moves every share a lot. */
const ENOUGH_VISITS = 100;
const EVERY_DAY = "all";

/** Each section of the About page in the page's own words. */
const ABOUT_SECTION_LABELS: Readonly<Record<string, string>> = {
  photos: "contact.photos.label",
  story: "contact.about.title",
  features: "contact.features.title",
  contact: "contact.form.title",
  posters: "contact.help.title",
  browse: "contact.actions.browse",
};

export function AdminReadingMapPage() {
  const { t, i18n } = useTranslation();
  const { data, isLoading, isError, days, setDays } = useReadingMapReport(ROUTES.ABOUT);
  const { visits, sections } = summarizeReading(data?.sections ?? []);
  const since = data?.since
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(data.since))
    : null;

  return (
    <Stack gap={6}>
      <PageShellHeader route={ROUTES.ADMIN_READING_MAP} />
      <Card>
        <CardHeader>
          <CardTitle><h2>{t("navigation.about")}</h2></CardTitle>
          {since ? (
            <CardDescription>
              {t("admin.readingMap.total", { visits: visits.toLocaleString(i18n.language), date: since })}
            </CardDescription>
          ) : null}
          <CardAction>
            <Select
              value={days === null ? EVERY_DAY : String(days)}
              onValueChange={value => setDays(value === EVERY_DAY ? null : 30)}
            >
              <SelectTrigger aria-label={t("admin.diagnostics.latency.rangeLabel")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERY_DAY}>{t("admin.allTime")}</SelectItem>
                <SelectItem value="30">{t("admin.last30Days")}</SelectItem>
              </SelectContent>
            </Select>
          </CardAction>
        </CardHeader>
        <CardContent>
          {isLoading ? <LoadingPage /> : isError ? <p role="alert">{t("admin.readingMap.error")}</p> : (
            <Stack gap={4}>
              {visits === 0 ? <p>{t("admin.readingMap.empty")}</p> : (
                <>
                  {visits < ENOUGH_VISITS ? (
                    <p className="text-sm">{t("admin.readingMap.few", { enough: ENOUGH_VISITS.toLocaleString(i18n.language) })}</p>
                  ) : null}
                  <ReadingMapSections
                    visits={visits}
                    sections={sections}
                    label={section => t(ABOUT_SECTION_LABELS[section] ?? section)}
                  />
                </>
              )}
              <p className="text-sm text-muted-foreground">{t("admin.readingMap.who")}</p>
            </Stack>
          )}
        </CardContent>
      </Card>
    </Stack>
  );
}
