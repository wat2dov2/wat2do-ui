/** The browser reaches the API on the site's own origin; next.config.ts rewrites /api/* to API_URL. */
export const API_BASE_URL = "/api";

const DIRECT_API_URL = "https://api.wat2do.io";

/**
 * The API's own address, for what has to be quick, such as an event's chat: a
 * request there skips the site's CDN, which takes about a tenth of a second
 * each time (measured 2027-01-02: 73 to 104 ms there and back against 200 to
 * 215). Only Wat2Do's own sites may ask it from a browser; anywhere else, as in
 * development, it is the usual one.
 */
export function directApiBaseUrl(): string {
  const { origin } = window.location;
  return origin === "https://wat2do.io" || origin.endsWith(".wat2do.io") ? DIRECT_API_URL : API_BASE_URL;
}
