import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as codeResend from "../src/features/auth/lib/codeResend";
import * as emailHint from "../src/features/auth/lib/emailHint";

// The sign-in form's two hooks, run by hand on a clock the test moves, without a browser.

const START = Date.UTC(2026, 11, 24, 17);

/** Compiles one hook's file and runs it with `require` answered by `modules`, on the test's clock. */
function load<T>(path: string, modules: Record<string, unknown>, globals: Record<string, unknown>): T {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const loaded = { exports: {} as T };
  runInNewContext(outputText, { ...globals, exports: loaded.exports, require: (id: string) => modules[id] });
  return loaded.exports;
}

/** One hook, its state, effects and timers, and the time they run on. */
function stage<Args extends unknown[], Result>(makeHook: (react: object, clock: object) => (...args: Args) => Result) {
  let now = START;
  const timers = new Map<number, { at: number; every: number | null; run: () => void }>();
  const slots: { value?: unknown; deps?: unknown[]; cleanup?: () => void }[] = [];
  let effects: (() => void)[] = [];
  let index = 0;
  let nextTimer = 1;
  let changed = false;
  const slot = () => (slots[index++] ??= {});
  const react = {
    useState(initial: unknown) {
      const own = slot();
      if (!("value" in own)) own.value = typeof initial === "function" ? initial() : initial;
      return [own.value, (next: unknown) => {
        const value = typeof next === "function" ? next(own.value) : next;
        if (!Object.is(value, own.value)) { own.value = value; changed = true; }
      }];
    },
    useEffect(run: () => (() => void) | undefined, deps: unknown[]) {
      const own = slot();
      if (own.deps && deps.every((dep, at) => Object.is(dep, own.deps![at]))) return;
      own.deps = deps;
      effects.push(() => { own.cleanup?.(); own.cleanup = run() ?? undefined; });
    },
  };
  const start = (every: boolean) => (run: () => void, ms: number) => {
    timers.set(nextTimer, { at: now + ms, every: every ? ms : null, run });
    return nextTimer++;
  };
  const stop = (id: number) => timers.delete(id);
  const window = { setTimeout: start(false), setInterval: start(true), clearTimeout: stop, clearInterval: stop };
  const hook = makeHook(react, { window, Date: { now: () => now } });
  let args: Args;
  let result: Result;
  function render(...next: Args): Result {
    args = next;
    do {
      changed = false;
      index = 0;
      result = hook(...args);
      const due = effects;
      effects = [];
      due.forEach((run) => run());
    } while (changed);
    return result;
  }
  return {
    render,
    /** The hook's answer after whatever changed since, as React would redraw it. */
    current: () => render(...args),
    pass(ms: number) {
      render(...args);
      const until = now + ms;
      for (;;) {
        const [id, timer] = [...timers].sort(([, a], [, b]) => a.at - b.at)[0] ?? [];
        if (!timer || timer.at > until) break;
        now = timer.at;
        if (timer.every === null) timers.delete(id!);
        else timer.at += timer.every;
        timer.run();
        render(...args);
      }
      now = until;
      return render(...args);
    },
  };
}

test.describe("what an email is missing", () => {
  function box() {
    const form = stage((react, clock) =>
      load<typeof import("../src/features/auth/hooks/useEmailHint")>(
        "features/auth/hooks/useEmailHint.ts",
        { react, "@/features/auth/lib/emailHint": emailHint },
        clock as Record<string, unknown>,
      ).useEmailHint);
    let email = "";
    const show = (enabled = true) => form.render({ email, schoolDomain: "uwaterloo.ca", enabled });
    show();
    return {
      ...form,
      show,
      type(text: string) {
        for (const letter of text) {
          form.pass(120);
          email += letter;
          form.current().onEdit(email);
          show();
        }
        return form.current();
      },
    };
  }

  test("shows a second after they stop, and goes once the ending is typed", () => {
    const { type, pass, current } = box();
    expect(type("goose@uwaterloo").hint).toBeNull();
    expect(pass(900).hint).toBeNull();
    expect(pass(200).hint).toEqual({ problem: "ending", example: ".ca" });
    expect(type(".c").hint?.problem).toBe("ending");
    expect(type("a").hint).toBeNull();
    expect(pass(5000).hint).toBeNull();
    current().onLeaveField();
    expect(pass(5000).hint).toBeNull();
  });

  test("never interrupts the first part, but says so once they leave the box or press Enter", () => {
    const { type, pass, current } = box();
    type("tina");
    expect(pass(10_000).hint).toBeNull();
    current().onLeaveField();
    expect(pass(300).hint?.problem).toBe("at");
    current().onEnterField();
    expect(type("q").hint).toBeNull();
    expect(pass(10_000).hint).toBeNull();
    current().showNow();
    expect(current().hint?.problem).toBe("at");
  });

  test("says nothing where the changes are off", () => {
    const { type, pass, show } = box();
    type("goose@uwaterloo");
    show(false);
    expect(pass(5000).hint).toBeNull();
  });
});

test.describe("asking for another code", () => {
  type Result = { sent: boolean; retryAfterSeconds: number | null };

  function screen(answer: () => Result) {
    let settle = () => {};
    let asked = 0;
    const send = () => new Promise<Result>((resolve) => {
      asked += 1;
      settle = () => resolve(answer());
    });
    const wait = stage((react, clock) =>
      load<typeof import("../src/features/auth/hooks/useCodeResend")>(
        "features/auth/hooks/useCodeResend.ts",
        { react, "@/features/auth/lib/codeResend": codeResend },
        clock as Record<string, unknown>,
      ).useCodeResend);
    wait.render(send);
    return {
      ...wait,
      asked: () => asked,
      async answered() {
        settle();
        await new Promise((resolve) => setImmediate(resolve));
        return wait.current();
      },
    };
  }

  test("counts down, sends at once, says it went, then counts down again", async () => {
    const { pass, current, asked, answered } = screen(() => ({ sent: true, retryAfterSeconds: null }));
    expect(current()).toMatchObject({ state: "waiting", left: { seconds: 30, share: 1 } });
    void current().resend();
    expect(asked()).toBe(0);
    expect(pass(1000).left.seconds).toBe(29);
    expect(pass(28_000)).toMatchObject({ state: "waiting", left: { seconds: 1 } });
    expect(pass(1000)).toMatchObject({ state: "ready", isWaiting: false });

    void current().resend();
    expect(current().state).toBe("sending");
    void current().resend();
    expect(asked()).toBe(1);
    expect(await answered()).toMatchObject({
      state: "sent", isWaiting: true, left: { seconds: 30 },
      wait: { fromMs: START + 30_000, untilMs: START + 60_000 },
    });
    expect(pass(3000).state).toBe("sent");
    expect(pass(1000)).toMatchObject({ state: "waiting", left: { seconds: 26 } });
  });

  test("a failed send can be tried again at once", async () => {
    const { pass, current, answered } = screen(() => ({ sent: false, retryAfterSeconds: null }));
    pass(30_000);
    void current().resend();
    expect(await answered()).toMatchObject({ state: "ready", isWaiting: false });
  });

  test("a send the API refused waits as long as it asked", async () => {
    const { pass, current, answered } = screen(() => ({ sent: false, retryAfterSeconds: 90 }));
    pass(30_000);
    void current().resend();
    expect(await answered()).toMatchObject({
      state: "waiting", left: { seconds: 90 },
      wait: { fromMs: START + 30_000, untilMs: START + 120_000 },
    });
    expect(pass(90_000).state).toBe("ready");
  });
});
