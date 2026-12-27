import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import bundledEvents from "../src/assets/event-mosaic-uwaterloo-events.json" with { type: "json" };
import bundled from "../src/assets/event-mosaic-uwaterloo.json" with { type: "json" };
import logo from "../src/assets/wat2do-logo-mask.json" with { type: "json" };
import { mosaicCardWidth, placeMosaicCard, squareOutline } from "../src/features/landing/lib/mosaicCardPlacement";

type Draw = { source: unknown; sx: number; sy: number; pixels: number; x: number; y: number; size: number; alpha: number };
type Square = { index: number; left: number; top: number; size: number };
type Controller = {
  stop: () => void;
  setHover: (button: number | null) => void;
  squareAt: (x: number, y: number) => Square | null;
  hold: (square: number | null) => number | null;
};
type Title = {
  titleColumns: (lead: string, phrases: readonly string[]) => number;
  rasterizeTitle: (line: string, columns: number) => Uint8Array;
  LINE_ROWS: number;
  TITLE_ROWS: number;
  splitInTwo: (text: string) => [string, string];
  lineColumns: (line: string) => number;
};
type Box = { left: number; top: number; columns: number; rows: number };
type Engine = {
  startEventPixelMosaic: (...args: unknown[]) => Controller;
  logoCells: (mask: readonly string[], columns: number, rows: number, box?: Box) => Uint8Array;
};

/**
 * A mosaic of 1,200 posters such as a big school has: a fifth near each of the
 * logo's colours (blue, black, brown), the rest light or in between.
 */
const manifest = {
  tilePixels: 32,
  columns: 30,
  logoMask: logo.mask,
  logoColours: logo.colours,
  posters: Array.from({ length: 1200 }, (_, index) => {
    const base = [[0, 86, 214], [30, 30, 30], [131, 91, 64], [235, 230, 220], [200, 120, 150]][index % 5];
    const shift = (index % 7) * 3;
    return { colour: `#${base.map((value) => Math.min(255, value + shift).toString(16).padStart(2, "0")).join("")}`, share: 0.6 };
  }),
};

const clock = { now: 0 };

function transpile(path: string) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
}

/** The headline layout module, loaded on its own (its canvas helpers are not called in these tests). */
function loadTitle(): Title {
  const exports = {} as Title;
  runInNewContext(transpile("../src/features/landing/lib/eventMosaicTitle.ts"), { exports, Math });
  return exports;
}

/** Runs the mosaic engine against a recording canvas, a fake clock and controllable observers. */
function loadMosaic(width = 240, height = 120) {
  const draws: Draw[] = [];
  const frames: ((now: number) => void)[] = [];
  const observers: { intersect?: (entries: { isIntersecting: boolean }[]) => void; resize?: () => void } = {};
  const contexts: { imageSmoothingEnabled: boolean; imageSmoothingQuality: string }[] = [];
  const context = () => {
    const state = { globalAlpha: 1, imageSmoothingEnabled: true, imageSmoothingQuality: "low" };
    contexts.push(state);
    return Object.assign(state, {
      clearRect: () => {},
      drawImage: (source: unknown, sx: number, sy: number, pixels: number, _sh: number, x: number, y: number, size: number) => {
        draws.push({ source, sx, sy, pixels, x, y, size, alpha: state.globalAlpha });
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    });
  };
  const element = () => ({ width: 0, height: 0, style: {} as Record<string, string>, getContext: context });
  const document = { visibilityState: "visible", documentElement: { classList: { contains: () => false } }, createElement: element, addEventListener: () => {}, removeEventListener: () => {} };
  const exports = {} as Engine;
  const title = loadTitle();
  runInNewContext(transpile("../src/features/landing/lib/eventPixelMosaic.ts"), {
    exports,
    require: (id: string) => (id === "@/features/landing/lib/eventMosaicTitle" ? title : {}),
    document,
    window: { devicePixelRatio: 2, setTimeout: () => 0, clearTimeout: () => {} },
    performance: { now: () => clock.now },
    requestAnimationFrame: (callback: (now: number) => void) => frames.push(callback),
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      constructor(callback: () => void) { observers.resize = callback; }
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { observers.intersect = callback; }
      observe() {}
      disconnect() {}
    },
    Math, Uint8Array, Uint8ClampedArray, Uint16Array, Float32Array, Map, Number, String,
  });
  const image = { kind: "atlas" };
  const canvas = { ...element(), parentElement: { getBoundingClientRect: () => ({ width, height }) } };
  const atlas = { image, tilePixels: manifest.tilePixels, columns: manifest.columns, count: manifest.posters.length };
  return {
    draws,
    frames,
    observers,
    contexts,
    canvas,
    image,
    engine: exports,
    atlas,
    start: (animate: boolean, logoRegion?: () => { left: number; top: number; width: number; height: number }, fullColour = false) =>
      exports.startEventPixelMosaic(canvas, atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 0.1, fullColour }, animate, {
        posters: manifest.posters,
        logoMask: manifest.logoMask,
        logoColours: manifest.logoColours,
        onDark: false,
        logoRegion,
      }),
  };
}

