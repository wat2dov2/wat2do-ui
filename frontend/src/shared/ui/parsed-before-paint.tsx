import type { ReactNode } from "react";

/**
 * Holds the page's first paint until the HTML parser reaches the element with
 * this id, so the server's HTML never paints half-built.
 *
 * Chromium paints as soon as its HTML parser pauses, which on a slow CPU or
 * network can fall inside a block: the top bar's first frame showed the primary
 * navigation alone before the controls after it pushed it aside, and the club
 * skeleton's showed a button's icon without its label. The expect link holds
 * the first paint until the parser reaches the block's empty end marker.
 * Chromium lets go as soon as its target is inserted, so the target is that
 * last marker, not the block. React hoists the link into <head>, the only place
 * it takes effect, but leaves out the head elements of a Suspense fallback, so
 * a fallback's block is waited for from outside the fallback. Other browsers
 * ignore the link, and once the page has painted (a block React draws in the
 * browser) it changes nothing.
 */
export function FirstPaintWaitsFor({ id }: { id: string }) {
  return <link rel="expect" href={`#${id}`} blocking="render" />;
}

/** A block of the page's shell whose first paint waits until it is parsed whole. */
export function ParsedBeforePaint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <>
      <FirstPaintWaitsFor id={id} />
      {children}
      <span id={id} hidden />
    </>
  );
}
