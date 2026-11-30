import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { revealWhenParsedScript }: typeof import("../src/shared/lib/revealWhenParsedScript") =
  require("../src/shared/lib/revealWhenParsedScript");

test("React still batches streamed reveals in $RB and reveals them with $RV", () => {
  // The Fizz instruction set Next renders with: $RC queues a boundary and its
  // content in $RB and schedules one $RV for the batch, which empties it.
  const fizz = readFileSync(require.resolve("next/dist/compiled/react-dom/cjs/react-dom-server.node.production.js"), "utf8");
  expect(fizz).toContain("$RB=[];$RV=function(a){");
  expect(fizz).toContain("a.length=0}");
  expect(fizz).toContain("$RB.push(a,b),2===$RB.length&&");
  expect(fizz).toContain("setTimeout($RV.bind(null,$RB)");
});

class FakeImage {
  listeners: Record<string, () => void> = {};
  constructor(public complete: boolean) {}
  addEventListener(type: string, listener: () => void) {
    this.listeners[type] = listener;
  }
}

function page(images: FakeImage[], batch = true) {
  let parsed: (() => void) | null = null;
  const revealed: number[] = [];
  const content = { querySelectorAll: () => images };
  const window: Record<string, unknown> = {
    $RB: batch ? [{ id: "B:1" }, content] : [],
    $RV: (pairs: unknown[]) => {
      revealed.push(pairs.length / 2);
      pairs.length = 0;
    },
  };
  const document = { addEventListener: (type: string, listener: () => void) => { if (type === "DOMContentLoaded") parsed = listener; } };
  new Function("window", "document", revealWhenParsedScript)(window, document);
  return { parse: () => parsed!(), revealed, window };
}

test("a parsed page whose first-screen images have loaded shows at once", () => {
  const { parse, revealed } = page([new FakeImage(true)]);
  parse();
  expect(revealed).toEqual([1]);
});

test("a parsed page waits for its first-screen images, then shows once", () => {
  const poster = new FakeImage(false);
  const logo = new FakeImage(false);
  const { parse, revealed } = page([poster, logo]);
  parse();
  expect(revealed).toEqual([]);
  poster.listeners.load!();
  expect(revealed).toEqual([]);
  logo.listeners.error!();
  expect(revealed).toEqual([1]);
});

test("nothing pending, or React's own timer first, reveals nothing more", () => {
  const empty = page([], false);
  empty.parse();
  expect(empty.revealed).toEqual([]);
  // React's timer revealed the batch while an image was still loading.
  const slow = new FakeImage(false);
  const { parse, revealed, window } = page([slow]);
  parse();
  (window.$RV as (pairs: unknown[]) => void)(window.$RB as unknown[]);
  slow.listeners.load!();
  expect(revealed).toEqual([1]);
});