test("the logo lights up a recognisable share of its box in its own colours, and keeps inside its box", () => {
  const { engine } = loadMosaic();
  const columns = 80;
  const rows = 18;
  const cells = engine.logoCells(manifest.logoMask, columns, rows);
  const lit = cells.filter(Boolean).length;
  expect(lit / (columns * rows)).toBeGreaterThan(0.08);
  expect(lit / (columns * rows)).toBeLessThan(0.3);
  const letters = new Set([...cells].filter(Boolean).map((code) => String.fromCharCode(code)));
  expect(letters).toEqual(new Set(["b", "k", "n"]));
  const boxed = engine.logoCells(manifest.logoMask, columns, rows, { left: 10, top: 2, columns: 40, rows: 12 });
  boxed.forEach((value, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    if (value) expect(column >= 10 && column < 50 && row >= 2 && row < 14).toBe(true);
  });
});

test("reduced motion draws one still mosaic at the screen's pixel ratio, smoothed, and never schedules a frame", () => {
  const mosaic = loadMosaic();
  mosaic.start(false);
  // 240 x 120 at 24px cells is a 10 x 5 grid, drawn on a backing store twice its CSS size.
  expect(mosaic.canvas.width).toBe(480);
  const cells = mosaic.draws.filter((draw) => draw.pixels === manifest.tilePixels);
  expect(cells).toHaveLength(50);
  expect(cells.every((draw) => draw.size === 46)).toBe(true);
  // The first context is the visible canvas; later ones are the greyscale copy.
  expect(mosaic.contexts[0]).toMatchObject({ imageSmoothingEnabled: true, imageSmoothingQuality: "high" });
  expect(mosaic.frames).toHaveLength(0);
});

test("logo cells are untouched posters whose own colour matches the logo, the rest are muted", () => {
  const mosaic = loadMosaic(480, 240);
  mosaic.start(false, () => ({ left: 0, top: 0, width: 480, height: 240 }));
  // Square draws only, not the one that copies the whole atlas into its greyscale twin.
  const logoDraws = mosaic.draws.filter((draw) => draw.source === mosaic.image && draw.pixels === manifest.tilePixels);
  const mutedDraws = mosaic.draws.filter((draw) => draw.source !== mosaic.image);
  expect(logoDraws.length).toBeGreaterThan(10);
  // Drawn as they are: full strength, never washed with a colour.
  expect(logoDraws.every((draw) => draw.alpha === 1)).toBe(true);
  expect(mutedDraws.every((draw) => draw.alpha < 0.5)).toBe(true);
  // Every poster on the logo is one of the closest in colour to some part of it.
  const near = (poster: (typeof manifest.posters)[number]) => {
    const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(poster.colour.slice(start, start + 2), 16));
    return Object.values(manifest.logoColours).some((hex) => {
      const [lr, lg, lb] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
      return Math.hypot(r - lr, g - lg, b - lb) < 160;
    });
  };
  for (const draw of logoDraws) {
    const poster = manifest.posters[(draw.sy / manifest.tilePixels) * manifest.columns + draw.sx / manifest.tilePixels];
    expect(near(poster)).toBe(true);
  }
});

