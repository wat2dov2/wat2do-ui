import { useTranslation } from "react-i18next";
import { Section } from "@/shared/layout";
import { Link } from "@/shared/ui/link";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { formatOccurrence } from "@/shared/utils/date";
import { formatRelativeTime } from "@/shared/utils/relativeTime";
import { sanitizeHref } from "@/shared/utils/url";
import type { EventSubmission } from "@/shared/types";

/** One stored field, named as the API names it. */
interface Field {
  name: string;
  value: unknown;
}

/** Fields holding a moment, shown in the school's clock beside how long ago it was. */
const TIME_FIELDS = new Set(["submitted_at", "reviewed_at"]);

/**
 * Every value a submission holds, nothing left out: the event exactly as it
 * was submitted (fields it left unset are not stored), then the submission's
 * own record.
 */
export function SubmittedFields({ submission }: { submission: EventSubmission }) {
  const { t } = useTranslation();
  const eventFields: Field[] = Object.entries(submission.eventData).map(([name, value]) => ({
    name,
    value,
  }));
  const recordFields: Field[] = [
    { name: "id", value: submission.id },
    { name: "status", value: submission.status },
    { name: "school", value: submission.school },
    { name: "club_name", value: submission.clubName },
    { name: "submitted_by_email", value: submission.submittedByEmail },
    { name: "user_id", value: submission.userId },
    { name: "submitted_at", value: submission.submittedAt },
    { name: "reviewed_at", value: submission.reviewedAt },
    { name: "rejection_reason", value: submission.rejectionReason },
    { name: "event_id", value: submission.eventId },
  ];

  return (
    <>
      <Section variant="divided" title={t("admin.submittedFields")} data-slot="submitted-fields">
        <FieldList fields={eventFields} school={submission.school} />
      </Section>
      <Section variant="divided" title={t("admin.submissionRecord")} data-slot="submission-record">
        <FieldList fields={recordFields} school={submission.school} />
      </Section>
    </>
  );
}

function FieldList({ fields, school }: { fields: Field[]; school: string | null | undefined }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] sm:gap-y-3">
      {fields.map((field) => (
        <div key={field.name} className="contents">
          <dt className="pt-2 font-mono text-xs text-muted-foreground sm:pt-0.5">{field.name}</dt>
          <dd className="min-w-0 text-sm text-foreground">
            <FieldValue field={field} school={school} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FieldValue({ field, school }: { field: Field; school: string | null | undefined }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timeZone = getSchoolTimezone(school);
  const locale = i18n.language || "en-US";
  const { name, value } = field;

  if (value == null || value === "" || (Array.isArray(value) && value.length === 0)) {
    return <span className="text-muted-foreground">{t("common.none")}</span>;
  }
  if (typeof value === "boolean") return <>{t(value ? "common.yes" : "common.no")}</>;
  if (typeof value === "number") return <>{String(value)}</>;
  if (name === "occurrences" && Array.isArray(value)) {
    return (
      <ul className="space-y-1">
        {value.map((occurrence: { dtstart_utc: string; dtend_utc?: string | null }, index) => (
          <li key={`${occurrence.dtstart_utc}-${index}`}>
            <p>{formatOccurrence(occurrence, timeZone, locale)}</p>
            <RawJson value={occurrence} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === "string") {
    if (TIME_FIELDS.has(name)) {
      return (
        <>
          <p>
            {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value))}
            <span className="text-muted-foreground">
              {" · "}
              {formatRelativeTime(value, t, { timeZone, locale })}
            </span>
          </p>
          <p className="font-mono text-xs text-muted-foreground">{value}</p>
        </>
      );
    }
    const href = /^https?:\/\//i.test(value) ? sanitizeHref(value) : undefined;
    if (href) {
      return (
        <Link href={href} target="_blank" rel="noopener noreferrer" className="break-all">
          {value}
        </Link>
      );
    }
    return <p className="whitespace-pre-line break-words">{value}</p>;
  }
  if (Array.isArray(value) && value.every((item) => typeof item !== "object" || item === null)) {
    return <>{value.map(String).join(", ")}</>;
  }
  return <RawJson value={value} />;
}

function RawJson({ value }: { value: unknown }) {
  return (
    <pre className="whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">
      {JSON.stringify(value)}
    </pre>
  );
}
