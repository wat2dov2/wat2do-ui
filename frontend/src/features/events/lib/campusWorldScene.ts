import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Euler,
  Float32BufferAttribute,
  Fog,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  Scene,
  ShaderMaterial,
  ShadowMaterial,
  ShapeUtils,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  type Material,
  type Ray,
} from "three";
import type { CampusSurroundings, CampusSurroundingsOptions, SurroundingsView } from "@/features/events/lib/campusSurroundings";
import { worldRing, type CampusWorldAsset, type EventPlace, type MapPin } from "@/features/events/lib/campusWorld";
import { clampView, clearCentre, drawnTilt, earthMap, flightBetween, placeNames, pointInRing, webMapZoom, worldToLatLon, type WorldPoint, type WorldView, type WorldViewLimits } from "@/features/events/lib/campusWorldGeometry";
import { KITS, LINE_METRES, ROAD_CASING_METRES, type Kit } from "@/features/events/lib/campusWorldKits";

export interface CampusWorldSceneOptions {
  canvas: HTMLCanvasElement;
  /** The element the scene fills; it gets the kit's colours for the sky, names and lit dots as `--campus-sky-top`, `--campus-sky-horizon`, `--campus-label`, `--campus-label-halo`, `--campus-lit` and `--campus-lit-edge`. */
  surface: HTMLElement;
  /**
   * Holds the pins, each marked `data-campus-anchor="<pin id>"` (see `setPins`); the scene sets `data-detail` ("near" shows full names, "far" short codes) and each pin's `data-selected`, and where its point is from its name: `--pin-x` and `--pin-y` from the corner, `--pin-lead` and `--pin-turn` the line from the point to the nearest of its edge.
   * It covers the part of the surface clear of what floats over its top (the page's filter bar): its top is where pins may reach and where the camera centres from.
   */
  overlay: HTMLElement;
  world: CampusWorldAsset;
  /** The campus's own places, by id. */
  places: Map<string, EventPlace>;
  limits: Pick<WorldViewLimits, "minDistance" | "maxTilt">;
  /** What the map around the campus is drawn in and from; it loads once the campus shows. */
  surroundings: Pick<CampusSurroundingsOptions, "container" | "language" | "tilesUrl" | "glyphsUrl">;
  /** Average frame time, while moving, above which the scene lowers its quality. */
  slowFrameMs: number;
  reducedMotion: boolean;
  /** The site's theme: golden hour in light, night in dark. */
  dark: boolean;
  /** Where the camera starts (a theme switch makes the scene again where the last one stood). */
  view?: WorldView;
  /** The panel or sheet cover it starts centred clear of (see `setInset`). */
  inset?: { right: number; bottom: number };
  /** A tap on a building with events (its place id), or on anything else (null). */
  onSelect: (placeId: string | null) => void;
  /** How many metres of ground a pixel at the view's centre covers now, in steps of half a zoom level. */
  onScale: (metresPerPixel: number) => void;
  /** Whether any of the campus is on the map, each time that changes from true, where it starts. */
  onCampusSeen: (seen: boolean) => void;
  /** The browser took the WebGL context away for good. */
  onContextLost: () => void;
}

type Quality = "high" | "medium" | "low";
interface BuildingInfo {
  x0: number; x1: number; z0: number; z1: number;
  height: number; base: number;
  rings: WorldPoint[][];
  walls: [start: number, count: number];
  roofs: [start: number, count: number];
}
interface Gesture {
  mode: "pan" | "rotate" | "two";
  last: { x: number; y: number };
  samples: { t: number; dx: number; dz: number }[];
  touch: boolean;
  a?: { x: number; y: number }; b?: { x: number; y: number };
  a0?: { x: number; y: number }; b0?: { x: number; y: number };
  decided?: "tilt" | "pinch";
}

const DEG = Math.PI / 180;

/** The halo reaches this far past an event building's footprint, in metres. */
const HALO_METRES = 30;
/** Seconds the camera takes to catch up with its goal; a scroll or pinch zoom catches up faster (Tony, 2026-12-12: zooming was too slow). */
const FOLLOW = { dragging: 0.1, zooming: 0.15, settling: 0.35, flying: 0.5 } as const;
/** A flick's speed carries the goal on for this long after release. */
const FLICK_SECONDS = 0.3;
/** A drag moves the map this share of the way the pointer goes (Tony, 2026-12-08: one to one felt too fast). */
const PAN_SPEED = 0.5;
/**
 * Each wheel or trackpad scroll event zooms the camera by this ratio from where it is now, so a long or fast
 * scroll keeps the pace of its first tick (Tony, 2026-12-08: it used to pick up pace). With FOLLOW.zooming a
 * second of trackpad scrolling zooms about 10 times, against about 2 at 1.25 and 0.35 s (Tony, 2026-12-12: too slow).
 */
const WHEEL_STEP = Math.log(1.4);
/** A trackpad pinch (Ctrl + wheel) follows the fingers: the distance scales by e^(delta × this) per pixel. */
const PINCH_WHEEL_ZOOM = 0.01;
/** A flight looks this many times further across, or in or out, than it does here before it goes out, across and in again. */
const FAR = 12;
/** Such a flight takes this long per unit of its length, within limits. */
const FLIGHT_SECONDS = { perLength: 0.2, least: 0.8, most: 3 } as const;
/** A zoom holds the ground under the pointer, up to this many camera distances away: near the horizon it would leap. */
const ZOOM_REACH = 3;
/** The campus gives way to the map around it between these distances past its box, in metres... */
const EDGE = { from: 60, to: 420 } as const;
/** ...and as the reader goes out, between these distances of the camera. */
const FADE = { from: 5000, to: 10000 } as const;
/** Seconds the surroundings take to appear once they are ready. */
const APPEAR_SECONDS = 0.4;
const ROAD_ORDER = [10, 9, 8, 7, 7.5, 5];
const AREA_ORDER = { park: 1, wood: 2, pitch: 3, parking: 4, water: 6 } as const;
/** Extra trees scattered in woods, at most. */
const WOOD_TREE_BUDGET = 840;
/** Share of the mapped single trees drawn. */
const TREE_SHARE = 0.6;
/** Labels show only nearer than this. */
const FULL_NAME_DISTANCE = 420;
/** A name that had to move further than this from its point, in pixels, is tied to it by a line. */
const LEAD_FROM = 12;
const QUALITY: Record<Quality, { pixelRatio: number; shadow: number }> = {
  high: { pixelRatio: 2, shadow: 2048 },
  medium: { pixelRatio: 1.5, shadow: 1024 },
  low: { pixelRatio: 1, shadow: 0 },
};

