import { expect, test } from "@playwright/test";
import i18next, { type TFunction } from "i18next";
import { answerText } from "../src/features/contact/lib/answerText";
import { firstQuestions } from "../src/features/contact/lib/firstQuestions";
import { helpLines, isHelpPlace } from "../src/features/contact/lib/help";
import { placeCard, type PlaceReader } from "../src/features/contact/lib/places";
import type { SiteMessageAnswer, SiteMessageCards, SiteMessageList, SiteMessagePlace } from "../src/features/contact/lib/siteMessage";
import { describeList, listLink } from "../src/features/contact/lib/siteLists";
import { useClubFiltersStore } from "../src/features/clubs/store/clubFilters.store";
import { usePositionFiltersStore } from "../src/features/positions/store/positionFilters.store";
import { EMPTY_FILTER_STATE, storeStatesToFilterState } from "../src/features/search/api/filterService";
import { useSearchStore } from "../src/features/search/store/search.store";
import { controlBox } from "../src/shared/config/controlBox";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import clubs from "../src/features/clubs/locales/en.json" with { type: "json" };
import events from "../src/features/events/locales/en.json" with { type: "json" };
import openapi from "../src/shared/generated/openapi.json" with { type: "json" };
import positions from "../src/features/positions/locales/en.json" with { type: "json" };
import settings from "../src/features/settings/locales/en.json" with { type: "json" };
import shared from "../src/shared/locales/en.json" with { type: "json" };
import tickets from "../src/features/tickets/locales/en.json" with { type: "json" };
import { CLUBS, makeEvent, POSITIONS } from "./campus-fixture";

/* What Minnie's cards open: every place and every list, with the exact address and the state its page is in. */

const TODAY = "2027-01-08";
const visitor: PlaceReader = { school: "uwaterloo", today: TODAY, path: "/clubs/7", signedIn: false, hasClub: false };
const executive: PlaceReader = { ...visitor, signedIn: true, hasClub: true };
const ALL_PLACES = openapi.components.schemas.SiteMessagePlace.enum as SiteMessagePlace[];
/** The lists and the people to call have cards of their own. */
const PLACES = ALL_PLACES.filter((place) => !["events", "clubs", "roles"].includes(place) && !isHelpPlace(place));

let t: TFunction;
const storage = new Map<string, string>();
const nodeGlobals = globalThis as Record<string, unknown>;

test.beforeAll(async () => {
  const words = i18next.createInstance();
  const site = [shared, events, clubs, positions, settings, tickets].reduce((all, file) => ({ ...all, ...file }), {});
  t = await words.init({ lng: "en", resources: { en: { translation: site } }, interpolation: { escapeValue: false } });
});

test.beforeEach(() => {
  storage.clear();
  nodeGlobals.window = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
  });
  useSearchStore.getState().setFilterState(EMPTY_FILTER_STATE);
  useSearchStore.getState().setView("grid");
});

test.afterEach(() => { delete nodeGlobals.window; });

const hrefs = (reader: PlaceReader, named?: SiteMessageCards["clubs"]) => Object.fromEntries(
  PLACES.map((place) => {
    const card = placeCard(place, reader, t, named);
    return [place, card && ("href" in card ? card.href : card.kind)];
  }),
);

test("every place opens its exact page", () => {
  const everyone = {
    map: "/events?results=1",
    calendar: "/events?results=1",
    add_event: "/events/submit",
    add_club: "/clubs/new",
    add_role: "/positions/submit",
    saved: "/profile",
    email_settings: "/profile?tab=notifications",
    language: "language",
    tickets: "/tickets",
    schools: "https://wat2do.io/schools",
    about: "/about",
    data_policy: "/data-policy",
    nominate_business: "/support-local",
    posters: "/promote",
    instagram: "https://www.instagram.com/wat2do.uwaterloo/",
    linkedin: "https://www.linkedin.com/company/wat2do/",
    how_to_add_event: "/events/submit",
    how_to_claim_club: "/clubs",
  };
  expect(hrefs(visitor)).toEqual({
    ...everyone,
    sign_in: "/login?returnTo=%2Fclubs%2F7",
    how_to_get_reminders: "/login?returnTo=%2Fclubs%2F7",
    how_to_give_tickets: "/clubs",
  });
  expect(hrefs(executive)).toEqual({
    ...everyone,
    sign_in: null,
    how_to_get_reminders: "/events",
    how_to_give_tickets: "/club-panel",
  });
});

