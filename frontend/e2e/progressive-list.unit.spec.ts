import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type ProgressiveList = typeof import("../src/shared/hooks/useProgressiveList");
type Item = { id: number };

const BATCH = 24;
const clubs = Array.from({ length: 632 }, (_, id) => ({ id }));

/**
 * The real hook, and the idle hook it starts on, mounted without a browser:
 * `render` is one pass of React (again at once when it set state while rendering)
 * and `commit` runs the effects whose dependencies changed.
 */
function mountList() {
  const slots: unknown[] = [];
  let index = 0;
  let changed = false;
  let transitions = 0;
  let inTransition = false;
  let effects: { slot: number; run: () => void | (() => void); deps: unknown[] }[] = [];
  const react = {
    useMemo: (compute: () => unknown) => compute(),
    useCallback: (callback: unknown, deps: unknown[]) => {
      const slot = index++;
      const last = slots[slot] as { callback: unknown; deps: unknown[] } | undefined;
      if (last && deps.every((dep, at) => Object.is(dep, last.deps[at]))) return last.callback;
      slots[slot] = { callback, deps };
      return callback;
    },
    useRef: (initial: unknown) => (slots[index++] ??= { current: initial }),
    useState: (initial: unknown) => {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], (next: unknown) => {
        slots[slot] = typeof next === "function" ? next(slots[slot]) : next;
        changed = true;
        if (inTransition) transitions += 1;
      }];
    },
    useEffect: (run: () => void, deps: unknown[]) => { effects.push({ slot: index++, run, deps }); },
    startTransition: (update: () => void) => { inTransition = true; update(); inTransition = false; },
  };
  let interruptions = 0;
  const reactDom = { flushSync: (update: () => void) => { interruptions += 1; update(); } };

  let idle: (() => void) | undefined;
  let intersect: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  let observed: { root?: unknown; rootMargin?: string } | undefined;
  // The page's scroller fills the window; the list starts 300 px above its top.
  const scrolls = new Set<() => void>();
  const scrollRoot = {
    getBoundingClientRect: () => ({ bottom: 1000, height: 1000 }),
    addEventListener: (_: "scroll", scroll: () => void) => { scrolls.add(scroll); },
    removeEventListener: (_: "scroll", scroll: () => void) => { scrolls.delete(scroll); },
  };
  let mountedHeight = 0;
  const globals = {
    window: { innerHeight: 1000, requestIdleCallback: (done: () => void) => { idle = done; return 1; }, cancelIdleCallback: () => {} },
    IntersectionObserver: class {
      constructor(callback: typeof intersect, options: typeof observed) { intersect = callback; observed = options; }
      observe() {}
      disconnect() {}
    },
  };
  const load = (path: string): unknown => {
    const source = readFileSync(new URL(`../src/${path}.ts`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    const loaded = { exports: {} };
    runInNewContext(outputText, {
      ...globals,
      exports: loaded.exports,
      require: (id: string) => ({ react, "react-dom": reactDom })[id] ?? load(id.replace("@/", "")),
    });
    return loaded.exports;
  };
  const hook = load("shared/hooks/useProgressiveList") as ProgressiveList;

  const render = (items: Item[] = clubs, resetKey?: string) => {
    for (;;) {
      index = 0;
      changed = false;
      effects = [];
      const list = hook.useProgressiveList(items, BATCH, resetKey);
      if (changed) continue;
      // The loading cards after the list, inside the page's scroller.
      list.loadMoreRef.current = list.hasMore
        ? {
          closest: (selector: string) => (selector === ".main-content-grid" ? scrollRoot : null),
          parentElement: { getBoundingClientRect: () => ({ top: -300 }) },
          getBoundingClientRect: () => ({ top: mountedHeight - 300 }),
        } as unknown as HTMLDivElement
        : null;
      return list;
    }
  };
  const commit = () => {
    for (const { slot, run, deps } of effects) {
      const last = slots[slot] as { deps: unknown[]; stop: void | (() => void) } | undefined;
      if (last && deps.every((dep, at) => Object.is(dep, last.deps[at]))) continue;
      last?.stop?.();
      slots[slot] = { deps, stop: run() };
    }
  };
  /** Renders and commits until nothing more happens by itself; how many cards stood after each step. */
  const settle = (items: Item[] = clubs, resetKey?: string) => {
    const counts: number[] = [];
    do {
      const { visibleItems } = render(items, resetKey);
      if (counts.at(-1) !== visibleItems.length) counts.push(visibleItems.length);
      changed = false;
      commit();
    } while (changed);
    return counts;
  };
  return {
    render, commit, settle, scrollRoot,
    goIdle: () => idle?.(),
    /** The reader comes near the end of the mounted cards, which are this high together. */
    comeNear: (height: number) => { mountedHeight = height; intersect?.([{ isIntersecting: true }]); },
    /** The reader scrolls, with the mounted cards this high together, and the observer says nothing. */
    scroll: (height: number) => { mountedHeight = height; for (const scroll of [...scrolls]) scroll(); },
    observed: () => observed,
    transitions: () => transitions,
    interruptions: () => interruptions,
  };
}

test("a long list mounts its first batch, then all of it in idle time, without any scrolling", () => {
  const list = mountList();
  expect(list.settle()).toEqual([BATCH]);

  list.goIdle();
  const counts = list.settle();
  // Few steps: each restyles every card already mounted.
  expect(counts).toEqual([24, 48, 96, 192, 384, 632]);
  expect(list.render().hasMore).toBe(false);
  // Every step after the first batch gives way to a press or a keystroke.
  expect(list.transitions()).toBe(counts.length - 1);
});

test("a reader near the end gets the next batch at once, without waiting for an idle moment", () => {
  const list = mountList();
  expect(list.settle()).toEqual([BATCH]);
  // The page scrolls inside the main scroll root, so the margin is measured there, in its height.
  expect(list.observed()).toMatchObject({ root: list.scrollRoot, rootMargin: "400%" });

  // One card in a row, 200 px high: the batch fills almost five screens.
  list.comeNear(24 * 200);
  expect(list.settle().at(-1)).toBe(48);
  list.comeNear(48 * 200);
  expect(list.settle().at(-1)).toBe(72);
  // Synchronously: React would let a transition already under way finish before any other update.
  expect(list.interruptions()).toBe(2);
  expect(list.transitions()).toBe(0);
});

test("a reader who scrolls near the end gets the next batch even when the observer is late", () => {
  const list = mountList();
  list.settle();
  // The loading cards start 300 px less far down: the next batch is due within 5000 px of the scroller's top.
  list.scroll(5400);
  expect(list.settle().at(-1)).toBe(BATCH);
  list.scroll(5200);
  expect(list.settle().at(-1)).toBe(48);
  // Only the newest loading cards are measured, and nothing once all cards stand.
  list.scroll(5200);
  expect(list.settle().at(-1)).toBe(72);
  expect(list.interruptions()).toBe(2);
});

test("near the end of a wide list, where a batch is only a few rows, a step fills two screens", () => {
  const list = mountList();
  list.settle();
  // Eight cards in a row, 200 px high: 40 to a window of 1000 px.
  list.comeNear(24 / 8 * 200);
  expect(list.settle().at(-1)).toBe(24 + 80);
});

test("a filter change starts again at the first batch, even halfway through the list", () => {
  const list = mountList();
  list.settle(clubs, "all");
  list.goIdle();
  list.render(clubs, "all");
  list.commit();
  expect(list.render(clubs, "all").visibleItems).toHaveLength(48);

  // The first render of the new results already holds one batch, never the old length.
  const arts = clubs.slice(300);
  expect(list.render(arts, "arts").visibleItems).toEqual(arts.slice(0, BATCH));
  expect(list.settle(arts, "arts").at(-1)).toBe(arts.length);
  // Without a key, other ids are another query.
  const unkeyed = mountList();
  unkeyed.settle(clubs);
  unkeyed.goIdle();
  unkeyed.settle(clubs);
  expect(unkeyed.render(clubs.slice(100)).visibleItems).toHaveLength(BATCH);
});

test("cards that arrive in the background join a list already mounted whole at once", () => {
  const list = mountList();
  list.settle(clubs, "all");
  list.goIdle();
  list.settle(clubs, "all");
  const more = [...clubs, ...Array.from({ length: 100 }, (_, index) => ({ id: 1000 + index }))];
  expect(list.render(more, "all")).toMatchObject({ hasMore: false, visibleItems: more });
});
