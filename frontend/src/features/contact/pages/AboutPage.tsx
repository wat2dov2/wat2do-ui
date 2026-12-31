"use client";

import Image from "next/image";
import NextLink from "next/link";
import { ROUTES } from "@/shared/constants/routes";
import { EXTERNAL_LINKS } from "@/shared/constants/links";
import { Container, FormGrid, Section, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/ui/card";
import { Link } from "@/shared/ui/link";
import { useTranslation } from "react-i18next";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { floorCount } from "@/shared/utils/count";
import imgSlefLogo from "@/assets/slef_logo.png";
import type { SiteTotals } from "@/features/contact/api/siteTotals.server";
import { SchoolPhotoCarousel } from "@/features/contact/components/SchoolPhotoCarousel";
import { ContactForm } from "@/features/contact/components/ContactForm";

const FEATURES = ["schools", "discover", "positions", "clubs", "submit", "account"] as const;

/** Holds the sentence's place while the totals load, with as many digits as the real ones have. */
const PLACEHOLDER_TOTALS: SiteTotals = { events: 10_000, groups: 10_000 };

interface AboutPageProps {
  /** Null when they could not be read. */
  totals?: SiteTotals | null;
  isLoading?: boolean;
}

/** The story's last sentence, left out when a count is missing rather than reading zero. */
function CapturedTotals({ totals = null, isLoading = false }: AboutPageProps) {
  const { t, i18n } = useTranslation();
  const { schools } = useSchoolDirectory();
  const shown = isLoading ? PLACEHOLDER_TOTALS : totals;
  if (!shown || schools.length === 0) return null;
  return (
    <span className={isLoading ? "invisible" : undefined}>
      {t("contact.about.captured", {
        count: schools.length,
        events: floorCount(shown.events).toLocaleString(i18n.language),
        groups: floorCount(shown.groups).toLocaleString(i18n.language),
      })}
    </span>
  );
}

export function AboutPage({ totals, isLoading = false }: AboutPageProps) {
  const { t } = useTranslation();

  return (
    <Container size="sm">
      <Stack gap={12}>
        <SchoolPhotoCarousel isLoading={isLoading} />

        <Card>
          <CardHeader>
            <CardTitle>{t("contact.about.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Stack gap={4}>
              <CardDescription>{t("contact.about.summary")}</CardDescription>
              <CardDescription>
                {t("contact.about.origin")}
                <CapturedTotals totals={totals} isLoading={isLoading} />
              </CardDescription>
              <CardDescription>{t("contact.about.belief")}</CardDescription>
              <CardDescription>{t("contact.about.problem")}</CardDescription>
              <CardDescription>{t("contact.about.signature")}</CardDescription>
            </Stack>
          </CardContent>
        </Card>

        <Section title={t("contact.features.title")}>
          <FormGrid columns={2}>
            {FEATURES.map((feature) => (
              <Card key={feature}>
                <CardHeader>
                  <CardTitle>{t(`contact.features.${feature}.title`)}</CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription>
                    {t(`contact.features.${feature}.desc`)}
                  </CardDescription>
                </CardContent>
              </Card>
            ))}
          </FormGrid>
        </Section>

        <ContactForm />

        <Card>
          <CardHeader>
            <CardTitle>{t("contact.help.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Stack gap={4}>
              <CardDescription>{t("contact.help.description")}</CardDescription>
              <Stack direction="horizontal">
                <Button asChild>
                  <NextLink href={ROUTES.PROMOTE}>
                    {t("contact.help.action")}
                  </NextLink>
                </Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>

        <Card>
          <CardContent>
            <Stack gap={4}>
              <CardDescription>
                {t("contact.funding.text")}
                <Link
                  href={EXTERNAL_LINKS.SLEF_INFO}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("contact.funding.slef")}
                </Link>
                {t("contact.funding.wusa")}
              </CardDescription>
              <Image
                src={imgSlefLogo}
                alt={t("contact.funding.logoAlt")}
                width={228}
                height={128}
                className="h-28 select-none object-contain sm:h-32"
              />
            </Stack>
          </CardContent>
        </Card>

        <Stack direction="horizontal" gap={4} wrap>
          <Button asChild variant="outline">
            <NextLink href={ROUTES.EVENTS}>
              {t("contact.actions.browse")}
            </NextLink>
          </Button>
          <Button asChild variant="outline">
            <NextLink href={ROUTES.CLUBS}>
              {t("contact.actions.explore")}
            </NextLink>
          </Button>
        </Stack>
      </Stack>
    </Container>
  );
}