test("only pages that are not ours open in a tab of their own", () => {
  const apart = PLACES.filter((place) => {
    const card = placeCard(place, visitor, t);
    return card && "newTab" in card && card.newTab;
  });
  expect(apart).toEqual(["instagram", "linkedin"]);
});

test("a place newer than this page shows nothing", () => {
  expect(placeCard("karaoke" as SiteMessagePlace, visitor, t)).toBeNull();
});

test("every card has its words, and the steps name the buttons as the pages do", () => {
  for (const reader of [visitor, executive]) {
    for (const place of PLACES) {
      const card = placeCard(place, reader, t);
      if (!card) continue;
      const words = [card.title, "line" in card && card.line, ...("steps" in card ? [card.action, ...card.steps] : [])].filter(Boolean);
      for (const line of words) expect(line, place).not.toMatch(/\{\{|^[a-z]+(\.[a-zA-Z]+)+$/);
      if ("steps" in card) expect(card.steps.length, place).toBeGreaterThanOrEqual(2);
    }
  }
  expect(placeCard("how_to_claim_club", visitor, t)).toMatchObject({ steps: expect.arrayContaining([expect.stringContaining("“Claim club”")]) });
  expect(placeCard("how_to_get_reminders", visitor, t)).toMatchObject({ steps: expect.arrayContaining([expect.stringContaining("“Going”")]) });
});

test("claiming goes to the form of the one club the answer names", () => {
  const club = (id: number, verified = false) => ({ club: { id, school: "uwaterloo", verified }, next_event: null }) as SiteMessageCards["clubs"][number];
  const claim = (...named: SiteMessageCards["clubs"]) => placeCard("how_to_claim_club", visitor, t, named);
  expect(claim(club(7))).toMatchObject({ href: "/clubs/7?claim=1", action: "Claim club" });
  // Somebody runs it already: its page has another button, and the form adds the visitor to the team.
  expect(claim(club(7, true))).toMatchObject({ href: "/clubs/7?claim=1", action: "I'm a member" });
  expect(claim(club(7), club(8))).toMatchObject({ href: "/clubs", action: "Find your club" });
});

const follow = (place: SiteMessagePlace) => {
  const card = placeCard(place, visitor, t);
  if (card && "prepare" in card) card.prepare?.();
};
const eventFilters = () => storeStatesToFilterState(useSearchStore.getState());

test("the map and the calendar open as such, with every event, whatever the reader left there", () => {
  for (const [place, view] of [["map", "map"], ["calendar", "calendar"]] as const) {
    useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, searchQuery: "chess", hostScope: "all" });
    useSearchStore.getState().setView("grid");
    follow(place);
    expect(useSearchStore.getState().view).toBe(view);
    // A standing choice, not a filter: it stays.
    expect(eventFilters()).toEqual({ ...EMPTY_FILTER_STATE, hostScope: "all" });
  }
});

test("a view kept from an earlier visit does not come back over the card's", () => {
  storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ mcgill: { view: "calendar", searchQuery: "chess" } }));
  const card = placeCard("map", { ...visitor, school: "mcgill" }, t);
  if (card && "prepare" in card) card.prepare?.();
  useSearchStore.getState().keepFor("mcgill");
  expect(useSearchStore.getState().view).toBe("map");
  expect(eventFilters().searchQuery).toBe("");
});

const list = (filters: Partial<SiteMessageList>): SiteMessageList => ({
  in: "events", words: "", from: "", to: "", past: false, free_food: false, free_only: false, kind: "any", role_type: "any", show: "all", hosts: "any", ...filters,
});

