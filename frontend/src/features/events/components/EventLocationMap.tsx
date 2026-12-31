"use client";

import { useState } from "react";
import { MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/utils";
import { isVirtualLocation } from "@/shared/utils/event";
import { useIntersectionObserver } from "@/shared/hooks/useIntersectionObserver";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useQuickUi } from "@/shared/store/quickUi.store";

/** The embed is about 460 KB of Google Maps code, so it loads only as it nears the screen. */
const MAP_LOAD_MARGIN = "300px";
const MAP_HEIGHT_PX = 256;
/** Google's name for a site language, where it is not the site's own. */
const GOOGLE_LANGUAGES: Record<string, string> = { "pa-Guru": "pa", pt: "pt-BR", "yue-Hant": "zh-HK", zh: "zh-CN", "zh-Hant": "zh-TW", he: "iw", ht: "fr" };

interface EventLocationMapProps {
  location?: string | null;
  school?: string | null;
}

/**
 * Drawn streets and a pin in the map's place until it has loaded. There is one
 * on a page at most, so unlike a list's skeletons it may pulse.
 */
function MapPlaceholder({ loading }: { loading: boolean }) {
  return (
    <div
      data-slot="map-placeholder"
      aria-hidden="true"
      className={cn("absolute inset-0", loading && "motion-safe:animate-pulse")}
    >
      <svg viewBox="0 0 400 256" preserveAspectRatio="xMidYMid slice" className="size-full fill-none stroke-background">
        <g className="fill-foreground/5 stroke-none">
          <rect x="24" y="22" width="78" height="56" rx="6" />
          <rect x="258" y="26" width="96" height="44" rx="6" />
          <rect x="262" y="172" width="70" height="58" rx="6" />
          <rect x="34" y="166" width="104" height="48" rx="6" />
        </g>
        <path strokeWidth="12" d="M-10 108 C 90 92 150 138 240 124 S 360 96 410 112" />
        <path strokeWidth="12" d="M178 -10 C 170 70 214 150 196 266" />
        <path strokeWidth="6" d="M-10 44 L 172 60 M 188 88 L 410 44 M 204 190 L 410 150 M -10 226 L 200 232 M 120 -10 L 128 112 M 92 114 L 70 266 M 300 118 L 344 266 M 318 -10 L 306 108" />
      </svg>
      <MapPin className="absolute top-1/2 left-1/2 size-8 -translate-x-1/2 -translate-y-full fill-background text-muted-foreground" />
    </div>
  );
}

export function EventLocationMap({ location, school }: EventLocationMapProps) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const physicalLocation = location?.trim();
  const { getSchoolName } = useSchoolDirectory();
  const { i18n } = useTranslation();
  const { ref, hasIntersected } = useIntersectionObserver<HTMLDivElement>({
    rootMargin: MAP_LOAD_MARGIN,
    enabled: Boolean(physicalLocation && apiKey),
  });
  const quickUi = useQuickUi();
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  if (!physicalLocation || isVirtualLocation(physicalLocation) || !apiKey) {
    return null;
  }

  const schoolName = school?.trim() ? getSchoolName(school) : null;
  const query = schoolName
    ? `${physicalLocation}, ${schoolName}`
    : physicalLocation;
  const src = `https://www.google.com/maps/embed/v1/place?key=${apiKey}&q=${encodeURIComponent(query)}&language=${GOOGLE_LANGUAGES[i18n.language] ?? i18n.language}`;
  const loaded = loadedSrc === src;

  // The box is reserved from the first paint, so the page never moves when the map arrives.
  return (
    <div
      ref={ref}
      data-slot="event-location-map"
      className={cn("mt-2 w-full overflow-hidden rounded-lg bg-muted", quickUi && "relative")}
      style={{ height: MAP_HEIGHT_PX }}
    >
      {quickUi ? <MapPlaceholder loading={!loaded} /> : null}
      {hasIntersected ? (
        <iframe
          title={physicalLocation}
          src={src}
          height={MAP_HEIGHT_PX}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className={cn(
            "block h-full w-full border-0",
            quickUi && "relative motion-safe:transition-opacity motion-safe:duration-300",
            quickUi && !loaded && "opacity-0",
          )}
          onLoad={() => setLoadedSrc(src)}
          allowFullScreen
        />
      ) : null}
    </div>
  );
}
