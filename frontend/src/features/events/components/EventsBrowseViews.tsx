import dynamic from "next/dynamic";
import { memo, useDeferredValue, useEffect, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { EventList } from "@/features/events/components/EventList";
import { EventMapHold, EventViewSkeleton } from "@/features/events/components/EventViewSurface";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event, EventBrowseView } from "@/shared/types";
import { Link } from "@/shared/ui/link";
import { formatCardDate, formatCardTime } from "@/shared/utils/date";

const EventsMap = dynamic(() => import("@/features/events/components/EventsMap").then(module => module.EventsMap), { ssr: false, loading: () => <EventViewSkeleton variant="map" /> });
// A school with a hand-built 3D campus gets it as its map, loaded (three.js and the world) only once the map opens.
const CampusWorldMap = dynamic(() => import("@/features/events/components/CampusWorldMap").then(module => module.CampusWorldMap), { ssr: false, loading: () => <EventViewSkeleton variant="world" /> });
const EventsCalendar = dynamic(() => import("@/features/events/components/EventsCalendar").then(module => module.EventsCalendar), { ssr: false, loading: () => <EventViewSkeleton /> });

/**
 * Starts loading the map's code (and a 3D campus's world) while the page still
 * waits for every event, so the map is ready when they arrive instead of
 * starting then. Nothing waits on it: the map's own loading reuses what it fetched.
 */
function preloadMap(school: string) {
  const loaded = hasCampusWorld(school)
    ? Promise.all([
      import("@/features/events/components/CampusWorldMap"),
      import("@/features/events/hooks/useCampusWorld").then(module => module.prefetchCampusWorld(school)),
    ])
    : import("@/features/events/components/EventsMap");
  loaded.catch(() => {});
}

type EventsBrowseViewsProps = ComponentProps<typeof EventList> & {
  view: EventBrowseView;
  school: string;
  onEventClick: NonNullable<ComponentProps<typeof EventList>["onEventClick"]>;
};

export function EventsBrowseViews({ view, school, ...listProps }: EventsBrowseViewsProps) {
  useEffect(() => {
    if (view !== "map") return;
    // A task later, so a view restored as the page mounts (back from signing in) loads no map.
    const timer = setTimeout(() => preloadMap(school));
    return () => clearTimeout(timer);
  }, [view, school]);

  if (view === "grid") return <EventList {...listProps} />;
  return (
    <>
      <ExplorationView view={view} school={school} {...listProps} />
      {view === "map" ? <MapEventsText events={listProps.events} totalCount={listProps.totalCount} /> : null}
    </>
  );
}

function ExplorationView({ view, school, ...listProps }: Omit<EventsBrowseViewsProps, "view"> & { view: Exclude<EventBrowseView, "grid"> }) {
  // The map and calendar show every event, so they wait while the list holds only its start.
  if (listProps.isLoading || listProps.totalCount !== undefined) {
    return <EventViewSkeleton variant={view === "map" && hasCampusWorld(school) ? "world" : view}>{listProps.loadFailureNotice}</EventViewSkeleton>;
  }
  if (view === "map") {
    const map = { school, events: listProps.events, onEventClick: listProps.onEventClick };
    return hasCampusWorld(school) ? <CampusAndBeyondMap key={school} {...map} /> : <EventsMap key={school} {...map} />;
  }
  return <EventsCalendar key={school} school={school} events={listProps.events} onEventClick={listProps.onEventClick} />;
}

/** A school's 3D campus, and the flat map the reader opens from it to see the events beyond the campus too. */
function CampusAndBeyondMap(props: Omit<ComponentProps<typeof EventsMap>, "onBackToCampus">) {
  const [beyond, setBeyond] = useState(false);
  return (
    <EventMapHold>
      {beyond
        ? <EventsMap {...props} onBackToCampus={() => setBeyond(false)} />
        : <CampusWorldMap {...props} onSeeAll={() => setBeyond(true)} fallback={<EventsMap {...props} />} />}
    </EventMapHold>
  );
}

/**
 * The map's events as text, visually hidden: what screen readers read in place
 * of the map (which names only its places until one is picked), and what
 * rendering crawlers read, since the map draws in the browser alone. It lists
 * the first screen of events while the rest load, then every event the map
 * shows. Its links are left out of the tab order, so a keyboard never lands on
 * an invisible link.
 */
const MapEventsText = memo(function MapEventsText({ events, totalCount }: { events: Event[]; totalCount?: number }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  // A filter redraws the map first; this list follows when the browser is free.
  const listed = useDeferredValue(events);
  if (listed.length === 0) return null;
  const drawnAt = new Date(pageClock());
  return (
    <ul data-slot="map-event-list" className="sr-only" aria-label={t("events.resultsLabel", { count: totalCount ?? listed.length })}>
      {listed.map(event => {
        const timezone = getSchoolTimezone(event.school);
        const details = [formatCardDate(event, timezone, i18n.language, drawnAt), formatCardTime(event, timezone, i18n.language, drawnAt), event.location, event.club];
        return (
          <li key={event.id}>
            <Link variant="navigation" href={eventPagePath(event.id)} prefetch={false} tabIndex={-1}>{event.title}</Link>
            {details.filter(Boolean).map(detail => `, ${detail}`).join("")}
          </li>
        );
      })}
    </ul>
  );
});
