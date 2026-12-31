import { useState } from "react";
import NextLink from "next/link";
import { CreditCard } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CareerFilters } from "@/features/premium/api/premium.api";
import { CareerEventCards, CareerPositionCards } from "@/features/premium/components/CareerCards";
import { useCareerEvents, useCareerPositions } from "@/features/premium/hooks/usePremium";
import { topicsWithCounts } from "@/features/premium/lib/careerTopics";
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

const NO_FILTERS: CareerFilters = { topic: null, school: "", search: "", online: false, open: false };

/**
 * The career tier's list, events or club positions. A member gets the site's
 * listing header (search, schools and every filter); someone who has not joined
 * gets the fields alone, over the few cards the server lets everybody see.
 */
export function CareerList({ offer }: { offer: ApiPremiumResponse }) {
  const { t, i18n } = useTranslation();
  const member = offer.access === "member";
  const [kind, setKind] = useState<ListKind>("events");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [typed, setTyped] = useState("");
  const events = useCareerEvents(offer.access, filters, kind === "events");
  const positions = useCareerPositions(offer.access, filters, kind === "positions");
  const total = (kind === "events" ? events : positions).data?.pages[0]?.total ?? null;

  const update = (change: Partial<CareerFilters>) => setFilters((current) => ({ ...current, ...change }));
  const reset = () => {
    setTyped("");
    setFilters(NO_FILTERS);
  };
  const filterCount = [filters.topic, filters.school, filters.online, filters.open].filter(Boolean).length;
  const onReset = filterCount > 0 || filters.search ? reset : undefined;

  const eventCounts = Object.fromEntries(Object.entries(offer.counts.events_by_topic).map(([topic, { total }]) => [topic, total]));
  const topics = topicsWithCounts(kind === "events" ? eventCounts : offer.counts.positions_by_topic);
  const topicChips = topics.map(({ topic, count }) => (
    <Button
      key={topic}
      activation="click"
      size="sm"
      variant={filters.topic === topic ? "primary" : "outline"}
      aria-pressed={filters.topic === topic}
      onClick={() => update({ topic: filters.topic === topic ? null : topic })}
    >
      <SteadyLabel>{t(`premium.topics.${topic}`)}</SteadyLabel>
      {/* A member's other filters would make these numbers wrong. */}
      {member ? null : <span className="tabular-nums opacity-60">{count.toLocaleString(i18n.language)}</span>}
    </Button>
  ));
  const eventChips = (["online", "open"] as const).map((filter) => (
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
  ));

  const heading = (
    <PageCountHeading count={total} label={t(`premium.list.${kind}`, { count: total ?? PLACEHOLDER_COUNT })} as="h2" />
  );
  const kinds = (
    <Tabs value={kind} onValueChange={(next) => { setKind(next as ListKind); reset(); }}>
      <TabsList aria-label={t("premium.name")}>
        <TabsTrigger value="events">{t("navigation.events")}</TabsTrigger>
        <TabsTrigger value="positions">{t("navigation.positions")}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
  const filterBar = (
    <FilterBar
      appliedQueryKey={JSON.stringify(filters)}
      refreshKey={kind}
      aria-label={t("premium.list.fields")}
      onReset={onReset}
      more={{ count: filterCount }}
    >
      {member ? [
        <SchoolCombobox
          key="school"
          variant="field"
          triggerClassName="h-8 w-auto max-w-56 text-sm"
          allLabel={t("premium.list.allSchools")}
          value={filters.school}
          onChange={(school) => update({ school })}
        />,
        ...(kind === "events" ? eventChips : []),
      ] : null}
      {topicChips}
    </FilterBar>
  );
  const cards = kind === "events"
    ? <CareerEventCards offer={offer} query={events} onReset={onReset} />
    : <CareerPositionCards offer={offer} query={positions} onReset={onReset} />;

  if (!member) {
    return (
      <Stack gap={4}>
        <Stack direction="horizontal" align="center" justify="between" gap={3} wrap>
          {heading}
          {kinds}
        </Stack>
        {filterBar}
        {cards}
      </Stack>
    );
  }
  return (
    <Stack gap={2}>
      <Stack direction="horizontal" align="center" justify="between" gap={3} wrap className="pt-5">
        {heading}
        <Button asChild variant="outline" size="sm">
          <NextLink href={profileTabPath(SETTINGS_TABS.BILLING)}>
            <CreditCard aria-hidden="true" />
            {t("premium.billing.tab")}
          </NextLink>
        </Button>
      </Stack>
      <PageHeader variant="listing" title={t("premium.name")} className="pt-2">
        <Stack gap={3} className="sm:flex-row sm:items-center">
          {kinds}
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
        {filterBar}
      </PageHeader>
      {cards}
    </Stack>
  );
}
