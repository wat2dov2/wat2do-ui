import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

import { positionUrgencyKey } from "../src/features/positions/lib/positionDates";

const TORONTO = "America/Toronto";
const at = (iso: string) => Date.parse(iso);
const deadline = (deadline_date: string | null, deadline_at: string | null = null) => ({ deadline_date, deadline_at });

test("a deadline with only a date stays open through that day at the school", () => {
  const friday = deadline("2026-12-25");
  expect(positionUrgencyKey(friday, TORONTO, at("2026-12-23T23:59:00-05:00"))).toBeNull();
  expect(positionUrgencyKey(friday, TORONTO, at("2026-12-24T00:00:00-05:00"))).toBe("positions.dueTomorrow");
  expect(positionUrgencyKey(friday, TORONTO, at("2026-12-25T23:59:00-05:00"))).toBe("positions.dueToday");
  expect(positionUrgencyKey(friday, TORONTO, at("2026-12-26T00:00:00-05:00"))).toBe("positions.closed");
});

test("a deadline with a time closes at that time, on the school's calendar", () => {
  // 11 pm on December 25 in Toronto is already December 26 in UTC.
  const lateFriday = deadline("2026-12-25", "2026-12-26T04:00:00Z");
  expect(positionUrgencyKey(lateFriday, TORONTO, at("2026-12-24T12:00:00-05:00"))).toBe("positions.dueTomorrow");
  expect(positionUrgencyKey(lateFriday, TORONTO, at("2026-12-25T22:59:00-05:00"))).toBe("positions.dueToday");
  expect(positionUrgencyKey(lateFriday, TORONTO, at("2026-12-25T23:00:00-05:00"))).toBe("positions.closed");
});

test("the day a clock change shortens still counts as one day", () => {
  // Clocks go forward on March 14, 2027, so the 14th is 23 hours long.
  const monday = deadline("2027-03-15");
  expect(positionUrgencyKey(monday, TORONTO, at("2027-03-14T00:30:00-05:00"))).toBe("positions.dueTomorrow");
  expect(positionUrgencyKey(monday, TORONTO, at("2027-03-13T23:30:00-05:00"))).toBeNull();
});

test("no deadline, or one that cannot be read, has no words", () => {
  expect(positionUrgencyKey(deadline(null), TORONTO, at("2026-12-24T12:00:00Z"))).toBeNull();
  expect(positionUrgencyKey(deadline("soon"), TORONTO, at("2026-12-24T12:00:00Z"))).toBeNull();
});

const stylesheet = readFileSync(new URL("../src/styles/quick-ui.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const [, liveRing] = /@keyframes quick-ui-live-ring \{([\s\S]*?\n)\}/.exec(stylesheet) ?? [];

test("every polish rule waits for the quick UI, so nobody else's page changes", () => {
  const outsideKeyframes = stylesheet.replace(`@keyframes quick-ui-live-ring {${liveRing}}`, "");
  expect(outsideKeyframes).not.toContain("@keyframes");
  // What stands before each `{`, but for the at-rules (@layer, @media) around some rules.
  const selectors = [...outsideKeyframes.matchAll(/(?<=^|[{}])([^{}]+)\{/g)].map((match) => match[1].trim());
  const rules = selectors.filter((selector) => !selector.startsWith("@"));
  expect(rules.length).toBeGreaterThan(30);
  // A list's later selectors are each on their own line.
  const ungated = rules.flatMap((selector) => selector.split(/,\n(?!\s)/)).filter((selector) => !selector.startsWith(":root[data-quick-ui]"));
  expect(ungated).toEqual([]);
});

test("the live ring moves by transform and opacity alone", () => {
  const animated = new Set([...(liveRing ?? "").matchAll(/([\w-]+):/g)].map((match) => match[1]));
  expect([...animated].sort()).toEqual(["opacity", "scale"]);
});

test("eased fades only ever get thinner, with no sudden step", () => {
  const fades = [...stylesheet.matchAll(/background-image: ([^;]+);/g)].map(([, value]) => {
    const alphas = [...value.matchAll(/color-mix\(in oklab, var\(--[\w-]+\) ([\d.]+)%/g)].map((match) => Number(match[1]));
    return [100, ...alphas, ...(/transparent 100%\s*\)$/.test(value) ? [0] : [])];
  });
  expect(fades.map((alphas) => alphas.length)).toEqual([11, 9]);
  for (const alphas of fades) {
    const steps = alphas.slice(1).map((alpha, index) => alphas[index] - alpha);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThanOrEqual(15);
    // It leaves the solid part gently: its first step is the smallest of the first half.
    expect(steps[0]).toBe(Math.min(...steps.slice(0, steps.length / 2)));
  }
});

/** A neutral token's OKLCH lightness as one of these blocks sets it. */
const token = (block: string, name: string) => Number(new RegExp(`--${name}: oklch\\(([\\d.]+) 0 0\\)`).exec(block)?.[1]);
/** Contrast of two neutrals: a grey's luminance is its OKLCH lightness cubed. */
const contrast = (one: number, other: number) => (Math.max(one, other) ** 3 + 0.05) / (Math.min(one, other) ** 3 + 0.05);
const base = readFileSync(new URL("../src/styles/functional-tokens.css", import.meta.url), "utf8");
const darkStart = base.indexOf("\n.dark {");
const light = base.slice(0, darkStart);
const dark = base.slice(darkStart);

test("menus are softer than titles in both themes, and every grey still reads", () => {
  for (const theme of [light, dark]) {
    const page = token(theme, "background");
    const [title, menu, quiet] = ["foreground", "control-foreground", "muted-foreground"].map((name) => contrast(token(theme, name), page));
    expect(title).toBeGreaterThan(menu * 1.4);
    expect(menu).toBeGreaterThan(quiet * 1.4);
    for (const ground of ["background", "surface", "secondary", "muted"]) {
      expect(contrast(token(theme, "muted-foreground"), token(theme, ground))).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("in the dark, each layer in front is a step lighter, and its words still read", () => {
  const [cards, popUp, inFront] = [...stylesheet.matchAll(/:root\[data-quick-ui\]\.dark[^{}]*\{([^}]*)\}/g)].map((match) => match[1]);
  const page = token(dark, "background");
  const card = token(dark, "surface");
  const layers = [page, card, token(popUp, "layer"), token(inFront, "layer"), token(inFront, "secondary")];
  expect(token(cards, "surface-elevated")).toBe(token(popUp, "layer"));
  expect(token(popUp, "secondary")).toBe(token(inFront, "layer"));
  // The page is black, so the step up to a card is the one large one.
  expect(page).toBe(0);
  expect(card).toBeGreaterThanOrEqual(0.15);
  for (let layer = 2; layer < layers.length; layer += 1) {
    expect(layers[layer] - layers[layer - 1]).toBeGreaterThanOrEqual(0.04);
    expect(layers[layer] - layers[layer - 1]).toBeLessThanOrEqual(0.05);
  }
  const quietText = token(dark, "muted-foreground");
  expect(contrast(quietText, card)).toBeGreaterThanOrEqual(4.5);
  for (const block of [popUp, inFront]) {
    for (const ground of ["layer", "secondary", "muted"]) {
      expect(contrast(token(block, "muted-foreground"), token(block, ground))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token(dark, "foreground"), token(block, ground))).toBeGreaterThanOrEqual(4.5);
    }
    expect(token(block, "border")).toBeGreaterThan(token(block, "layer"));
  }
});
