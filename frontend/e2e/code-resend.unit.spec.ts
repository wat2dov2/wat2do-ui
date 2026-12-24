import { expect, test } from "@playwright/test";

import {
  codeRefused,
  codeSent,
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

test("a wait reads as minutes and seconds", () => {
  expect([30, 29, 9, 0, 60, 725, 3600].map(formatWait)).toEqual(["0:30", "0:29", "0:09", "0:00", "1:00", "12:05", "60:00"]);
});
