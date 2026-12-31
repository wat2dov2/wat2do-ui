import { useTranslation } from "react-i18next";
import { CareerEventCards } from "@/features/premium/components/CareerCards";
import { useCareerEvents, type Join } from "@/features/premium/hooks/usePremium";
import { fieldTopic, readCareerField, surelyOpen, type CareerField } from "@/features/premium/lib/careerFields";
import { NO_CAREER_FILTERS } from "@/features/premium/lib/careerFilters";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";

/** How many events a field has that the visitor can go to and where they are, then how many of them have to be asked about. */
function FieldSummary({ field, counts, className }: { field: CareerField; counts: ApiPremiumResponse["counts"]; className: string }) {
  const { t, i18n } = useTranslation();
  const topic = fieldTopic(field);
  const events = (topic === null ? counts.events : counts.events_by_topic[topic]) ?? counts.events;
  const open = surelyOpen(events);
  const places = (["at_school", "online", "open"] as const)
    .filter((place) => events[place] > 0)
    .map((place) => t(`premium.where.${place}`, { number: events[place].toLocaleString(i18n.language) }));
  const rest = events.total - open;
  return (
    <Stack gap={1} className={className}>
      <h2 data-slot="field-count" className="text-2xl font-bold text-balance text-foreground sm:text-3xl">
        {open.toLocaleString(i18n.language)} {t(`premium.fields.${field}.events`, { count: open })}
      </h2>
      <p className="text-pretty text-muted-foreground">{new Intl.ListFormat(i18n.language, { type: "unit" }).format(places)}</p>
      {rest > 0 ? <p className="text-pretty text-muted-foreground">{t("premium.where.rest", { count: rest })}</p> : null}
    </Stack>
  );
}

/** The chosen field for somebody who has not joined: what it holds, its first events, and how many more there are. */
export function CareerPreview({ offer, fields, field, join }: {
  offer: ApiPremiumResponse;
  fields: CareerField[];
  field: CareerField;
  join: Join;
}) {
  const events = useCareerEvents(offer.access, { ...NO_CAREER_FILTERS, topic: fieldTopic(field) }, true);
  const listed = events.data?.pages[0];
  // The words change with the cards, once those of the new field are there.
  const shown = listed ? readCareerField(listed.topic) ?? "all" : field;
  return (
    <Stack gap={5} as="section">
      {/* As tall as the longest of them, so the cards stay where they are when the answer changes. */}
      <div className="grid">
        {fields.map((option) => (
          <FieldSummary key={option} field={option} counts={offer.counts} className={cn("[grid-area:1/1]", option !== shown && "invisible")} />
        ))}
      </div>
      <CareerEventCards offered={{ offer, join }} query={events} />
    </Stack>
  );
}