test("squares kept for a logo letter spell it alone, and never show behind the logo", () => {
  const mosaic = loadMosaic(480, 480);
  const kept = { b: 0, k: 1, n: 2 };
  mosaic.engine.startEventPixelMosaic(mosaic.canvas, mosaic.atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 0, fullColour: true }, false, {
    // The background's own blue is as near the logo's as its kept square, and still never spells it.
    posters: manifest.posters.map((poster, index) => ({ ...poster, logoLetter: Object.entries(kept).find(([, square]) => square === index)?.[0] })),
    logoMask: manifest.logoMask,
    logoColours: manifest.logoColours,
    onDark: false,
    logoRegion: () => ({ left: 0, top: 0, width: 480, height: 480 }),
  });
  const squares = mosaic.draws.filter((draw) => draw.pixels === manifest.tilePixels);
  const shown = (draws: Draw[]) => [...new Set(draws.map(posterOf))].sort((a, b) => a - b);
  expect(shown(squares.filter((draw) => draw.alpha === 1))).toEqual(Object.values(kept));
  expect(shown(squares.filter((draw) => draw.alpha < 1)).filter((poster) => poster <= 2)).toEqual([]);
});

test("a full-colour mosaic fades its other squares in their own colours, and draws the logo in chunky half-grid squares", () => {
  const mosaic = loadMosaic(480, 480);
  mosaic.start(false, () => ({ left: 0, top: 0, width: 480, height: 480 }), true);
  const squares = mosaic.draws.filter((draw) => draw.pixels === manifest.tilePixels);
  // No greyscale copy: every square comes from the posters themselves.
  expect(squares.every((draw) => draw.source === mosaic.image)).toBe(true);
  const logo = squares.filter((draw) => draw.alpha === 1);
  const faded = squares.filter((draw) => draw.alpha < 1);
  expect(logo.length).toBeGreaterThan(100);
  expect(faded.length).toBeGreaterThan(0);
  expect(faded.every((draw) => draw.alpha > 0 && draw.alpha < 0.5)).toBe(true);
  // 24 px grid squares split 2 a side: 12 CSS px logo squares (Tony 2026-12-07: "make the squares bigger"), 24 at 2x less the gutter.
  expect(logo.every((draw) => draw.size > 20 && draw.size < 24)).toBe(true);
});

test("the background's posters are spread evenly down the grid, never the unused ones all at the top", () => {
  const mosaic = loadMosaic(480, 960);
  mosaic.start(false, () => ({ left: 0, top: 240, width: 480, height: 480 }), true);
  const lightness = (draw: Draw) => {
    const hex = manifest.posters[(draw.sy / manifest.tilePixels) * manifest.columns + draw.sx / manifest.tilePixels].colour;
    const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  };
  const background = mosaic.draws.filter((draw) => draw.pixels === manifest.tilePixels && draw.alpha < 1 && draw.size > 40);
  const mean = (draws: Draw[]) => draws.reduce((sum, draw) => sum + lightness(draw), 0) / draws.length;
  const top = background.filter((draw) => draw.y < 480);
  const bottom = background.filter((draw) => draw.y >= 1440);
  expect(Math.abs(mean(top) - mean(bottom))).toBeLessThan(0.15);
});

test("the mosaic keeps changing a few scattered squares at a time, each with a quick crossfade, and pauses off screen", () => {
  const mosaic = loadMosaic();
  clock.now = 0;
  mosaic.start(true);
  // It starts changing straight away.
  expect(mosaic.frames).toHaveLength(1);
  mosaic.draws.length = 0;
  for (let step = 0; step < 40; step += 1) {
    clock.now += 50;
    mosaic.frames.shift()!(clock.now);
  }
  const fades = mosaic.draws.filter((draw) => draw.alpha > 0 && draw.alpha < MUTED_FULL);
  expect(fades.length).toBeGreaterThan(0);
  // Over two seconds a few squares change, never the whole grid at once.
  const changed = new Set(mosaic.draws.map((draw) => `${draw.x},${draw.y}`));
  expect(changed.size).toBeGreaterThan(1);
  expect(changed.size).toBeLessThan(50);
  expect(mosaic.draws.filter((draw) => draw.size === 46).every((draw) => draw.pixels === manifest.tilePixels)).toBe(true);
  // It keeps going: a frame is always waiting while it is on screen.
  expect(mosaic.frames).toHaveLength(1);

  // Off screen it stops, and comes back when it scrolls into view.
  mosaic.observers.intersect!([{ isIntersecting: false }]);
  mosaic.frames.length = 0;
  mosaic.observers.intersect!([{ isIntersecting: false }]);
  expect(mosaic.frames).toHaveLength(0);
  mosaic.observers.intersect!([{ isIntersecting: true }]);
  expect(mosaic.frames).toHaveLength(1);
});

