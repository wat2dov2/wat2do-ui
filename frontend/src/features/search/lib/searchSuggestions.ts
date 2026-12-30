import { isInHostScope, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { soonestEvents } from "@/features/events/lib/eventHighlights";
import type { Event, EventHostScope } from "@/shared/types";
import { matchesTerms, searchableText, searchTerms, type SearchableText } from "@/shared/utils/textSearch";

/** The most suggestions the search box lists at once. */
const MAX_SUGGESTIONS = 6;
/** How many featured events show before anything is typed. */
const MAX_FEATURED = 3;

/** An event with the texts it is found by. */
interface FindableEvent {
  event: Event;
  title: SearchableText;
  /** The clubs it is by: their names and Instagram handles. */
  clubs: SearchableText[];
}

/** The events still on that the reader's host choice lists, soonest first. */
export function findableEvents(events: readonly Event[], nowMs: number, scope: EventHostScope, nonClubs: NonClubHosts | null): FindableEvent[] {
  return soonestEvents(events, nowMs)
    .filter(({ event }) => isInHostScope(event, scope, nonClubs))
    .map(({ event }) => ({
      event,
      title: searchableText(event.title),
      clubs: [event.club, event.ig_handle, event.club_ig, ...(event.cohosts ?? []).flatMap((club) => [club.club_name, club.ig])]
        .map((name) => searchableText(name ?? "")),
    }));
}

/**
 * The events that match the typed words: each one starts a word of the title or
 * of a club it is by. Titles that start with the first typed word come first,
 * then the other titles that hold them all, then the events their clubs add;
 * each part keeps its order.
 */
function matches(findable: readonly FindableEvent[], typed: readonly string[]): Event[] {
  const found = findable.filter(({ title, clubs }) => matchesTerms(typed, [title, ...clubs]));
  const rank = ({ title }: FindableEvent) => !matchesTerms(typed, [title]) ? 2 : title.letters.startsWith(typed[0]!) ? 0 : 1;
  return [0, 1, 2].flatMap((part) => found.filter((entry) => rank(entry) === part)).map(({ event }) => event);
}

/** The events suggested for what is typed. Before anything is, the soonest featured ones. */
export function suggestFor(query: string, findable: readonly FindableEvent[]): Event[] {
  const typed = searchTerms(query);
  if (typed.length > 0) return matches(findable, typed).slice(0, MAX_SUGGESTIONS);
  if (query.trim()) return [];
  return findable.map(({ event }) => event).filter(event => event.featured === true).slice(0, MAX_FEATURED);
}
