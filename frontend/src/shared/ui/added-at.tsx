import { useTranslation } from "react-i18next";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

/** Catalog arrival time, distinct from the event date or application deadline. */
export function AddedAt({ value, timeZone }: { value: string | null | undefined; timeZone: string }) {
  const { t, i18n } = useTranslation();
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const formatted = dateTimeFormat(i18n.language, {
    year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone,
  }).format(date);
  return (
    <p className="text-sm text-muted-foreground">
      {/* Its own direction keeps the day's number with the date, not with the name before it. */}
      {t("common.addedToWat2Do")} <time dir="auto" className="inline-block" dateTime={date.toISOString()}>{formatted}</time>
    </p>
  );
}
