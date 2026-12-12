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
  ShadowMaterial,
  ShapeUtils,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Ray,
} from "three";
import { worldRing, type CampusPlace, type CampusWorldAsset } from "@/features/events/lib/campusWorld";
import { clampView, clearViewOffset, pointInRing, viewOfPlaces, type WorldPoint, type WorldView, type WorldViewLimits } from "@/features/events/lib/campusWorldGeometry";

export interface CampusWorldSceneOptions {
  canvas: HTMLCanvasElement;
  /** The element the scene fills; it gets the sky colours as `--campus-sky-top` and `--campus-sky-horizon`. */
  surface: HTMLElement;
  /**
   * Holds the pins, each marked `data-campus-anchor="<place id>"`; the scene sets `data-detail` ("near" shows full names, "far" short codes) and each pin's `data-selected`.
   * It covers the part of the surface clear of what floats over its top (the page's filter bar): its top is where pins may reach and where the camera centres from.
   */
  overlay: HTMLElement;
  world: CampusWorldAsset;
  places: Map<string, CampusPlace>;
  limits: Omit<WorldViewLimits, "box">;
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

/**
 * How the campus looks in each theme: a flat, unlit model whose walls take
 * one of two colours by which way they face the sun, with thin edge lines and
 * tinted shadows. Buildings holding events wear their own colours; the picked
 * one turns yellow. Light is golden hour, dark is night.
 */
interface Kit {
  sky: { top: string; horizon: string; fog: string };
  ground: { land: string; park: string; wood: string; pitch: string; parking: string; water: string; roads: string[]; roadCasing: string };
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
const KITS: Record<"golden" | "night", Kit> = {
  golden: {
    sky: { top: "#f2a6bd", horizon: "#F7B7C8", fog: "#FFD9A8" },
    ground: { land: "#F4E1D6", park: "#DADFB6", wood: "#DADFB6", pitch: "#DADFB6", parking: "#ecd6cb", water: "#F2A7C3", roads: ["#FFF6EC", "#FFF6EC", "#FFF6EC", "#FFF6EC", "#fbefe3", "#F2A7C3"], roadCasing: "#D9BDB0" },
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
    ground: { land: "#17164F", park: "#15274F", wood: "#15274F", pitch: "#15274F", parking: "#1b1a58", water: "#0B0A2E", roads: ["#2B2B7C", "#2B2B7C", "#2B2B7C", "#26266f", "#22225f", "#0B0A2E"], roadCasing: "#17164F" },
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
/** Wall colour at the foot of a building, against its top: a soft contact shadow. */
const ROAD_WIDTH = [15, 12, 9, 5.2, 2.6, 5.5];
const ROAD_ORDER = [10, 9, 8, 7, 7.5, 5];
const AREA_ORDER = { park: 1, wood: 2, pitch: 3, parking: 4, water: 6 } as const;
/** Extra trees scattered in woods, at most. */
const WOOD_TREE_BUDGET = 840;
/** Share of the mapped single trees drawn. */
const TREE_SHARE = 0.6;
/** Labels show only nearer than this. */
const FULL_NAME_DISTANCE = 420;
const QUALITY: Record<Quality, { pixelRatio: number; shadow: number }> = {
  high: { pixelRatio: 2, shadow: 2048 },
  medium: { pixelRatio: 1.5, shadow: 1024 },
  low: { pixelRatio: 1, shadow: 0 },
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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
 * in the theme's kit, and a camera kept over the campus. It renders only when
 * something changed. Buildings holding events wear the kit's event colours and
 * are tappable; pins are the overlay's own elements, moved over their places.
 */
export class CampusWorldScene {
  private readonly options: CampusWorldSceneOptions;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(40, 1, 2, 20000);
  private readonly sun = new DirectionalLight(0xffffff, 2.4);
  private readonly sunDirection = new Vector3(0, 1, 0);
  private readonly limits: WorldViewLimits;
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
  private readonly halos = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ transparent: true, depthWrite: false, side: DoubleSide }));
  private active = new Set<number>();
  private hovered = -1;
  /** The picked places' buildings, in the picked colours, and their pins, in the picked pill. */
  private selected = new Set<number>();
  private selectedPlaces = new Set<string>();
  /** The panel or sheet cover the view is centred clear of: `inset` eases toward `insetGoal` with the camera. */
  private inset = { right: 0, bottom: 0 };
  private insetGoal = { right: 0, bottom: 0 };
  private readonly insetVelocity = { right: 0, bottom: 0 };
  private width = 1;
  private height = 1;
  /** How far down the surface the overlay starts: the band under the floating filter bar. */
  private top = 0;
  private anchors: HTMLElement[] = [];
  /** A pin's height (they are all one line of the same text), measured once one shows. */
  private pinHeight = 0;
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
    this.limits = { ...options.limits, box: world.box };
    this.view = clampView(options.view ?? { x: world.home.x, z: world.home.z, distance: world.home.distance, tilt: world.home.tilt * DEG, heading: world.home.heading * DEG }, this.limits);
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

  /** Highlights these places (or none) and, when `fly`, brings the camera to them: one up close, several all in view. */
  select(placeIds: readonly string[], fly: boolean) {
    const places = placeIds.flatMap(id => this.options.places.get(id) ?? []);
    const previous = this.selected;
    this.selectedPlaces = new Set(places.map(place => place.id));
    this.selected = new Set(places.map(place => place.building).filter(index => index >= 0));
    for (const index of new Set([...previous, ...this.selected])) this.paint(index);
    const goal = fly ? viewOfPlaces(places.map(place => [place.x, place.z] as const), this.view, this.width < 640) : null;
    if (goal) this.flyTo(goal);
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

  /** Reads the overlay's pins and labels again after they changed. */
  refreshAnchors() {
    this.anchors = [...this.options.overlay.querySelectorAll<HTMLElement>("[data-campus-anchor]")];
    this.requestRender();
  }

  requestRender = () => {
    if (!this.frame) this.frame = requestAnimationFrame(this.render);
  };

  dispose() {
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
  }

  // ---------- building the world ----------

  private add(mesh: Mesh) { this.scene.add(mesh); return mesh; }

  private buildGround() {
    const { world } = this.options;
    const { ground } = this.kit;
    const material = (hex: string) => new MeshBasicMaterial({ color: new Color(hex), depthWrite: false });
    const land = new Ground();
    land.positions.push(-12000, 0, -12000, -12000, 0, 12000, 12000, 0, 12000, -12000, 0, -12000, 12000, 0, 12000, 12000, 0, -12000);
    this.add(land.mesh(material(ground.land), 0));
    for (const kind of Object.keys(AREA_ORDER) as (keyof typeof AREA_ORDER)[]) {
      const area = new Ground();
      for (const polygon of world.a[kind] ?? []) area.polygon(polygon.map(worldRing));
      this.add(area.mesh(material(ground[kind]), AREA_ORDER[kind]));
    }
    // Waterways first, then paths, service roads and roads.
    for (const lineClass of [5, 4, 3, 2, 1, 0]) {
      const lines = new Ground();
      for (const line of world.r[lineClass] ?? []) lines.line(worldRing(line), ROAD_WIDTH[lineClass], lineClass !== 5);
      this.add(lines.mesh(material(ground.roads[lineClass]), ROAD_ORDER[lineClass]));
    }
    // A slightly darker edge under the major roads.
    const casing = new Ground();
    for (const lineClass of [0, 1, 2]) for (const line of world.r[lineClass] ?? []) casing.line(worldRing(line), ROAD_WIDTH[lineClass] + 2.4, true);
    this.add(casing.mesh(material(ground.roadCasing), 6.5));
    // The ground is unlit, so shadows land on a see-through layer that darkens only where shade falls.
    if (this.kit.shadow) {
      const catcher = new Mesh(new PlaneGeometry(24000, 24000), new ShadowMaterial({ color: new Color(this.kit.shadow.color), opacity: this.kit.shadow.opacity, depthWrite: false }));
      catcher.rotation.x = -Math.PI / 2;
      catcher.position.y = 0.05;
      catcher.receiveShadow = true;
      catcher.renderOrder = 12;
      catcher.frustumCulled = false;
      this.scene.add(catcher);
    }
  }

  private buildBuildings() {
    const wallPositions: number[] = [], roofPositions: number[] = [];
    const sunX = this.sunDirection.x, sunZ = this.sunDirection.z, sunLength = Math.hypot(sunX, sunZ) || 1;
    for (const building of this.options.world.b) {
      const outer = worldRing(building.o);
      const holes = (building.i ?? []).map(worldRing);
      const height = building.h, base = building.m ?? 0;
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
    const look = this.selected.has(index) ? this.kit.selected : !isEvent ? this.kit.building : index === this.hovered ? this.kit.hovered : this.kit.event;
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
    for (const [x, z] of worldRing(world.t)) if (keep() < TREE_SHARE) points.push([x, z, false]);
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
        if (pointInRing(x, z, ring)) { points.push([x, z, true]); placed++; budget--; }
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

  private applyCamera() {
    this.view = clampView(this.view, this.limits);
    const { x, z, distance, tilt, heading } = this.view;
    const across = Math.sin(tilt);
    this.camera.position.set(x + distance * across * Math.sin(heading), distance * Math.cos(tilt), z + distance * across * Math.cos(heading));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(x, 0, z);
    this.camera.near = Math.max(1.5, distance * 0.03);
    this.camera.far = distance * 6 + 9000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const fog = this.scene.fog as Fog;
    fog.near = distance * 1.1 + 900;
    fog.far = distance * 2.6 + 3400;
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
    this.applyViewOffset();
    this.requestRender();
  }

  /** Centres the camera on what is left of the surface between the filter bar's band, a panel on the right and a sheet at the bottom. */
  private applyViewOffset() {
    const offset = clearViewOffset(this.width, this.height, { top: this.top, ...this.inset });
    if (offset) this.camera.setViewOffset(offset.fullWidth, offset.fullHeight, offset.x, offset.y, this.width, this.height);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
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

  /** Flies the camera to a view, such as one `currentView` gave before. */
  flyTo(target: Partial<WorldView>) { this.setGoal(target, FOLLOW.flying); }

  /** Moves `view` toward `goal` for dt seconds; whether it is still moving. */
  private follow(dt: number): boolean {
    let moving = false;
    for (const key of ["x", "z", "tilt", "heading"] as const) {
      [this.view[key], this.velocity[key]] = smoothDamp(this.view[key], this.goal[key], this.velocity[key], this.followTime, dt);
      if (Math.abs(this.goal[key] - this.view[key]) > (key === "x" || key === "z" ? 0.05 : 0.0005)) moving = true;
    }
    // Zoom eases in log space, so every step feels the same size.
    const [logDistance, logVelocity] = smoothDamp(Math.log(this.view.distance), Math.log(this.goal.distance), this.velocity.distance, this.followTime, dt);
    this.view.distance = Math.exp(logDistance);
    this.velocity.distance = logVelocity;
    if (Math.abs(Math.log(this.goal.distance) - logDistance) > 0.0005) moving = true;
    if (!moving) this.view = { ...this.goal };
    const { right, bottom } = this.inset;
    for (const side of ["right", "bottom"] as const) {
      [this.inset[side], this.insetVelocity[side]] = smoothDamp(this.inset[side], this.insetGoal[side], this.insetVelocity[side], this.followTime, dt);
      if (Math.abs(this.insetGoal[side] - this.inset[side]) > 0.05) moving = true;
      else [this.inset[side], this.insetVelocity[side]] = [this.insetGoal[side], 0];
    }
    if (this.inset.right !== right || this.inset.bottom !== bottom) this.applyViewOffset();
    return moving;
  }

  // ---------- rendering ----------

  private render = (now: number) => {
    this.frame = 0;
    const dt = this.lastStep ? Math.min(0.25, (now - this.lastStep) / 1000) : 1 / 60;
    const moving = this.follow(dt);
    this.lastStep = moving ? now : 0;
    this.applyCamera();
    this.renderer.render(this.scene, this.camera);
    this.placeAnchors();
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
    if (moving) this.requestRender();
  };

  private project(x: number, y: number, z: number) {
    const point = this.projected.set(x, y, z).project(this.camera);
    return { x: (point.x + 1) / 2 * this.width, y: (1 - point.y) / 2 * this.height, visible: point.z < 1 && point.z > -1 };
  }

  /** Moves every pin over its place, in the overlay's coordinates, and hides those that would reach under the filter bar. */
  private placeAnchors() {
    // Up close a pin names its building in full; further out, by its short code.
    const detail = this.view.distance < FULL_NAME_DISTANCE ? "near" : "far";
    if (this.options.overlay.dataset.detail !== detail) this.options.overlay.dataset.detail = detail;
    this.pinHeight ||= this.anchors.find(element => !element.hidden)?.offsetHeight ?? 0;
    for (const element of this.anchors) {
      const place = this.options.places.get(element.dataset.campusAnchor ?? "");
      if (!place) continue;
      const screen = this.project(place.x, place.top + 2, place.z);
      // A pin stands on its point, so it shows while all of it is below the band.
      const y = screen.y - this.top;
      const onScreen = screen.visible && screen.x > -80 && screen.x < this.width + 80 && y >= this.pinHeight && screen.y < this.height + 40;
      element.hidden = !onScreen;
      if (!onScreen) continue;
      const selected = this.selectedPlaces.has(place.id);
      element.dataset.selected = selected ? "true" : "false";
      element.style.transform = `translate3d(${screen.x}px, ${y}px, 0) translate(-50%, -100%)`;
      const distance = this.camera.position.distanceTo(this.projected.set(place.x, place.top, place.z));
      element.style.zIndex = selected ? "1000" : String(Math.round(999 - distance / 10));
    }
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

  /** The building under a screen point: its walls or roof, nearest first. */
  private pick(clientX: number, clientY: number): number {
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

  /** A new touch or click holds the camera where the goal is now, so it never jumps. */
  private grab() {
    this.followTime = FOLLOW.dragging;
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
      this.setGoal({ heading: this.goal.heading - (current.x - gesture.last.x) * 0.006, tilt: this.goal.tilt - (current.y - gesture.last.y) * 0.005 }, FOLLOW.dragging);
      gesture.last = current;
    } else if (this.pointers.size === 2) {
      this.twoFingers(gesture);
    }
    this.requestRender();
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
      this.setGoal({ tilt: this.goal.tilt - (middle.y - previousMiddle.y) * 0.006 }, FOLLOW.dragging);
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
    const distance = clamp(view.distance * ratio, this.limits.minDistance, this.limits.maxDistance);
    const applied = distance / view.distance;
    if (!anchor) return { ...view, distance };
    return { ...view, distance, x: anchor.x + (view.x - anchor.x) * applied, z: anchor.z + (view.z - anchor.z) * applied };
  }

  private key(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { distance, heading, tilt, x, z } = this.goal;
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
