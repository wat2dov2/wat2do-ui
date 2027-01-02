import { usePathname } from "next/navigation";

import { useAuthState } from "@/features/auth/hooks/useAuthState";
import type { PlaceReader } from "@/features/contact/lib/places";
import { getCurrentSchool } from "@/shared/constants/schools";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { schoolCalendarDate } from "@/shared/utils/date";

/** Who reads an answer, and where: what the links of its places depend on. */
export function usePlaceReader(): PlaceReader {
  const school = getCurrentSchool();
  const path = usePathname();
  const pageClock = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const { isAuthenticated, hasClub } = useAuthState();
  const today = schoolCalendarDate(pageClock(), getSchoolTimezone(school)).toISOString().slice(0, 10);
  return { school, today, path, signedIn: isAuthenticated, hasClub };
}
