/** "$12.50" for an amount in cents, in the reader's locale and the given currency ("cad", "usd"). */
export function formatCents(cents: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

/**
 * "$5" or "$4.50": a price as people say it, with its country's plain dollar
 * sign and only the cents it has. Where a language still writes letters with
 * the sign (Arabic: "CA$"), the two are kept together, as a line read from the
 * right would move the sign to their other side.
 */
export function formatShortPrice(cents: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    currencyDisplay: "narrowSymbol",
    trailingZeroDisplay: "stripIfInteger",
  })
    .formatToParts(cents / 100)
    .map(({ type, value }) => (type === "currency" && /\p{L}/u.test(value) ? `\u2066${value}\u2069` : value))
    .join("");
}

/** Dollars around a typed amount, in any of the ways people write them: "$5", "CA$5", "5 $", "5 dollars", "5 CAD". */
const TYPED_PRICE = /^(?:(?:c|ca|us|cad ?|usd ?)?\$|cad|usd)? ?(\d[\d., ]*|[.,]\d+) ?(?:\$|dollars?|bucks?)? ?(?:cad|usd)?$/;
/** "1,234.50" or "1 234,50", its thousands kept apart by a comma or a space. */
const GROUPED_AMOUNT = /^\d{1,3}(?:(?:,\d{3})+(?:\.\d{1,2})?|(?: \d{3})+(?:[.,]\d{1,2})?)$/;
/** "12", "12.5", "12,50" or ".50". */
const PLAIN_AMOUNT = /^(?:\d+(?:[.,]\d{1,2})?|[.,]\d{1,2})$/;

/**
 * A price typed by hand, in dollars: "$5", "5 dollars" and "12,50" are read as
 * they are meant, and an empty box, "free" or `freeWord` (free in the reader's
 * language) is 0. NaN when it cannot be read ("5-10", "ask us"), so a price
 * nobody understood is never saved as free.
 */
export function readPrice(typed: string, freeWord = "free"): number {
  const text = typed.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  if (!text || text === "free" || text === freeWord.toLowerCase()) return 0;
  const amount = TYPED_PRICE.exec(text)?.[1].trim();
  if (!amount) return NaN;
  if (GROUPED_AMOUNT.test(amount)) return Number(amount.replace(/[, ](?=\d{3})/g, "").replace(",", "."));
  return PLAIN_AMOUNT.test(amount) ? Number(amount.replace(",", ".")) : NaN;
}