/** A quad over the whole canvas that finds the ground point each pixel looks at; depth-tested behind every building. */
const GROUND_QUAD = {
  vertex: `
uniform mat4 uUnproject;
uniform mat4 uCamera;
varying vec3 vRay;
void main() {
  vRay = mat3(uCamera) * (uUnproject * vec4(position.xy, 1.0, 1.0)).xyz;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`,
  /** Fragment start: nothing above the horizon, and `away` is how many rays long the way to the ground is. */
  fragment: `
varying vec3 vRay;
uniform vec3 uColor;
void main() {
  if (vRay.y >= 0.0) discard;
  float away = cameraPosition.y / -vRay.y;`,
};
/** How much of the campus's own ground shows at a point: all of it on campus, none past its edge once the map around it is there. */
const CAMPUS_GROUND = `
uniform vec4 uBox;
uniform float uSurrounded;
float campusGround(vec2 at) {
  float past = length(max(max(uBox.xy - at, at - uBox.zw), 0.0));
  return 1.0 - uSurrounded * smoothstep(${EDGE.from.toFixed(1)}, ${EDGE.to.toFixed(1)}, past);
}`;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const smoothstep = (from: number, to: number, value: number) => { const t = clamp((value - from) / (to - from), 0, 1); return t * t * (3 - 2 * t); };
/** A critically damped spring step (Game Programming Gems 4, 1.10): [new value, new velocity]. */
function smoothDamp(current: number, target: number, velocity: number, smoothTime: number, dt: number): [number, number] {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  const nextVelocity = (velocity - omega * temp) * decay;
  const next = target + (change + temp) * decay;
  // Never overshoot the target.
  if ((target - current > 0) === (next > target)) return [target, 0];
  return [next, nextVelocity];
}
function seededRandom(seed: number) {
  let state = seed >>> 0 || 1;
  return () => { state ^= state << 13; state >>>= 0; state ^= state >> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
}
const signedArea = (ring: readonly WorldPoint[]) => ring.reduce((sum, [x1, z1], i) => { const [x2, z2] = ring[(i + 1) % ring.length]; return sum + x1 * z2 - x2 * z1; }, 0) / 2;

/** Flat ground triangles, always facing up. */
class Ground {
  readonly positions: number[] = [];
  triangle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number) {
    if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) >= 0) this.positions.push(ax, 0, az, bx, 0, bz, cx, 0, cz);
    else this.positions.push(ax, 0, az, cx, 0, cz, bx, 0, bz);
  }
  polygon(rings: WorldPoint[][]) {
    const outer = rings[0].map(([x, z]) => new Vector2(x, z));
    const holes = rings.slice(1).map(ring => ring.map(([x, z]) => new Vector2(x, z)));
    let triangles: number[][];
    try { triangles = ShapeUtils.triangulateShape(outer, holes); } catch { return; }
    const all = outer.concat(...holes);
    for (const [a, b, c] of triangles) this.triangle(all[a].x, all[a].y, all[b].x, all[b].y, all[c].x, all[c].y);
  }
  disc(x: number, z: number, radius: number, sides: number) {
    for (let i = 0; i < sides; i++) {
      const a0 = i / sides * Math.PI * 2, a1 = (i + 1) / sides * Math.PI * 2;
      this.triangle(x, z, x + Math.cos(a0) * radius, z + Math.sin(a0) * radius, x + Math.cos(a1) * radius, z + Math.sin(a1) * radius);
    }
  }
  line(points: WorldPoint[], width: number, caps: boolean) {
    const halfWidth = width / 2, n = points.length;
    if (n < 2) return;
    const left: WorldPoint[] = [], right: WorldPoint[] = [];
    for (let i = 0; i < n; i++) {
      const p = points[i], a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
      let dx0 = p[0] - a[0], dz0 = p[1] - a[1], dx1 = b[0] - p[0], dz1 = b[1] - p[1];
      const l0 = Math.hypot(dx0, dz0) || 1, l1 = Math.hypot(dx1, dz1) || 1;
      if (i === 0) { dx0 = dx1; dz0 = dz1; }
      if (i === n - 1) { dx1 = dx0; dz1 = dz0; }
      const n0x = -dz0 / (i === 0 ? l1 : l0), n0z = dx0 / (i === 0 ? l1 : l0), n1x = -dz1 / (i === n - 1 ? l0 : l1), n1z = dx1 / (i === n - 1 ? l0 : l1);
      let nx = n0x + n1x, nz = n0z + n1z;
      const length = Math.hypot(nx, nz) || 1;
      nx /= length; nz /= length;
      const miter = Math.min(2.2, 1 / Math.max(0.3, nx * n1x + nz * n1z));
      left.push([p[0] + nx * halfWidth * miter, p[1] + nz * halfWidth * miter]);
      right.push([p[0] - nx * halfWidth * miter, p[1] - nz * halfWidth * miter]);
    }
    for (let i = 0; i < n - 1; i++) {
      this.triangle(left[i][0], left[i][1], right[i][0], right[i][1], left[i + 1][0], left[i + 1][1]);
      this.triangle(right[i][0], right[i][1], right[i + 1][0], right[i + 1][1], left[i + 1][0], left[i + 1][1]);
    }
    if (caps) { this.disc(points[0][0], points[0][1], halfWidth, 8); this.disc(points[n - 1][0], points[n - 1][1], halfWidth, 8); }
  }
  mesh(material: Material, order: number): Mesh {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
    const normals = new Float32Array(this.positions.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    geometry.setAttribute("normal", new BufferAttribute(normals, 3));
    const mesh = new Mesh(geometry, material);
    mesh.renderOrder = order;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}

/**
 * The campus in three.js: ground, roads, buildings, trees and their shadows
 * in the theme's kit, and a camera that goes anywhere on Earth. Past its edge,
 * and from far out, the campus gives way to its surroundings, a web map drawn
 * under it through the same camera; until that is there its plain land runs
 * on. It renders only when something changed. Buildings holding events wear
 * the kit's event colours and are tappable; pins are the overlay's own
 * elements, moved over their places.
 */
export class CampusWorldScene {
  private readonly options: CampusWorldSceneOptions;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(40, 1, 2, 20000);
  private readonly sun = new DirectionalLight(0xffffff, 2.4);
  private readonly sunDirection = new Vector3(0, 1, 0);
  private limits: WorldViewLimits;
  private view: WorldView;
  private readonly buildings: BuildingInfo[] = [];
  private readonly placeOfBuilding = new Map<number, string>();
  private wallGeometry!: BufferGeometry;
  private roofGeometry!: BufferGeometry;
  /** Per wall vertex: how squarely it faces the sun (0-1), which picks between the kit's two wall colours. */
  private wallFacing: number[] = [];
  private quality: Quality;
  private readonly kit: Kit;
  private readonly frameTimes: number[] = [];
  private lastFrame = 0;
  private frame = 0;
  /** Where the camera is heading; `view` follows it smoothly. */
  private goal: WorldView;
  private readonly velocity = { x: 0, z: 0, distance: 0, tilt: 0, heading: 0 };
  private followTime: number = FOLLOW.settling;
  private lastStep = 0;
  /** A flight between two places far apart, while it lasts. */
  private flight: { at: (progress: number) => WorldView; progress: number; seconds: number } | null = null;
  /** The map around the campus: not asked for before the campus shows, null until it is here (and for good if it cannot load). */
  private surroundings: CampusSurroundings | null | undefined;
  private disposed = false;
  /** Shared by everything drawn on the ground: the campus's box, and how far its surroundings have appeared (0-1). */
  private readonly groundUniforms: { uBox: { value: Vector4 }; uSurrounded: { value: number } };
  private readonly haze: Record<"uNear" | "uFar", { value: number }> = { uNear: { value: 1 }, uFar: { value: 2 } };
  /** How much of the campus itself shows from this far out (0-1). */
  private campusShows = 1;
  private scale = 0;
  private campusSeen = true;
  private readonly halos = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ transparent: true, depthWrite: false, side: DoubleSide }));
  private active = new Set<number>();
  private hovered = -1;
  private selected = -1;
  private selectedPlace: string | null = null;
  /** The panel or sheet cover the view is centred clear of: `inset` eases toward `insetGoal` with the camera. */
  private inset = { right: 0, bottom: 0 };
  private insetGoal = { right: 0, bottom: 0 };
  private readonly insetVelocity = { right: 0, bottom: 0 };
  private width = 1;
  private height = 1;
  /** How far down the surface the overlay starts: the band under the floating filter bar. */
  private top = 0;
  /** The pins: where each name stands around its point, and its size, measured again whenever it is dressed otherwise. */
  private anchors: { element: HTMLElement; pin: MapPin; spot?: number; dress?: string; width: number; height: number }[] = [];
  /** The pins' names the map around the campus last heard of. */
  private namesOver = "";
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private gesture: Gesture | null = null;
  private press: { x: number; y: number; t: number; id: number; moved: boolean } | null = null;
  private hoverQueued: { x: number; y: number } | null = null;
  private readonly ray = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly projected = new Vector3();
  private readonly resizeObserver: ResizeObserver;
  private readonly cleanups: (() => void)[] = [];

  constructor(options: CampusWorldSceneOptions) {
    this.options = options;
    const { world } = options;
    this.kit = KITS[options.dark ? "night" : "golden"];
    this.limits = { ...options.limits, earth: earthMap(world.origin), screen: { width: 1, height: 1, focal: 1, down: 0 } };
    this.groundUniforms = { uBox: { value: new Vector4(...world.box) }, uSurrounded: { value: 0 } };
    this.view = options.view ? { ...options.view } : this.homeView();
    this.goal = { ...this.view };
    if (options.inset) this.inset = { ...options.inset };
    this.insetGoal = { ...this.inset };
    const coarse = matchMedia("(pointer: coarse)").matches;
    this.quality = coarse ? "medium" : "high";
    const pixelRatio = window.devicePixelRatio || 1;
    this.renderer = new WebGLRenderer({ canvas: options.canvas, antialias: pixelRatio < 2, alpha: true, powerPreference: "high-performance" });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.scene.fog = new Fog(this.kit.sky.fog, 2000, 6000);
    options.surface.style.setProperty("--campus-sky-top", this.kit.sky.top);
    options.surface.style.setProperty("--campus-sky-horizon", this.kit.sky.horizon);
    options.surface.style.setProperty("--campus-label", this.kit.label.text);
    options.surface.style.setProperty("--campus-label-halo", this.kit.label.outline);
    options.surface.style.setProperty("--campus-lit", this.kit.event.wallA);
    options.surface.style.setProperty("--campus-lit-edge", this.kit.event.wallB);
    const altitude = this.kit.sun.altitude * DEG, azimuth = this.kit.sun.azimuth * DEG;
    this.sunDirection.set(-Math.sin(azimuth) * Math.cos(altitude), Math.sin(altitude), Math.cos(azimuth) * Math.cos(altitude)).normalize();
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.scene.add(this.sun, this.sun.target);
    this.buildGround();
    this.buildBuildings();
    this.buildTrees();
    this.buildHalos();
    for (const place of options.places.values()) if (place.building >= 0) this.placeOfBuilding.set(place.building, place.id);
    this.listen();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(options.surface);
    this.resize();
    this.applyShadows();
    this.applyCamera();
  }

  /** Where the camera stands now, to carry over to the next scene. */
  currentView(): WorldView {
    return { ...this.goal };
  }

  /** The buildings of these places wear the event colours and are tappable. */
  setActivePlaces(placeIds: Iterable<string>) {
    const next = new Set<number>();
    for (const id of placeIds) {
      const building = this.options.places.get(id)?.building ?? -1;
      if (building >= 0) next.add(building);
    }
    const changed = [...this.active, ...next].filter(index => this.active.has(index) !== next.has(index));
    this.active = next;
    for (const index of changed) this.paint(index);
    if (this.hovered >= 0 && !next.has(this.hovered)) this.setHovered(-1);
    this.drawHalos();
    this.requestRender();
  }

  /** Highlights a place (or none) and, when `fly`, brings the camera to it. */
  select(place: EventPlace | null, fly: boolean) {
    this.selectedPlace = place?.id ?? null;
    const previous = this.selected;
    this.selected = place?.building ?? -1;
    if (previous >= 0) this.paint(previous);
    if (this.selected >= 0) this.paint(this.selected);
    if (place && fly) {
      const nearest = this.width < 640 ? 480 : 300;
      this.flyTo({ x: place.x, z: place.z, distance: clamp(Math.max(this.view.distance * 0.6, nearest), nearest, 700), tilt: clamp(this.view.tilt, 45 * DEG, 60 * DEG) });
    }
    this.requestRender();
  }

  /**
   * Keeps the campus centre clear of a panel over the map's right side, or a sheet over its bottom, this many pixels deep.
   * The centre glides there with the camera (at once with reduced motion): the first pick's card reports its size a
   * frame or two into the flight, and moving the view's centre at once jerked the whole map sideways.
   */
  setInset(inset: { right: number; bottom: number }) {
    this.insetGoal = { ...inset };
    if (this.options.reducedMotion) {
      this.inset = { ...inset };
      this.insetVelocity.right = this.insetVelocity.bottom = 0;
      this.applyViewOffset();
    }
    this.requestRender();
  }

  /** Puts these pins on the map, once their elements are in the overlay. */
  setPins(pins: readonly MapPin[]) {
    const byId = new Map(pins.map(pin => [pin.id, pin]));
    const spots = new Map(this.anchors.map(({ pin, spot }) => [pin.id, spot]));
    this.anchors = [...this.options.overlay.querySelectorAll<HTMLElement>("[data-campus-anchor]")].flatMap(element => {
      const pin = byId.get(element.dataset.campusAnchor ?? "");
      return pin ? [{ element, pin, spot: spots.get(pin.id), width: 0, height: 0 }] : [];
    });
    this.requestRender();
  }

  /** Keeps the names on the map around the campus clear of the pins and their names, where those came to rest. */
  private clearNames(shown: readonly { pin: MapPin; text: string; offset: [number, number] }[]) {
    const names = shown.flatMap(({ pin, text, offset }) => {
      const [latitude, longitude] = worldToLatLon(pin.x, pin.z, this.options.world.origin);
      const at: [number, number] = [longitude, latitude];
      return pin.dot ? [{ text, at, offset }, { text: "O", at, offset: [0, 0] as [number, number] }] : [{ text, at, offset }];
    });
    const heard = JSON.stringify(names);
    if (!this.surroundings?.ready || heard === this.namesOver) return;
    this.namesOver = heard;
    this.surroundings.keepClearOf(names);
  }

  /** Brings the camera to where these places stand apart on the map. */
  spread(places: readonly EventPlace[]) {
    const xs = places.map(place => place.x), zs = places.map(place => place.z);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const { width, height, focal } = this.limits.screen;
    this.flyTo({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, distance: focal * Math.max((x1 - x0) / (width * 0.6), (z1 - z0) / (height * 0.6)) });
  }

  /** Brings the camera back to the view the map opens on. */
  goHome() {
    this.flyTo(this.homeView());
  }


  requestRender = () => {
    if (!this.frame) this.frame = requestAnimationFrame(this.render);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    for (const cleanup of this.cleanups) cleanup();
    this.scene.traverse(object => {
      const mesh = object as Mesh;
      mesh.geometry?.dispose();
      const materials = ([] as Material[]).concat(mesh.material ?? []);
      for (const material of materials) {
        for (const value of Object.values(material)) if (value && typeof value === "object" && "isTexture" in value) (value as CanvasTexture).dispose();
        material.dispose();
      }
    });
    this.renderer.dispose();
    this.surroundings?.dispose();
  }

  // ---------- building the world ----------

  private add(mesh: Mesh) { this.scene.add(mesh); return mesh; }

  private buildGround() {
    const { world } = this.options;
    const { ground } = this.kit;
    const material = (hex: string) => {
      const paint = new MeshBasicMaterial({ color: new Color(hex), depthWrite: false, transparent: true, fog: false });
      paint.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, this.groundUniforms);
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec2 vGround;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGround = position.xz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\nvarying vec2 vGround;${CAMPUS_GROUND}`)
          .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.a *= campusGround(vGround);");
      };
      return paint;
    };
    // Bare land to the horizon, until the map around the campus is there: that one's land runs on under the campus, and knows where the sea begins.
    this.add(this.groundQuad(ground.land, 0, this.groundUniforms, "uniform float uSurrounded;", "1.0 - uSurrounded"));
    // The haze over the land grows as the fog does on the buildings.
    this.add(this.groundQuad(this.kit.sky.fog, 13, this.haze, "uniform mat4 uCamera;\nuniform float uNear;\nuniform float uFar;", "smoothstep(uNear, uFar, -dot(vRay, uCamera[2].xyz) * away)"));
    for (const kind of Object.keys(AREA_ORDER) as (keyof typeof AREA_ORDER)[]) {
      const area = new Ground();
      for (const polygon of world.a[kind] ?? []) area.polygon(polygon.map(worldRing));
      this.add(area.mesh(material(ground[kind]), AREA_ORDER[kind]));
    }
    // Waterways first, then paths, service roads and roads.
    for (const lineClass of [5, 4, 3, 2, 1, 0]) {
      const lines = new Ground();
      for (const line of world.r[lineClass] ?? []) lines.line(worldRing(line), LINE_METRES[lineClass], lineClass !== 5);
      this.add(lines.mesh(material(ground.roads[lineClass]), ROAD_ORDER[lineClass]));
    }
    // A slightly darker edge under the major roads.
    const casing = new Ground();
    for (const lineClass of [0, 1, 2]) for (const line of world.r[lineClass] ?? []) casing.line(worldRing(line), LINE_METRES[lineClass] + ROAD_CASING_METRES, true);
    this.add(casing.mesh(material(ground.roadCasing), 6.5));
    // The ground is unlit, so shadows land on a see-through layer that darkens only where shade falls.
    if (this.kit.shadow) {
      const catcher = new Mesh(new PlaneGeometry(24000, 24000), new ShadowMaterial({ color: new Color(this.kit.shadow.color), opacity: this.kit.shadow.opacity, depthWrite: false, fog: false }));
      catcher.rotation.x = -Math.PI / 2;
      catcher.position.y = 0.05;
      catcher.receiveShadow = true;
      catcher.renderOrder = 12;
      catcher.frustumCulled = false;
      this.scene.add(catcher);
    }
  }

  /** A colour over every bit of ground on the canvas, as strong at each point as `alpha` (GLSL) says. */
  private groundQuad(color: string, order: number, uniforms: ShaderMaterial["uniforms"], declarations: string, alpha: string): Mesh {
    const quad = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
      uniforms: { ...uniforms, uColor: { value: new Color(color) }, uUnproject: { value: this.camera.projectionMatrixInverse }, uCamera: { value: this.camera.matrixWorld } },
      vertexShader: GROUND_QUAD.vertex,
      fragmentShader: `${declarations}${GROUND_QUAD.fragment}\n  gl_FragColor = vec4(uColor, ${alpha});\n  #include <colorspace_fragment>\n}`,
      transparent: true,
      depthWrite: false,
    }));
    quad.renderOrder = order;
    quad.frustumCulled = false;
    return quad;
  }

  /** How much of what stands here is left where the campus gives way to its surroundings: all of it on campus, none past its edge. */
  private standing(x: number, z: number): number {
    const [x0, z0, x1, z1] = this.options.world.box;
    return 1 - smoothstep(EDGE.from, EDGE.to, Math.hypot(Math.max(x0 - x, x - x1, 0), Math.max(z0 - z, z - z1, 0)));
  }

  private buildBuildings() {
    const wallPositions: number[] = [], roofPositions: number[] = [];
    const sunX = this.sunDirection.x, sunZ = this.sunDirection.z, sunLength = Math.hypot(sunX, sunZ) || 1;
    for (const building of this.options.world.b) {
      const outer = worldRing(building.o);
      const holes = (building.i ?? []).map(worldRing);
      // Buildings sink into the ground towards the campus's edge, where the map around it draws their footprints.
      const left = this.standing(outer[0][0], outer[0][1]);
      const height = building.h * left, base = (building.m ?? 0) * left;
      const info: BuildingInfo = {
        x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, height, base, rings: [outer, ...holes],
        walls: [wallPositions.length / 3, 0], roofs: [roofPositions.length / 3, 0],
      };
      for (const [x, z] of outer) { info.x0 = Math.min(info.x0, x); info.x1 = Math.max(info.x1, x); info.z0 = Math.min(info.z0, z); info.z1 = Math.max(info.z1, z); }
      info.rings.forEach((ring, ringIndex) => {
        const area = signedArea(ring);
        const flip = ringIndex === 0 ? area > 0 : area < 0;
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], c = ring[(i + 1) % ring.length];
          const dx = c[0] - a[0], dz = c[1] - a[1], length = Math.hypot(dx, dz);
          if (length < 0.01) continue;
          let nx = -dz / length, nz = dx / length;
          if (flip) { nx = -nx; nz = -nz; }
          const A0 = [a[0], base, a[1]], C0 = [c[0], base, c[1]], C1 = [c[0], height, c[1]], A1 = [a[0], height, a[1]];
          const triangles = flip ? [[A0, C1, C0], [A0, A1, C1]] : [[A0, C0, C1], [A0, C1, A1]];
          const facing = clamp((nx * sunX + nz * sunZ) / sunLength * 0.5 + 0.5, 0, 1);
          for (const triangle of triangles) for (const corner of triangle) {
            wallPositions.push(...corner);
            this.wallFacing.push(facing);
          }
        }
      });
      info.walls[1] = wallPositions.length / 3 - info.walls[0];
      try {
        const outline = outer.map(([x, z]) => new Vector2(x, z));
        const holeOutlines = holes.map(ring => ring.map(([x, z]) => new Vector2(x, z)));
        const all = outline.concat(...holeOutlines);
        for (const [ia, ib, ic] of ShapeUtils.triangulateShape(outline, holeOutlines)) {
          const a = all[ia];
          let b = all[ib], c = all[ic];
          if ((b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y) < 0) [b, c] = [c, b];
          roofPositions.push(a.x, height, a.y, b.x, height, b.y, c.x, height, c.y);
        }
      } catch {
        // A footprint that cannot be triangulated keeps its walls and no roof.
      }
      info.roofs[1] = roofPositions.length / 3 - info.roofs[0];
      this.buildings.push(info);
    }
    this.wallGeometry = this.buildingGeometry(wallPositions);
    this.roofGeometry = this.buildingGeometry(roofPositions);
    this.buildings.forEach((_, index) => this.paint(index));
    // Event buildings glow a little in the night kit: their own colour shows whatever the light.
    const material = new MeshBasicMaterial({ vertexColors: true });
    material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float glow;\nvarying float vGlow;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = glow;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vGlow;")
        .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, vColor.rgb, vGlow);");
    };
    for (const geometry of [this.wallGeometry, this.roofGeometry]) {
      const mesh = new Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.renderOrder = 20;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.scene.add(mesh);
      const edges = new LineSegments(new EdgesGeometry(geometry, 20), new LineBasicMaterial({ color: new Color(this.kit.building.edge) }));
      edges.renderOrder = 21;
      edges.frustumCulled = false;
      edges.matrixAutoUpdate = false;
      this.scene.add(edges);
    }
  }

  private buildingGeometry(positions: number[]): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new Float32BufferAttribute(new Float32Array(positions.length), 3));
    geometry.setAttribute("glow", new Float32BufferAttribute(new Float32Array(positions.length / 3), 1));
    return geometry;
  }

  /** Colours one building: the kit's neutral colours, or its event, hovered or picked ones. */
  private paint(index: number) {
    const building = this.buildings[index];
    const isEvent = this.active.has(index);
    const look = index === this.selected ? this.kit.selected : !isEvent ? this.kit.building : index === this.hovered ? this.kit.hovered : this.kit.event;
    const wallA = new Color(look.wallA), wallB = new Color(look.wallB), roof = new Color(look.roof), mixed = new Color();
    const glow = isEvent ? this.kit.glow : 0;
    const walls = this.wallGeometry.attributes.color as BufferAttribute, roofs = this.roofGeometry.attributes.color as BufferAttribute;
    const wallGlow = this.wallGeometry.attributes.glow as BufferAttribute, roofGlow = this.roofGeometry.attributes.glow as BufferAttribute;
    for (let v = building.walls[0]; v < building.walls[0] + building.walls[1]; v++) {
      mixed.copy(wallB).lerp(wallA, this.wallFacing[v]);
      walls.setXYZ(v, mixed.r, mixed.g, mixed.b);
      wallGlow.setX(v, glow);
    }
    for (let v = building.roofs[0]; v < building.roofs[0] + building.roofs[1]; v++) {
      roofs.setXYZ(v, roof.r, roof.g, roof.b);
      roofGlow.setX(v, glow);
    }
    walls.needsUpdate = roofs.needsUpdate = wallGlow.needsUpdate = roofGlow.needsUpdate = true;
    this.requestRender();
  }

  private buildTrees() {
    const { world } = this.options;
    const points: [number, number, boolean][] = [];
    const keep = seededRandom(7);
    for (const [x, z] of worldRing(world.t)) if (keep() < TREE_SHARE * this.standing(x, z)) points.push([x, z, false]);
    // Woods get trees scattered inside them, about one per 110 m².
    const random = seededRandom(424242);
    let budget = WOOD_TREE_BUDGET;
    for (const area of world.a.wood ?? []) {
      const ring = worldRing(area[0]);
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const [x, z] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      const count = Math.min(budget, Math.round(Math.abs(signedArea(ring)) / 110));
      for (let placed = 0, tries = 0; placed < count && tries < count * 3; tries++) {
        const x = x0 + random() * (x1 - x0), z = z0 + random() * (z1 - z0);
        if (pointInRing(x, z, ring) && this.standing(x, z) > 0.5) { points.push([x, z, true]); placed++; budget--; }
      }
      if (budget <= 0) break;
    }
    const trunkGeometry = new CylinderGeometry(0.22, 0.32, 1, 5);
    trunkGeometry.translate(0, 0.5, 0);
    const crowns = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshBasicMaterial(), points.length);
    const trunks = new InstancedMesh(trunkGeometry, new MeshBasicMaterial({ color: new Color(this.kit.tree.trunk) }), points.length);
    const matrix = new Matrix4(), rotation = new Quaternion(), scale = new Vector3(), position = new Vector3(), euler = new Euler(), tint = new Color();
    const light = new Color(this.kit.tree.light);
    const treeRandom = seededRandom(99);
    points.forEach(([x, z, wood], i) => {
      const radius = ((wood ? 3.2 : 2.6) + treeRandom() * 2.2) * 1.1;
      const trunkHeight = 2.2 + treeRandom() * 1.6;
      rotation.setFromEuler(euler.set(0, treeRandom() * Math.PI * 2, 0));
      crowns.setMatrixAt(i, matrix.compose(position.set(x, trunkHeight + radius * 1.05, z), rotation, scale.set(radius, radius, radius)));
      trunks.setMatrixAt(i, matrix.compose(position.set(x, 0, z), rotation, scale.set(1, trunkHeight + radius * 0.4, 1)));
      crowns.setColorAt(i, tint.set(this.kit.tree.shade).lerp(light, 0.35 + treeRandom() * 0.65));
    });
    for (const mesh of [crowns, trunks]) {
      mesh.castShadow = true;
      mesh.renderOrder = 21;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  /** The night kit's soft glow on the ground under event buildings. */
  private buildHalos() {
    const { halo } = this.kit;
    if (!halo) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.45, "rgba(255,255,255,0.55)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
    const material = this.halos.material as MeshBasicMaterial;
    material.map = new CanvasTexture(canvas);
    material.color.set(halo.color);
    material.opacity = halo.opacity;
    material.blending = AdditiveBlending;
    material.fog = false;
    this.halos.renderOrder = 11;
    this.halos.frustumCulled = false;
    this.scene.add(this.halos);
  }

  private drawHalos() {
    if (!this.kit.halo) return;
    const positions: number[] = [], uvs: number[] = [];
    for (const index of this.active) {
      const b = this.buildings[index];
      const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, r = Math.max(b.x1 - b.x0, b.z1 - b.z0) / 2 + HALO_METRES;
      for (const [x, z, u, v] of [[cx - r, cz - r, 0, 0], [cx + r, cz - r, 1, 0], [cx + r, cz + r, 1, 1], [cx - r, cz - r, 0, 0], [cx + r, cz + r, 1, 1], [cx - r, cz + r, 0, 1]]) {
        positions.push(x, 0.3, z);
        uvs.push(u, v);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    this.halos.geometry.dispose();
    this.halos.geometry = geometry;
    this.requestRender();
  }

  // ---------- camera and light ----------

  /** The view the map opens on. */
  private homeView(): WorldView {
    const { x, z, distance, tilt, heading } = this.options.world.home;
    return { x, z, distance, tilt: tilt * DEG, heading: heading * DEG };
  }

  private applyCamera() {
    this.view = clampView(this.view, this.limits);
    const { x, z, distance, heading } = this.view;
    const tilt = drawnTilt(this.view, this.limits.maxTilt);
    const across = Math.sin(tilt);
    this.camera.position.set(x + distance * across * Math.sin(heading), distance * Math.cos(tilt), z + distance * across * Math.cos(heading));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(x, 0, z);
    this.camera.near = Math.max(1.5, distance * 0.03);
    this.camera.far = distance * 6 + 9000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const fog = this.scene.fog as Fog;
    this.haze.uNear.value = fog.near = distance * 1.1 + 900;
    this.haze.uFar.value = fog.far = distance * 2.6 + 3400;
    // The shadow map covers what the camera sees.
    const reach = clamp(distance * 0.95, 220, 2000);
    const shadowCamera = this.sun.shadow.camera;
    Object.assign(shadowCamera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 10, far: 9000 });
    shadowCamera.updateProjectionMatrix();
    this.placeSun();
  }

  private placeSun() {
    const { x, z } = this.view;
    this.sun.target.position.set(x, 0, z);
    this.sun.position.set(x + this.sunDirection.x * 4000, this.sunDirection.y * 4000, z + this.sunDirection.z * 4000);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  private applyShadows() {
    const size = QUALITY[this.quality].shadow;
    const on = size > 0 && this.kit.shadow !== null;
    if (this.renderer.shadowMap.enabled !== on) {
      this.renderer.shadowMap.enabled = on;
      this.scene.traverse(object => { const material = (object as Mesh).material as Material | undefined; if (material) material.needsUpdate = true; });
    }
    this.sun.castShadow = on;
    if (on && this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  private setQuality(quality: Quality) {
    this.quality = quality;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY[quality].pixelRatio));
    this.renderer.setSize(this.width, this.height, false);
    this.surroundings?.resize(this.renderer.getPixelRatio(), this.goneZoom());
    this.applyShadows();
  }

  private resize() {
    this.width = Math.max(1, this.options.surface.clientWidth);
    this.height = Math.max(1, this.options.surface.clientHeight);
    this.top = this.options.overlay.offsetTop;
    this.setQuality(this.quality);
    this.camera.aspect = this.width / this.height;
    // Narrow maps get a wider view so the campus still fits.
    this.camera.fov = this.width / this.height < 0.8 ? 52 : 40;
    this.limits = { ...this.limits, screen: { ...this.limits.screen, width: this.width, height: this.height, focal: this.height / 2 / Math.tan(this.camera.fov * DEG / 2) } };
    this.applyViewOffset();
    this.requestRender();
  }

  /** Centres the camera on what is left of the surface between the filter bar's band, a panel on the right and a sheet at the bottom. */
  private applyViewOffset() {
    const centre = this.centreOffset();
    this.limits = { ...this.limits, screen: { ...this.limits.screen, down: centre.y } };
    this.camera.setViewOffset(this.width, this.height, -centre.x, -centre.y, this.width, this.height);
  }

  private centreOffset() {
    return clearCentre(this.width, this.height, { top: this.top, ...this.inset });
  }

  /** The camera as the surroundings take it. */
  private surroundingsView(): SurroundingsView {
    const { origin } = this.options.world;
    const { x, z, distance, heading } = this.view;
    const [latitude, longitude] = worldToLatLon(x, z, origin);
    return {
      center: [longitude, latitude],
      zoom: webMapZoom(distance, this.limits.screen.focal, origin),
      pitch: drawnTilt(this.view, this.limits.maxTilt) / DEG,
      bearing: -heading / DEG,
      fov: this.camera.fov,
      offset: this.centreOffset(),
    };
  }

  /** Sets where the camera goes; it follows smoothly (at once with reduced motion). */
  private setGoal(target: Partial<WorldView>, followTime: number) {
    const next = clampView({ ...this.goal, ...target }, this.limits);
    // Turn the short way round.
    next.heading = this.view.heading + Math.atan2(Math.sin(next.heading - this.view.heading), Math.cos(next.heading - this.view.heading));
    this.goal = next;
    this.followTime = followTime;
    if (this.options.reducedMotion) {
      this.view = { ...next };
      for (const key of Object.keys(this.velocity) as (keyof WorldView)[]) this.velocity[key] = 0;
      this.applyCamera();
    }
    this.requestRender();
  }

  /** Flies to a view: straight there on campus; out, across and in again when it is far. */
  private flyTo(target: Partial<WorldView>) {
    this.setGoal(target, FOLLOW.flying);
    if (this.options.reducedMotion) return;
    const around = this.limits.earth.width;
    this.goal.x += around * Math.round((this.view.x - this.goal.x) / around);
    const { view, goal } = this;
    const across = Math.hypot(goal.x - view.x, goal.z - view.z) / Math.max(view.distance, goal.distance);
    const zoom = Math.max(goal.distance / view.distance, view.distance / goal.distance);
    if (across < FAR && zoom < FAR) return;
    const { length, at } = flightBetween({ ...view }, { ...goal });
    this.flight = { at, progress: 0, seconds: clamp(length * FLIGHT_SECONDS.perLength, FLIGHT_SECONDS.least, FLIGHT_SECONDS.most) };
  }

  /** Once around the Earth is where the reader was: the view stays on the map's one copy of the campus. */
  private wrapView() {
    const around = this.limits.earth.width;
    const turns = Math.round(this.view.x / around);
    if (!turns || this.flight) return;
    this.view.x -= turns * around;
    this.goal.x -= turns * around;
  }

  /** Moves the view, and its centre, for dt seconds; whether anything is still moving. */
  private follow(dt: number): boolean {
    const flying = this.flight ? this.fly(this.flight, dt) : this.chase(dt);
    const gliding = this.glideInset(dt);
    return flying || gliding;
  }

  /** Moves `view` along its flight. */
  private fly(flight: NonNullable<typeof this.flight>, dt: number): boolean {
    flight.progress += dt / flight.seconds;
    if (flight.progress < 1) this.view = flight.at(smoothstep(0, 1, flight.progress));
    else {
      this.view = { ...this.goal };
      this.flight = null;
    }
    return this.flight !== null;
  }

  /** Moves `view` toward `goal`. */
  private chase(dt: number): boolean {
    let moving = false;
    const near = { x: this.view.distance * 5e-5, z: this.view.distance * 5e-5, tilt: 0.0005, heading: 0.0005 };
    for (const key of ["x", "z", "tilt", "heading"] as const) {
      [this.view[key], this.velocity[key]] = smoothDamp(this.view[key], this.goal[key], this.velocity[key], this.followTime, dt);
      if (Math.abs(this.goal[key] - this.view[key]) > near[key]) moving = true;
    }
    // Zoom eases in log space, so every step feels the same size.
    const [logDistance, logVelocity] = smoothDamp(Math.log(this.view.distance), Math.log(this.goal.distance), this.velocity.distance, this.followTime, dt);
    this.view.distance = Math.exp(logDistance);
    this.velocity.distance = logVelocity;
    if (Math.abs(Math.log(this.goal.distance) - logDistance) > 0.0005) moving = true;
    if (!moving) this.view = { ...this.goal };
    return moving;
  }

  private glideInset(dt: number): boolean {
    let moving = false;
    const { right, bottom } = this.inset;
    for (const side of ["right", "bottom"] as const) {
      [this.inset[side], this.insetVelocity[side]] = smoothDamp(this.inset[side], this.insetGoal[side], this.insetVelocity[side], this.followTime, dt);
      if (Math.abs(this.insetGoal[side] - this.inset[side]) > 0.05) moving = true;
      else [this.inset[side], this.insetVelocity[side]] = [this.insetGoal[side], 0];
    }
    if (this.inset.right !== right || this.inset.bottom !== bottom) this.applyViewOffset();
    return moving;
  }

  /** The web map's zoom from which out the campus itself no longer shows. */
  private goneZoom(): number {
    return webMapZoom(FADE.to, this.limits.screen.focal, this.options.world.origin);
  }

  /** Lays the rest of the world under the campus. Without it (no connection, no WebGL context to spare) the campus's plain land runs on. */
  private async surround() {
    this.surroundings = null;
    const { surroundings, world } = this.options;
    const loaded = await import("@/features/events/lib/campusSurroundings").catch(() => null);
    if (!loaded || this.disposed) return;
    try {
      this.surroundings = new loaded.CampusSurroundings({ ...surroundings, origin: world.origin, box: world.box, kit: this.kit, goneZoom: this.goneZoom(), onReady: this.requestRender }, this.surroundingsView(), this.renderer.getPixelRatio());
    } catch { /* the browser has no context left for it */ }
  }

  /** Lets the surroundings appear, once they are ready, over dt seconds; whether they still are. */
  private appear(dt: number): boolean {
    const shown = this.groundUniforms.uSurrounded;
    if (!this.surroundings?.ready || shown.value === 1) return false;
    shown.value = this.options.reducedMotion ? 1 : Math.min(1, shown.value + dt / APPEAR_SECONDS);
    return shown.value < 1;
  }

  // ---------- rendering ----------

  private render = (now: number) => {
    this.frame = 0;
    const dt = this.lastStep ? Math.min(0.25, (now - this.lastStep) / 1000) : 1 / 60;
    const following = this.follow(dt), appearing = this.appear(dt);
    const moving = following || appearing;
    this.lastStep = moving ? now : 0;
    // Asked for first, so the next frame starts here and not with the surroundings drawing themselves where the camera was.
    if (moving) this.requestRender();
    this.wrapView();
    this.applyCamera();
    this.surroundings?.show(this.surroundingsView());
    this.drawCampus();
    this.placeAnchors(moving);
    this.report();
    if (this.surroundings === undefined) void this.surround();
    // While moving, lower the quality when frames run slow.
    if (moving && this.lastFrame) {
      this.frameTimes.push(now - this.lastFrame);
      if (this.frameTimes.length > 40) this.frameTimes.shift();
      if (this.frameTimes.length >= 40 && this.quality !== "low") {
        const average = this.frameTimes.reduce((sum, time) => sum + time, 0) / this.frameTimes.length;
        if (average > this.options.slowFrameMs) {
          this.setQuality(this.quality === "high" ? "medium" : "low");
          this.frameTimes.length = 0;
        }
      }
    }
    this.lastFrame = moving ? now : 0;
  };

  /** Draws the campus over its surroundings, ever fainter from further out, and not at all once it would only be a speck. */
  private drawCampus() {
    const shows = 1 - this.groundUniforms.uSurrounded.value * smoothstep(FADE.from, FADE.to, this.view.distance);
    if (shows !== this.campusShows) this.options.canvas.style.opacity = String(shows);
    this.campusShows = shows;
    if (shows > 0) this.renderer.render(this.scene, this.camera);
  }

  /** Tells the map's owner how far out it stands and whether the campus is in sight, when either changes. */
  private report() {
    const scale = 2 ** (Math.floor(Math.log2(this.view.distance / this.limits.screen.focal) * 2) / 2);
    if (scale !== this.scale) {
      this.scale = scale;
      this.options.onScale(scale);
    }
    const [x0, z0, x1, z1] = this.options.world.box;
    const steps = [0, 0.25, 0.5, 0.75, 1];
    const seen = steps.some(right => steps.some(down => {
      const point = this.project(x0 + (x1 - x0) * right, 0, z0 + (z1 - z0) * down);
      return point.visible && point.x > 0 && point.x < this.width && point.y > this.top && point.y < this.height;
    }));
    if (seen !== this.campusSeen) {
      this.campusSeen = seen;
      this.options.onCampusSeen(seen);
    }
  }

  /** Where a point is on the map, on the side of the Earth's one seam the reader is; `visible` when it is ahead and not lost in the haze. */
  private project(x: number, y: number, z: number) {
    const around = this.limits.earth.width;
    const point = this.projected.set(x + around * Math.round((this.view.x - x) / around), y, z);
    const distance = this.camera.position.distanceTo(point);
    point.applyMatrix4(this.camera.matrixWorldInverse);
    const visible = -point.z > this.camera.near && -point.z < this.haze.uFar.value;
    point.applyMatrix4(this.camera.projectionMatrix);
    return { x: (point.x + 1) / 2 * this.width, y: (1 - point.y) / 2 * this.height, distance, visible };
  }

  /** Puts every pin whose point is in sight on it, below the filter bar, with its name where it touches no other. */
  private placeAnchors(moving: boolean) {
    // Up close a pin names its building in full; further out, by its short code.
    const detail = this.view.distance < FULL_NAME_DISTANCE ? "near" : "far";
    if (this.options.overlay.dataset.detail !== detail) this.options.overlay.dataset.detail = detail;
    const shown = this.anchors.flatMap(anchor => {
      const { element, pin } = anchor;
      const point = this.project(pin.x, pin.dot ? 0 : pin.top + 2, pin.z);
      const y = point.y - this.top;
      element.hidden = !point.visible || point.x < 0 || point.x > this.width || y < 0 || point.y > this.height;
      const selected = this.selectedPlace === pin.id;
      element.dataset.selected = selected ? "true" : "false";
      element.style.zIndex = selected ? "1000" : String(Math.round(999 / (1 + point.distance / this.view.distance)));
      return element.hidden ? [] : [{ anchor, selected, x: point.x, y }];
    });
    for (const { anchor, selected } of shown) {
      const dress = `${detail} ${selected}`;
      if (anchor.dress === dress) continue;
      Object.assign(anchor, { dress, width: anchor.element.offsetWidth, height: anchor.element.offsetHeight });
    }
    // The picked one chooses its spot first, then the busiest.
    shown.sort((a, b) => Number(b.selected) - Number(a.selected));
    const placed = placeNames(shown.map(({ anchor, x, y }) => ({ x, y, width: anchor.width, height: anchor.height, dot: anchor.pin.dot, spot: anchor.spot })), this.width, this.height - this.top);
    shown.forEach(({ anchor, x, y }, index) => {
      const at = placed[index];
      anchor.element.hidden = !at;
      anchor.spot = at?.spot;
      if (!at) return;
      anchor.element.style.transform = `translate3d(${at.left}px, ${at.top}px, 0)`;
      const across = clamp(x, at.left, at.left + anchor.width) - x, down = clamp(y, at.top, at.top + anchor.height) - y;
      const lead = Math.hypot(across, down);
      for (const [property, value] of Object.entries({ x: `${x - at.left}px`, y: `${y - at.top}px`, lead: lead > LEAD_FROM ? `${lead}px` : "0px", turn: `${Math.atan2(down, across)}rad` })) {
        anchor.element.style.setProperty(`--pin-${property}`, value);
      }
    });
    if (!moving) this.clearNames(shown.flatMap(({ anchor: { element, pin, width, height }, x, y }, index) => {
      const at = placed[index];
      return at ? [{ pin, text: element.innerText.replace(/\s+/g, " ").trim(), offset: [Math.round(at.left + width / 2 - x), Math.round(at.top + height / 2 - y)] as [number, number] }] : [];
    }));
  }

  // ---------- picking ----------

  private rayAt(clientX: number, clientY: number): Ray {
    const rect = this.options.canvas.getBoundingClientRect();
    this.ndc.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray.ray;
  }

  private groundAt(clientX: number, clientY: number) {
    const { origin, direction } = this.rayAt(clientX, clientY);
    if (direction.y > -1e-4) return null;
    const t = -origin.y / direction.y;
    return { x: origin.x + direction.x * t, z: origin.z + direction.z * t };
  }

  /** The building under a screen point: its walls or roof, nearest first. None once the campus itself has gone from sight. */
  private pick(clientX: number, clientY: number): number {
    if (!this.campusShows) return -1;
    const { origin: o, direction: d } = this.rayAt(clientX, clientY);
    const candidates: [number, number][] = [];
    this.buildings.forEach((building, index) => {
      let near = 0, far = Infinity;
      for (const [start, step, low, high] of [[o.x, d.x, building.x0, building.x1], [o.y, d.y, building.base, building.height], [o.z, d.z, building.z0, building.z1]]) {
        if (Math.abs(step) < 1e-9) { if (start < low || start > high) return; continue; }
        let t1 = (low - start) / step, t2 = (high - start) / step;
        if (t1 > t2) [t1, t2] = [t2, t1];
        near = Math.max(near, t1);
        far = Math.min(far, t2);
        if (near > far) return;
      }
      candidates.push([near, index]);
    });
    candidates.sort((a, b) => a[0] - b[0]);
    let best = Infinity, bestIndex = -1;
    for (const [near, index] of candidates) {
      if (near > best) break;
      const building = this.buildings[index];
      if (Math.abs(d.y) > 1e-9) {
        const t = (building.height - o.y) / d.y;
        if (t > 0 && t < best) {
          const x = o.x + d.x * t, z = o.z + d.z * t;
          if (pointInRing(x, z, building.rings[0]) && !building.rings.slice(1).some(hole => pointInRing(x, z, hole))) { best = t; bestIndex = index; }
        }
      }
      for (const ring of building.rings) {
        for (let k = 0; k < ring.length; k++) {
          const p = ring[k], q = ring[(k + 1) % ring.length];
          const ex = q[0] - p[0], ez = q[1] - p[1];
          const denominator = d.x * ez - d.z * ex;
          if (Math.abs(denominator) < 1e-9) continue;
          const t = ((p[0] - o.x) * ez - (p[1] - o.z) * ex) / denominator;
          const s = ((p[0] - o.x) * d.z - (p[1] - o.z) * d.x) / denominator;
          if (t > 0 && t < best && s >= 0 && s <= 1) {
            const y = o.y + d.y * t;
            if (y >= building.base && y <= building.height) { best = t; bestIndex = index; }
          }
        }
      }
    }
    return bestIndex;
  }

  private setHovered(index: number) {
    if (index === this.hovered) return;
    const previous = this.hovered;
    this.hovered = index;
    if (previous >= 0) this.paint(previous);
    if (index >= 0) this.paint(index);
    this.options.canvas.style.cursor = index >= 0 ? "pointer" : "";
    this.requestRender();
  }

  // ---------- input ----------

  private on<K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions, target: HTMLElement = this.options.canvas) {
    target.addEventListener(type, handler, options);
    this.cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  private listen() {
    const { canvas } = this.options;
    this.on("contextmenu", event => event.preventDefault());
    this.on("pointerdown", event => this.pointerDown(event));
    this.on("pointermove", event => this.pointerMove(event));
    this.on("pointerup", event => this.pointerEnd(event));
    this.on("pointercancel", event => this.pointerEnd(event));
    this.on("pointerleave", event => { if (event.pointerType === "mouse" && !this.pointers.size) this.setHovered(-1); });
    this.on("wheel", event => this.wheel(event), { passive: false });
    // Building names float over the canvas, so a scroll over one zooms the map too instead of scrolling the page.
    this.on("wheel", event => this.wheel(event), { passive: false }, this.options.overlay);
    this.on("keydown", event => this.key(event));
    const contextLost = (event: Event) => { event.preventDefault(); this.options.onContextLost(); };
    canvas.addEventListener("webglcontextlost", contextLost);
    this.cleanups.push(() => canvas.removeEventListener("webglcontextlost", contextLost));
  }

  /** A new touch or click holds the camera where the goal is now, so it never jumps, and stops a flight where it has come to. */
  private grab() {
    this.followTime = FOLLOW.dragging;
    if (!this.flight) return;
    this.flight = null;
    this.goal = { ...this.view };
  }

  private pointerDown(event: PointerEvent) {
    const touch = event.pointerType !== "mouse";
    try { this.options.canvas.setPointerCapture(event.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.grab();
    if (this.pointers.size === 1) {
      const rotate = event.button === 2 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey;
      this.gesture = { mode: rotate ? "rotate" : "pan", last: { x: event.clientX, y: event.clientY }, samples: [], touch };
      this.press = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId, moved: false };
    } else if (this.pointers.size === 2) {
      this.press = null;
      const [a, b] = [...this.pointers.values()];
      this.gesture = { mode: "two", last: { ...a }, samples: [], touch, a: { ...a }, b: { ...b }, a0: { ...a }, b0: { ...b } };
    } else this.gesture = null;
  }

  private pointerMove(event: PointerEvent) {
    if (!this.pointers.has(event.pointerId)) {
      if (event.pointerType === "mouse" && !this.pointers.size) this.queueHover(event.clientX, event.clientY);
      return;
    }
    const current = { x: event.clientX, y: event.clientY };
    this.pointers.set(event.pointerId, current);
    if (this.press && Math.hypot(current.x - this.press.x, current.y - this.press.y) > 7) this.press.moved = true;
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.mode === "pan") {
      const before = this.groundAt(gesture.last.x, gesture.last.y), after = this.groundAt(current.x, current.y);
      gesture.last = current;
      if (before && after) {
        let dx = (before.x - after.x) * PAN_SPEED, dz = (before.z - after.z) * PAN_SPEED;
        const length = Math.hypot(dx, dz), most = this.view.distance * 0.5;
        if (length > most) { dx *= most / length; dz *= most / length; }
        this.setGoal({ x: this.goal.x + dx, z: this.goal.z + dz }, FOLLOW.dragging);
        gesture.samples.push({ t: performance.now(), dx, dz });
        if (gesture.samples.length > 6) gesture.samples.shift();
      }
    } else if (gesture.mode === "rotate") {
      this.setGoal({ heading: this.goal.heading - (current.x - gesture.last.x) * 0.006, tilt: this.shownTilt() - (current.y - gesture.last.y) * 0.005 }, FOLLOW.dragging);
      gesture.last = current;
    } else if (this.pointers.size === 2) {
      this.twoFingers(gesture);
    }
    this.requestRender();
  }

  /** The tilt a tilting reader starts from: the goal's as it shows from out here, so their first move already shows. */
  private shownTilt(): number {
    return drawnTilt(this.goal, this.limits.maxTilt);
  }

  /** Two fingers: pinch to zoom, twist to turn, drag to pan, or both up or down together to tilt. */
  private twoFingers(gesture: Gesture) {
    const [a, b] = [...this.pointers.values()];
    const pa = gesture.a!, pb = gesture.b!;
    const previousMiddle = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const previousSpread = Math.hypot(pb.x - pa.x, pb.y - pa.y), spread = Math.hypot(b.x - a.x, b.y - a.y);
    const previousAngle = Math.atan2(pb.y - pa.y, pb.x - pa.x), angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (!gesture.decided) {
      const ta = { x: a.x - gesture.a0!.x, y: a.y - gesture.a0!.y }, tb = { x: b.x - gesture.b0!.x, y: b.y - gesture.b0!.y };
      if (Math.hypot(ta.x, ta.y) + Math.hypot(tb.x, tb.y) > 18) {
        const startSpread = Math.hypot(gesture.b0!.x - gesture.a0!.x, gesture.b0!.y - gesture.a0!.y);
        const together = Math.sign(ta.y) === Math.sign(tb.y) && Math.abs(ta.y) > 1.5 * Math.abs(ta.x) && Math.abs(tb.y) > 1.5 * Math.abs(tb.x);
        const steady = Math.abs(spread - startSpread) < 0.5 * Math.min(Math.abs(ta.y), Math.abs(tb.y));
        gesture.decided = together && steady && Math.abs(Math.cos(angle)) > 0.6 ? "tilt" : "pinch";
      }
    }
    if (gesture.decided === "tilt") {
      this.setGoal({ tilt: this.shownTilt() - (middle.y - previousMiddle.y) * 0.006 }, FOLLOW.dragging);
    } else if (gesture.decided === "pinch") {
      // Pinch toward the fingers' midpoint, twist to turn, and the midpoint drags the map.
      const before = this.groundAt(previousMiddle.x, previousMiddle.y), after = this.groundAt(middle.x, middle.y);
      const ratio = previousSpread > 0 && spread > 0 ? previousSpread / spread : 1;
      const target = { ...this.goal, heading: this.goal.heading + Math.atan2(Math.sin(angle - previousAngle), Math.cos(angle - previousAngle)) };
      if (before && after) { target.x += before.x - after.x; target.z += before.z - after.z; }
      this.setGoal(this.zoomedToward(target, ratio, after), FOLLOW.dragging);
    }
    gesture.a = { ...a };
    gesture.b = { ...b };
  }

  private pointerEnd(event: PointerEvent) {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    const press = this.press;
    if (press && press.id === event.pointerId && !press.moved && performance.now() - press.t < 500 && event.type === "pointerup") {
      const index = this.pick(event.clientX, event.clientY);
      this.options.onSelect(index >= 0 && this.active.has(index) ? this.placeOfBuilding.get(index) ?? null : null);
    } else if (this.gesture?.mode === "pan" && this.pointers.size === 0) {
      // A flick carries the map on, then it settles.
      const now = performance.now();
      const recent = this.gesture.samples.filter(sample => now - sample.t < 100);
      const carry = { x: 0, z: 0 };
      if (recent.length >= 2) {
        const seconds = Math.max(0.016, (now - recent[0].t) / 1000);
        carry.x = recent.reduce((sum, sample) => sum + sample.dx, 0) / seconds * FLICK_SECONDS;
        carry.z = recent.reduce((sum, sample) => sum + sample.dz, 0) / seconds * FLICK_SECONDS;
      }
      this.setGoal({ x: this.goal.x + carry.x, z: this.goal.z + carry.z }, FOLLOW.settling);
    } else if (this.pointers.size === 0) {
      this.setGoal({}, FOLLOW.settling);
    }
    this.press = null;
    if (this.pointers.size === 1) {
      const [remaining] = [...this.pointers.values()];
      this.gesture = { mode: "pan", last: { ...remaining }, samples: [], touch: event.pointerType !== "mouse" };
    } else if (this.pointers.size === 0) this.gesture = null;
  }

  private queueHover(x: number, y: number) {
    if (this.hoverQueued) { this.hoverQueued.x = x; this.hoverQueued.y = y; return; }
    this.hoverQueued = { x, y };
    requestAnimationFrame(() => {
      const point = this.hoverQueued;
      this.hoverQueued = null;
      if (!point) return;
      const index = this.pick(point.x, point.y);
      this.setHovered(this.active.has(index) ? index : -1);
    });
  }

  /**
   * The wheel and trackpad scroll zoom toward the pointer one even step per event, taken from where the camera
   * is, never from a goal earlier events already moved, so steps do not pile up ahead of it and speed it up.
   * A trackpad pinch (Ctrl + wheel) follows the fingers instead.
   */
  private wheel(event: WheelEvent) {
    event.preventDefault();
    this.grab();
    const anchor = this.groundAt(event.clientX, event.clientY);
    if (event.ctrlKey) {
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
      this.setGoal(this.zoomedToward(this.goal, Math.exp(clamp(delta, -200, 200) * PINCH_WHEEL_ZOOM), anchor), FOLLOW.zooming);
      return;
    }
    // A sideways swipe is not a zoom.
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const { x, z, distance } = this.view;
    this.setGoal(this.zoomedToward({ ...this.goal, x, z, distance }, Math.exp(Math.sign(event.deltaY) * WHEEL_STEP), anchor), FOLLOW.zooming);
  }

  /** `view` with its distance scaled by `ratio`, moved so the ground point `anchor` stays under the same spot on screen. */
  private zoomedToward(view: WorldView, ratio: number, anchor: { x: number; z: number } | null): WorldView {
    const { distance } = clampView({ ...view, distance: view.distance * ratio }, this.limits);
    if (!anchor) return { ...view, distance };
    const dx = anchor.x - view.x, dz = anchor.z - view.z;
    const held = (1 - distance / view.distance) * Math.min(1, ZOOM_REACH * view.distance / Math.hypot(dx, dz));
    return { ...view, distance, x: view.x + dx * held, z: view.z + dz * held };
  }

  private key(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    this.grab();
    const { distance, heading, x, z } = this.goal;
    const tilt = this.shownTilt();
    const step = distance * 0.12;
    const forwardX = -Math.sin(heading), forwardZ = -Math.cos(heading), rightX = Math.cos(heading), rightZ = -Math.sin(heading);
    const moves: Record<string, Partial<WorldView>> = {
      ArrowUp: { x: x + forwardX * step, z: z + forwardZ * step },
      ArrowDown: { x: x - forwardX * step, z: z - forwardZ * step },
      ArrowLeft: { x: x - rightX * step, z: z - rightZ * step },
      ArrowRight: { x: x + rightX * step, z: z + rightZ * step },
      q: { heading: heading + Math.PI / 12 },
      e: { heading: heading - Math.PI / 12 },
      "+": { distance: distance / 1.35 }, "=": { distance: distance / 1.35 },
      "-": { distance: distance * 1.35 }, _: { distance: distance * 1.35 },
      PageUp: { tilt: tilt + 0.12 },
      PageDown: { tilt: tilt - 0.12 },
      n: { heading: 0 },
    };
    if (event.key === "Escape") { this.options.onSelect(null); return; }
    const move = moves[event.key] ?? moves[event.key.toLowerCase()];
    if (!move) return;
    event.preventDefault();
    this.setGoal(move, FOLLOW.settling);
  }
}