test("an events list opens with the filters of its search", () => {
  for (const [asked, filters, words] of [
    [{}, {}, "Events"],
    [{ words: "board games" }, { searchQuery: "board games" }, "Events · “board games”"],
    [{ free_food: true, from: TODAY, to: TODAY }, { freeFoodOnCampus: true, dateFilter: "today" }, "Events · Free food · Today"],
    [{ free_only: true, from: "2027-01-09", to: "2027-01-09" }, { maxPrice: "0", dateFilter: "tomorrow" }, "Events · Free · Tomorrow"],
    [{ from: "2027-01-09", to: "2027-01-10" }, { dateFilter: "custom", customDate: "2027-01-09", customDateEnd: "2027-01-10" }, "Events · Jan 9 – 10"],
    // What is over is not listed, so the list starts today.
    [{ from: "2027-01-04", to: "2027-01-10" }, { dateFilter: "custom", customDate: TODAY, customDateEnd: "2027-01-10" }, "Events · Jan 8 – 10"],
    [{ from: TODAY }, {}, "Events"],
    [{ from: "2027-02-01" }, { startFrom: "2027-02-01T00:00" }, "Events · Starts from Feb 1"],
    [{ kind: "competition" }, { competitions: true }, "Events · Competitions"],
    [{ kind: "career" }, { employersOnCampus: true }, "Events · Networking events"],
    [{ kind: "sports" }, { sportsGame: true }, "Events · Varsity games"],
    [{ hosts: "university" }, { hostScope: "institutional" }, "Events · University only"],
    [{ hosts: "clubs" }, { hostScope: "clubs" }, "Events · Clubs only"],
  ] as const) {
    const wanted = list(asked);
    useSearchStore.getState().setView("map");
    const { href, prepare } = listLink(wanted, "uwaterloo", TODAY);
    prepare();
    expect(href).toBe("/events?results=1");
    expect(eventFilters(), words).toEqual({ ...EMPTY_FILTER_STATE, ...filters });
    expect(useSearchStore.getState().view).toBe("grid");
    expect(describeList(wanted, TODAY, t, "en").join(" · ").replace(/[\u2068\u2069]/g, "").replace(/\s/g, " ")).toBe(words);
  }
});

test("a list of clubs or roles opens searched and narrowed", () => {
  const robotics = listLink(list({ in: "clubs", words: "robotics" }), "uwaterloo", TODAY);
  robotics.prepare();
  expect(robotics.href).toBe("/clubs");
  expect(useClubFiltersStore.getState()).toMatchObject({ searchQuery: "robotics", submittedSearch: "robotics" });

  const volunteers = listLink(list({ in: "roles", role_type: "volunteer" }), "uwaterloo", TODAY);
  volunteers.prepare();
  expect(volunteers.href).toBe("/positions");
  expect(usePositionFiltersStore.getState()).toMatchObject({ submittedSearch: "", filters: { positionType: "volunteer", past: false } });
  expect(describeList(list({ in: "roles", role_type: "volunteer", past: true }), TODAY, t, "en")).toEqual(["Positions", "Volunteer", "Past positions"]);
});

test("a list of what is new counts from the same hours as the New row", () => {
  const windowStart = Date.now() - controlBox.eventDiscovery.newEventWindowMs;
  const opened = (listing: SiteMessageList["in"]) => {
    const wanted = list({ in: listing, show: "new" });
    listLink(wanted, "uwaterloo", TODAY).prepare();
    expect(describeList(wanted, TODAY, t, "en").at(-1)).toBe("New");
  };
  opened("events");
  opened("clubs");
  opened("roles");
  for (const since of [
    eventFilters().addedSince,
    useClubFiltersStore.getState().filters.addedSince,
    usePositionFiltersStore.getState().filters.addedSince,
  ]) expect(Math.abs(Date.parse(since ?? "") - windowStart)).toBeLessThan(60_000);
});

