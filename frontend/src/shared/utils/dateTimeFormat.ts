/** Browsers know no dates in Haitian Creole: its readers get them in French, not in English. Every other language is known, so it comes first. */
export const dateLocales = (locale: string) => [locale, "fr"];

const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * The way every date a visitor reads is written: on the Gregorian calendar, as
 * campus dates are, where Persian or Thai would otherwise count days and years
 * on a calendar of their own.
 *
 * Building an Intl formatter costs far more than formatting with one (every
 * card's date and time built three, most of a card's render on a phone), so
 * each locale and option set is built once and kept.
 */
export function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(dateLocales(locale), { calendar: "gregory", ...options });
    formats.set(key, formatter);
  }
  return formatter;
}
