import { Map as WebMap, type ExpressionSpecification, type FilterSpecification, type GeoJSONSource, type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { CampusWorldAsset } from "@/features/events/lib/campusWorld";
import { webMapZoom, worldToLatLon } from "@/features/events/lib/campusWorldGeometry";
import { LINE_METRES, ROAD_CASING_METRES, type Kit } from "@/features/events/lib/campusWorldKits";

export interface CampusSurroundingsOptions {
  /** The element it fills, under the campus's canvas. */
  container: HTMLElement;
  /** [latitude, longitude] of the campus, where its lines are as wide as the campus's own. */
  origin: readonly [number, number];
  kit: Kit;
  /** The reader's language, for the names of cities and countries. */
  language: string;
  /** The vector tiles (OpenMapTiles layers) and the glyphs of its names. */
  tilesUrl: string;
  glyphsUrl: string;
  /** The campus, in metres from the origin: west, north, east, south. */
  box: CampusWorldAsset["box"];
  /** The zoom from which out the campus itself no longer shows, so its water may change colour. */
  goneZoom: number;
  /** Its first picture is complete. */
  onReady: () => void;
}

/** A name that lies over the map, which the map's own names keep clear of. */
export interface NameOver {
  text: string;
  at: [longitude: number, latitude: number];
  /** How far right and down of there its middle stands, in pixels. */
  offset: [x: number, y: number];
}

/** The campus camera in a web map's terms: degrees and pixels. */
export interface SurroundingsView {
  center: [longitude: number, latitude: number];
  zoom: number;
  pitch: number;
  bearing: number;
  /** The camera's whole vertical field of view. */
  fov: number;
  /** How far right and down of the middle the centre stands. */
  offset: { x: number; y: number };
}

/** Roads by OpenMapTiles class, least first: their width in metres and at least in pixels, the kit's colour, and from which zoom they show. Those the campus has too are as wide as its own. */
const ROADS: { classes: string[]; metres: number; least: number; colour: number; from: number; edged: boolean }[] = [
  { classes: ["path"], metres: LINE_METRES[4], least: 1, colour: 4, from: 14, edged: false },
  { classes: ["service", "track"], metres: LINE_METRES[3], least: 1, colour: 3, from: 13, edged: false },
  { classes: ["minor"], metres: LINE_METRES[2], least: 1, colour: 2, from: 12, edged: true },
  { classes: ["tertiary"], metres: LINE_METRES[1], least: 1.2, colour: 1, from: 10, edged: true },
  { classes: ["secondary"], metres: LINE_METRES[0], least: 1.6, colour: 0, from: 8, edged: true },
  { classes: ["primary", "trunk"], metres: 18, least: 2.2, colour: 0, from: 6, edged: true },
  { classes: ["motorway"], metres: 22, least: 3, colour: 0, from: 4, edged: true },
];
/** A road's two edges together are never thinner than this. */
const ROAD_CASING_PIXELS = 1.4;
/** From here in, a line is as wide as on the ground; further out it would be too thin to see. */
const TRUE_WIDTH_ZOOM = 14;
/** MapLibre only estimates how far the top of the map is, and a little short when the centre stands above the middle (over a sheet): it draws this many times further. */
const FURTHER = 1.1;
/** The source of the names over the map, and the size of their letters. */
const NAMES_OVER = "names-over", NAMES_OVER_SIZE = 13;
/** Zoom levels the water takes to turn calm once the campus is gone. */
const WATER_TURNS = 1.3;

/** The names of places, busiest first: which, at which zooms, and how large (from the first zoom to the last). All are smaller, lighter and fainter than the names of events. */
const NAMES: { id: string; classes: string[]; from: number; to: number; size: [number, number] }[] = [
  { id: "countries", classes: ["country"], from: 0, to: 7, size: [10, 12] },
  { id: "states", classes: ["state", "province"], from: 4, to: 8, size: [9.5, 11] },
  { id: "cities", classes: ["city"], from: 3.5, to: 14, size: [10.5, 12] },
  { id: "towns", classes: ["town"], from: 7.5, to: 15, size: [10, 11.5] },
  { id: "villages", classes: ["village", "suburb", "borough"], from: 10.5, to: 16, size: [9.5, 11] },
  { id: "neighbourhoods", classes: ["neighbourhood", "quarter", "hamlet"], from: 13, to: 18, size: [9.5, 11] },
];

/** The campus's own water while the campus shows; further out, where it is whole oceans, a calmer one. */
const waterColour = ({ ground }: Kit, goneZoom: number): ExpressionSpecification =>
  ["interpolate", ["linear"], ["zoom"], goneZoom - WATER_TURNS, ground.farWater, goneZoom, ground.water];

function surroundingsStyle({ origin, kit, language, tilesUrl, glyphsUrl, goneZoom, box: [west, north, east, south] }: CampusSurroundingsOptions): StyleSpecification {
  const { ground, building, label } = kit;
  const source = "world";
  const pixels = (metres: number, zoom: number) => metres * 2 ** (zoom - webMapZoom(1, 1, origin));
  /** A line this many metres wide on the ground, and never thinner than `least` pixels from far out. */
  const width = (metres: number, least: number): ExpressionSpecification => ["interpolate", ["exponential", 2], ["zoom"],
    4, least * 0.5, 10, Math.max(least, pixels(metres, 10)), TRUE_WIDTH_ZOOM, pixels(metres, TRUE_WIDTH_ZOOM), 24, pixels(metres, 24)];
  const classIn = (classes: string[]): ExpressionSpecification => ["match", ["get", "class"], classes, true, false];
  const water = waterColour(kit, goneZoom);
  // The campus names its own places: no street or neighbourhood name of the map's shows through it.
  const corners = [[west, north], [east, north], [east, south], [west, south], [west, north]].map(([x, z]) => worldToLatLon(x, z, origin).reverse());
  const offCampus: ExpressionSpecification = ["!", ["within", { type: "Polygon", coordinates: [corners] }]];
  const area = (id: string, sourceLayer: string, colour: string | ExpressionSpecification, filter?: FilterSpecification): LayerSpecification =>
    ({ id, type: "fill", source, "source-layer": sourceLayer, ...(filter && { filter }), paint: { "fill-color": colour } });
  const road = ({ classes, metres, least, colour, from, edged }: (typeof ROADS)[number], casing: boolean): LayerSpecification[] => casing && !edged ? [] : [{
    id: `${casing ? "casing" : "road"}-${classes[0]}`, type: "line", source, "source-layer": "transportation", minzoom: from,
    filter: ["all", ["==", ["geometry-type"], "LineString"], classIn(classes), ["!=", ["get", "brunnel"], "tunnel"]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: casing
      ? { "line-color": ground.roadCasing, "line-width": width(metres + ROAD_CASING_METRES, least + ROAD_CASING_PIXELS) }
      : { "line-color": ground.roads[colour], "line-width": width(metres, least) },
  }];
  const border = (id: string, level: number, least: number, from: number): LayerSpecification => ({
    id, type: "line", source, "source-layer": "boundary", minzoom: from,
    filter: ["all", ["==", ["get", "admin_level"], level], ["!=", ["get", "maritime"], 1]],
    paint: { "line-color": building.edge, "line-width": least, "line-dasharray": [3, 2] },
  });
  const text = { "text-color": label.text, "text-halo-color": label.outline, "text-halo-width": 1.5 };
  const name: ExpressionSpecification = ["coalesce", ["get", `name:${language}`], ["get", "name:latin"], ["get", "name"]];

  return {
    version: 8,
    glyphs: glyphsUrl,
    sources: { [source]: { type: "vector", url: tilesUrl }, [NAMES_OVER]: { type: "geojson", data: { type: "FeatureCollection", features: [] } } },
    layers: [
      { id: "land", type: "background", paint: { "background-color": ground.land } },
      area("woods", "landcover", ground.wood, classIn(["wood", "grass"])),
      area("parks", "park", ground.park),
      area("fields", "landuse", ground.pitch, classIn(["pitch", "track", "cemetery"])),
      area("water", "water", water, ["!=", ["get", "brunnel"], "tunnel"]),
      {
        id: "streams", type: "line", source, "source-layer": "waterway", minzoom: 8,
        filter: ["!=", ["get", "brunnel"], "tunnel"],
        paint: { "line-color": water, "line-width": width(LINE_METRES[5], 0.8) },
      },
      ...ROADS.flatMap(kind => road(kind, true)),
      ...ROADS.flatMap(kind => road(kind, false)),
      { ...area("buildings", "building", building.roof), minzoom: 13, paint: { "fill-color": building.roof, "fill-outline-color": building.edge } } as LayerSpecification,
      border("states-border", 4, 0.8, 3),
      border("countries-border", 2, 1.4, 0),
      {
        id: "street-names", type: "symbol", source, "source-layer": "transportation_name", minzoom: 14, filter: offCampus,
        layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 10.5 },
        paint: { ...text, "text-opacity": 0.6 },
      },
      ...NAMES.map(({ id, classes, from, to, size }): LayerSpecification => ({
        id, type: "symbol", source, "source-layer": "place", minzoom: from, maxzoom: to,
        filter: from > 10 ? ["all", classIn(classes), offCampus] : classIn(classes),
        layout: {
          "text-field": name, "text-font": ["Noto Sans Regular"], "text-max-width": 8,
          "text-size": ["interpolate", ["linear"], ["zoom"], from, size[0], to, size[1]],
          "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
        },
        paint: { ...text, "text-opacity": 0.65 },
      })).reverse(),
      // Drawn by the page, over everything; here, unseen, they only take their place before any name of the map's own.
      {
        id: NAMES_OVER, type: "symbol", source: NAMES_OVER,
        layout: { "text-field": ["get", "text"], "text-font": ["Noto Sans Bold"], "text-size": NAMES_OVER_SIZE, "text-max-width": 99, "text-offset": ["array", "number", 2, ["get", "offset"]], "text-allow-overlap": true, "text-padding": 4 },
        paint: { "text-opacity": 0 },
      },
    ],
  };
}

/**
 * The rest of the world around a 3D campus: streets, water, parks and the
 * names of places, in the campus's own colours, on a web map that has no
 * camera of its own. The scene shows it through the campus's camera, in the
 * same frame it draws the campus, so the two are one ground.
 */
export class CampusSurroundings {
  /** Its first picture is complete, so the campus can give way to it. */
  ready = false;
  private readonly map: WebMap;
  private readonly kit: Kit;
  private fov = 0;

  constructor(options: CampusSurroundingsOptions, view: SurroundingsView, pixelRatio: number) {
    const { center, zoom, pitch, bearing } = view;
    this.kit = options.kit;
    this.map = new WebMap({
      container: options.container,
      style: surroundingsStyle(options),
      center, zoom, pitch, bearing, pixelRatio,
      interactive: false,
      attributionControl: false,
      trackResize: false,
      maxPitch: 85,
      fadeDuration: 0,
      // The scene keeps its camera in range; two sets of limits would part them.
      transformConstrain: (lngLat, mapZoom) => ({ center: lngLat, zoom: mapZoom ?? 0 }),
    });
    this.show(view);
    this.map.once("load", () => {
      this.ready = true;
      options.onReady();
    });
    // A tile that will not load leaves plain land there.
    this.map.on("error", () => {});
  }

  /** Draws it from this view, now. */
  show({ center, zoom, pitch, bearing, fov, offset }: SurroundingsView) {
    if (fov !== this.fov) {
      this.fov = fov;
      this.map.setVerticalFieldOfView(fov);
    }
    const padding = { left: Math.max(0, 2 * offset.x), right: Math.max(0, -2 * offset.x), top: Math.max(0, 2 * offset.y), bottom: Math.max(0, -2 * offset.y) };
    const { transform } = this.map;
    transform.clearNearFarZOverride();
    this.map.jumpTo({ center, zoom, pitch, bearing, padding });
    transform.overrideNearFarZ(transform.nearZ, transform.farZ * FURTHER);
    this.map.redraw();
  }

  /** The names the page draws over the map now. */
  keepClearOf(names: readonly NameOver[]) {
    const features = names.map(({ text, at, offset }) => ({ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: at }, properties: { text, offset: offset.map(pixels => pixels / NAMES_OVER_SIZE) } }));
    const show = () => this.map.getSource<GeoJSONSource>(NAMES_OVER)?.setData({ type: "FeatureCollection", features });
    if (this.map.isStyleLoaded()) show();
    else this.map.once("styledata", show);
  }

  /** Fits its element again, at this many device pixels per pixel; the campus is gone from sight from another zoom then. */
  resize(pixelRatio: number, goneZoom: number) {
    this.map.setPixelRatio(pixelRatio);
    if (!this.ready) return;
    this.map.setPaintProperty("water", "fill-color", waterColour(this.kit, goneZoom));
    this.map.setPaintProperty("streams", "line-color", waterColour(this.kit, goneZoom));
  }

  dispose() {
    this.map.remove();
  }
}
