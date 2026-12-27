import type { components } from "@/shared/generated/api-types";

export type School = components["schemas"]["School"];
/** A school in the directory. `other_names` are what people also call it ("uw", "ryerson"), added for the browser by `getSchoolDirectoryForPage`. */
export type SchoolSummary = components["schemas"]["SchoolSummary"] & { other_names?: string[] };
