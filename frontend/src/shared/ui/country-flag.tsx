import { countryFlagSrc, type Country } from "@/shared/campus/campusLocations";

/**
 * A country's flag beside its name, as wide as a school's mark (20px) so the
 * names under it line up. The hairline keeps a white field visible on a light page.
 */
export function CountryFlag({ country }: { country: Country | undefined }) {
  if (!country) return null;
  // A fixed-size static file, so a plain img: next/image adds nothing here.
  return (
    <img
      src={countryFlagSrc(country)}
      alt=""
      width={20}
      height={14}
      decoding="async"
      draggable={false}
      className="h-3.5 w-5 shrink-0 rounded-[2px] object-cover ring-1 ring-foreground/10"
    />
  );
}
