import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { CAMPUS_PICTURE, type CampusPictureAsset, type CampusPictureFill } from "@/features/events/lib/campusPicture";
import { KITS, type Kit } from "@/features/events/lib/campusWorldKits";
import { loadCampusWorldModule } from "@/features/events/lib/campusWorlds";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { queryKeys } from "@/shared/lib/queryKeys";

async function fetchCampusPicture(school: string) {
  const { pictureUrl } = await loadCampusWorldModule(school);
  const response = await fetch(pictureUrl);
  if (!response.ok) throw new Error(`Campus picture ${school} answered ${response.status}`);
  return await response.json() as CampusPictureAsset;
}

function fillOf({ ground, building, event }: Kit, fill: CampusPictureFill): string {
  switch (fill) {
    case "litWallA": return event.wallA;
    case "litWallB": return event.wallB;
    case "litRoof": return event.roof;
    case "wallA": case "wallB": case "roof": return building[fill];
    default: return ground[fill];
  }
}

/** A map pin with its tip at the origin. */
const PIN = "M0 0C-3-5-6-7-6-11a6 6 0 0 1 12 0C6-7 3-5 0 0z";

/**
 * A small flat picture of a school's 3D map (`hasCampusWorld`), from where its
 * camera starts and in its colours, by day in the light theme and by night in
 * the dark one. Its box is there from the start, empty land until the few
 * kilobytes of shapes arrive.
 */
export function CampusPicture({ school }: { school: string }) {
  const { t } = useTranslation();
  const { isDarkMode } = useDarkMode();
  const kit = KITS[isDarkMode ? "night" : "golden"];
  const { data: picture } = useQuery({
    queryKey: queryKeys.campusWorlds.picture(school),
    queryFn: () => fetchCampusPicture(school),
    // The file is content-hashed: its URL changes whenever it does.
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const { width, height } = CAMPUS_PICTURE;

  return (
    <div data-slot="campus-picture" data-ready={picture ? "" : undefined} className="relative w-full" style={{ aspectRatio: `${width} / ${height}`, background: kit.ground.land }}>
      {picture ? (
        <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className="size-full motion-safe:animate-in motion-safe:fade-in-0">
          {picture.shapes.map((shape, index) => "fill" in shape
            ? <path key={index} d={shape.d} fill={fillOf(kit, shape.fill)} />
            : <path key={index} d={shape.d} fill="none" stroke={kit.ground.roads[0]} strokeWidth={shape.line} strokeLinejoin="round" />)}
          {picture.pins.map(([x, y]) => (
            <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
              <path d={PIN} fill={isDarkMode ? kit.selected.wallA : kit.event.wallB} stroke={kit.label.outline} strokeWidth="1.5" />
              <circle cy="-11" r="2" fill={kit.label.outline} />
            </g>
          ))}
        </svg>
      ) : null}
      <span
        className="absolute end-0 bottom-0 rounded-ss-md px-1.5 py-1 text-[9px] leading-none font-medium"
        style={{ color: kit.label.text, background: `color-mix(in srgb, ${kit.ground.land} 80%, transparent)` }}
      >
        {t("events.views.mapCredit")}
      </span>
    </div>
  );
}
