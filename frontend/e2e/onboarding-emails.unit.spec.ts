import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as emailTimes from "../src/features/settings/lib/emailTimes";

const require = createRequire(import.meta.url);
// The test runner's own module loader turns JSX into its component-test objects,
// so the step renders with the plain CommonJS React and every source file is
// transpiled here, as settings-card.unit.spec.ts does.
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const english = ["auth", "settings"].map((feature) =>
  JSON.parse(readFileSync(new URL(`../src/features/${feature}/locales/en.json`, import.meta.url), "utf8")));

/** The English words a key stands for. */
function t(key: string, values: Record<string, unknown> = {}): string {
  const words = english.map((bundle) => key.split(".").reduce((at, part) => at?.[part], bundle)).find((found) => typeof found === "string");
  return (words ?? key).replace(/{{(\w+)}}/g, (_: string, name: string) => String(values[name]));
}

function sourceFile(path: string): URL | null {
  for (const suffix of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
    const url = new URL(`../src/${path}${suffix}`, import.meta.url);
    if (existsSync(url)) return url;
  }
  return null;
}

function loader(stubs: Record<string, unknown>) {
  const loaded = new Map<string, object>();
  return function load(path: string): Record<string, unknown> {
    const cached = loaded.get(path);
    if (cached) return cached as Record<string, unknown>;
    const filename = sourceFile(path)!;
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    const module = { exports: {} };
    loaded.set(path, module.exports);
    const requireNear = createRequire(filename);
    const context = {
      exports: module.exports, module, process, console, URL, URLSearchParams, setTimeout, clearTimeout, Intl,
      require: (id: string) => {
        if (id in stubs) return stubs[id];
        if (id === "react-i18next") return { useTranslation: () => ({ t, i18n: { language: "en" } }) };
        if (id.startsWith("@/") && sourceFile(id.slice(2))) return load(id.slice(2));
        const relative = id.startsWith(".") && new URL(id, filename).pathname.split("/src/")[1];
        if (relative && sourceFile(relative)) return load(relative);
        return requireNear(id);
      },
    };
    runInNewContext(outputText, context);
    return module.exports;
  };
}

type Emails = { morningEmail: boolean; eventReminder: boolean; eventChange: boolean };
const ALL_ON: Emails = { morningEmail: true, eventReminder: true, eventChange: true };

/** The step drawn with an account's saved choices, and what the goose was given to say and do. */
function step(saved: Emails | undefined, { edited, isError = false }: { edited?: Emails; isError?: boolean } = {}) {
  const calls: string[] = [];
  let goose: Record<string, unknown> = {};
  const load = loader({
    "@/features/settings": {
      ...emailTimes,
      NotificationsTab: (props: object) =>
        createElement(load("features/settings/components/NotificationsTab").NotificationsTab, props),
      useSettingsForm: () => ({
        values: { notifications: edited ?? saved ?? ALL_ON },
        savedNotifications: saved,
        isDirty: edited !== undefined,
        isSaving: false,
        isNotificationLoading: !saved && !isError,
        isNotificationError: isError,
        updateNotification() {},
        saveThen: (onSaved: () => void) => { calls.push("save"); onSaved(); },
      }),
    },
    "./GooseDialogue": { GooseDialogue: (props: Record<string, unknown>) => { goose = props; return null; } },
    "@/shared/ui/language-selector": { LanguageSelector: () => null },
  });
  const { OnboardingEmailStep } = load("features/onboarding/components/OnboardingEmailStep");
  const markup: string = renderToStaticMarkup(
    createElement(OnboardingEmailStep, { totalSteps: 6, onDone: () => calls.push("done") }),
  );
  return { markup: markup.replace(/[\u00a0\u202f]/g, " ").replace(/&#x27;/g, "'"), goose, calls };
}

const checked = (markup: string) => [...markup.matchAll(/role="switch" aria-checked="(\w+)"/g)].map(([, on]) => on === "true");

test("the last step shows the three emails already on, what each is and when it comes", () => {
  const { markup, goose } = step(ALL_ON);
  expect(checked(markup)).toEqual([true, true, true]);
  for (const words of ["Morning email", "Every day at 9 AM", "Event reminders", "1 hour before", "Event-change alerts", "If the time or place changes"]) {
    expect(markup).toContain(words);
  }
  expect(goose).toMatchObject({
    message: "You're in! We turned these on. Change them any time.",
    nextLabel: "See what's on",
    showBack: false,
  });
  expect(markup).toContain('aria-valuenow="6"');
});

test("an account that turned one off sees its own choices, and is not told we turned them all on", () => {
  const { markup, goose } = step({ ...ALL_ON, morningEmail: false });
  expect(checked(markup)).toEqual([false, true, true]);
  expect(goose.message).toBe("These are the emails we send. Change them any time.");
});

test("until the choices load nothing is claimed about them", () => {
  const { markup, goose } = step(undefined);
  expect(checked(markup)).toEqual([]);
  expect(goose.message).toBeUndefined();
  expect(step(undefined, { isError: true }).goose.message).toBe("These are the emails we send. Change them any time.");
});

test("going on saves a changed switch first, and only then", () => {
  const untouched = step(ALL_ON);
  (untouched.goose.onNext as () => void)();
  expect(untouched.calls).toEqual(["done"]);
  const changed = step(ALL_ON, { edited: { ...ALL_ON, eventReminder: false } });
  expect(checked(changed.markup)).toEqual([true, false, true]);
  (changed.goose.onNext as () => void)();
  expect(changed.calls).toEqual(["save", "done"]);
});
