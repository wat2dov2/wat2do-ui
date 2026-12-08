import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Euler,
  Float32BufferAttribute,
  Fog,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  RepeatWrapping,
  Scene,
  ShapeUtils,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Ray,
} from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { worldRing, type CampusPlace, type CampusWorldAsset } from "@/features/events/lib/campusWorld";
import { clampView, pointInRing, type WorldPoint, type WorldView, type WorldViewLimits } from "@/features/events/lib/campusWorldGeometry";

export interface CampusWorldSceneOptions {
  canvas: HTMLCanvasElement;
  /** The element the scene fills; it gets the sky colours as `--campus-sky-top` and `--campus-sky-horizon`. */
  surface: HTMLElement;
  /** Holds the pins, each marked `data-campus-anchor="<place id>"`; the scene sets `data-detail` ("near" shows full names, "far" short codes) and each pin's `data-selected`. */
  overlay: HTMLElement;
  world: CampusWorldAsset;
  places: Map<string, CampusPlace>;
  limits: Omit<WorldViewLimits, "box">;
  /** Average frame time, while moving, above which the scene lowers its quality. */
  slowFrameMs: number;
  reducedMotion: boolean;
  /** The site's theme: a bright day in light, night in dark. */
  dark: boolean;
  /** A tap on a building with events (its place id), or on anything else (null). */
  onSelect: (placeId: string | null) => void;
  /** The camera's heading, for the compass (radians, 0 faces north). */
  onHeading: (heading: number) => void;
  /** The browser took the WebGL context away for good. */
  onContextLost: () => void;
}

