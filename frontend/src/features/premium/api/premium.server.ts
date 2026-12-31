import { CAREER_TIER_OPEN } from "@/features/premium/lib/tierSwitch";
import type { ApiPremiumResponse } from "@/shared/generated";
import { fetchServerSnapshot, getServerApiBaseUrl } from "@/shared/services/serverApi";

/**
 * The career tier as somebody signed out sees it, so a page opened from a
 * link is there with its first paint. Null while the tier is closed, and when
 * the API cannot be read: the browser then asks by itself.
 */
export async function getStrangersOffer(): Promise<ApiPremiumResponse | null> {
  if (!CAREER_TIER_OPEN) return null;
  try {
    const response = await fetchServerSnapshot(`${getServerApiBaseUrl()}/premium`, { cache: "no-store" });
    if (!response.ok) throw new Error(`Career tier request failed with status ${response.status}`);
    return (await response.json()) as ApiPremiumResponse;
  } catch (error) {
    console.error("Career tier offer fetch failed:", error);
    return null;
  }
}
