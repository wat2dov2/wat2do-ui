/**
 * Cookies every Wat2Do site shares: on wat2do.io and its school subdomains a
 * cookie is set on `.wat2do.io`, so uwaterloo.wat2do.io, tmu.wat2do.io and
 * wat2do.io read the same value (browser storage is kept per subdomain).
 * Elsewhere (localhost, previews) it stays on the current host.
 */
export function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${name}=`;
  const cookie = document.cookie
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix));
  return cookie === undefined ? null : decodeURIComponent(cookie.slice(prefix.length));
}

export function writeSiteCookie(name: string, value: string, maxAgeSeconds: number): void {
  if (typeof document === "undefined") return;
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
    "path=/",
    `max-age=${maxAgeSeconds}`,
    "samesite=lax",
  ];
  const hostname = window.location.hostname.toLowerCase();
  if (hostname === "wat2do.io" || hostname.endsWith(".wat2do.io")) {
    attributes.push("domain=.wat2do.io", "secure");
  }
  document.cookie = attributes.join("; ");
}
