import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { streamRevealScript }: typeof import("../src/shared/lib/streamRevealScript") =
  require("../src/shared/lib/streamRevealScript");

test("React's streaming reveal still waits on $RT, which the head script holds unset", () => {
  // The Fizz instruction set Next renders with: reveal on the next frame unless a
  // reveal time is set, else no sooner than 300 ms after it.
  const fizz = readFileSync(require.resolve("next/dist/compiled/react-dom/cjs/react-dom-server.node.production.js"), "utf8");
  expect(fizz).toContain('"number"!==typeof $RT?requestAnimationFrame($RV.bind(null,$RB))');
  expect(fizz).toContain("$RT=performance.now()");
});

test("the head script keeps $RT unset whatever React assigns", () => {
  const window: Record<string, unknown> = {};
  new Function("window", streamRevealScript)(window);
  window.$RT = 1234;
  expect(window.$RT).toBeUndefined();
  expect(typeof window.$RT === "number").toBe(false);
});
