import type { TFunction } from "i18next";

import { helpLines } from "@/features/contact/lib/help";
import { placeCard, type PlaceReader } from "@/features/contact/lib/places";
import type { SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import { eventShareLocale } from "@/features/events/lib/eventShareCard";
import { buildEventShareMessage } from "@/features/events/lib/eventShareText";
import { positionDeadlineLabel } from "@/features/positions/lib/positionDates";
import { clubPagePath, clubPositionsPath } from "@/shared/constants/routes";
import { getSchoolCanonicalUrl } from "@/shared/lib/seo";

interface AnswerTextVoice {
  reader: PlaceReader;
  getSchoolTimezone: (school?: string | null) => string;
  t: TFunction;
  language: string;
  now: number;
}

/**
 * An answer as text to paste elsewhere: Minnie's words, then a line for each
 * card, its link last, with dates that stay true when it is read later. A list
 * has no line, as no link carries the search its card sets up on the page, and
 * the language menu has nothing to open.
 */
export function answerText(
  { reply, events, positions, cards }: SiteMessageAnswer,
  { reader, getSchoolTimezone, t, language, now }: AnswerTextVoice,
): string {
  const locale = eventShareLocale(language);
  const onSite = (school: string | null | undefined, path: string) => getSchoolCanonicalUrl(school ?? reader.school, path);
  const lines = [
    ...helpLines(cards, t).map(({ title, reach }) => [title, reach]),
    ...events.map((event) => {
      const { title, facts, url } = buildEventShareMessage(
        event,
        { timeZone: getSchoolTimezone(event.school), locale, cancelledLabel: t("common.cancelled") },
        new Date(now),
      );
      return [title, ...facts, url];
    }),
    ...positions.map((position) => [
      position.title,
      position.club_name,
      positionDeadlineLabel(position, { t, locale, timeZone: getSchoolTimezone(position.school), now, inWords: false }),
      onSite(position.school, clubPositionsPath(position.club_id)),
    ]),
    ...cards.clubs.map(({ club }) => [club.club_name, onSite(club.school, clubPagePath(club.id))]),
    ...(cards.noted ? [[cards.noted.name, cards.noted.date, cards.noted.time, cards.noted.place]] : []),
    ...cards.places.flatMap((place) => {
      const card = placeCard(place, reader, t, cards.clubs);
      if (!card || card.kind === "language") return [];
      return [[card.title, card.href.startsWith("/") ? onSite(reader.school, card.href) : card.href]];
    }),
  ];
  return [reply, lines.map((line) => line.filter(Boolean).join(" · ")).join("\n")].filter(Boolean).join("\n\n");
}