test("the mosaic redraws at most about thirty times a second, however fast the screen refreshes", () => {
  const mosaic = loadMosaic();
  clock.now = 0;
  mosaic.start(true);
  let redraws = 0;
  // One second of a 120 Hz screen.
  for (let step = 0; step < 120; step += 1) {
    clock.now += 1000 / 120;
    mosaic.draws.length = 0;
    mosaic.frames.shift()!(clock.now);
    if (mosaic.draws.length > 0) redraws += 1;
  }
  expect(redraws).toBeGreaterThan(0);
  expect(redraws).toBeLessThanOrEqual(31);
  // Between redraws a frame is still always waiting.
  expect(mosaic.frames).toHaveLength(1);
});

test("a headline is spelled in a 5x7 pixel font, one cell per stroke, in capitals", () => {
  const title = loadTitle();
  // "NETWORKING EVENT": 15 letters five cells wide, a three-cell space, a cell between glyphs, a margin each side.
  expect(title.titleColumns("Every campus", ["event", "networking event"])).toBe(15 * 5 + 3 + 15 + 2);
  expect(title.TITLE_ROWS).toBe(2 * title.LINE_ROWS);

  // A lowercase "e" draws the capital, centred in its box.
  const ink = title.rasterizeTitle("e", 7);
  const rows = Array.from({ length: 7 }, (_, row) => [...ink.slice(row * 7, row * 7 + 7)].map((cell) => (cell ? "#" : ".")).join(""));
  expect(rows).toEqual([".#####.", ".#.....", ".#.....", ".####..", ".#.....", ".#.....", ".#####."]);
  expect([...ink.slice(7 * 7)].every((cell) => cell === 0)).toBe(true);
});

/** A muted cell's full strength (MUTED_ALPHA in the engine); a fade passes below it. */
const MUTED_FULL = 0.22;

test("a closing line splits into two balanced lines, at a word break where there is one", () => {
  const title = loadTitle();
  expect(title.splitInTwo("Stop finding out the day after.")).toEqual(["Stop finding out", "the day after."]);
  expect(title.splitInTwo("别再事后才知道")).toEqual(["别再事后", "才知道"]);
});

test("buttons are spelled in half-size squares inside a border, and a hover respells them", () => {
  const title = loadTitle();
  // "GO" is two glyphs; hovered, "GO →" adds a space and the six-cell arrow.
  expect(title.lineColumns("GO →")).toBe(5 + 1 + 5 + 1 + 3 + 1 + 6);

  const mosaic = loadMosaic(480, 240);
  const layouts: unknown[] = [];
  const buttons = (width: number) => ({
    items: [{ label: "GO", hoverLabel: "GO →" }],
    region: () => ({ left: 0, top: 0, width, height: 240 }),
    onLayout: (layout: unknown) => layouts.push(layout),
  });
  const start = (width: number) =>
    mosaic.engine.startEventPixelMosaic(mosaic.canvas, mosaic.atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 0.1 }, false, {
      posters: manifest.posters,
      logoMask: manifest.logoMask,
      logoColours: manifest.logoColours,
      onDark: false,
      buttons: buttons(width),
    });

  const controller = start(480);
  // The widest label, padding and border: 32 squares of 12 px across (16 grid squares), centred; 14 down.
  // On the 2x backing store a half square draws 23 px (its 12 px less its share of the gutter, doubled).
  expect(layouts.at(-1)).toEqual({ height: 7 * 24, rects: [{ left: 2 * 24, top: 0, width: 16 * 24, height: 7 * 24 }] });
  const halfSquares = mosaic.draws.filter((draw) => draw.size === 23);
  expect(halfSquares.length).toBe(32 * 14);
  // Its border and label are full-colour posters; the rest of it is muted like the grid.
  const lit = halfSquares.filter((draw) => draw.source === mosaic.image);
  expect(lit.length).toBeGreaterThan(2 * 32 + 2 * 12);
  expect(lit.length).toBeLessThan(32 * 14 / 2);

  // Still under reduced motion, a hover jumps straight to the hovered label.
  mosaic.draws.length = 0;
  controller.setHover(0);
  expect(mosaic.draws.length).toBeGreaterThan(10);
  mosaic.draws.length = 0;
  controller.setHover(0);
  expect(mosaic.draws).toHaveLength(0);

  // A region too narrow for even one button draws none, and says so.
  start(200);
  expect(layouts.at(-1)).toBeNull();
});

