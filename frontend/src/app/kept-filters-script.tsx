import { keptFiltersInitScript } from "@/shared/lib/keptFiltersInitScript";

/**
 * Goes first in a list page's HTML: when this browser kept the reader's search,
 * filters or events view for the page (`storageKey`) at `school`, the server's
 * unfiltered results in the default view stay hidden until the page puts them
 * back (keptFiltersInitScript). `linkParam` is the filter the page keeps in its
 * address, if it has one.
 */
export function KeptFiltersScript({ storageKey, school, linkParam }: { storageKey: string; school: string; linkParam?: string }) {
  return <script dangerouslySetInnerHTML={{ __html: keptFiltersInitScript(storageKey, school, linkParam) }} />;
}
