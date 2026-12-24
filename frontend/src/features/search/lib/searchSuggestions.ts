import { sortClubsByEvents } from "@/features/clubs/api/clubService";
import { isClubInHostScope, isInHostScope, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { soonestEvents } from "@/features/events/lib/eventHighlights";
import type { Club, Event, EventHostScope } from "@/shared/types";
import { foldText } from "@/shared/utils/string";

/** The most suggestions the search box lists at once. */
const MAX_SUGGESTIONS = 6;
/** Of those, how many clubs always get when they match, however many events do. */
const CLUB_PLACES = 2;
/** How many featured events show before anything is typed. */
const MAX_FEATURED = 3;

/** An event or club with the words it is found by. */
interface Findable<T> {
  item: T;
  words: string[];
}

export interface Suggestions {
  events: Event[];
  clubs: Club[];
}

/** A name's words, or a query's, compared without accents, capitals or punctuation. */
function nameWords(name: string): string[] {
  return foldText(name).replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The events still on that the reader's host choice lists, soonest first. */
export function findableEvents(events: readonly Event[], nowMs: number, scope: EventHostScope, nonClubs: NonClubHosts | null): Findable<Event>[] {
  return soonestEvents(events, nowMs)
    .filter(({ event }) => isInHostScope(event, scope, nonClubs))
    .map(({ event }) => ({ item: event, words: nameWords(event.title) }));
}

/** The clubs the reader's host choice lists, in the directory's order: most events first. */
export function findableClubs(clubs: readonly Club[], scope: EventHostScope, nonClubs: NonClubHosts | null): Findable<Club>[] {
  return sortClubsByEvents(clubs.filter(club => isClubInHostScope(club.id, scope, nonClubs)))
    .map(club => ({ item: club, words: nameWords(club.club_name) }));
}

/**
 * What matches the typed words: each one starts a word of the name. Names that
 * start with the first typed word come first; the rest keep their order.
 */
function matches<T>(findable: readonly Findable<T>[], typed: readonly string[]): T[] {
  const found = findable.filter(({ words }) => typed.every(start => words.some(word => word.startsWith(start))));
  const leads = ({ words }: Findable<T>) => words[0]!.startsWith(typed[0]!);
  return [...found.filter(leads), ...found.filter(entry => !leads(entry))].map(({ item }) => item);
}

/** The suggestions for what is typed: events, then clubs. Before anything is, the soonest featured events. */
export function suggestFor(query: string, events: readonly Findable<Event>[], clubs: readonly Findable<Club>[]): Suggestions {
  const typed = nameWords(query);
  if (typed.length === 0) {
    const featured = events.map(({ item }) => item).filter(event => event.featured === true);
    return { events: query.trim() ? [] : featured.slice(0, MAX_FEATURED), clubs: [] };
  }
  const foundClubs = matches(clubs, typed);
  const shownEvents = matches(events, typed).slice(0, MAX_SUGGESTIONS - Math.min(foundClubs.length, CLUB_PLACES));
  return { events: shownEvents, clubs: foundClubs.slice(0, MAX_SUGGESTIONS - shownEvents.length) };
}