test("a hovered button's label glides by fading its squares, never moving them, and glides back on leaving", () => {
  const mosaic = loadMosaic(480, 240);
  clock.now = 0;
  // No background swaps, so every draw below is the label gliding.
  const controller = mosaic.engine.startEventPixelMosaic(mosaic.canvas, mosaic.atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 0 }, true, {
    posters: manifest.posters,
    logoMask: manifest.logoMask,
    logoColours: manifest.logoColours,
    onDark: false,
    buttons: {
      items: [{ label: "GO", hoverLabel: "GO →" }],
      region: () => ({ left: 0, top: 0, width: 480, height: 240 }),
      onLayout: () => {},
    },
  });
  /** The draws of each of the next `count` frames, 30 ms apart. */
  const run = (count: number) => Array.from({ length: count }, () => {
    clock.now += 30;
    mosaic.draws.length = 0;
    mosaic.frames.shift()!(clock.now);
    return [...mosaic.draws];
  });
  // The first frame only starts the clock.
  run(1);
  // "GO" sits 9 squares into the button and "GO →" 4: five squares at 60 ms each, so ten 30 ms frames.
  controller.setHover(0);
  const over = run(12);
  expect(over.slice(0, 10).every((draws) => draws.length > 0)).toBe(true);
  expect(over.slice(10).every((draws) => draws.length === 0)).toBe(true);
  // Only the button's half-size squares redraw, in place; mid-glide some show part of their colour.
  const glided = over.slice(0, 10).flat();
  expect(glided.every((draw) => draw.size === 23)).toBe(true);
  expect(glided.some((draw) => draw.source === mosaic.image && draw.alpha > 0 && draw.alpha < 1)).toBe(true);

  controller.setHover(null);
  const back = run(12);
  expect(back.slice(0, 10).every((draws) => draws.length > 0)).toBe(true);
  expect(back.slice(10).every((draws) => draws.length === 0)).toBe(true);
});

/** The atlas number of the poster a draw shows. */
const posterOf = (draw: Draw) => (draw.sy / manifest.tilePixels) * manifest.columns + draw.sx / manifest.tilePixels;

test("a point finds the square drawn there, whole grid squares and split logo squares alike, and the poster on it", () => {
  const mosaic = loadMosaic(480, 480);
  const controller = mosaic.start(false, () => ({ left: 0, top: 0, width: 480, height: 480 }), true);
  const squares = mosaic.draws.filter((draw) => draw.pixels === manifest.tilePixels);
  const found = new Set<number>();
  const sizes = new Set<number>();
  for (const draw of squares) {
    // Draws are in the 2x backing store's pixels; points and squares in CSS pixels.
    const square = controller.squareAt((draw.x + draw.size / 2) / 2, (draw.y + draw.size / 2) / 2)!;
    expect(square).toMatchObject({ left: draw.x / 2, top: draw.y / 2, size: draw.size / 2 });
    expect(controller.hold(square.index)).toBe(posterOf(draw));
    found.add(square.index);
    sizes.add(square.size);
  }
  expect(found.size).toBe(squares.length);
  // 24 and 12 px squares, less the gutter's share.
  expect([...sizes].sort((a, b) => a - b)).toEqual([11.5, 23]);
  expect(controller.squareAt(-1, 10)).toBeNull();
  expect(controller.squareAt(10, 481)).toBeNull();
});

