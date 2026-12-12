import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { campusPlaces, eventPlacer, otherBuildings, placeEvents, type CampusWorldAsset } from "@/features/events/lib/campusWorld";
import { loadCampusWorldModule } from "@/features/events/lib/campusWorlds";
import { controlBox } from "@/shared/config/controlBox";
import { buildingAliases, buildingResolver } from "@/shared/lib/campusBuildings";
import { getQueryClient } from "@/shared/lib/queryClient";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { Event } from "@/shared/types";

async function fetchCampusWorld(school: string) {
  const { worldUrl } = await loadCampusWorldModule(school);
  const response = await fetch(worldUrl);
  if (!response.ok) throw new Error(`Campus world ${school} answered ${response.status}`);
  const world = await response.json() as CampusWorldAsset;
  return { world, places: campusPlaces(world), others: otherBuildings(world), aliases: buildingAliases(buildingResolver(school)?.buildings ?? []) };
}

function campusWorldQueryOptions(school: string) {
  return {
    queryKey: queryKeys.campusWorlds.world(school),
    queryFn: () => fetchCampusWorld(school),
    // The file is content-hashed: its URL changes whenever it does.
    staleTime: Infinity,
    gcTime: Infinity,
  };
}

/** Starts reading a school's world before its map mounts, so the two do not wait on each other. */
export function prefetchCampusWorld(school: string): Promise<void> {
  return getQueryClient().prefetchQuery(campusWorldQueryOptions(school));
}

/** A school's 3D campus world, the place any event is at (`placeOf`), and the given (already filtered) events pinned to its places. */
export function useCampusWorld(school: string, events: Event[]) {
  const query = useQuery(campusWorldQueryOptions(school));
  const data = query.data;
  const placeOf = useMemo(
    () => data ? eventPlacer(data.world, data.places, data.others, data.aliases, controlBox.eventDiscovery.views.campus_world.place_snap_metres) : null,
    [data],
  );
  const byPlace = useMemo(() => placeOf ? placeEvents(events, placeOf) : null, [placeOf, events]);
  return { world: data?.world, places: data?.places, placeOf, byPlace, failed: query.isError };
}
