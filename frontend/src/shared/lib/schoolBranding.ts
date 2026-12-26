import type { CSSProperties } from "react";
import type { School, SchoolSummary } from "@/shared/api/schools.api";

type SchoolBrandingSource = Pick<
  School | SchoolSummary,
  "primary_color" | "secondary_color"
>;

export interface SchoolColors {
  primary: string;
  secondary: string;
}

export function getSchoolColors(school: SchoolBrandingSource): SchoolColors {
  return {
    primary: school.primary_color,
    secondary: school.secondary_color,
  };
}

/** WCAG relative luminance of a "#RRGGBB" colour. */
function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG contrast of two "#RRGGBB" colours, from 1 (the same) to 21. */
export function contrastRatio(first: string, second: string): number {
  const [darker, lighter] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (lighter + 0.05) / (darker + 0.05);
}

/** What large text on the school's primary colour is set in: white, or its secondary colour on a primary too light for white. */
export function getSchoolInk({ primary, secondary }: SchoolColors): string {
  return contrastRatio(primary, "#FFFFFF") >= 3 ? "#FFFFFF" : secondary;
}

/** Page tokens share the school directory already embedded in the document. */
export function getSchoolThemeStyle(school?: SchoolBrandingSource): CSSProperties | undefined {
  if (!school) return undefined;
  const colors = getSchoolColors(school);
  const style: CSSProperties & Record<`--page-school-${string}`, string> = {
    "--page-school-primary": colors.primary,
    "--page-school-secondary": colors.secondary,
  };
  return style;
}
