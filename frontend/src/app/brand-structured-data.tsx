import type { SchoolSummary } from "@/shared/api/schools.api";
import { buildBrandStructuredData } from "@/shared/lib/seo";
import { StructuredData } from "@/shared/ui/structured-data";

/**
 * Wat2Do's Organization and WebSite structured data, naming every school's
 * Wat2Do Instagram account; with no schools it still names the brand and its
 * other profiles. The page reads the schools before it renders, so the data is
 * part of its own HTML: read here, it streamed after the rest of the page and
 * held back the reveal of the page's content until the whole page had rendered.
 */
export function BrandStructuredData({ schools }: { schools: readonly SchoolSummary[] }) {
  return <StructuredData data={buildBrandStructuredData(schools)} />;
}