test("the featured events open at their row, and no filter of the reader's changes", () => {
  const scrolled: unknown[] = [];
  nodeGlobals.document = { querySelector: () => ({ scrollTo: (to: unknown) => scrolled.push(to) }) };
  try {
    const mine = { ...EMPTY_FILTER_STATE, searchQuery: "chess" };
    useSearchStore.getState().setFilterState(mine);
    useSearchStore.getState().setView("map");
    const featured = list({ show: "featured" });
    const { href, prepare } = listLink(featured, "uwaterloo", TODAY);
    prepare();
    expect(href).toBe("/events");
    expect(eventFilters()).toEqual(mine);
    expect(useSearchStore.getState().view).toBe("grid");
    expect(scrolled).toEqual([{ top: 0, behavior: "instant" }]);
    expect(describeList(featured, TODAY, t, "en")).toEqual(["Events", "Featured"]);
  } finally {
    delete nodeGlobals.document;
  }
});

test("an older API's list, which names neither a row nor a host, opens as before", () => {
  const older: Partial<SiteMessageList> = list({ words: "chess" });
  delete older.show;
  delete older.hosts;
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hostScope: "all" });
  const { href, prepare } = listLink(older as SiteMessageList, "uwaterloo", TODAY);
  prepare();
  expect(href).toBe("/events?results=1");
  expect(eventFilters()).toEqual({ ...EMPTY_FILTER_STATE, hostScope: "all", searchQuery: "chess" });
  expect(describeList(older as SiteMessageList, TODAY, t, "en")).toHaveLength(2);
});

test("an answer is copied with a line for each card, its link last", () => {
  const copied = (answer: object, language = "en") => answerText(
    {
      reply: "Here.", message_id: null, events: [], positions: [], can_write_back: false, ...answer,
      cards: { clubs: [], lists: [], places: [], noted: null, questions: [], ...("cards" in answer && (answer.cards as object)) },
    } as SiteMessageAnswer,
    { reader: visitor, getSchoolTimezone: () => "America/Toronto", t, language, now: Date.parse(`${TODAY}T12:00:00Z`) },
  );
  const event = {
    ...makeEvent(0), id: 41, title: "Info Night", location: "SLC 2143", club: "Dance Club", school: "utsg",
    occurrences: [{ dtstart_utc: "2027-01-09T23:00:00Z", dtend_utc: "2027-01-10T01:00:00Z" }],
  };
  const role = { ...POSITIONS[2]!, title: "Photographer", club_id: 7, club_name: "UW Robotics Team", deadline_date: "2027-01-15" };

  expect(copied({})).toBe("Here.");
  expect(copied({ cards: { places: ["help_now"], help: COUNSELLING } })).toBe([
    "Here.",
    "",
    "9-8-8 Suicide Crisis Helpline · 988",
    "In danger right now · 911",
    "Counselling Services · 519-888-4567, ext. 32655",
  ].join("\n"));
  // Its own day, not "tomorrow": the text is read later.
  expect(copied({ events: [event, { ...event, id: 42, location: null, cancelled: true }], positions: [role] })).toBe([
    "Here.",
    "",
    "Info Night · Sat, Jan 9 · 6:00-8:00 PM · SLC 2143 · Dance Club · https://utsg.wat2do.io/events/41",
    "Info Night · Cancelled · Sat, Jan 9 · 6:00-8:00 PM · Dance Club · https://utsg.wat2do.io/events/42",
    "Photographer · UW Robotics Team · Due Jan 15 · https://uwaterloo.wat2do.io/clubs/7?tab=positions",
  ].join("\n"));
  expect(copied({
    cards: {
      clubs: [{ club: CLUBS[6]!, next_event: null }],
      // A search on the page, and a menu: no link leads to either.
      lists: [list({ free_food: true })],
      places: ["language", "how_to_add_event", "instagram"],
      noted: { name: "bake sale", date: "next friday", time: "12pm", place: "" },
      questions: ["What else is on?"],
    },
  })).toBe([
    "Here.",
    "",
    "UW Robotics Team · https://uwaterloo.wat2do.io/clubs/7",
    "bake sale · next friday · 12pm",
    "Add an event · https://uwaterloo.wat2do.io/events/submit",
    "Wat2Do on Instagram · https://www.instagram.com/wat2do.uwaterloo/",
  ].join("\n"));
});

