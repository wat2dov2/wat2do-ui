import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SchoolSummary } from "@/shared/api/schools.api";
import { campusAddress } from "@/shared/campus/campusAddresses";
import { ROUTES } from "@/shared/constants/routes";
import { FormGrid, Stack } from "@/shared/layout";
import { searchSchools } from "@/shared/lib/schoolSearch";
import { getSchoolCanonicalUrl } from "@/shared/lib/seo";
import { Button } from "@/shared/ui/button";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { SchoolIcon } from "@/shared/ui/school-icon";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";

const schoolEventsUrl = (school: string) => getSchoolCanonicalUrl(school, ROUTES.EVENTS);

function SchoolCard({ school }: { school: SchoolSummary }) {
  const region = campusAddress(school.slug)?.addressRegion;
  return (
    <Item asChild variant="outline" size="sm" className="h-full">
      <a href={schoolEventsUrl(school.slug)}>
        {/* Beside the middle of the text, which one or two lines of name move. */}
        <SchoolIcon school={school.slug} size="md" />
        <ItemContent>
          <ItemTitle>{school.name}</ItemTitle>
          <ItemDescription>{region ? `${school.city}, ${region}` : school.city}</ItemDescription>
        </ItemContent>
      </a>
    </Item>
  );
}

/**
 * Every school given as a card that opens its events, narrowed as the reader
 * types a name, a nickname ("uoft", "ryerson") or a city. Enter opens the
 * school once only one is left; with more, it puts a phone's keyboard away so
 * the cards under it show.
 */
export function SchoolPicker({ schools }: { schools: readonly SchoolSummary[] }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const matches = useMemo(() => searchSchools(schools, search), [schools, search]);
  const clearSearch = () => setSearch("");

  return (
    <Stack gap={4}>
      <SubmittedSearchInput
        value={search}
        onChange={setSearch}
        onSubmit={() => {
          const [only, another] = matches;
          if (only && !another) window.location.assign(schoolEventsUrl(only.slug));
          else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }}
        onClear={clearSearch}
        placeholder={t("schools.searchPlaceholder")}
        submitLabel={t("common.search")}
        clearLabel={t("schools.clearSearch")}
      />
      {matches.length > 0 ? (
        <FormGrid as="ul" columns="tiles">
          {matches.map((school) => (
            <li key={school.slug}>
              <SchoolCard school={school} />
            </li>
          ))}
        </FormGrid>
      ) : (
        <Stack role="status" direction="horizontal" align="center" justify="center" gap={2} wrap>
          <p className="text-sm text-muted-foreground">{t("schools.noSchoolFound")}</p>
          <Button variant="outline" size="sm" onClick={clearSearch}>
            {t("schools.clearSearch")}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}
