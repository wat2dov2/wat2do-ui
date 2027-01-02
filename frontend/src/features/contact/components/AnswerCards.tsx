import { usePathname } from "next/navigation";
import NextLink from "next/link";
import { BadgeCheck, CalendarPlus, Instagram, List } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { ClubTile } from "@/features/clubs/components/ClubTile";
import { useListTotal } from "@/features/contact/hooks/useListTotal";
import { placeCard, type PlaceReader } from "@/features/contact/lib/places";
import type { SiteMessageAnswer, SiteMessageCards, SiteMessageList, SiteMessagePlace } from "@/features/contact/lib/siteMessage";
import { describeList, listLink } from "@/features/contact/lib/siteLists";
import { CampusPicture } from "@/features/events/components/CampusPicture";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { clubPagePath, ROUTES } from "@/shared/constants/routes";
import { getCurrentSchool } from "@/shared/constants/schools";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Button } from "@/shared/ui/button";
import { Item, ItemContent, ItemDescription, ItemFooter, ItemMedia, ItemRow, ItemSteps, ItemTitle } from "@/shared/ui/item";
import { LanguageSelector } from "@/shared/ui/language-selector";
import { IconTile } from "@/shared/ui/tile";
import { formatOccurrence, schoolCalendarDate } from "@/shared/utils/date";
import { translateCategory } from "@/shared/utils/event";
import { normalizeInstagramHandle } from "@/shared/utils/url";

/** A club the answer names: its picture, kind and next event. The row opens its page, the button its Instagram. */
function ClubCard({ card: { club, next_event: nextEvent }, onFollow }: { card: SiteMessageCards["clubs"][number]; onFollow: () => void }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const handle = normalizeInstagramHandle(club.ig);
  const category = club.categories?.[0];
  const next = nextEvent && `${nextEvent.title} · ${formatOccurrence(nextEvent, getSchoolTimezone(club.school), i18n.language)}`;
  return (
    <ItemRow
      variant="card"
      size="xs"
      media={<ClubTile club={club} size="lg" />}
      title={<span className="line-clamp-2">{club.club_name}</span>}
      facts={[
        category ? translateCategory(category, t) : handle && `@${handle}`,
        next && <span className="line-clamp-2">{t("siteMessage.nextEvent", { event: `\u2068${next}\u2069` })}</span>,
      ].filter(Boolean)}
      target={{ href: clubPagePath(club.id), onFollow }}
      actions={handle ? (
        <Button asChild variant="ghost" size="icon-sm">
          <a href={`https://www.instagram.com/${handle}/`} target="_blank" rel="noopener noreferrer" aria-label={`@${handle}`}>
            <Instagram />
          </a>
        </Button>
      ) : undefined}
    />
  );
}

/**
 * A list of the site, opened with the search and filters of `list`. Its number
 * is the page's own, so a list that would open empty, or with nothing more than
 * the `shown` cards above it, is not offered.
 */
function ListRow({ list, shown, reader, onFollow }: { list: SiteMessageList; shown: number; reader: PlaceReader; onFollow: () => void }) {
  const { t, i18n } = useTranslation();
  const { school, today } = reader;
  const total = useListTotal(list, school, today);
  if (total !== null && total <= shown) return null;
  const { href, prepare } = listLink(list, school, today);
  const [listing, ...filters] = describeList(list, today, t, i18n.language);
  // The second line is there from the start, so the number comes in without moving anything.
  const [title, facts] = total === null
    ? [listing, filters.join(" · ") || "\u00a0"]
    : [t("profile.showAll", { count: total }), [listing, ...filters].join(" · ")];
  return (
    <ItemRow
      variant="card"
      size="xs"
      media={<IconTile icon={List} />}
      title={title}
      facts={[<span key="facts" className="line-clamp-2">{facts}</span>]}
      target={{
        href,
        onFollow: () => {
          prepare();
          onFollow();
        },
      }}
    />
  );
}