type Help = SiteMessageCards["help"];
const COUNSELLING: Help = { country: "CA", office: { name: "Counselling Services", number: "519-888-4567, ext. 32655", dial: "+15198884567,32655", email: null } };

test("a card of help names who to call first, and how", () => {
  const lines = (place: SiteMessagePlace, help: Help) =>
    helpLines({ places: [place], help }, t).map(({ title, actions, isMain = false }) => [title, actions.map(({ href }) => href), isMain]);
  const danger = (isMain = false) => ["In danger right now", ["tel:911"], isMain];
  const crisis = (isMain = false) => ["9-8-8 Suicide Crisis Helpline", ["tel:988", "sms:988"], isMain];
  const office = (isMain = false) => ["Counselling Services", ["tel:+15198884567,32655"], isMain];

  expect(lines("help_now", COUNSELLING)).toEqual([crisis(true), danger(), office()]);
  expect(lines("help_911", COUNSELLING)).toEqual([danger(true), office(), crisis()]);
  expect(lines("help_assault", COUNSELLING)).toEqual([danger(), office(true), crisis()]);
  // A school whose office we know no number of, or an API that says nothing of it: never an empty row.
  for (const help of [{ country: "CA", office: null }, null] as Help[]) {
    expect(lines("help_now", help)).toEqual([crisis(true), danger()]);
    expect(lines("help_assault", help)).toEqual([danger(true), crisis()]);
  }
  const byEmail: Help = { country: "CA", office: { name: "Sexual Violence Office", number: null, dial: null, email: "help@example.ca" } };
  expect(lines("help_assault", byEmail)[1]).toEqual(["Sexual Violence Office", ["mailto:help@example.ca"], true]);
  expect(helpLines({ places: ["map", "sign_in"], help: null }, t)).toEqual([]);
});

test("the United States have their own names and hotline", () => {
  const office = { name: "Title IX Office", number: "212-555-0100", dial: "+12125550100", email: null };
  const lines = helpLines({ places: ["help_assault"], help: { country: "US", office } }, t);
  expect(lines.map(({ title, reach }) => [title, reach])).toEqual([
    ["In danger right now", "911"],
    ["Title IX Office", "212-555-0100"],
    ["National Sexual Assault Hotline", "800-656-4673"],
    ["988 Suicide & Crisis Lifeline", "988"],
  ]);
  expect(lines[2]!.actions[0]!.href).toBe("tel:+18006564673");
});

test("no button ever texts 911, and every button has its words", () => {
  const helpPlaces = ALL_PLACES.filter(isHelpPlace);
  expect(helpPlaces).toHaveLength(3);
  for (const place of helpPlaces) {
    for (const country of ["CA", "US"] as const) {
      for (const { title, line, actions } of helpLines({ places: [place], help: { ...COUNSELLING!, country } }, t)) {
        for (const { label, name = label, href } of actions) {
          expect(href, place).not.toMatch(/^sms:.*911/);
          for (const words of [title, line, label, name]) expect(words, place).not.toMatch(/\{\{|^[a-z]+(\.[a-zA-Z]+)+$/);
        }
      }
    }
  }
});

test("the first questions fit what is on", () => {
  const now = Date.now();
  const soon = { ...makeEvent(0), free_food_on_campus: true };
  const ask = (...given: object[]) => firstQuestions(given as Parameters<typeof firstQuestions>[0], now, t);
  const always = ["Where's the map?", "Which clubs are looking for people?"];
  expect(ask(soon)).toEqual(["What's on this week?", "Any free food this week?", ...always]);
  expect(ask({ ...soon, free_food_on_campus: false })).toEqual(["What's on this week?", ...always, "How do I add an event?"]);
  // Nothing within the week, or only what was called off.
  expect(ask({ ...soon, cancelled: true })).toEqual(["What's coming up?", ...always, "How do I add an event?"]);
  expect(firstQuestions(undefined, now, t)[0]).toBe("What's on this week?");
});
