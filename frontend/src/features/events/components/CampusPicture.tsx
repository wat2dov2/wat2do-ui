import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { busiestPart, CAMPUS_CARD, CAMPUS_PICTURE, LABEL_SIZE, type CampusPictureAsset, type CampusPictureShape, type PlaceCount } from "@/features/events/lib/campusPicture";
import { KITS, type Kit } from "@/features/events/lib/campusWorldKits";
import { loadCampusWorldModule } from "@/features/events/lib/campusWorlds";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { useIntersectionObserver } from "@/shared/hooks/useIntersectionObserver";
import { queryKeys } from "@/shared/lib/queryKeys";
import { cn } from "@/shared/lib/utils";

async function fetchCampusPicture(school: string) {
  const { pictureUrl } = await loadCampusWorldModule(school);
  const response = await fetch(pictureUrl);
  if (!response.ok) throw new Error(`Campus picture ${school} answered ${response.status}`);
  return await response.json() as CampusPictureAsset;
}

/** A school's picture, and the map's colours for it: by day in the light theme and by night in the dark one. */
function useCampusPicture(school: string, enabled = true) {
  const { isDarkMode } = useDarkMode();
  const { data: picture } = useQuery({
    queryKey: queryKeys.campusWorlds.picture(school),
    queryFn: () => fetchCampusPicture(school),
    enabled,
    // The file is content-hashed: its URL changes whenever it does.
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return { picture, kit: KITS[isDarkMode ? "night" : "golden"], isDarkMode };
}

function CampusShape({ shape, kit, isLit }: { shape: CampusPictureShape; kit: Kit; isLit: boolean }) {
  if ("line" in shape) return <path d={shape.d} fill="none" stroke={kit.ground.roads[0]} strokeWidth={shape.line} strokeLinejoin="round" />;
  if ("tree" in shape) return <path d={shape.d} stroke={kit.tree.light} strokeWidth={shape.tree} strokeLinecap="round" />;
  const walls = isLit ? kit.event : kit.building;
  switch (shape.fill) {
    case "shadow": return kit.shadow ? <path d={shape.d} fill={kit.shadow.color} opacity={kit.shadow.opacity} /> : null;
    case "wallA": case "wallB": return <path d={shape.d} fill={walls[shape.fill]} />;
    case "roof": return <path d={shape.d} fill={walls.roof} stroke={kit.building.edge} strokeWidth="0.5" />;
    default: return <path d={shape.d} fill={kit.ground[shape.fill]} />;
  }
}

/** The campus with the buildings in `lit` lit up, in the picture's own units. */
function CampusShapes({ picture, kit, lit }: { picture: CampusPictureAsset; kit: Kit; lit: readonly string[] }) {
  return picture.shapes.map((shape, index) => (
    <CampusShape key={index} shape={shape} kit={kit} isLit={"place" in shape && shape.place !== undefined && lit.includes(shape.place)} />
  ));
}

function MapCredit({ kit }: { kit: Kit }) {
  const { t } = useTranslation();
  return (
    <span
      className="absolute end-0 bottom-0 rounded-ss-md px-1.5 py-0.5 text-[9px] leading-none font-medium"
      style={{ color: kit.label.text, background: `color-mix(in srgb, ${kit.ground.land} 80%, transparent)` }}
    >
      {t("events.views.mapCredit")}
    </span>
  );
}

/** A map pin with its tip at the origin. */
const PIN = "M0 0C-4.5-7.5-9-10.5-9-16.5a9 9 0 0 1 18 0C9-10.5 4.5-7.5 0 0z";

/**
 * A small flat picture of a school's 3D map (`hasCampusWorld`), from where its
 * camera starts and in its colours. Its box is there from the start, empty land
 * until the shapes arrive.
 */
export function CampusPicture({ school }: { school: string }) {
  const { picture, kit, isDarkMode } = useCampusPicture(school);
  const { x: left, y: top, width, height } = CAMPUS_CARD;

  return (
    <div data-slot="campus-picture" data-ready={picture ? "" : undefined} className="relative w-full" style={{ aspectRatio: `${width} / ${height}`, background: kit.ground.land }}>
      {picture ? (
        <svg aria-hidden="true" viewBox={`${left} ${top} ${width} ${height}`} className="size-full motion-safe:animate-in motion-safe:fade-in-0">
          <CampusShapes picture={picture} kit={kit} lit={picture.card} />
          {picture.card.map((id) => (
            <g key={id} transform={`translate(${picture.places[id].at.join(" ")})`}>
              <path d={PIN} fill={isDarkMode ? kit.selected.wallA : kit.event.wallB} stroke={kit.label.outline} strokeWidth="2.25" />
              <circle cy="-16.5" r="3" fill={kit.label.outline} />
            </g>
          ))}
        </svg>
      ) : null}
      <MapCredit kit={kit} />
    </div>
  );
}

/**
 * The same picture as large as the box `className` gives it, with the buildings
 * in `counts` lit and the busiest part of campus named as the map names it,
 * "SLC (9)". That part lies around the point `--open-x`, `--open-y` of the box,
 * which its owner sets to the middle of what it leaves uncovered. It loads as
 * the reader comes near.
 */
export function CampusScene({ school, counts, className }: { school: string; counts: readonly PlaceCount[]; className: string }) {
  const { ref, hasIntersected } = useIntersectionObserver({ rootMargin: "600px 0px" });
  const { picture, kit } = useCampusPicture(school, hasIntersected);
  const busiest = useMemo(() => picture && busiestPart(picture.places, counts), [picture, counts]);
  const lit = useMemo(() => counts.map(({ id }) => id), [counts]);
  const { width, height } = CAMPUS_PICTURE;

  return (
    <div ref={ref} data-slot="campus-scene" data-ready={picture ? "" : undefined} className={cn("overflow-hidden", className)} style={{ background: kit.ground.land }}>
      {picture && busiest ? (
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          className="absolute max-w-none motion-safe:animate-in motion-safe:fade-in-0"
          style={{ left: `calc(var(--open-x) - ${busiest.middle[0]}px)`, top: `calc(var(--open-y) - ${busiest.middle[1]}px)` }}
        >
          <CampusShapes picture={picture} kit={kit} lit={lit} />
          {busiest.labels.map(({ id, text, at: [x, y] }) => (
            <text
              key={id}
              x={x}
              y={y}
              direction="ltr"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={LABEL_SIZE}
              fontWeight="800"
              fill={kit.label.text}
              stroke={kit.label.outline}
              strokeWidth="4"
              strokeLinejoin="round"
              paintOrder="stroke"
            >
              {text}
            </text>
          ))}
        </svg>
      ) : null}
      <MapCredit kit={kit} />
    </div>
  );
}