/** The event a visitor told us about, as the team has it now, and the way to add its poster. */
function NotedEvent({ event, onFollow }: { event: NonNullable<SiteMessageCards["noted"]>; onFollow: () => void }) {
  const { t } = useTranslation();
  const facts = [[event.date, event.time].filter(Boolean).join(", "), event.place].filter(Boolean);
  return (
    <Item variant="card" size="xs">
      <ItemMedia><IconTile icon={CalendarPlus} /></ItemMedia>
      <ItemContent>
        <ItemTitle><span dir="auto" className="line-clamp-2">{event.name}</span></ItemTitle>
        <ItemDescription length="lines">
          {facts.map((fact) => <span key={fact} dir="auto">{fact}</span>)}
          <span className="text-success">
            <BadgeCheck aria-hidden="true" className="me-1 inline size-4 align-text-bottom" />
            {t("siteMessage.noted")}
          </span>
        </ItemDescription>
      </ItemContent>
      <ItemFooter>
        <Button asChild variant="outline" size="sm">
          <NextLink href={ROUTES.EVENT_SUBMIT} onClick={onFollow}>{t("siteMessage.addPoster")}</NextLink>
        </Button>
      </ItemFooter>
    </Item>
  );
}

/** A place on the site: a row that opens it, or its steps with the button that starts them. */
function PlaceRow({ place, clubs, reader, onFollow }: { place: SiteMessagePlace; clubs: SiteMessageCards["clubs"]; reader: PlaceReader; onFollow: () => void }) {
  const { t } = useTranslation();
  const card = placeCard(place, reader, t, clubs);
  if (!card) return null;
  const media = <IconTile icon={card.icon} />;
  if (card.kind === "language") {
    return <ItemRow variant="card" size="xs" media={media} title={card.title} target={null} actions={<LanguageSelector />} />;
  }
  const follow = () => {
    card.prepare?.();
    onFollow();
  };
  if (card.kind === "link") {
    return (
      <ItemRow
        variant="card"
        size="xs"
        cover={place === "map" && hasCampusWorld(reader.school) ? <CampusPicture school={reader.school} /> : undefined}
        media={media}
        title={card.title}
        description={card.line}
        target={{ href: card.href, newTab: card.newTab, onFollow: follow }}
      />
    );
  }
  return (
    <Item variant="card" size="xs">
      <ItemMedia>{media}</ItemMedia>
      <ItemContent><ItemTitle>{card.title}</ItemTitle></ItemContent>
      <ItemSteps steps={card.steps} />
      <ItemFooter>
        <Button asChild size="sm"><NextLink href={card.href} onClick={follow}>{card.action}</NextLink></Button>
      </ItemFooter>
    </Item>
  );
}

/** What an answer shows under its events and roles, each opening exactly what it names. */
export function AnswerCards({ answer: { cards, events, positions }, onFollow }: { answer: SiteMessageAnswer; onFollow: () => void }) {
  const school = getCurrentSchool();
  const path = usePathname();
  const pageClock = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const { isAuthenticated, hasClub } = useAuthState();
  const today = schoolCalendarDate(pageClock(), getSchoolTimezone(school)).toISOString().slice(0, 10);
  const reader: PlaceReader = { school, today, path, signedIn: isAuthenticated, hasClub };
  const shown = { events: events.length, clubs: cards.clubs.length, roles: positions.length };

  return (
    <>
      {cards.clubs.map((card) => <ClubCard key={`club-${card.club.id}`} card={card} onFollow={onFollow} />)}
      {cards.lists.map((list) => <ListRow key={`list-${list.in}`} list={list} shown={shown[list.in]} reader={reader} onFollow={onFollow} />)}
      {cards.noted ? <NotedEvent event={cards.noted} onFollow={onFollow} /> : null}
      {cards.places.map((place) => <PlaceRow key={place} place={place} clubs={cards.clubs} reader={reader} onFollow={onFollow} />)}
    </>
  );
}
