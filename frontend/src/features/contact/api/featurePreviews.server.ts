import { getDefaultListClubs } from "@/features/clubs/api/clubDirectory.server";
import { buildFeaturePreviews } from "@/features/contact/lib/buildFeaturePreviews";
import type { FeaturePreviews } from "@/features/contact/lib/featurePreviews";
import { getDefaultListEvents } from "@/features/events/api/eventFeed.server";
import { upcomingEvents } from "@/features/landing/lib/landingEvents";
import { getPositionDirectorySnapshot } from "@/features/positions/api/positionDirectory.server";
import { getSchoolDirectoryOrNone } from "@/shared/api/schools.server";
import { placedBuildings } from "@/shared/campus/buildingTables.server";
import { lookupSchoolTimezone } from "@/shared/constants/schools";
import { readOrNull } from "@/shared/services/readOrNull.server";

/**
 * What the About page's cards show of `school`, from the same published
 * snapshots as its events, clubs and positions pages. Null when its events
 * cannot be read: the cards then keep their words and leave their pictures out.
 */
export async function getFeaturePreviews(school: string): Promise<FeaturePreviews | null> {
  const nowMs = Date.now();
  const [schools, events, clubs, positions] = await Promise.all([
    getSchoolDirectoryOrNone(),
    readOrNull("About page event feed", async () => upcomingEvents(await getDefaultListEvents(school), nowMs)),
    readOrNull("About page club directory", () => getDefaultListClubs(school)),
    readOrNull("About page position directory", async () => (await getPositionDirectorySnapshot(school)).items),
  ]);
  const record = schools.find(({ slug }) => slug === school);
  if (!record || !events) return null;
  return buildFeaturePreviews({
    events, clubs, positions, nowMs,
    buildings: placedBuildings(school),
    timeZone: lookupSchoolTimezone(new Map([[record.slug, record]]), school),
  });
}
