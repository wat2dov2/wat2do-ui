/**
 * Schools with an official mark in `public/images/schools/<slug>.webp`: each
 * university's own crest, shield or site icon, taken from its website and
 * drawn at 64px so it stays sharp at the 20px it is shown at. A school missing
 * here (a new school, or the hidden test school) shows a neutral tile instead.
 */
const SCHOOL_ICON_SLUGS: ReadonlySet<string> = new Set([
  "baruch",
  "berkeley",
  "brocku",
  "carleton",
  "columbia",
  "concordia",
  "cornell",
  "csuf",
  "csulb",
  "csun",
  "dalhousie",
  "fiu",
  "georgiastate",
  "gmu",
  "guelph",
  "houston",
  "hunter",
  "kennesaw",
  "mcgill",
  "mcmaster",
  "mit",
  "mun",
  "nyu",
  "ocadu",
  "ontariotech",
  "ottawa",
  "queensu",
  "rutgers",
  "sdsu",
  "sfu",
  "sjsu",
  "temple",
  "tmu",
  "ualberta",
  "ubc",
  "ucalgary",
  "ucf",
  "udem",
  "uic",
  "ulaval",
  "umanitoba",
  "umich",
  "unlv",
  "upenn",
  "uqam",
  "usask",
  "uta",
  "utm",
  "utsa",
  "utsc",
  "utsg",
  "uwaterloo",
  "uwindsor",
  "uwo",
  "wlu",
  "yorku",
]);

/** The school's icon path, or null when it has none. */
export function getSchoolIconSrc(slug: string): string | null {
  return SCHOOL_ICON_SLUGS.has(slug) ? `/images/schools/${slug}.webp` : null;
}
