import type { CSSProperties } from "react";
import { BriefcaseBusiness, CircleQuestionMark, Code, DraftingCompass, Landmark, Scale, Stethoscope, type LucideIcon } from "lucide-react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import type { CareerField } from "@/features/premium/lib/careerFields";
import { QP } from "@/shared/constants/queryParams";
import { ROUTES } from "@/shared/constants/routes";
import { cn } from "@/shared/lib/utils";
import { CHOICE_CARD_STYLES, RadioCard } from "@/shared/ui/radio-card";

const FIELD_ICONS: Record<CareerField, LucideIcon> = {
  tech: Code,
  consulting: BriefcaseBusiness,
  medicine: Stethoscope,
  law: Scale,
  finance: Landmark,
  engineering: DraftingCompass,
  all: CircleQuestionMark,
};

/** Two beside each other on a phone, four on a tablet and all in one row on a wide screen. */
const GRID_CLASS = "grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none";
/** The last answer takes what is left of its row, so no row ends in a hole. */
const LAST_TILE_CLASS = "last:[grid-column:span_var(--rest-of-two)] sm:last:[grid-column:span_var(--rest-of-four)] lg:last:[grid-column:auto]";
const TILE_CLASS = "flex min-h-14 items-center gap-3 p-3 text-sm leading-snug sm:p-4 sm:text-[15px] lg:min-h-28 lg:flex-col lg:items-start lg:justify-between";

const gridStyle = (count: number) =>
  ({ "--rest-of-two": 1 + (count % 2), "--rest-of-four": 1 + ((4 - (count % 4)) % 4) }) as CSSProperties;

function FieldTile({ field }: { field: CareerField }) {
  const { t } = useTranslation();
  const Icon = FIELD_ICONS[field];
  return (
    <>
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{t(`premium.fields.${field}.answer`)}</span>
    </>
  );
}

/** The answers to "What offer are you after?", one of them chosen. */
export function FieldChoice({ fields, chosen, onChoose }: {
  fields: CareerField[];
  chosen: CareerField | null;
  onChoose: (field: CareerField) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t("premium.question.title")} className={GRID_CLASS} style={gridStyle(fields.length)}>
      {fields.map((field) => (
        <RadioCard
          key={field}
          name="career-field"
          value={field}
          checked={field === chosen}
          onChoose={onChoose}
          className={cn(TILE_CLASS, LAST_TILE_CLASS)}
        >
          <FieldTile field={field} />
        </RadioCard>
      ))}
    </div>
  );
}

/** The same answers somewhere else on the site, each leading to the page with it chosen. */
export function FieldLinks({ fields }: { fields: readonly CareerField[] }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("premium.question.title")} className={GRID_CLASS} style={gridStyle(fields.length)}>
      {fields.map((field) => (
        <NextLink key={field} href={`${ROUTES.PREMIUM}?${QP.FOR}=${field}`} className={cn(CHOICE_CARD_STYLES, TILE_CLASS, LAST_TILE_CLASS)}>
          <FieldTile field={field} />
        </NextLink>
      ))}
    </nav>
  );
}
