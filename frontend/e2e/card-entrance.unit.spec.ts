import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Playwright's JSX transform creates browser component-test descriptors.
// Compile this primitive with the real React JSX runtime for server rendering.
const source = readFileSync(new URL("../src/shared/ui/card-entrance.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const componentModule = { exports: {} as typeof import("../src/shared/ui/card-entrance") };
runInNewContext(outputText, {
  require: createRequire(import.meta.url),
  exports: componentModule.exports,
});
const { CardEntrance } = componentModule.exports;

test("server-rendered discovery cards remain visible before hydration", () => {
  const html = renderToStaticMarkup(createElement(CardEntrance, {
    className: "h-full min-w-0",
    role: "listitem",
    children: createElement("article", null, "Upcoming campus event"),
  }));
  expect(html).toContain("<article>Upcoming campus event</article>");
  expect(html).toContain('role="listitem"');
  expect(html).not.toMatch(/opacity:\s*0|visibility:\s*hidden|display:\s*none|aria-hidden="true"/);
});

test("a card below the first screen starts to enter the moment it shows, and never twice", () => {
  const timings: { delay?: number }[] = [];
  let show: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  const element = {
    getBoundingClientRect: () => ({ top: 5000 }),
    querySelectorAll: () => [],
    animate: (_frames: unknown, timing: { delay?: number }) => { timings.push(timing); return { cancel() {} }; },
  };
  const mount = { exports: {} as typeof import("../src/shared/ui/card-entrance") };
  runInNewContext(outputText, {
    exports: mount.exports,
    require: (id: string) => id === "react"
      ? {
        // A new card: its own element, and nothing it has done yet.
        useRef: (initial: unknown) => ({ current: initial === null ? element : initial }),
        useEffect: (run: () => void) => { run(); },
      }
      : { jsx: () => null },
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => "300ms" }),
    window: { innerHeight: 900, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    IntersectionObserver: class {
      constructor(callback: typeof show) { show = callback; }
      observe() {}
      disconnect() {}
    },
  });
  mount.exports.CardEntrance({ children: null, entryKey: "club-40" });
  expect(timings).toEqual([]);
  show?.([{ isIntersecting: true }]);
  expect(timings).toHaveLength(1);
  expect(timings[0]!.delay ?? 0).toBe(0);

  // The same card mounted again (a refetch, a filter lifted) is simply there.
  show = undefined;
  mount.exports.CardEntrance({ children: null, entryKey: "club-40" });
  expect(show).toBeUndefined();
});
