/**
 * URL validation utilities.
 *
 * Provides safe URL validation to prevent open-redirect and XSS attacks
 * via javascript:, data:, blob:, vbscript:, or file: protocol URLs.
 */

/** Puts `name` in the address in place, or takes it out (null), when the address does not say so already. */
export function setQueryParam(name: string, value: string | null): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get(name) === value) return;
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

/** Takes `name` out of the address in place, once what it asked for is done, so a reload is an ordinary visit. */
export function dropQueryParam(name: string): void {
  setQueryParam(name, null);
}

/** Protocols that are safe for browser navigation. */
const SAFE_PROTOCOLS = new Set(["http:", "https:"]);

/** Resolve a bare Instagram handle or a complete Instagram profile URL. */
export function normalizeInstagramHandle(value: string | null | undefined): string {
  let handle = value?.trim() ?? "";
  if (/^(?:https?:\/\/)?(?:www\.)?instagram\.com\//i.test(handle)) {
    try {
      const url = new URL(/^https?:\/\//i.test(handle) ? handle : `https://${handle}`);
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.length !== 1 || /^(?:p|reel|reels|stories|explore|accounts|direct)$/i.test(segments[0])) return "";
      handle = segments[0];
    } catch {
      return "";
    }
  } else {
    handle = handle.replace(/^@+/, "");
  }
  return /^[a-z0-9_.]{1,30}$/i.test(handle) ? handle : "";
}

/**
 * Check whether a URL string is safe for browser navigation.
 *
 * A URL is considered safe when:
 * 1. It is well-formed (parseable by `new URL()`).
 * 2. Its protocol is http: or https:.
 *
 * Returns `true` for safe URLs, `false` for anything else (including
 * javascript:, data:, blob:, vbscript:, file:, or malformed strings).
 */
export function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return SAFE_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Return the URL if it uses a safe protocol (http/https), or an empty string
 * otherwise.  An empty-string href renders an inert `<a>` tag.
 *
 * Use this for any `<a href={...}>` or `window.open(...)` where the URL
 * comes from user-controlled or backend-provided data (e.g. club.discord,
 * club.club_page, event.source_url).
 *
 * Handles null/undefined (returns ""), and strips leading/trailing whitespace
 * before validation to defeat whitespace-padding tricks.
 */
export function sanitizeHref(url: string | null | undefined): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  return isSafeUrl(trimmed) ? trimmed : "";
}

/** A post's path on Instagram (a post, reel or video), under its account's name or not. */
const INSTAGRAM_POST_PATH = /^\/(?:[A-Za-z0-9_.]{1,30}\/)?(p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/;

/**
 * The plain address of the Instagram post `url` points to
 * (`https://www.instagram.com/p/<code>/`), or null when it points anywhere
 * else. Only Instagram's own host passes, and the address is rebuilt from the
 * post's kind and code, so nothing else the link carried (a share tracker, a
 * lookalike host, a script) reaches the page.
 */
export function instagramPostUrl(url: string | null | undefined): string | null {
  const href = sanitizeHref(url);
  if (!href) return null;
  const { hostname, pathname } = new URL(href);
  const post = /^(?:www\.)?instagram\.com$/.test(hostname) ? INSTAGRAM_POST_PATH.exec(pathname) : null;
  return post ? `https://www.instagram.com/${post[1]}/${post[2]}/` : null;
}

/** A link as the site saves it, and whether `completeLink` had to add its https. */
interface CompletedLink {
  url: string;
  addedHttps: boolean;
}

/** A site's name as people type it: words with dots between them, ending in letters. */
const SITE_NAME = /^(?:[a-z0-9_-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i;

/**
 * The link somebody typed or pasted, completed: spaces around it dropped, https
 * added when it has none ("instagram.com/p/abc"), and an Instagram link without
 * its share tracker ("?igsh=..."). The rest stays as typed. An empty box stays
 * empty; null when the text is not a link to a web page.
 */
export function completeLink(typed: string): CompletedLink | null {
  const text = typed.trim();
  if (!text) return { url: "", addedHttps: false };
  if (/\s/.test(text)) return null;
  const addedHttps = !/^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  const url = addedHttps ? `https://${text.replace(/^\/+/, "")}` : text;
  if (!isSafeUrl(url)) return null;
  const { hostname, username, password } = new URL(url);
  // An email address reads as a site with a user name in front of it.
  if (username || password || !SITE_NAME.test(hostname)) return null;
  const isInstagram = /^(?:www\.|m\.)?instagram\.com$/i.test(hostname);
  return { url: isInstagram ? url.replace(/[?#].*$/, "") : url, addedHttps };
}
