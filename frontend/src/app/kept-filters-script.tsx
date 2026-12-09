import { keptFiltersInitScript } from "@/shared/lib/keptFiltersInitScript";

/**
 * Goes first in a list page's HTML: when this browser kept the reader's search
 * or filters for the page (`storageKey`) at `school`, the server's unfiltered
 * results stay hidden until the page puts them back (keptFiltersInitScript).
 */
export function KeptFiltersScript({ storageKey, school }: { storageKey: string; school: string }) {
  return <script dangerouslySetInnerHTML={{ __html: keptFiltersInitScript(storageKey, school) }} />;
}
