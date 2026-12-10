"use client";

import { useTranslation } from "react-i18next";
import { groupSchoolsByRegion } from "@/shared/campus/campusLocations";
import { ROUTES } from "@/shared/constants/routes";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Container, FormGrid, PageHeader, Section, Stack } from "@/shared/layout";
import { buildSchoolListIntro, getSchoolCanonicalUrl } from "@/shared/lib/seo";
import { Link } from "@/shared/ui/link";

/**
 * Every live campus by province or state, each linking its school's events
 * page by that page's own title ("University of Waterloo events",
 * "Événements de l'Université de Montréal"). Served on wat2do.io, it is the
 * one page that links every school's site.
 */
export function SchoolsPage() {
  const { t } = useTranslation();
  const { schools } = useSchoolDirectory();

  return (
    <Container size="md">
      <Stack gap={8}>
        <PageHeader title={t("contact.schools.title")} description={t("contact.schools.description")} />
        {groupSchoolsByRegion(schools).map((region) => (
          <Section key={region.name} variant="divided" title={region.name}>
            <FormGrid as="ul" columns="gallery">
              {region.schools.map((school) => (
                <li key={school.slug}>
                  <Link href={getSchoolCanonicalUrl(school.slug, ROUTES.EVENTS)}>
                    {buildSchoolListIntro("events", school.slug, school).heading}
                  </Link>
                </li>
              ))}
            </FormGrid>
          </Section>
        ))}
      </Stack>
    </Container>
  );
}
