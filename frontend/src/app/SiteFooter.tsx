"use client";

import Image from "next/image";
import { usePathname } from "next/navigation";
import navLogo from "@/assets/wat2do-logo-nav.webp";
import { useTranslation } from "react-i18next";
import { useRequestSchool } from "@/app/client-providers";
import { SUBMISSION_FORMS } from "@/app/TopNav";
import { EventPixelMosaic } from "@/features/landing/components/EventPixelMosaic";
import { nearbySchools } from "@/shared/campus/campusLocations";
import { EXTERNAL_LINKS, schoolInstagramHandle, schoolInstagramUrl } from "@/shared/constants/links";
import { ROUTES } from "@/shared/constants/routes";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Container, PageBleed, Stack } from "@/shared/layout";
import { getBrandCanonicalUrl, getSchoolCanonicalUrl } from "@/shared/lib/seo";
import { Link } from "@/shared/ui/link";

/** How many nearby campuses the footer links, after the hub of every campus. */
const NEARBY_CAMPUS_LINKS = 4;

const FOOTER_LINK_GROUPS = [
  {
    labelKey: "footer.explore",
    links: [
      { labelKey: "navigation.events", href: ROUTES.EVENTS },
      { labelKey: "navigation.clubs", href: ROUTES.CLUBS },
      { labelKey: "navigation.positions", href: ROUTES.POSITIONS },
      ...SUBMISSION_FORMS,
    ],
  },
  {
    labelKey: "footer.company",
    links: [
      { labelKey: "navigation.about", href: ROUTES.ABOUT },
      { labelKey: "footer.promote", href: ROUTES.PROMOTE },
      { labelKey: "footer.supportLocal", href: ROUTES.SUPPORT_LOCAL },
      { labelKey: "footer.dataPolicy", href: ROUTES.DATA_POLICY },
    ],
  },
] as const;

interface FooterLinkGroupProps {
  id: string;
  title: string;
  links: readonly { label: string; href: string }[];
}

function FooterLinkGroup({ id, title, links }: FooterLinkGroupProps) {
  return (
    <nav aria-labelledby={id}>
      <Stack gap={4}>
        <p id={id} className="text-sm font-semibold text-foreground">
          {title}
        </p>
        <Stack as="ul" gap={3}>
          {links.map((link) => (
            <li key={link.href}>
              <Link variant="subtle" href={link.href}>
                {link.label}
              </Link>
            </li>
          ))}
        </Stack>
      </Stack>
    </nav>
  );
}

/**
 * The close to every scrolling page, edge to edge and always dark, over the
 * landing page's mosaic of scraped posters: the goose beside this school's
 * Instagram handle with its social links beneath, the link columns on the
 * right, and the tagline and fine print below one rule. The events page has
 * none (Tony 12-07): its list keeps loading as you scroll.
 * The Campuses column links the hub of every campus and the campuses nearest
 * this one, so a crawler that reaches one school's site finds every other.
 */
export function SiteFooter() {
  const pathname = usePathname();
  const { t } = useTranslation();
  const school = useRequestSchool();
  const { schools } = useSchoolDirectory();
  const pageClock = usePageClock();
  const handle = schoolInstagramHandle(school);
  const instagramHref = schoolInstagramUrl(school);
  const socials = [
    { label: "Instagram", href: instagramHref },
    { label: "LinkedIn", href: EXTERNAL_LINKS.LINKEDIN },
  ];

  if (pathname === ROUTES.EVENTS) return null;

  const linkGroups = [
    ...FOOTER_LINK_GROUPS.map((group) => ({
      id: `footer-${group.labelKey}`,
      title: t(group.labelKey),
      links: group.links.map((link) => ({ label: t(link.labelKey), href: link.href })),
    })),
    {
      id: "footer-campuses",
      title: t("footer.campuses"),
      links: [
        { label: t("footer.allCampuses"), href: getBrandCanonicalUrl(ROUTES.SCHOOLS) },
        ...nearbySchools(school, schools, NEARBY_CAMPUS_LINKS).map((nearby) => ({
          label: nearby.name,
          href: getSchoolCanonicalUrl(nearby.slug, ROUTES.EVENTS),
        })),
      ],
    },
  ];

  return (
    // `dark` gives the footer the dark theme's tokens whatever the page's theme.
    <footer data-slot="site-footer" className="dark mt-16 sm:mt-24">
      <PageBleed className="overflow-hidden bg-surface text-foreground">
        <EventPixelMosaic />
        {/* The mosaic rises out of the band from the top, so its links sit on a calm surface. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-linear-to-b from-surface via-surface/70 to-surface/30" />
        <Container size="lg" className="relative px-2 sm:px-4">
          {/* The handle sits beside the three link columns only once both fit; until then it leads above them. */}
          <div className="grid gap-12 py-12 sm:py-16 lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-24">
            <Stack gap={4}>
              <Stack direction="horizontal" gap={2} align="center">
                <Image
                  alt={t("common.logo")}
                  width={34}
                  height={24}
                  className="h-6 w-[34px] select-none object-contain"
                  src={navLogo}
                />
                <Link
                  dir="auto"
                  href={instagramHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="navigation"
                  className="text-lg font-semibold tracking-tight text-foreground underline-offset-4 hover:underline"
                >
                  @{handle}
                </Link>
              </Stack>
              <nav aria-label={t("footer.social")}>
                <Stack direction="horizontal" gap={6} align="center">
                  {socials.map((social) => (
                    <Link key={social.label} variant="subtle" href={social.href} target="_blank" rel="noopener noreferrer">
                      {social.label}
                    </Link>
                  ))}
                </Stack>
              </nav>
            </Stack>

            <div className="grid grid-cols-2 gap-x-16 gap-y-10 sm:grid-cols-3 xl:gap-x-24">
              {linkGroups.map((group) => (
                <FooterLinkGroup key={group.id} {...group} />
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2 border-t border-border py-6 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <p className="text-pretty">{t("footer.tagline")}</p>
            <p className="tabular-nums">
              {/* The server's own year is UTC's, so the browser reads the same one. */}
              {t("footer.copyright", { year: new Date(pageClock()).getUTCFullYear() })}
              <span aria-hidden="true"> · </span>
              {t("footer.madeBy")}
            </p>
          </div>
        </Container>
      </PageBleed>
    </footer>
  );
}
