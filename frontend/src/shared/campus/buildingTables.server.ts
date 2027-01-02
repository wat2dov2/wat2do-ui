import berkeley from "@/shared/campus/buildings/berkeley.json" with { type: "json" };
import brocku from "@/shared/campus/buildings/brocku.json" with { type: "json" };
import carleton from "@/shared/campus/buildings/carleton.json" with { type: "json" };
import columbia from "@/shared/campus/buildings/columbia.json" with { type: "json" };
import concordia from "@/shared/campus/buildings/concordia.json" with { type: "json" };
import dalhousie from "@/shared/campus/buildings/dalhousie.json" with { type: "json" };
import guelph from "@/shared/campus/buildings/guelph.json" with { type: "json" };
import mcgill from "@/shared/campus/buildings/mcgill.json" with { type: "json" };
import mcmaster from "@/shared/campus/buildings/mcmaster.json" with { type: "json" };
import mit from "@/shared/campus/buildings/mit.json" with { type: "json" };
import mun from "@/shared/campus/buildings/mun.json" with { type: "json" };
import nyu from "@/shared/campus/buildings/nyu.json" with { type: "json" };
import ocadu from "@/shared/campus/buildings/ocadu.json" with { type: "json" };
import ontariotech from "@/shared/campus/buildings/ontariotech.json" with { type: "json" };
import ottawa from "@/shared/campus/buildings/ottawa.json" with { type: "json" };
import queensu from "@/shared/campus/buildings/queensu.json" with { type: "json" };
import tmu from "@/shared/campus/buildings/tmu.json" with { type: "json" };
import ualberta from "@/shared/campus/buildings/ualberta.json" with { type: "json" };
import ubc from "@/shared/campus/buildings/ubc.json" with { type: "json" };
import ucalgary from "@/shared/campus/buildings/ucalgary.json" with { type: "json" };
import ulaval from "@/shared/campus/buildings/ulaval.json" with { type: "json" };
import umanitoba from "@/shared/campus/buildings/umanitoba.json" with { type: "json" };
import umich from "@/shared/campus/buildings/umich.json" with { type: "json" };
import upenn from "@/shared/campus/buildings/upenn.json" with { type: "json" };
import uqam from "@/shared/campus/buildings/uqam.json" with { type: "json" };
import usask from "@/shared/campus/buildings/usask.json" with { type: "json" };
import utm from "@/shared/campus/buildings/utm.json" with { type: "json" };
import utsc from "@/shared/campus/buildings/utsc.json" with { type: "json" };
import utsg from "@/shared/campus/buildings/utsg.json" with { type: "json" };
import uwaterloo from "@/shared/campus/buildings/uwaterloo.json" with { type: "json" };
import uwindsor from "@/shared/campus/buildings/uwindsor.json" with { type: "json" };
import uwo from "@/shared/campus/buildings/uwo.json" with { type: "json" };
import wlu from "@/shared/campus/buildings/wlu.json" with { type: "json" };
import yorku from "@/shared/campus/buildings/yorku.json" with { type: "json" };
import type { CampusBuilding } from "@/shared/lib/campusBuildings";

/** A building and where it stands. */
type PlacedBuilding = CampusBuilding & { lat: number; lng: number };

/**
 * Schools with a building table. Add one by exporting its table (with its
 * campus world), listing it here and in `rust/src/campus_buildings.rs`. Each
 * building's `lat` and `lng` are for the map location worker, which places
 * events at them, and for counting events by building on the server.
 */
const PLACED_TABLES: Record<string, readonly PlacedBuilding[]> = { berkeley, brocku, carleton, columbia, concordia, dalhousie, guelph, mcgill, mcmaster, mit, mun, nyu, ocadu, ontariotech, ottawa, queensu, tmu, ualberta, ubc, ucalgary, ulaval, umanitoba, umich, upenn, uqam, usask, utm, utsc, utsg, uwaterloo, uwindsor, uwo, wlu, yorku };

/** The same tables as the page gets them, without where each building stands, which it never needs. */
const TABLES: Record<string, readonly CampusBuilding[]> = Object.fromEntries(
  Object.entries(PLACED_TABLES).map(([school, buildings]) => [school, buildings.map(({ id, name, code, aliases }) => ({ id, name, code, aliases }))]),
);

/** `school`'s buildings and where each stands, none when it has no building table. */
export function placedBuildings(school: string): readonly PlacedBuilding[] {
  return PLACED_TABLES[school] ?? [];
}

/**
 * `school`'s building table, or null when it has none. Server only: the page
 * hands the request school's table to the browser, so no bundle carries them all.
 */
export function buildingTable(school: string): readonly CampusBuilding[] | null {
  return TABLES[school] ?? null;
}
