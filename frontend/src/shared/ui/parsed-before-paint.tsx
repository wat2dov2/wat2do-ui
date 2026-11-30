import type { ReactNode } from "react";

/**
 * Holds the page's first paint until the HTML parser has read all of
 * `children`, so the server's HTML never paints half-built.
 *
 * Chromium paints as soon as its HTML parser pauses, which on a slow CPU or
 * network can fall inside a block: the top bar's first frame showed the primary
 * navigation alone before the controls after it pushed it aside, and the club
 * skeleton's showed a button's icon without its label. The expect link holds
 * the first paint until the parser reaches the empty marker after the children.
 * Chromium lets go as soon as its target is inserted, so the target is that
 * last marker, not the block. React hoists the link into <head>, the only place
 * it takes effect; other browsers ignore it, and once the page has painted (a
 * block React draws in the browser) it changes nothing.
 */
export function ParsedBeforePaint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <>
      <link rel="expect" href={`#${id}`} blocking="render" />
      {children}
      <span id={id} hidden />
    </>
  );
}
