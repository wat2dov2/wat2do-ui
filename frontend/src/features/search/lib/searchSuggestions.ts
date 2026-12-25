import { isInHostScope, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { soonestEvents } from "@/features/events/lib/eventHighlights";
import type { Event, EventHostScope } from "@/shared/types";
import { foldText } from "@/shared/utils/string";

/** The most suggestions the search box lists at once. */
const MAX_SUGGESTIONS = 6;
/** How many featured events show before anything is typed. */
const MAX_FEATURED = 3;

/** An event with the words it is found by. */
interface FindableEvent {
  event: Event;
  words: string[];
}

/** A title's words, or a query's, compared without accents, capitals or punctuation. */
function titleWords(title: string): string[] {
  return foldText(title).replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The events still on that the reader's host choice lists, soonest first. */
export function findableEvents(events: readonly Event[], nowMs: number, scope: EventHostScope, nonClubs: NonClubHosts | null): FindableEvent[] {
  return soonestEvents(events, nowMs)
    .filter(({ event }) => isInHostScope(event, scope, nonClubs))
    .map(({ event }) => ({ event, words: titleWords(event.title) }));
}

/**
 * The events that match the typed words: each one starts a word of the title.
 * Titles that start with the first typed word come first; the rest keep their order.
 */
function matches(findable: readonly FindableEvent[], typed: readonly string[]): Event[] {
  const found = findable.filter(({ words }) => typed.every(start => words.some(word => word.startsWith(start))));
  const leads = ({ words }: FindableEvent) => words[0]!.startsWith(typed[0]!);
  return [...found.filter(leads), ...found.filter(entry => !leads(entry))].map(({ event }) => event);
}

/** The events suggested for what is typed. Before anything is, the soonest featured ones. */
export function suggestFor(query: string, findable: readonly FindableEvent[]): Event[] {
  const typed = titleWords(query);
  if (typed.length > 0) return matches(findable, typed).slice(0, MAX_SUGGESTIONS);
  if (query.trim()) return [];
  return findable.map(({ event }) => event).filter(event => event.featured === true).slice(0, MAX_FEATURED);
}