test("a held square stands out in full colour, and fades back once let go", () => {
  const mosaic = loadMosaic();
  const controller = mosaic.start(false, undefined, true);
  const [first, second] = [controller.squareAt(60, 60)!, controller.squareAt(180, 60)!];
  mosaic.draws.length = 0;
  controller.hold(first.index);
  controller.hold(second.index);
  controller.hold(null);
  expect(mosaic.draws.map((draw) => [draw.x / 2, draw.alpha])).toEqual([
    [first.left, 1],
    [first.left, 0.2], [second.left, 1],
    [second.left, 0.2],
  ]);
});

test("a held square keeps its poster while the rest keep changing, and changes again once let go", () => {
  const mosaic = loadMosaic();
  clock.now = 0;
  const controller = mosaic.engine.startEventPixelMosaic(mosaic.canvas, mosaic.atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 2, fullColour: true }, true, {
    posters: manifest.posters,
    logoMask: manifest.logoMask,
    logoColours: manifest.logoColours,
    onDark: false,
  });
  /** Every draw of the next `seconds`, 50 ms a frame. */
  const run = (seconds: number) => {
    mosaic.draws.length = 0;
    for (let step = 0; step < seconds * 20; step += 1) {
      clock.now += 50;
      mosaic.frames.shift()!(clock.now);
    }
    return mosaic.draws;
  };
  // Some squares are mid-crossfade by now: a held one settles on the poster it was already turning to.
  run(1);
  const square = controller.squareAt(60, 60)!;
  const poster = controller.hold(square.index);
  run(1);
  const here = (draw: Draw) => draw.x === square.left * 2 && draw.y === square.top * 2;
  const held = run(20);
  expect(held.filter(here)).toHaveLength(0);
  expect(new Set(held.map((draw) => `${draw.x},${draw.y}`)).size).toBe(49);
  expect(controller.hold(square.index)).toBe(poster);

  controller.hold(null);
  expect(run(20).filter(here).length).toBeGreaterThan(0);
});

test("a new layout lets the held square go and tells the page, whose card would point at another poster", () => {
  const mosaic = loadMosaic();
  clock.now = 0;
  let relayouts = 0;
  const controller = mosaic.engine.startEventPixelMosaic(mosaic.canvas, mosaic.atlas, { tileSize: 24, gutter: 1, swapsPerSecond: 2 }, true, {
    posters: manifest.posters,
    logoMask: manifest.logoMask,
    logoColours: manifest.logoColours,
    onDark: false,
    onRelayout: () => { relayouts += 1; },
  });
  const square = controller.squareAt(60, 60)!;
  controller.hold(square.index);
  relayouts = 0;
  mosaic.observers.resize!();
  expect(relayouts).toBe(1);
  mosaic.draws.length = 0;
  for (let step = 0; step < 400; step += 1) {
    clock.now += 50;
    mosaic.frames.shift()!(clock.now);
  }
  expect(mosaic.draws.some((draw) => draw.x === square.left * 2 && draw.y === square.top * 2)).toBe(true);
});

test("a square's card sits beside it, never on it, and whole inside the panel, wherever the square is", () => {
  const height = 392;
  // The sign-in panel at 1024 (its narrowest), 1440 and 2560 px windows, and one scrolled so its top is off screen.
  const areas = [
    { left: 0, top: 0, width: 490, height: 768 },
    { left: 0, top: 0, width: 690, height: 900 },
    { left: 0, top: 0, width: 1228, height: 1400 },
    { left: 0, top: 200, width: 690, height: 600 },
  ];
  for (const area of areas) {
    const width = mosaicCardWidth(area);
    expect(width).toBeGreaterThanOrEqual(200);
    expect(width).toBeLessThanOrEqual(256);
    const misplaced: unknown[] = [];
    for (const size of [11.75, 23.5]) {
      for (let x = 0; x < area.width; x += 12) {
        for (let y = area.top; y < area.top + area.height; y += 12) {
          const { left, top } = placeMosaicCard({ left: x, top: y, size }, { width, height }, area);
          const beside = left >= x + size || left + width <= x;
          const inside = left > 0 && left + width < area.width && top > area.top && top + height < area.top + area.height;
          if (!beside || !inside) misplaced.push({ x, y, size, left, top });
        }
      }
    }
    expect(misplaced).toEqual([]);
  }
});

