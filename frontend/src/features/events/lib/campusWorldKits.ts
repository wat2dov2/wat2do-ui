/**
 * How the campus, and the map around it, look in each theme: a flat, unlit model whose walls take
 * one of two colours by which way they face the sun, with thin edge lines and
 * tinted shadows. Buildings holding events wear their own colours; the picked
 * one turns yellow. Light is golden hour, dark is night.
 */
export interface Kit {
  sky: { top: string; horizon: string; fog: string };
  ground: { land: string; park: string; wood: string; pitch: string; parking: string; water: string; /** Water seen from further out than the campus: whole lakes and oceans, so calmer. */ farWater: string; roads: string[]; roadCasing: string };
  /** Names on the map, and the outline they read on over anything. */
  label: { text: string; outline: string };
  building: { wallA: string; wallB: string; roof: string; edge: string };
  event: { wallA: string; wallB: string; roof: string };
  hovered: { wallA: string; wallB: string; roof: string };
  selected: { wallA: string; wallB: string; roof: string };
  /** How much of an event building's own colour shines regardless of light (0-1). */
  glow: number;
  tree: { light: string; shade: string; trunk: string };
  shadow: { color: string; opacity: number } | null;
  /** A soft glow on the ground under event buildings. */
  halo: { color: string; opacity: number } | null;
  /** Where the sun stands, in degrees: wall colours and shadows follow it. */
  sun: { altitude: number; azimuth: number };
}
export const KITS: Record<"golden" | "night", Kit> = {
  golden: {
    sky: { top: "#f2a6bd", horizon: "#F7B7C8", fog: "#FFD9A8" },
    ground: { land: "#F4E1D6", park: "#DADFB6", wood: "#DADFB6", pitch: "#DADFB6", parking: "#ecd6cb", water: "#F2A7C3", farWater: "#CCC8DF", roads: ["#FFF6EC", "#FFF6EC", "#FFF6EC", "#FFF6EC", "#fbefe3", "#F2A7C3"], roadCasing: "#D9BDB0" },
    label: { text: "#2a1f70", outline: "#f4e1d6" },
    building: { wallA: "#E2BFA4", wallB: "#A99BB5", roof: "#EAD6CC", edge: "#C2A9A8" },
    event: { wallA: "#FFB03B", wallB: "#4B3FB5", roof: "#FFF1DC" },
    hovered: { wallA: "#FFC266", wallB: "#6357d0", roof: "#FFF8EC" },
    selected: { wallA: "#FFD34D", wallB: "#E6B020", roof: "#FFF4C7" },
    glow: 0,
    tree: { light: "#C4C98F", shade: "#8B7FA3", trunk: "#A58FA6" },
    shadow: { color: "#9c6f93", opacity: 0.45 },
    halo: null,
    sun: { altitude: 20, azimuth: 100 },
  },
  night: {
    sky: { top: "#07062a", horizon: "#0E0D38", fog: "#1A1957" },
    ground: { land: "#17164F", park: "#15274F", wood: "#15274F", pitch: "#15274F", parking: "#1b1a58", water: "#0B0A2E", farWater: "#0B0A2E", roads: ["#2B2B7C", "#2B2B7C", "#2B2B7C", "#26266f", "#22225f", "#0B0A2E"], roadCasing: "#17164F" },
    label: { text: "#dde3ff", outline: "#17164f" },
    building: { wallA: "#1D1C5C", wallB: "#191850", roof: "#222169", edge: "#2B2A78" },
    event: { wallA: "#9aa2ff", wallB: "#5d65e6", roof: "#7b82ff" },
    hovered: { wallA: "#b6bcff", wallB: "#767df0", roof: "#9aa0ff" },
    selected: { wallA: "#FFD34D", wallB: "#d9a91c", roof: "#ffe58a" },
    glow: 0.35,
    tree: { light: "#1C3460", shade: "#14244C", trunk: "#14244C" },
    shadow: null,
    halo: { color: "#6C76F0", opacity: 0.55 },
    sun: { altitude: 50, azimuth: 115 },
  },
};
/** How wide each class of line is, in metres: roads from major to footpath, then waterways. */
export const LINE_METRES = [15, 12, 9, 5.2, 2.6, 5.5];
/** How much wider the edge under the major roads (the first three classes) is. */
export const ROAD_CASING_METRES = 2.4;