type Quality = "high" | "medium" | "low";
interface BuildingInfo {
  x0: number; x1: number; z0: number; z1: number;
  height: number; base: number;
  rings: WorldPoint[][];
  wallColor: Color; roofColor: Color;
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
 * Map colours: a quiet, cool ground and neutral grey buildings, so the
 * buildings holding events (the accent) are the only colour on the map.
 */
const PALETTE = {
  land: "#e9ebe6", park: "#dbe5d3", wood: "#cfdcc6", pitch: "#d5e2cc", parking: "#e1e2e3", water: "#b9d3e6",
  roads: ["#fbfbfa", "#fafaf9", "#f7f7f6", "#f3f3f2", "#f1f1ef", "#b9d3e6"], roadCasing: "#dcdddb",
  building: ["#e6e8eb", "#e8e9ec", "#eaebed", "#e4e6e9", "#dfe1e4"],
  roof: "#d7dadf",
  trees: ["#a9c49a", "#9dbd8e", "#b3cba4", "#a2c193"], trunk: "#9a9184",
  sky: { dayTop: "#9cc2e3", dayHorizon: "#e4edf3", goldenTop: "#97a6cf", goldenHorizon: "#efd9c6", nightTop: "#0b1226", nightHorizon: "#24304f" },
};
/**
 * Buildings holding events keep their fill and are drawn round in the
 * surface's `--campus-accent`: edges [pixels wide, lightness shift] at rest,
 * hovered and picked, over a faint halo on the ground.
 */
const OUTLINE = { rest: [1.25, 0], hover: [2, 0.1], selected: [2.5, -0.12] } as const;
const HALO_METRES = 5;
/**
 * While any building holds events, everything else fades toward the theme's
 * ghost colour, so the eye goes straight to them: other buildings most, the
 * ground, roads and trees a little. No transparency, so nothing sorts badly.
 */
const FADE = { buildings: 0.72, rest: 0.38 } as const;
const GHOST = { light: "#eef0ef", dark: "#0c0f15" } as const;
/** Where the light comes from in each theme: altitude above the horizon, azimuth from south toward west (radians). */
const DAY_SUN = { altitude: 45 * DEG, azimuth: 0.5 };
const NIGHT_SUN = { altitude: -12 * DEG, azimuth: 0.5 };
const HALO_OPACITY = 0.12;
/** Edge lines stand this far outside a building's walls and above its roof, so its own faces never hide them. */
const OUTLINE_OFFSET_METRES = 0.35;
/** A wall corner turning more than this gets an upright edge. */
const CORNER_RADIANS = 25 * Math.PI / 180;
/**
 * How the camera follows its goal (after the feel of camera-controls'
 * critically damped spring): it trails a dragging pointer by a tenth of a
 * second and settles a third of a second after a release, a flick carrying it
 * on; flights take a little longer.
 */
const FOLLOW = { dragging: 0.1, settling: 0.35, flying: 0.5 } as const;
/** A flick's speed carries the goal on for this long after release. */
const FLICK_SECONDS = 0.3;
/** Wheel and trackpad zoom: the distance scales by e^(delta × this) per pixel of scroll (pinch-to-zoom sends larger steps). */
const WHEEL_ZOOM = 0.0022, PINCH_WHEEL_ZOOM = 0.01;
/** Wall colour at the foot of a building, against its top: a soft contact shadow. */
const WALL_FOOT_SHADE = 0.72;
const ROAD_WIDTH = [15, 12, 9, 5.2, 2.6, 5.5];
const ROAD_ORDER = [10, 9, 8, 7, 7.5, 5];
const AREA_ORDER = { park: 1, wood: 2, pitch: 3, parking: 4, water: 6 } as const;
/** Window texture: bays and storeys per tile, in metres. */
const BAY = 3.4, STOREY = 3.7, CELLS = 8;
/** Extra trees scattered in woods, at most. */
const WOOD_TREE_BUDGET = 1400;
/** Labels show only nearer than this. */
const FULL_NAME_DISTANCE = 420;
const QUALITY: Record<Quality, { pixelRatio: number; shadow: number }> = {
  high: { pixelRatio: 2, shadow: 2048 },
  medium: { pixelRatio: 1.5, shadow: 1024 },
  low: { pixelRatio: 1, shadow: 0 },
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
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

/** Window tiles for walls: the facade by day, and the windows lit at night. */
function windowTextures() {
  const size = 256, cell = size / CELLS;
  const facade = document.createElement("canvas"), lit = document.createElement("canvas");
  facade.width = facade.height = lit.width = lit.height = size;
  const f = facade.getContext("2d")!, l = lit.getContext("2d")!;
  f.fillStyle = "#ffffff"; f.fillRect(0, 0, size, size);
  l.fillStyle = "#000000"; l.fillRect(0, 0, size, size);
  const random = seededRandom(1234567);
  for (let row = 0; row < CELLS; row++) for (let column = 0; column < CELLS; column++) {
    const x = column * cell, y = row * cell;
    const wx = x + cell * 0.2, wy = y + cell * 0.3, ww = cell * 0.6, wh = cell * 0.45;
    f.fillStyle = "#dfe4ea"; f.fillRect(wx, wy, ww, wh);
    f.fillStyle = "#e9edf1"; f.fillRect(wx, wy, ww, wh * 0.25);
    f.fillStyle = "#f1f1f1"; f.fillRect(x, y + cell - 2, cell, 2);
    const r = random();
    if (r < 0.5) {
      l.fillStyle = r < 0.38 ? "rgb(255,214,150)" : "rgb(205,225,255)";
      l.globalAlpha = 0.65 + random() * 0.35;
      l.fillRect(wx, wy, ww, wh);
      l.globalAlpha = 1;
    }
  }
  const texture = (canvas: HTMLCanvasElement) => {
    const t = new CanvasTexture(canvas);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 4;
    t.minFilter = LinearMipmapLinearFilter;
    return t;
  };
  return { facade: texture(facade), lit: texture(lit) };
}

/**
 * The campus in three.js: ground, roads, buildings with windows, trees, the
 * sun where it stands now, and a camera kept over the campus. It renders only
 * when something changed. Buildings holding events are tinted and tappable;
 * pins and labels are the overlay's own elements, moved over their places.
 */
export class CampusWorldScene {
  private readonly options: CampusWorldSceneOptions;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(40, 1, 2, 20000);
  private readonly sun = new DirectionalLight(0xffffff, 2.4);
  private readonly hemisphere = new HemisphereLight(0xdfeeff, 0x8c8a78, 1.2);
  private readonly sunDirection = new Vector3(0, 1, 0);
  private readonly limits: WorldViewLimits;
  private view: WorldView;
  private readonly buildings: BuildingInfo[] = [];
  private readonly placeOfBuilding = new Map<number, string>();
  private wallGeometry!: BufferGeometry;
  private roofGeometry!: BufferGeometry;
  private wallMaterial!: MeshLambertMaterial;
  private readonly roadMaterials: MeshLambertMaterial[] = [];
  private quality: Quality;
  private readonly accent: Color;
  private readonly frameTimes: number[] = [];
  private lastFrame = 0;
  private frame = 0;
  /** Where the camera is heading; `view` follows it smoothly. */
  private goal: WorldView;
  private readonly velocity = { x: 0, z: 0, distance: 0, tilt: 0, heading: 0 };
  private followTime: number = FOLLOW.settling;
  private lastStep = 0;
  private readonly outlines: Record<keyof typeof OUTLINE, LineSegments2>;
  /** Shared by every faded material: the ghost colour and how far the focus is on (0 or 1). */
  private readonly fade = { uGhost: { value: new Color(GHOST.light) }, uFocus: { value: 0 } };
  private readonly halos = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ transparent: true, opacity: HALO_OPACITY, depthWrite: false }));
  private active = new Set<number>();
  private hovered = -1;
  private selected = -1;
  private selectedPlace: string | null = null;
  private inset = { right: 0, bottom: 0 };
  private width = 1;
  private height = 1;
  private anchors: HTMLElement[] = [];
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
    this.limits = { ...options.limits, box: world.box };
    this.view = clampView({ x: world.home.x, z: world.home.z, distance: world.home.distance, tilt: world.home.tilt * DEG, heading: world.home.heading * DEG }, this.limits);
    this.goal = { ...this.view };
    const coarse = matchMedia("(pointer: coarse)").matches;
    this.quality = coarse ? "medium" : "high";
    this.accent = new Color(getComputedStyle(options.surface).getPropertyValue("--campus-accent").trim() || "#ff6b1a");
    const pixelRatio = window.devicePixelRatio || 1;
    this.renderer = new WebGLRenderer({ canvas: options.canvas, antialias: pixelRatio < 2, alpha: true, powerPreference: "high-performance" });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.scene.fog = new Fog(0xdce9f2, 2000, 6000);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.scene.add(this.hemisphere, this.sun, this.sun.target);
    this.buildGround();
    this.buildBuildings();
    this.buildTrees();
    this.outlines = {
      rest: this.outline(OUTLINE.rest),
      hover: this.outline(OUTLINE.hover),
      selected: this.outline(OUTLINE.selected),
    };
    (this.halos.material as MeshBasicMaterial).color.copy(this.accent);
    this.halos.renderOrder = 11;
    this.halos.frustumCulled = false;
    this.scene.add(this.halos);
    this.scene.traverse(object => {
      const mesh = object as Mesh;
      if (mesh.material instanceof MeshLambertMaterial) this.fadable(mesh.material, mesh.geometry.getAttribute("fade") ? null : FADE.rest);
    });
    for (const place of options.places.values()) if (place.building >= 0) this.placeOfBuilding.set(place.building, place.id);
    this.listen();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(options.surface);
    this.resize();
    this.setTheme(options.dark);
  }

  /** The buildings of these places are outlined and tappable. */
  setActivePlaces(placeIds: Iterable<string>) {
    const next = new Set<number>();
    for (const id of placeIds) {
      const building = this.options.places.get(id)?.building ?? -1;
      if (building >= 0) next.add(building);
    }
    this.active = next;
    this.markFaded();
    if (this.hovered >= 0 && !next.has(this.hovered)) this.setHovered(-1);
    this.drawOutlines();
    this.requestRender();
  }

  /** Highlights a place (or none) and, when `fly`, brings the camera to it. */
  select(placeId: string | null, fly: boolean) {
    const place = placeId ? this.options.places.get(placeId) : undefined;
    this.selectedPlace = place?.id ?? null;
    this.selected = place?.building ?? -1;
    this.drawOutlines();
    if (place && fly) {
      const nearest = this.width < 640 ? 480 : 300;
      this.flyTo({ x: place.x, z: place.z, distance: clamp(Math.max(this.view.distance * 0.6, nearest), nearest, 700), tilt: clamp(this.view.tilt, 45 * DEG, 60 * DEG) });
    }
    this.requestRender();
  }

  faceNorth() { this.flyTo({ heading: 0 }); }
  zoom(factor: number) { this.flyTo({ distance: this.goal.distance / factor }); }

  /** Keeps the campus centre clear of a panel over the map's right side, or a sheet over its bottom, this many pixels deep. */
  setInset(inset: { right: number; bottom: number }) {
    this.inset = inset;
    this.applyViewOffset();
  }

  /** Lights the campus for the site's theme: a clear afternoon sun in light, moonlit night in dark. */
  setTheme(dark: boolean) {
    this.fade.uGhost.value.set(dark ? GHOST.dark : GHOST.light);
    const sun = dark ? NIGHT_SUN : DAY_SUN;
    const altitude = sun.altitude / DEG;
    const day = smooth(1, 14, altitude);
    const up = smooth(-7, 0.5, altitude);
    const night = 1 - smooth(-5, 3, altitude);
    const color = (hex: string) => new Color(hex);
    const top = color(PALETTE.sky.goldenTop).lerp(color(PALETTE.sky.dayTop), day).lerp(color(PALETTE.sky.nightTop), 1 - up);
    const horizon = color(PALETTE.sky.goldenHorizon).lerp(color(PALETTE.sky.dayHorizon), day).lerp(color(PALETTE.sky.nightHorizon), 1 - up);
    this.options.surface.style.setProperty("--campus-sky-top", `#${top.getHexString()}`);
    this.options.surface.style.setProperty("--campus-sky-horizon", `#${horizon.getHexString()}`);
    (this.scene.fog as Fog).color.copy(horizon);
    if (altitude > -1.5) {
      const flat = Math.cos(sun.altitude);
      this.sunDirection.set(-Math.sin(sun.azimuth) * flat, Math.max(0.06, Math.sin(sun.altitude)), Math.cos(sun.azimuth) * flat).normalize();
      this.sun.color.copy(color("#ffd9b8").lerp(color("#fffaf4"), day));
      this.sun.intensity = smooth(-1.5, 3, altitude) * (1.3 + 1.9 * day);
    } else {
      // Moonlight from the south-east, dim and cool.
      this.sunDirection.set(0.35, 0.75, 0.55).normalize();
      this.sun.color.copy(color("#a9bcff"));
      this.sun.intensity = 0.45;
    }
    this.hemisphere.color.copy(color("#f3ece6").lerp(color("#eef4ff"), day)).lerp(color("#5d6f9e"), 1 - up);
    this.hemisphere.groundColor.copy(color("#a9acb0").lerp(color("#adb1b5"), day)).lerp(color("#1e2433"), 1 - up);
    this.hemisphere.intensity = 0.95 + 0.55 * up + 0.1 * day;
    this.wallMaterial.emissiveIntensity = night * 0.6;
    for (const material of this.roadMaterials) material.emissive.set("#5a4524").multiplyScalar(night * 0.55);
    this.applyShadows();
    this.placeSun();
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
    const material = (hex: string) => new MeshLambertMaterial({ color: new Color(hex), depthWrite: false });
    const land = new Ground();
    land.positions.push(-12000, 0, -12000, -12000, 0, 12000, 12000, 0, 12000, -12000, 0, -12000, 12000, 0, 12000, 12000, 0, -12000);
    this.add(land.mesh(material(PALETTE.land), 0));
    for (const kind of Object.keys(AREA_ORDER) as (keyof typeof AREA_ORDER)[]) {
      const ground = new Ground();
      for (const area of world.a[kind] ?? []) ground.polygon(area.map(worldRing));
      const areaMaterial = material(PALETTE[kind]);
      if (kind === "parking") this.roadMaterials.push(areaMaterial);
      this.add(ground.mesh(areaMaterial, AREA_ORDER[kind]));
    }
    // Waterways first, then paths, service roads and roads.
    for (const lineClass of [5, 4, 3, 2, 1, 0]) {
      const ground = new Ground();
      for (const line of world.r[lineClass] ?? []) ground.line(worldRing(line), ROAD_WIDTH[lineClass], lineClass !== 5);
      const lineMaterial = material(PALETTE.roads[lineClass]);
      if (lineClass !== 5) this.roadMaterials.push(lineMaterial);
      this.add(ground.mesh(lineMaterial, ROAD_ORDER[lineClass]));
    }
    // A slightly darker edge under the major roads.
    const casing = new Ground();
    for (const lineClass of [0, 1, 2]) for (const line of world.r[lineClass] ?? []) casing.line(worldRing(line), ROAD_WIDTH[lineClass] + 2.4, true);
    this.add(casing.mesh(material(PALETTE.roadCasing), 6.5));
  }

  private buildBuildings() {
    const textures = windowTextures();
    const wallPositions: number[] = [], wallNormals: number[] = [], wallColors: number[] = [], wallUvs: number[] = [];
    const roofPositions: number[] = [], roofColors: number[] = [];
    for (const building of this.options.world.b) {
      const outer = worldRing(building.o);
      const holes = (building.i ?? []).map(worldRing);
      const random = seededRandom(building.s * 7919 + 17);
      const wallColor = new Color(PALETTE.building[building.k] ?? PALETTE.building[0]).offsetHSL(0, 0, (random() - 0.5) * 0.03);
      const roofColor = new Color(PALETTE.roof).offsetHSL(0, 0, (random() - 0.5) * 0.03);
      const height = building.h, base = building.m ?? 0;
      const info: BuildingInfo = {
        x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, height, base, rings: [outer, ...holes],
        wallColor, roofColor, walls: [wallPositions.length / 3, 0], roofs: [roofPositions.length / 3, 0],
      };
      for (const [x, z] of outer) { info.x0 = Math.min(info.x0, x); info.x1 = Math.max(info.x1, x); info.z0 = Math.min(info.z0, z); info.z1 = Math.max(info.z1, z); }
      const uOffset = Math.floor(random() * CELLS) * BAY, vOffset = Math.floor(random() * CELLS) * STOREY;
      const windows = building.k !== 4 && height > 4.5;
      info.rings.forEach((ring, ringIndex) => {
        const area = signedArea(ring);
        const flip = ringIndex === 0 ? area > 0 : area < 0;
        let along = 0;
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], c = ring[(i + 1) % ring.length];
          const dx = c[0] - a[0], dz = c[1] - a[1], length = Math.hypot(dx, dz);
          if (length < 0.01) continue;
          let nx = -dz / length, nz = dx / length;
          if (flip) { nx = -nx; nz = -nz; }
          const A0 = [a[0], base, a[1]], C0 = [c[0], base, c[1]], C1 = [c[0], height, c[1]], A1 = [a[0], height, a[1]];
          const u0 = (along + uOffset) / (BAY * CELLS), u1 = (along + length + uOffset) / (BAY * CELLS);
          const v0 = (base + vOffset) / (STOREY * CELLS), v1 = (height + vOffset) / (STOREY * CELLS);
          const plain = [0.01, 0.01];
          const UA0 = windows ? [u0, v0] : plain, UC0 = windows ? [u1, v0] : plain, UC1 = windows ? [u1, v1] : plain, UA1 = windows ? [u0, v1] : plain;
          const triangles = flip
            ? [[A0, C1, C0, UA0, UC1, UC0], [A0, A1, C1, UA0, UA1, UC1]]
            : [[A0, C0, C1, UA0, UC0, UC1], [A0, C1, A1, UA0, UC1, UA1]];
          for (const triangle of triangles) for (let k = 0; k < 3; k++) {
            wallPositions.push(...triangle[k]);
            wallNormals.push(nx, 0, nz);
            const shade = triangle[k][1] === base ? WALL_FOOT_SHADE : 1;
            wallColors.push(wallColor.r * shade, wallColor.g * shade, wallColor.b * shade);
            wallUvs.push(...triangle[k + 3]);
          }
          along += length;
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
          for (let k = 0; k < 3; k++) roofColors.push(roofColor.r, roofColor.g, roofColor.b);
        }
      } catch {
        // A footprint that cannot be triangulated keeps its walls and no roof.
      }
      info.roofs[1] = roofPositions.length / 3 - info.roofs[0];
      this.buildings.push(info);
    }
    this.wallGeometry = new BufferGeometry();
    this.wallGeometry.setAttribute("position", new Float32BufferAttribute(wallPositions, 3));
    this.wallGeometry.setAttribute("normal", new Float32BufferAttribute(wallNormals, 3));
    this.wallGeometry.setAttribute("color", new Float32BufferAttribute(wallColors, 3));
    this.wallGeometry.setAttribute("uv", new Float32BufferAttribute(wallUvs, 2));
    this.wallGeometry.setAttribute("fade", new Float32BufferAttribute(new Float32Array(wallPositions.length / 3).fill(FADE.buildings), 1));
        this.wallMaterial = new MeshLambertMaterial({ vertexColors: true, map: textures.facade, emissiveMap: textures.lit, emissive: new Color("#ffffff"), emissiveIntensity: 0 });
    this.roofGeometry = new BufferGeometry();
    this.roofGeometry.setAttribute("position", new Float32BufferAttribute(roofPositions, 3));
    const roofNormals = new Float32Array(roofPositions.length);
    for (let i = 1; i < roofNormals.length; i += 3) roofNormals[i] = 1;
    this.roofGeometry.setAttribute("normal", new BufferAttribute(roofNormals, 3));
    this.roofGeometry.setAttribute("color", new Float32BufferAttribute(roofColors, 3));
    this.roofGeometry.setAttribute("fade", new Float32BufferAttribute(new Float32Array(roofPositions.length / 3).fill(FADE.buildings), 1));
        for (const mesh of [new Mesh(this.wallGeometry, this.wallMaterial), new Mesh(this.roofGeometry, new MeshLambertMaterial({ vertexColors: true }))]) {
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.renderOrder = 20;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.scene.add(mesh);
    }
  }

  private buildTrees() {
    const { world } = this.options;
    const points: [number, number, boolean][] = [];
    for (const [x, z] of worldRing(world.t)) points.push([x, z, false]);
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
    const crownGeometry = new IcosahedronGeometry(1, 0);
    crownGeometry.scale(1, 1.25, 1);
    const trunkGeometry = new CylinderGeometry(0.22, 0.32, 1, 5);
    trunkGeometry.translate(0, 0.5, 0);
    const crowns = new InstancedMesh(crownGeometry, new MeshLambertMaterial({ flatShading: true }), points.length);
    const trunks = new InstancedMesh(trunkGeometry, new MeshLambertMaterial({ color: new Color(PALETTE.trunk) }), points.length);
    const matrix = new Matrix4(), rotation = new Quaternion(), scale = new Vector3(), position = new Vector3(), euler = new Euler(), tint = new Color();
    const treeRandom = seededRandom(99);
    points.forEach(([x, z, wood], i) => {
      const radius = (wood ? 3.2 : 2.6) + treeRandom() * 2.2;
      const trunkHeight = 2.2 + treeRandom() * 1.6;
      rotation.setFromEuler(euler.set(0, treeRandom() * Math.PI * 2, 0));
      crowns.setMatrixAt(i, matrix.compose(position.set(x, trunkHeight + radius * 1.05, z), rotation, scale.set(radius, radius, radius)));
      trunks.setMatrixAt(i, matrix.compose(position.set(x, 0, z), rotation, scale.set(1, trunkHeight + radius * 0.4, 1)));
      crowns.setColorAt(i, tint.set(PALETTE.trees[Math.floor(treeRandom() * PALETTE.trees.length)]).offsetHSL(0, 0, (treeRandom() - 0.5) * 0.06));
    });
    // Trees take shadows but cast none, so the ground stays calm around the buildings.
    for (const mesh of [crowns, trunks]) {
      mesh.receiveShadow = true;
      mesh.renderOrder = 21;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  // ---------- focus ----------

  /**
   * Lets a material fade toward the ghost colour while the focus is on: by its
   * geometry's per-vertex `fade` (buildings), or by `amount` everywhere.
   */
  private fadable(material: MeshLambertMaterial, amount: number | null) {
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.fade);
      const perVertex = amount === null;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${perVertex ? "attribute float fade;\n" : ""}varying float vFade;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\nvFade = ${perVertex ? "fade" : amount.toFixed(3)};`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 uGhost;\nuniform float uFocus;\nvarying float vFade;")
        .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, uGhost, uFocus * vFade);");
    };
    material.customProgramCacheKey = () => (amount === null ? "fade-vertex" : `fade-${amount}`);
    material.needsUpdate = true;
  }

  /** Buildings holding events stay as they are and everything else fades; with none, nothing does. */
  private markFaded() {
    this.fade.uFocus.value = this.active.size ? 1 : 0;
    for (const [geometry, range] of [[this.wallGeometry, "walls"], [this.roofGeometry, "roofs"]] as const) {
      const fade = geometry.getAttribute("fade") as BufferAttribute;
      this.buildings.forEach((building, index) => {
        const [start, count] = building[range];
        const value = this.active.has(index) ? 0 : FADE.buildings;
        for (let v = start; v < start + count; v++) fade.setX(v, value);
      });
      fade.needsUpdate = true;
    }
  }

  // ---------- event buildings ----------

  private outline([width, lightness]: readonly [number, number]): LineSegments2 {
    const material = new LineMaterial({ color: this.accent.clone().offsetHSL(0, 0, lightness), linewidth: width, alphaToCoverage: true });
    const line = new LineSegments2(new LineSegmentsGeometry(), material);
    line.renderOrder = 22;
    line.frustumCulled = false;
    line.visible = false;
    this.scene.add(line);
    return line;
  }

  /** The edge segments of a building: roof and footprint rings, and upright edges at its corners. */
  private edges(index: number): number[] {
    const building = this.buildings[index];
    const ring = building.rings[0];
    const cx = ring.reduce((sum, p) => sum + p[0], 0) / ring.length, cz = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    const out = ring.map(([x, z]) => {
      const length = Math.hypot(x - cx, z - cz) || 1;
      return [x + (x - cx) / length * OUTLINE_OFFSET_METRES, z + (z - cz) / length * OUTLINE_OFFSET_METRES] as const;
    });
    const top = building.height + 0.2, foot = Math.max(building.base, 0.2);
    const segments: number[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i], b = out[(i + 1) % out.length], previous = out[(i - 1 + out.length) % out.length];
      segments.push(a[0], top, a[1], b[0], top, b[1], a[0], foot, a[1], b[0], foot, b[1]);
      const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(a[1] - previous[1], a[0] - previous[0])), Math.cos(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(a[1] - previous[1], a[0] - previous[0]))));
      if (turn > CORNER_RADIANS) segments.push(a[0], foot, a[1], a[0], top, a[1]);
    }
    return segments;
  }

  /** Redraws the event buildings' outlines (rest, hovered, picked) and the halo under them. */
  private drawOutlines() {
    const draw = (line: LineSegments2, indices: number[]) => {
      const positions = indices.flatMap(index => this.edges(index));
      line.visible = positions.length > 0;
      if (!line.visible) return;
      line.geometry.dispose();
      line.geometry = new LineSegmentsGeometry().setPositions(positions);
    };
    const rest = [...this.active].filter(index => index !== this.hovered && index !== this.selected);
    draw(this.outlines.rest, rest);
    draw(this.outlines.hover, this.hovered >= 0 && this.hovered !== this.selected ? [this.hovered] : []);
    draw(this.outlines.selected, this.selected >= 0 ? [this.selected] : []);
    const halo = new Ground();
    for (const index of this.active) {
      const ring = this.buildings[index].rings[0];
      const cx = ring.reduce((sum, p) => sum + p[0], 0) / ring.length, cz = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
      halo.polygon([ring.map(([x, z]) => {
        const length = Math.hypot(x - cx, z - cz) || 1;
        return [x + (x - cx) / length * HALO_METRES, z + (z - cz) / length * HALO_METRES] as WorldPoint;
      })]);
    }
    this.halos.geometry.dispose();
    this.halos.geometry = halo.mesh(this.halos.material as MeshBasicMaterial, 0).geometry;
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
    this.options.onHeading(heading);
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
    const on = size > 0 && this.sun.intensity > 0.25;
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
    this.setQuality(this.quality);
    this.camera.aspect = this.width / this.height;
    // Narrow maps get a wider view so the campus still fits.
    this.camera.fov = this.width / this.height < 0.8 ? 52 : 40;
    for (const line of Object.values(this.outlines)) (line.material as LineMaterial).resolution.set(this.width, this.height);
    this.applyViewOffset();
  }

  private applyViewOffset() {
    const right = this.inset.right < this.width ? this.inset.right : 0;
    const bottom = this.inset.bottom < this.height ? this.inset.bottom : 0;
    if (right || bottom) this.camera.setViewOffset(this.width + right, this.height + bottom, right, bottom, this.width, this.height);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.requestRender();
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

  private flyTo(target: Partial<WorldView>) { this.setGoal(target, FOLLOW.flying); }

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

  /** Moves every pin over its place and shows the labels that fit between them. */
  private placeAnchors() {
    // Up close a pin names its building in full; further out, by its short code.
    const detail = this.view.distance < FULL_NAME_DISTANCE ? "near" : "far";
    if (this.options.overlay.dataset.detail !== detail) this.options.overlay.dataset.detail = detail;
    for (const element of this.anchors) {
      const place = this.options.places.get(element.dataset.campusAnchor ?? "");
      if (!place) continue;
      const screen = this.project(place.x, place.top + 2, place.z);
      const onScreen = screen.visible && screen.x > -80 && screen.x < this.width + 80 && screen.y > -40 && screen.y < this.height + 40;
      element.hidden = !onScreen;
      if (!onScreen) continue;
      const selected = this.selectedPlace === place.id;
      element.dataset.selected = selected ? "true" : "false";
      element.style.transform = `translate(${screen.x}px, ${screen.y}px) translate(-50%, -100%)`;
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
    this.hovered = index;
    this.drawOutlines();
    this.options.canvas.style.cursor = index >= 0 ? "pointer" : "";
    this.requestRender();
  }

  // ---------- input ----------

  private on<K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) {
    const { canvas } = this.options;
    canvas.addEventListener(type, handler, options);
    this.cleanups.push(() => canvas.removeEventListener(type, handler, options));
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
        let dx = before.x - after.x, dz = before.z - after.z;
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

  /** The wheel and trackpad scroll zoom toward the pointer; a trackpad pinch (Ctrl + wheel) zooms faster. */
  private wheel(event: WheelEvent) {
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
    const ratio = Math.exp(clamp(delta, -200, 200) * (event.ctrlKey ? PINCH_WHEEL_ZOOM : WHEEL_ZOOM));
    this.setGoal(this.zoomedToward(this.goal, ratio, this.groundAt(event.clientX, event.clientY)), FOLLOW.settling);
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
