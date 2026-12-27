import type { SchoolSummary } from "@/shared/api/schools.api";
import { foldText } from "@/shared/utils/string";

type SearchableSchool = Pick<SchoolSummary, "slug" | "name" | "city" | "email_domains" | "other_names">;

/** The one-word names a school goes by: its address here, its other names and its email domains ("uwaterloo", "uw", "uwaterloo.ca"). */
function shortNames(school: SearchableSchool): string[] {
  const domains = school.email_domains ?? [];
  // "uottawa.ca" also answers to "uottawa".
  return [school.slug, ...(school.other_names ?? []), ...domains, ...domains.map((domain) => domain.split(".").at(-2) ?? "")]
    .filter(Boolean);
}

/** Everything a search for a school matches: its full name and its short ones. */
export function schoolSearchTerms(school: SearchableSchool): string[] {
  return [school.name, ...shortNames(school)];
}

/** Letters and digits alone, so "u of t", "U-of-T" and "uoft" read the same. */
function compact(text: string): string {
  return foldText(text).replace(/[^\p{L}\p{N}]/gu, "");
}

function words(text: string): string[] {
  return foldText(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** A match inside a word needs this many letters, or one letter would match every school. */
const MIN_INNER_MATCH_LETTERS = 3;

/** How a school matches what was typed, the best first; null when it does not. */
function matchRank(school: SearchableSchool, typed: string): number | null {
  const query = compact(typed);
  if (!query) return null;
  const short = shortNames(school).map(compact);
  const name = compact(school.name);
  if (short.includes(query)) return 0;
  if (name.startsWith(query) || short.some((term) => term.startsWith(query))) return 1;
  // Every word typed starts a word of the school's name or city, in any order ("cal state fullerton").
  const schoolWords = [...words(school.name), ...words(school.city), ...short];
  if (words(typed).every((word) => schoolWords.some((candidate) => candidate.startsWith(word)))) return 2;
  if (query.length >= MIN_INNER_MATCH_LETTERS && [name, ...short].some((term) => term.includes(query))) return 3;
  return null;
}

/** The schools that match what was typed, the best first and otherwise in the order given; all of them for an empty search. */
export function searchSchools<School extends SearchableSchool>(schools: readonly School[], typed: string): School[] {
  if (!typed.trim()) return [...schools];
  return schools
    .flatMap((school) => {
      const rank = matchRank(school, typed);
      return rank === null ? [] : [{ school, rank }];
    })
    .sort((left, right) => left.rank - right.rank)
    .map(({ school }) => school);
}

/** Letters added, dropped, changed or swapped with their neighbour between two words. */
function typosBetween(left: string, right: string): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: right.length + 1 }, (_, column) => column);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const changed = left[row - 1] === right[column - 1] ? 0 : 1;
      let typos = Math.min(previous[column]! + 1, current[column - 1]! + 1, previous[column - 1]! + changed);
      if (row > 1 && column > 1 && left[row - 1] === right[column - 2] && left[row - 2] === right[column - 1]) {
        typos = Math.min(typos, beforePrevious[column - 2]! + 1);
      }
      current.push(typos);
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[right.length]!;
}

/** The typos a web address may have and still be read as a school's: none in a very short one, where every school is close. */
function allowedTypos(letters: number): number {
  if (letters < 4) return 0;
  return letters < 6 ? 1 : 2;
}

/**
 * The schools a mistyped web address most likely meant, such as "waterloo",
 * "uoft" or "mcgil"; none when it is close to no school. Several answer to one
 * name ("uoft"), so all of them come back.
 */
export function closestSchools<School extends SearchableSchool>(schools: readonly School[], typed: string): School[] {
  const query = compact(typed);
  if (query.length < 2) return [];
  const closestBy = (distance: (school: School) => number | null, limit: number) => {
    const distances = schools.map((school) => ({ school, distance: distance(school) ?? Infinity }));
    const best = Math.min(...distances.map((item) => item.distance));
    return best <= limit ? distances.filter((item) => item.distance === best).map((item) => item.school) : [];
  };
  const matches = closestBy((school) => matchRank(school, typed), 2);
  if (matches.length > 0) return matches;
  return closestBy(
    (school) => Math.min(...shortNames(school).map((name) => typosBetween(query, compact(name)))),
    allowedTypos(query.length),
  );
}