test("a card goes right of its square and level with it, and only turns left where the right has no room", () => {
  const area = { left: 0, top: 0, width: 690, height: 900 };
  const card = { width: 256, height: 392 };
  expect(placeMosaicCard({ left: 240, top: 432, size: 24 }, card, area)).toEqual({ left: 274, top: 248 });
  expect(placeMosaicCard({ left: 432, top: 432, size: 24 }, card, area)).toEqual({ left: 166, top: 248 });
  // In a corner it slides along the edge instead of past it.
  expect(placeMosaicCard({ left: 0, top: 0, size: 24 }, card, area)).toEqual({ left: 34, top: 12 });
  expect(placeMosaicCard({ left: 672, top: 888, size: 24 }, card, area)).toEqual({ left: 406, top: 496 });
});

test("the outline goes around the square, and stays whole where the square touches the panel's edge", () => {
  const area = { left: 0, top: 0, width: 690, height: 900 };
  expect(squareOutline({ left: 240, top: 432, size: 23.5 }, area)).toEqual({ left: 240, top: 432, width: 23.5, height: 23.5 });
  expect(squareOutline({ left: 0, top: 0, size: 23.5 }, area)).toEqual({ left: 4, top: 4, width: 19.5, height: 19.5 });
  // The last column and row run past the panel.
  expect(squareOutline({ left: 672, top: 888, size: 23.5 }, area)).toEqual({ left: 672, top: 888, width: 14, height: 8 });
});

type Squares = {
  posters: { colour: string; share: number; logoLetter?: string }[];
  firstAtlas: { tilePixels: number; columns: number; count: number };
  loadFullAtlas?: () => Promise<{ image: { src: string }; tilePixels: number }>;
  loadEvents?: () => Promise<(Record<string, unknown> | null)[]>;
};
type Reply = { ok: boolean; status?: number; json?: () => Promise<unknown> };

/** The module that reads a school's mosaic, against a site that answers `reply`. */
function loadReader(reply: (url: string) => Reply) {
  const asked: string[] = [];
  const document = { createElement: () => ({ getContext: () => ({ fillRect: () => {} }) }) };
  const plain = {};
  runInNewContext(transpile("../src/features/landing/lib/plainSquares.ts"), { exports: plain, document });
  const events = {};
  runInNewContext(transpile("../src/features/landing/lib/mosaicEvents.ts"), { exports: events });
  const modules: Record<string, unknown> = {
    "@/features/landing/lib/plainSquares": plain,
    "@/features/landing/lib/mosaicEvents": events,
    "@/assets/wat2do-logo-mask.json": { default: logo },
    "@/assets/event-mosaic-uwaterloo.webp": { default: { src: "/bundled.webp" } },
    "@/assets/event-mosaic-uwaterloo-preview.webp": { default: { src: "/bundled-preview.webp" } },
    "@/assets/event-mosaic-uwaterloo.json": { default: bundled },
    "@/assets/event-mosaic-uwaterloo-events.json": { default: bundledEvents },
  };
  const exports = {} as { loadSchoolMosaic: (school: string, colours?: { primary: string; secondary: string }) => Promise<Squares> };
  runInNewContext(transpile("../src/features/landing/lib/eventMosaicAtlas.ts"), {
    exports,
    require: (id: string) => modules[id],
    fetch: async (url: string) => { asked.push(url); return reply(url); },
    Image: class {
      onload = () => {};
      set src(value: string) { Object.defineProperty(this, "src", { value }); queueMicrotask(this.onload); }
    },
  });
  return { asked, load: exports.loadSchoolMosaic };
}

