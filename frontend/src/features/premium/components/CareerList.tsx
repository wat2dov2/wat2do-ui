import { useState } from "react";
import NextLink from "next/link";
import { CreditCard } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CareerFilters } from "@/features/premium/api/premium.api";
import { CareerEventCards, CareerPositionCards } from "@/features/premium/components/CareerCards";
import { useCareerField } from "@/features/premium/hooks/useCareerField";
import { useCareerEvents, useCareerPositions } from "@/features/premium/hooks/usePremium";
import { fieldTopic, readCareerField } from "@/features/premium/lib/careerFields";
import { NO_CAREER_FILTERS } from "@/features/premium/lib/careerFilters";
import { careerTopics } from "@/features/premium/lib/careerTopics";
import { profileTabPath, SETTINGS_TABS } from "@/shared/constants/routes";
import type { ApiPremiumResponse } from "@/shared/generated";
import { PageHeader, Stack } from "@/shared/layout";
import { FilterBar } from "@/shared/layout/filter-bar";
import { Button } from "@/shared/ui/button";
import { PageCountHeading, PLACEHOLDER_COUNT } from "@/shared/ui/page-count-heading";
import { SchoolCombobox } from "@/shared/ui/school-combobox";
import { SteadyLabel } from "@/shared/ui/steady-label";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";

type ListKind = "events" | "positions";

/** A member's list, events or club positions, under the site's listing header. It opens on the offer they said they are after. */
export function CareerList({ offer }: { offer: ApiPremiumResponse }) {
  const { t } = useTranslation();
  const [field, chooseField] = useCareerField();
  const [kind, setKind] = useState<ListKind>("events");
  const [filters, setFilters] = useState<CareerFilters>(() => ({ ...NO_CAREER_FILTERS, topic: fieldTopic(field) }));
  // Their own field leads the row, where a phone shows it too, and stays there while they try others.
  const [ownTopic] = useState(filters.topic);
  const [typed, setTyped] = useState("");
  const events = useCareerEvents(offer.access, filters, kind === "events");
  const positions = useCareerPositions(offer.access, filters, kind === "positions");
  const total = (kind === "events" ? events : positions).data?.pages[0]?.total ?? null;

  const update = (change: Partial<CareerFilters>) => setFilters((current) => ({ ...current, ...change }));
  const pickTopic = (topic: string | null) => {
    chooseField(readCareerField(topic) ?? "all");
    update({ topic });
  };
  const reset = () => {
    setTyped("");
    chooseField("all");
    setFilters(NO_CAREER_FILTERS);
  };
  const filterCount = [filters.topic, filters.school, filters.online, filters.open].filter(Boolean).length;
  const topics = careerTopics(kind === "events" ? offer.counts.events_by_topic : offer.counts.positions_by_topic);
  const topicButton = (topic: (typeof topics)[number]) => (
    <Button
      key={topic}
      activation="click"
      size="sm"
      variant={filters.topic === topic ? "primary" : "outline"}
      aria-pressed={filters.topic === topic}
      onClick={() => pickTopic(filters.topic === topic ? null : topic)}
    >
      <SteadyLabel>{t(`premium.topics.${topic}`)}</SteadyLabel>
    </Button>
  );
  const onReset = filterCount > 0 || filters.search ? reset : undefined;

  return (
    <Stack gap={2}>
      <Stack direction="horizontal" align="center" justify="between" gap={3} wrap className="pt-5">
        <PageCountHeading count={total} label={t(`premium.list.${kind}`, { count: total ?? PLACEHOLDER_COUNT })} as="h2" />
        <Button asChild variant="outline" size="sm">
          <NextLink href={profileTabPath(SETTINGS_TABS.BILLING)}>
            <CreditCard aria-hidden="true" />
            {t("premium.billing.tab")}
          </NextLink>
        </Button>
      </Stack>
      <PageHeader variant="listing" title={t("premium.name")} className="pt-2">
        <Stack gap={3} className="sm:flex-row sm:items-center">
          <Tabs value={kind} onValueChange={(next) => { setKind(next as ListKind); reset(); }}>
            <TabsList aria-label={t("premium.name")}>
              <TabsTrigger value="events">{t("navigation.events")}</TabsTrigger>
              <TabsTrigger value="positions">{t("navigation.positions")}</TabsTrigger>
            </TabsList>
          </Tabs>
          <SubmittedSearchInput
            size="lg"
            value={typed}
            onChange={setTyped}
            onSubmit={() => update({ search: typed.trim() })}
            onClear={() => { setTyped(""); update({ search: "" }); }}
            placeholder={t("premium.list.searchPlaceholder")}
            submitLabel={t("common.search")}
            clearLabel={t("schools.clearSearch")}
          />
        </Stack>
        <FilterBar
          appliedQueryKey={JSON.stringify(filters)}
          refreshKey={kind}
          aria-label={t("premium.list.fields")}
          onReset={onReset}
          more={{ count: filterCount }}
        >
          {topics.filter((topic) => topic === ownTopic).map(topicButton)}
          <SchoolCombobox
            variant="field"
            triggerClassName="h-8 w-auto max-w-56 text-sm"
            allLabel={t("premium.list.allSchools")}
            value={filters.school}
            onChange={(school) => update({ school })}
          />
          {kind === "events" ? (["online", "open"] as const).map((filter) => (
            <Button
              key={filter}
              activation="click"
              size="sm"
              variant={filters[filter] ? "primary" : "outline"}
              aria-pressed={filters[filter]}
              onClick={() => update({ [filter]: !filters[filter] })}
            >
              {t(`premium.list.${filter}`)}
            </Button>
          )) : null}
          {topics.filter((topic) => topic !== ownTopic).map(topicButton)}
        </FilterBar>
      </PageHeader>
      {kind === "events"
        ? <CareerEventCards query={events} onReset={onReset} />
        : <CareerPositionCards query={positions} onReset={onReset} />}
    </Stack>
  );
}
