/**
 * What a shared picture's URL carries as `?v=`: a hash of everything the
 * picture draws, so link previews (and the CDN) fetch a new one exactly when it
 * changes. The page's metadata and the share dialog build the same URL, one on
 * the server and one in the browser, so it is plain arithmetic (cyrb53) rather
 * than node:crypto; it tells versions apart and protects nothing.
 */
export function shareImageVersion(card: object): string {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (const byte of new TextEncoder().encode(JSON.stringify(card))) {
    first = Math.imul(first ^ byte, 2654435761);
    second = Math.imul(second ^ byte, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909);
  return [second, first].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("").slice(0, 12);
}
