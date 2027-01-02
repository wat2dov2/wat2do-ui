import { expect, test } from "@playwright/test";
import english from "../src/features/legal/locales/en.json" with { type: "json" };

/** A browser's cookies and tab storage, as far as the choice uses them. */
function stubBrowser(cookies: Record<string, string>, tab: Record<string, string> = {}) {
  const jar = new Map(Object.entries(cookies));
  const storage = new Map(Object.entries(tab));
  const document = {
    get cookie() {
      return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    set cookie(line: string) {
      const [pair, ...attributes] = line.split("; ");
      const [name, value] = pair.split("=");
      if (attributes.includes("max-age=0")) jar.delete(name);
      else jar.set(name, value);
    },
    addEventListener: () => undefined,
  };
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  };
  const window = {
    location: { hostname: "uwaterloo.wat2do.io" },
    sessionStorage,
    addEventListener: () => undefined,
  };
  for (const [name, value] of Object.entries({ document, sessionStorage, window })) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return { jar, storage, window: window as Record<string, unknown> };
}

test("nothing optional is stored before a yes, and a no takes it away again", async () => {
  const originals = ["document", "sessionStorage", "window"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  try {
    // Someone who visited before the box existed: Google's cookies and the tab's ID are there already.
    const { jar, storage, window } = stubBrowser(
      { theme: "dark", _ga: "GA1.1.1", _ga_TEST: "GS2.1.1" },
      { wat2do_session_id: "from-before" },
    );
    const { optionalCookiesAccepted, rereadCookieChoice, setCookieChoice } = await import("../src/shared/store/cookieChoice.store");
    const { getSessionId } = await import("../src/shared/services/sessionId");
    const { stopAnalytics } = await import("../src/shared/lib/analytics");

    expect(optionalCookiesAccepted()).toBe(false);
    const id = getSessionId();
    expect(id).not.toBe("from-before");
    expect(getSessionId(), "one ID for the page load").toBe(id);
    expect(storage.has("wat2do_session_id")).toBe(false);

    setCookieChoice("accepted");
    expect(jar.get("wat2do_cookie_choice")).toBe("accepted");
    expect(getSessionId(), "the visit goes on under its ID").toBe(id);
    expect(storage.get("wat2do_session_id")).toBe(id);
    jar.set("wat2do_career_link", "lsat-discord");

    setCookieChoice("rejected");
    stopAnalytics("G-TEST");
    expect(jar.get("wat2do_cookie_choice")).toBe("rejected");
    expect(storage.has("wat2do_session_id")).toBe(false);
    expect([...jar.keys()]).toEqual(["theme", "wat2do_cookie_choice"]);
    expect(window["ga-disable-G-TEST"]).toBe(true);

    // Another tab answers: this one follows once it is looked at again.
    jar.set("wat2do_cookie_choice", "accepted");
    expect(optionalCookiesAccepted()).toBe(false);
    rereadCookieChoice();
    expect(optionalCookiesAccepted()).toBe(true);
    getSessionId();
    jar.set("wat2do_cookie_choice", "rejected");
    rereadCookieChoice();
    expect(optionalCookiesAccepted()).toBe(false);
    expect(storage.has("wat2do_session_id")).toBe(false);

    // A browser that keeps no cookies still goes by the answer given on the page.
    setCookieChoice("accepted");
    jar.delete("wat2do_cookie_choice");
    rereadCookieChoice();
    expect(optionalCookiesAccepted()).toBe(true);
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  }
});

test("the box's link opens the policy at a section that exists", () => {
  expect(Object.keys(english.legal.dataPolicy.sections)).toContain("cookies");
});
