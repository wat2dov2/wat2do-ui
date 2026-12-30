import signupPrompt from "../../../../../backend/controlbox/signup_prompt.json" with { type: "json" };

/**
 * Whether no other event platform is known to scrape Instagram for a school
 * (`controlbox/signup_prompt.json`), so the popup may say Wat2Do is the only
 * one there. Elsewhere it says only that Wat2Do does.
 */
export function onlyInstagramReader(school: string): boolean {
  return signupPrompt.only_instagram_reader_schools.includes(school);
}
