"use client";

import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Trans, useTranslation } from "react-i18next";

import { prefetchPublicPage } from "@/app/hooks/useAppNavigation";
import { SITE_BANNER_HEIGHT_PROPERTY, SITE_BANNER_SLOT, siteBannerHeight } from "@/app/siteBannerHeight";
import { EXAM_DESTRESS_SEASON } from "@/features/events/lib/examSeasonBanner";
import type { PartnerEventLink } from "@/features/events/lib/partnerEventBanner";
import type { TermStart } from "@/features/events/lib/termStartBanner";
import { EMPTY_FILTER_STATE } from "@/features/search/api/filterService";
import { useSearchStore } from "@/features/search/store/search.store";
import { ROUTES } from "@/shared/constants/routes";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { Link } from "@/shared/ui/link";
import { formatCalendarDay, formatOccurrence, type Occurrence } from "@/shared/utils/date";

/** The strip shows on the browse pages only, never over a detail page, a form or a chromeless flow. */
const BANNER_ROUTES = new Set<string>([ROUTES.EVENTS, ROUTES.CLUBS, ROUTES.POSITIONS]);

/**
 * What the strip says: the site-wide announcement, a partner business's next
 * event at this school, good luck to the school's students on their exams, when
 * their next term starts, or a happy new year.
 */
export type SiteBannerContent =
  | {
      kind: "announcement";
      messageTranslationKey: string;
      ctaLabelTranslationKey: string;
      schoolName?: string | null;
    }
  | {
      kind: "partnerEvent";
      partnerName: string;
      discountPercent: number;
      discountCode: string;
      /** The venue's own name, or null when the event names none to show. */
      venue: string | null;
      occurrence: Occurrence;
      /** The school's clock, which the rest of its site shows event times in. */
      timeZone: string;
      /** What the partner's name and the call to action open. */
      linksTo: PartnerEventLink["kind"];
    }
  | {
      /** No school name: the strip says it on the school's own site (Tony, 2026-12-12). */
      kind: "examSeason";
    }
  | ({ kind: "termStart" } & TermStart)
  | {
      kind: "newYear";
      /** The school's next term, named after the greeting, or null when none is due or known. */
      termStart: TermStart | null;
    };

interface SiteBannerStripProps {
  content: SiteBannerContent;
  ctaHref: string;
}

/**
 * The strip's words in the visitor's language, with a partner's name inside
 * `nameLink`, or null while an announcement's copy is missing.
 */
function useStripCopy(
  content: SiteBannerContent,
  nameLink: ReactElement,
): { message: ReactNode; ctaLabel: string } | null {
  const { t, i18n } = useTranslation();
  const pageClock = usePageClock();
  if (content.kind === "announcement") {
    // A stale banner snapshot must not expose untranslated internal keys.
    if (!i18n.exists(content.messageTranslationKey) || !i18n.exists(content.ctaLabelTranslationKey)) {
      return null;
    }
    return {
      message: t(content.messageTranslationKey, {
        schoolName: content.schoolName?.trim() || t("siteBanner.localUniversity"),
      }),
      ctaLabel: t(content.ctaLabelTranslationKey),
    };
  }
  if (content.kind === "examSeason") {
    return {
      message: t("siteBanner.examSeason.message"),
      ctaLabel: t("siteBanner.examSeason.cta"),
    };
  }
  if (content.kind === "termStart" || content.kind === "newYear") {
    const termStart = content.kind === "newYear" ? content.termStart : content;
    const sentences = [
      content.kind === "newYear" && t("siteBanner.newYear"),
      termStart &&
        t(`siteBanner.termStart.${termStart.term}`, {
          date: formatCalendarDay(termStart.firstDay, i18n.language, { year: undefined }),
        }),
    ];
    return {
      message: sentences.filter(Boolean).join(" "),
      ctaLabel: t("notFound.browseClubs"),
    };
  }
  const values = {
    partner: content.partnerName,
    when: formatOccurrence(content.occurrence, content.timeZone, i18n.language, new Date(pageClock())),
    discount: new Intl.NumberFormat(i18n.language, { style: "percent" }).format(
      content.discountPercent / 100,
    ),
    code: content.discountCode,
  };
  return {
    // The values are escaped while Trans reads the copy's tags, so a venue
    // taken from a post can never add markup, and unescaped again for display.
    message: (
      <Trans
        t={t}
        i18nKey={content.venue ? "siteBanner.partnerEvent.message" : "siteBanner.partnerEvent.messageWithoutVenue"}
        values={content.venue ? { ...values, venue: content.venue } : values}
        tOptions={{ interpolation: { escapeValue: true } }}
        shouldUnescape
        components={{ partnerLink: nameLink }}
      />
    ),
    ctaLabel:
      content.linksTo === "instagramPost"
        ? t("siteBanner.partnerEvent.cta")
        : t("siteBanner.partnerEvent.ctaWithoutPost"),
  };
}

/**
 * Opens the events page on its exam de-stress events alone, as the landing
 * page's Free food chip does with its filter. The events page drops the filter
 * again while the school has no such event to come, leaving its full list.
 */
function showExamDestressEvents() {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, campusSeasonIds: [EXAM_DESTRESS_SEASON] });
}

interface StripLinkProps {
  href: string;
  /** A post on Instagram, which opens in a new tab like every link off the site. */
  offSite: boolean;
  /** What following the link sets up on the page it opens, such as that page's filters. */
  onClick?: () => void;
  children?: ReactNode;
}

/** One of the strip's links; a page here is warmed as soon as the visitor reaches for it. */
function StripLink({ href, offSite, onClick, children }: StripLinkProps) {
  const router = useRouter();
  const warm = () => prefetchPublicPage(router, href);
  return (
    <Link
      variant="announcement"
      href={href}
      prefetch={false}
      onClick={onClick}
      {...(offSite
        ? { target: "_blank", rel: "noopener noreferrer" }
        : { onPointerEnter: warm, onFocus: warm, onTouchStart: warm })}
    >
      {children}
    </Link>
  );
}

/** The persistent announcement strip, with navigation offset by its measured height. */
export function SiteBannerStrip({ content, ctaHref }: SiteBannerStripProps) {
  const pathname = usePathname();
  const strip = useRef<HTMLDivElement>(null);
  const offSite = content.kind === "partnerEvent" && content.linksTo === "instagramPost";
  const stripCopy = useStripCopy(content, <StripLink href={ctaHref} offSite={offSite} />);
  const copy = BANNER_ROUTES.has(pathname.replace(/\/$/, "") || "/") ? stripCopy : null;
  const isVisible = copy !== null;

  useLayoutEffect(() => {
    if (!isVisible || !strip.current) return;
    const element = strip.current;
    const root = document.documentElement;
    const measure = () => {
      root.style.setProperty(SITE_BANNER_HEIGHT_PROPERTY, siteBannerHeight(element));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty(SITE_BANNER_HEIGHT_PROPERTY);
    };
  }, [isVisible]);

  if (!copy) return null;

  return (
    <div
      ref={strip}
      data-slot={SITE_BANNER_SLOT}
      className="fixed inset-x-0 top-0 z-nav border-b border-border bg-surface px-4 py-2 text-center text-xs leading-relaxed text-foreground sm:text-sm"
    >
      <p>
        {copy.message}{" "}
        <StripLink
          href={ctaHref}
          offSite={offSite}
          onClick={content.kind === "examSeason" ? showExamDestressEvents : undefined}
        >
          {copy.ctaLabel}
        </StripLink>
      </p>
    </div>
  );
}