const HOUSTON = { primary: "#C8102E", secondary: "#FFFFFF" };

test("a school's mosaic is read from that school's own files, once however many mosaics the page shows", async () => {
  const { asked, load } = loadReader((url) => ({
    ok: true,
    json: async () => (url.endsWith("-events.json")
      ? { school: "utsg", events: [{ id: 7, title: "Trivia Night", occurrences: [{ dtstart_utc: "2026-11-02T23:00:00Z" }] }, null] }
      : { version: "abc123", tilePixels: 32, previewTilePixels: 8, columns: 30, preview: "data:image/webp;base64,", posters: manifest.posters }),
  }));
  const mosaic = await load("utsg", HOUSTON);
  expect(await load("utsg", HOUSTON)).toBe(mosaic);
  expect(asked).toEqual(["/images/event-mosaics/utsg.json"]);
  expect(mosaic.posters).toHaveLength(1200);
  expect(mosaic.firstAtlas).toMatchObject({ tilePixels: 8, columns: 30, count: 1200 });
  const full = await mosaic.loadFullAtlas!();
  expect(full.tilePixels).toBe(32);
  expect(full.image.src).toBe("/images/event-mosaics/utsg-abc123.webp");
  // Each poster's event is ready for its card; a position's poster has none.
  const [event, position] = await mosaic.loadEvents!();
  expect(asked).toEqual(["/images/event-mosaics/utsg.json", "/images/event-mosaics/utsg-abc123-events.json"]);
  expect(event).toMatchObject({ id: 7, title: "Trivia Night", school: "utsg", cancelled: false, occurrences: [{ id: "2026-11-02T23:00:00Z" }] });
  expect(position).toBeNull();
});

for (const [why, reply] of [
  ["has too few posters", () => ({ ok: true, json: async () => ({ posters: [] }) })],
  ["has no file yet", () => ({ ok: false, status: 403 })],
  ["cannot be reached", () => { throw new TypeError("Load failed"); }],
] as [string, () => Reply][]) {
  test(`a school that ${why} gets plain squares in its own colours, never another school's posters`, async () => {
    const { asked, load } = loadReader(reply);
    const mosaic = await load("houston", HOUSTON);
    await load("houston", HOUSTON);
    // Asked for once and never again, so a missing file cannot loop.
    expect(asked).toEqual(["/images/event-mosaics/houston.json"]);
    expect(mosaic.loadFullAtlas).toBeUndefined();
    expect(mosaic.loadEvents).toBeUndefined();
    const colours = mosaic.posters.map((poster) => poster.colour);
    expect(mosaic.firstAtlas.count).toBe(colours.length);
    // Each logo letter has squares of its own; behind them is only the school's red, in tints.
    for (const [letter, colour] of Object.entries(logo.colours)) {
      expect(mosaic.posters.filter((poster) => poster.logoLetter === letter).map((poster) => poster.colour)).toContain(colour.toLowerCase());
    }
    for (const { colour } of mosaic.posters.filter((poster) => !poster.logoLetter)) {
      const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(colour.slice(start, start + 2), 16));
      expect(r).toBeGreaterThan(g);
      expect(r).toBeGreaterThan(b);
    }
  });
}

test("Waterloo, which wat2do.io shows too, keeps the posters shipped with the site while its stored ones cannot be read", async () => {
  const { asked, load } = loadReader(() => ({ ok: false, status: 403 }));
  const mosaic = await load("uwaterloo");
  expect(asked).toEqual(["/images/event-mosaics/uwaterloo.json"]);
  expect(mosaic.posters).toHaveLength(bundled.posters.length);
  expect(mosaic.firstAtlas).toMatchObject({ image: { src: "/bundled-preview.webp" }, tilePixels: bundled.previewTilePixels, columns: bundled.columns });
  expect(await mosaic.loadFullAtlas!()).toMatchObject({ image: { src: "/bundled.webp" }, tilePixels: bundled.tilePixels });
  expect((await mosaic.loadEvents!())[0]).toMatchObject({ id: bundledEvents.events[0].id, school: "uwaterloo" });
});
