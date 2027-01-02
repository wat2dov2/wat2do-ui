import { foldText } from "@/shared/utils/string";

/** Words most club names share: typed beside others, they do not say which club is meant. */
const CLUB_WORDS: ReadonlySet<string> = new Set(["club", "clubs", "society", "association"]);

/** A text ready to be searched: its letters and digits run together, and where each of its words starts. */
export interface SearchableText {
  letters: string;
  starts: number[];
}

/** Without accents, capitals, apostrophes or punctuation. */
export function searchableText(text: string): SearchableText {
  const starts: number[] = [];
  let letters = "";
  for (const word of foldText(text).replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    starts.push(letters.length);
    letters += word;
  }
  return { letters, starts };
}

/**
 * The words a reader typed. A hyphenated one stays whole, so "pre-med" finds
 * "Pre-Medical" and "Premed", and "club" counts only when nothing else is typed.
 */
export function searchTerms(query: string): string[] {
  const terms = query.split(/\s+/).map((word) => searchableText(word).letters).filter(Boolean);
  const telling = terms.filter((term) => !CLUB_WORDS.has(term));
  return telling.length > 0 ? telling : terms;
}

/** Whether each term starts a word in one of the texts. */
export function matchesTerms(terms: readonly string[], texts: readonly SearchableText[]): boolean {
  return terms.every((term) => texts.some(({ letters, starts }) => starts.some((start) => letters.startsWith(term, start))));
}

/**
 * Whether a text holds the letters inside one word, or across several from where
 * one starts: "Workshop if you can" holds "shop" and "workshopif", but not
 * "shopif". The server's twin is `holds_letters` (`rust/src/api/events/feed.rs`).
 */
function holdsLetters(text: string, letters: string): boolean {
  const words = foldText(text).split(/[^\p{L}\p{N}]+/u);
  const joined = words.join("");
  if (!joined.includes(letters)) return false;
  let start = 0;
  return words.some((word) => {
    const startsHere = joined.startsWith(letters, start);
    start += word.length;
    return startsHere || word.includes(letters);
  });
}

/**
 * What a search box finds: something whose names or texts hold the query as
 * typed (spaces, punctuation and a handle's "@" aside), or whose names together
 * hold a word starting with each typed one. An empty query finds
 * everything, an "@" alone nothing.
 */
export function textSearch(query: string): (names: readonly (string | null | undefined)[], texts?: readonly (string | null | undefined)[]) => boolean {
  const phrase = foldText(query).trim().replace(/^@+/, "");
  const { letters } = searchableText(phrase);
  const terms = searchTerms(phrase);
  return (names, texts = []) => {
    if (!query.trim()) return true;
    if (!phrase) return false;
    const holdsPhrase = [...names, ...texts].some((text) =>
      text && (letters ? holdsLetters(text, letters) : foldText(text).includes(phrase)));
    return holdsPhrase || (terms.length > 0 && matchesTerms(terms, names.map((name) => searchableText(name ?? ""))));
  };
}
