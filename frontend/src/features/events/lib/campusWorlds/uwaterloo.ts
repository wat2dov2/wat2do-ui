import type { CampusPlaceAlias } from "@/features/events/lib/campusWorld";

/** The University of Waterloo's world, built from OpenStreetMap by `scripts/campus-worlds/build-campus-world.mjs --school uwaterloo`. */
export const worldUrl = new URL("../../assets/campus-worlds/uwaterloo.json", import.meta.url).href;

/**
 * What clubs write for each campus place in their event locations. Every
 * building code in the world (DC, MC, SLC, ...) already names its own building,
 * so these are the names, nicknames and old codes people use instead.
 */
export const aliases: readonly CampusPlaceAlias[] = [
  ["Davis Centre", "DC"], ["Davis Center", "DC"],
  ["Math and Computer", "MC"], ["Mathematics & Computer", "MC"], ["Mathematics and Computer", "MC"],
  ["Student Life Centre", "SLC"], ["Student Life Center", "SLC"], ["The Bomber", "SLC"], ["Bomber", "SLC"], ["Glow Centre", "SLC"],
  ["PSE", "E7"], ["Pearl Sullivan", "E7"], ["Engineering 7", "E7"],
  ["Quantum Nano", "QNC"],
  ["Dana Porter", "LIB"], ["DP Library", "LIB"],
  ["Hagey Hall", "HH"], ["Hagey", "HH"],
  ["Physical Activities", "PAC"],
  ["Mathematics 3", "M3"], ["Math 3", "M3"],
  ["Engineering 5", "E5"], ["Engineering 6", "E6"], ["Engineering 2", "E2"], ["Engineering 3", "E3"],
  ["Science Teaching Complex", "STC"],
  ["Needles Hall", "NH"],
  ["Columbia Icefield", "CIF"], ["Icefield", "CIF"],
  ["Arts Lecture Hall", "AL"],
  ["Modern Languages", "ML"],
  ["J. R. Coutts", "RCH"], ["Rod Coutts", "RCH"],
  ["Douglas Wright", "DWE"],
  ["Physics", "PHY"],
  ["Environment 3", "EV3"],
  ["Centre for Environmental and Information Technology", "EIT"],
  ["Grad House", "GH"], ["Graduate House", "GH"],
  ["Tatham", "TC"],
  ["Chemistry 2", "C2"],
  ["Biology 1", "B1"],
  ["Earth Sciences", "ESC"], ["Earth Science", "ESC"], ["Dino Pit", "ESC"],
  ["Carl Pollock", "CPH"], ["POETS", "CPH"],
  ["Village 1", "V1"],
  ["Ron Eydt", "REV"],
  ["Fed Hall", "FED"], ["Federation Hall", "FED"],
  ["SJ1", "SJU"], ["SJ2", "SJU"], ["St. Jerome", "SJU"], ["Sweeney Hall", "SJU"], ["Vanstone", "SJU"],
  ["Renison", "REN"],
  ["Conrad Grebel", "CGR"],
  ["United College", "UTD"],
  ["Optometry", "OPT"],
  ["LHN", "LHI"], ["Lyle S. Hallman", "LHI"],
  ["EXP", "AHS"], ["Health Expansion", "AHS"],
  ["Columbia Lake", "LAKE"],
];
