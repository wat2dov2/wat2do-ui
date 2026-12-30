import type { SchoolSummary } from "@/shared/api/schools.api";
import { campusAddress, type CampusAddress } from "@/shared/campus/campusAddresses";
import { controlBox } from "@/shared/config/controlBox";

/** The provinces, territories and states a campus can be in, by their two-letter postal codes. */
const REGION_NAMES: Record<CampusAddress["addressCountry"], Readonly<Record<string, string>>> = {
  CA: {
    AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador",
    NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island",
    QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
  },
  US: {
    AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
    DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
    IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
    MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
    NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
    NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
    RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
    VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  },
};

/** One province's or state's schools. */
export interface CampusRegion {
  name: string;
  schools: SchoolSummary[];
}

/** Canada first, where Wat2Do started. */
export type Country = CampusAddress["addressCountry"];

const COUNTRY_ORDER: readonly Country[] = ["CA", "US"];

const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name, "en");

/**
 * The schools by province or state, Canada's before the United States', each
 * group and its schools in alphabetical order, from each school's main campus
 * address. A school without one is left out: only the hidden test school has
 * none, and the directory already leaves hidden schools out.
 */
export function groupSchoolsByRegion(schools: readonly SchoolSummary[]): CampusRegion[] {
  const regions = new Map<string, { country: number; schools: SchoolSummary[] }>();
  for (const school of schools) {
    const address = campusAddress(school.slug);
    if (!address) continue;
    const name = REGION_NAMES[address.addressCountry][address.addressRegion] ?? address.addressRegion;
    const region = regions.get(name) ?? { country: COUNTRY_ORDER.indexOf(address.addressCountry), schools: [] };
    region.schools.push(school);
    regions.set(name, region);
  }
  return [...regions]
    .sort(([leftName, left], [rightName, right]) => left.country - right.country || leftName.localeCompare(rightName, "en"))
    .map(([name, region]) => ({ name, schools: region.schools.sort(byName) }));
}

/** The country `school`'s main campus is in, or undefined for a school without a campus address. */
export const schoolCountry = (school: string) => campusAddress(school)?.addressCountry;

export const countryFlagSrc = (country: Country) => `/icons/flags/${country.toLowerCase()}.svg`;

/**
 * The schools with the country of `nearSchool` first, then Canada's before the
 * United States', each country's schools in the order given.
 */
export function sortSchoolsByCountry(schools: readonly SchoolSummary[], nearSchool: string): SchoolSummary[] {
  const nearCountry = schoolCountry(nearSchool);
  const rank = ({ slug }: SchoolSummary) => {
    const country = schoolCountry(slug);
    if (!country) return COUNTRY_ORDER.length;
    return country === nearCountry ? -1 : COUNTRY_ORDER.indexOf(country);
  };
  return [...schools].sort((left, right) => rank(left) - rank(right));
}

/** A campus centre as the map takes it. */
export type CampusCenter = [longitude: number, latitude: number];

/** The centre of `school`'s main campus, where its map opens, or null for a school with no campus on the map. */
export function campusCenter(school: string): CampusCenter | null {
  const center = (controlBox.eventDiscovery.views.map_campus_centers as Readonly<Record<string, readonly number[] | undefined>>)[school];
  return center ? [center[0]!, center[1]!] : null;
}

const EARTH_RADIUS_KM = 6371;

/** The great-circle distance between two [longitude, latitude] points, in kilometres. */
function distanceKm([lon1, lat1]: CampusCenter, [lon2, lat2]: CampusCenter): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const a = Math.sin(radians(lat2 - lat1) / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/** The `count` schools whose campuses are closest to `school`'s, nearest first; none for a school with no campus on the map. */
export function nearbySchools(school: string, schools: readonly SchoolSummary[], count: number): SchoolSummary[] {
  const center = campusCenter(school);
  if (!center) return [];
  return schools
    .flatMap((other) => {
      const otherCenter = campusCenter(other.slug);
      return other.slug !== school && otherCenter ? [{ other, km: distanceKm(center, otherCenter) }] : [];
    })
    .sort((left, right) => left.km - right.km)
    .slice(0, count)
    .map(({ other }) => other);
}
