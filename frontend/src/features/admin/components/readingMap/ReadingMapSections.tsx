import { useTranslation } from "react-i18next";
import type { SectionSummary } from "@/features/admin/lib/readingMap";
import { Stack } from "@/shared/layout";
import readingMap from "../../../../../../backend/controlbox/reading_map.json";

/** How much of the blue a section every visit saw has. Less than all of it, so the words on it stay readable. */
const FULL_HEAT = 50;

const heat = (share: number) => `color-mix(in oklab, var(--blue-600) ${Math.round(share * FULL_HEAT)}%, var(--surface))`;

interface ReadingMapSectionsProps {
  visits: number;
  sections: SectionSummary[];
  /** What a section is called, from its name in controlbox/reading_map.json. */
  label: (section: string) => string;
}

/**
 * The page as a stack of its sections, top to bottom: the bluer, the more visits
 * stayed on it. The bar beside the average stay compares the stays. Every number
 * says what it counts: more visits can scroll past a section, or to the end, than
 * stay on it.
 */
export function ReadingMapSections({ visits, sections, label }: ReadingMapSectionsProps) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language);
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" });
  const duration = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "second", unitDisplay: "short" });
  const counted = duration.format(readingMap.seen_after_seconds);
  const longest = Math.max(1, ...sections.map(section => section.averageSeconds));

  return (
    <Stack gap={3}>
      <Stack direction="horizontal" align="center" gap={2} className="text-sm text-muted-foreground">
        <span>{t("admin.readingMap.scale", { time: counted })}</span>
        <span className="tabular-nums">{percent.format(0)}</span>
        <span
          aria-hidden="true"
          className="h-3 w-20 shrink-0 rounded-sm border border-border rtl:-scale-x-100"
          style={{ background: `linear-gradient(to right in oklab, ${heat(0)}, ${heat(1)})` }}
        />
        <span className="tabular-nums">{percent.format(1)}</span>
      </Stack>
      <Stack as="ol" gap={1}>
        {sections.map((section, index) => (
          <li
            key={section.section}
            data-slot="reading-map-section"
            className="rounded-lg border border-border px-4 py-3 text-foreground"
            style={{ background: heat(section.share) }}
          >
            <Stack gap={2}>
              <Stack direction="horizontal" align="baseline" justify="between" gap={3}>
                <p className="min-w-0 font-semibold">{label(section.section)}</p>
                <p className="shrink-0 text-xl font-semibold tabular-nums">{percent.format(section.share)}</p>
              </Stack>
              <Stack gap={1} className="text-sm tabular-nums">
                <p>{t("admin.readingMap.seen", { time: counted, seen: number.format(section.seen), visits: number.format(visits) })}</p>
                <Stack direction="horizontal" align="center" justify="between" gap={3}>
                  <p className="min-w-0">{t("admin.readingMap.stayed", { time: duration.format(section.averageSeconds) })}</p>
                  <div aria-hidden="true" className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-foreground/15 sm:w-64">
                    <div className="h-full rounded-full bg-foreground" style={{ width: `${(section.averageSeconds / longest) * 100}%` }} />
                  </div>
                </Stack>
                <p>{t(index === sections.length - 1 ? "admin.readingMap.finished" : "admin.readingMap.stopped", { visits: number.format(section.stopped) })}</p>
              </Stack>
            </Stack>
          </li>
        ))}
      </Stack>
    </Stack>
  );
}
