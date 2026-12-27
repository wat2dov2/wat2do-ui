import { expect, test } from "@playwright/test";

import {
  codeRefused,
  codeSent,
  drainWaitBar,
  formatWait,
  RESEND_WAIT_MS,
  waitLeft,
} from "../src/features/auth/lib/codeResend";
import authentication from "../../backend/controlbox/authentication.json" with { type: "json" };

const START = Date.UTC(2026, 11, 24, 17);
const MINUTE = 60_000;

test("another code can be asked for half a minute after the last one", () => {
  const sends = codeSent([], START);
  expect(sends.wait).toEqual({ fromMs: START, untilMs: START + RESEND_WAIT_MS });
  expect(waitLeft(sends.wait, START)).toEqual({ seconds: 30, share: 1 });
  expect(waitLeft(sends.wait, START + 1_000)).toEqual({ seconds: 29, share: 29 / 30 });
  // A tick a few milliseconds late still reads the same second.
  expect(waitLeft(sends.wait, START + 1_012).seconds).toBe(29);
  expect(waitLeft(sends.wait, START + 29_500).seconds).toBe(1);
  expect(waitLeft(sends.wait, START + 30_000)).toEqual({ seconds: 0, share: 0 });
  expect(waitLeft(sends.wait, START + MINUTE)).toEqual({ seconds: 0, share: 0 });
});

test("the wait after the last code the API allows runs until it would send another", () => {
  const limit = { codes: 3, windowMs: 60 * MINUTE };
  let sends = codeSent([], START, limit);
  sends = codeSent(sends.sentAtMs, START + MINUTE, limit);
  expect(sends.wait.untilMs).toBe(START + MINUTE + RESEND_WAIT_MS);
  sends = codeSent(sends.sentAtMs, START + 2 * MINUTE, limit);
  expect(sends.wait.untilMs).toBe(START + 60 * MINUTE);
  // An hour on, the second code is the one that has to age out.
  sends = codeSent(sends.sentAtMs, START + 60 * MINUTE, limit);
  expect(sends.wait.untilMs).toBe(START + 61 * MINUTE);
});

test("the API's own limit is the one counted", () => {
  let sends = codeSent([], START);
  for (let code = 2; code <= authentication.code_send_limit; code += 1) {
    expect(sends.wait.untilMs - sends.wait.fromMs).toBe(RESEND_WAIT_MS);
    sends = codeSent(sends.sentAtMs, sends.wait.untilMs);
  }
  expect(sends.wait.untilMs).toBe(START + authentication.code_send_window_minutes * MINUTE);
});

test("a refusal waits as long as the API asks", () => {
  const sends = codeRefused(codeSent([], START), START + 40_000, 725);
  expect(sends.sentAtMs).toEqual([START]);
  expect(waitLeft(sends.wait, START + 40_000)).toEqual({ seconds: 725, share: 1 });
});

test.describe("the wait's bar", () => {
  const realNow = Date.now;
  let nowMs = START;
  let returnToTab = () => {};

  test.beforeEach(() => {
    nowMs = START;
    Date.now = () => nowMs;
    const listeners = new Set<() => void>();
    returnToTab = () => listeners.forEach((listener) => listener());
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        addEventListener: (type: string, listener: () => void) => { if (type === "visibilitychange") listeners.add(listener); },
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      },
    });
  });
  test.afterEach(() => {
    Date.now = realNow;
    Reflect.deleteProperty(globalThis, "document");
  });

  /** A bar that keeps the animations it was asked for. */
  function fakeBar() {
    const drains: { frames: unknown; timing: unknown; currentTime: number; cancelled: boolean }[] = [];
    const bar = {
      animate(frames: unknown, timing: unknown) {
        const drain = { frames, timing, currentTime: 0, cancelled: false, cancel() { this.cancelled = true; } };
        drains.push(drain);
        return drain;
      },
    };
    return { bar: bar as unknown as Element, drains };
  }

  test("drains once, at one speed, for as long as the wait lasts", () => {
    const { bar, drains } = fakeBar();
    drainWaitBar(bar, codeSent([], START).wait);
    expect(drains).toHaveLength(1);
    expect(drains[0]).toMatchObject({
      frames: { transform: ["scaleX(1)", "scaleX(0)"] },
      timing: { duration: RESEND_WAIT_MS, easing: "linear", fill: "forwards" },
      currentTime: 0,
    });
  });

  test("a new wait drains from full again, for its own length", () => {
    const { bar, drains } = fakeBar();
    const sends = codeSent([], START);
    const stop = drainWaitBar(bar, sends.wait);
    nowMs = START + 40_000;
    stop();
    drainWaitBar(bar, codeRefused(sends, nowMs, 725).wait);
    expect(drains.map(({ cancelled }) => cancelled)).toEqual([true, false]);
    expect(drains[1]).toMatchObject({ timing: { duration: 725_000 }, currentTime: 0 });
  });

  test("starts from what is really left, and finds its place when the tab comes back", () => {
    const { bar, drains } = fakeBar();
    nowMs = START + 12_000;
    const stop = drainWaitBar(bar, codeSent([], START).wait);
    expect(drains[0].currentTime).toBe(12_000);
    // The phone slept for eight seconds: the animation's clock stood still.
    nowMs = START + 20_000;
    returnToTab();
    expect(drains[0].currentTime).toBe(20_000);
    stop();
    nowMs = START + 25_000;
    returnToTab();
    expect(drains[0].currentTime).toBe(20_000);
  });
});

test("a wait reads as minutes and seconds", () => {
  expect([30, 29, 9, 0, 60, 725, 3600].map(formatWait)).toEqual(["0:30", "0:29", "0:09", "0:00", "1:00", "12:05", "60:00"]);
});
