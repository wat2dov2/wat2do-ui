import { matchesTerms, searchableText, searchTerms, type SearchableText } from "@/shared/utils/textSearch";

/** The most suggestions a search box lists at once. */
const MAX_SUGGESTIONS = 6;
/** How many show before anything is typed. */
const MAX_STARTERS = 3;

/** Something a search box can suggest, with the texts it is found by. */
export interface Findable<Item> {
  item: Item;
  name: SearchableText;
  /** Its other names, such as those of the clubs it is by and their Instagram handles. */
  others: SearchableText[];
}

export function findable<Item>(item: Item, name: string, others: readonly (string | null | undefined)[]): Findable<Item> {
  return { item, name: searchableText(name), others: others.map((other) => searchableText(other ?? "")) };
}

/**
 * The items that match the typed words: each one starts a word of the item's
 * name or of another of its texts. Names that start with the first typed word
 * come first, then the other names that hold them all, then the items their
 * other texts add; each part keeps its order.
 */
function matches<Item>(items: readonly Findable<Item>[], typed: readonly string[]): Item[] {
  const found = items.filter(({ name, others }) => matchesTerms(typed, [name, ...others]));
  const rank = ({ name }: Findable<Item>) => !matchesTerms(typed, [name]) ? 2 : name.letters.startsWith(typed[0]!) ? 0 : 1;
  return [0, 1, 2].flatMap((part) => found.filter((entry) => rank(entry) === part)).map(({ item }) => item);
}

/** What a search box suggests for `query`. Before anything is typed, the first `starters`. */
export function suggestFor<Item>(query: string, items: readonly Findable<Item>[], starters: readonly Item[]): Item[] {
  const typed = searchTerms(query);
  if (typed.length > 0) return matches(items, typed).slice(0, MAX_SUGGESTIONS);
  return query.trim() ? [] : starters.slice(0, MAX_STARTERS);
}
