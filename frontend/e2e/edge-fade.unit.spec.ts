import { expect, test } from "@playwright/test";

import { edgeFadeMask } from "../src/shared/utils/edgeFade";

test("a fade starts solid, ends clear and is level at both ends, so no line shows", () => {
  const mask = edgeFadeMask("bottom");
  expect(mask.startsWith("linear-gradient(to bottom, ")).toBe(true);
  const opacities = [...mask.matchAll(/rgb\(0 0 0 \/ ([\d.]+)\)/g)].map((stop) => Number(stop[1]));
  expect(opacities[0]).toBe(1);
  expect(opacities.at(-1)).toBe(0);
  const steps = opacities.slice(1).map((opacity, index) => opacities[index] - opacity);
  expect(Math.min(...steps)).toBeGreaterThan(0);
  expect(steps[0]).toBeLessThan(0.01);
  expect(steps.at(-1)).toBeLessThan(0.01);
});
