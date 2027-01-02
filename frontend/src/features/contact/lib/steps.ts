import type { TFunction } from "i18next";
import type { components } from "@/shared/generated/api-types";
import type { StepState } from "@/shared/ui/step";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

type SiteMessageEvent = components["schemas"]["SiteMessageEvent"];

/** What is being done about a message, as the API tells it while it happens, or that it takes long. */
export type SiteMessageStep = Exclude<SiteMessageEvent, { type: "reading" | "answer" }> | { type: "reading" | "still_working" };

/** An answer that comes sooner than this has no steps to show. */
const QUICK_MS = 300;
/** How long a step stays, for it to be read. */
const STEP_MS = 600;
/** A step that takes longer than this looks as if nothing happened any more. */
const LONG_STEP_MS = 10_000;

/**
 * Shows steps one after another, each long enough to be read: a search can
 * take less time than its name. The first one waits until the answer is not
 * just about to come, and is then the newest. One that takes long says so.
 */
export function paceSteps(show: (step: SiteMessageStep) => void) {
  const waiting: SiteMessageStep[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let longStep: ReturnType<typeof setTimeout> | undefined;
  const showNext = () => {
    const step = waiting.shift();
    timer = step && setTimeout(showNext, STEP_MS);
    if (!step) return;
    show(step);
    clearTimeout(longStep);
    longStep = setTimeout(() => show({ type: "still_working" }), LONG_STEP_MS);
  };
  timer = setTimeout(() => {
    waiting.splice(0, waiting.length - 1);
    showNext();
  }, QUICK_MS);

  return {
    add(step: SiteMessageStep) {
      waiting.push(step);
      if (timer === undefined) showNext();
    },
    stop() {
      clearTimeout(timer);
      clearTimeout(longStep);
      waiting.length = 0;
    },
  };
}

const LISTING_KEYS = {
  events: {
    searching: "siteMessage.steps.searchingEvents",
    searchingFor: "siteMessage.steps.searchingEventsFor",
    found: "siteMessage.steps.foundEvents",
  },
  clubs: {
    searching: "siteMessage.steps.searchingClubs",
    searchingFor: "siteMessage.steps.searchingClubsFor",
    found: "siteMessage.steps.foundClubs",
  },
  roles: {
    searching: "siteMessage.steps.searchingPositions",
    searchingFor: "siteMessage.steps.searchingPositionsFor",
    found: "siteMessage.steps.foundPositions",
  },
} as const;

/** "Jan 8", or "Jan 8 – 10" for more days than one: the days a search asks for, null when it does not name both ends. */
export function searchedDays(from: string | null, to: string | null, language: string): string | null {
  if (!from || !to || to < from) return null;
  const format = dateTimeFormat(language, { month: "short", day: "numeric", timeZone: "UTC" });
  return format.formatRange(new Date(from), new Date(to));
}

/** How a step is shown: our own words around what was searched for and how much was found. */
export function describeStep(
  step: SiteMessageStep,
  t: TFunction,
  language: string,
): { state: Exclude<StepState, "next">; label: string } {
  switch (step.type) {
    case "reading":
      return { state: "now", label: t("siteMessage.steps.reading") };
    case "searching": {
      const about = step.words ?? searchedDays(step.from, step.to, language);
      const keys = LISTING_KEYS[step.listing];
      // Isolated, as the words can run the other way than the sentence around them.
      return { state: "now", label: about ? t(keys.searchingFor, { about: `\u2068${about}\u2069` }) : t(keys.searching) };
    }
    case "found":
      return {
        state: "done",
        label: step.count > 0
          ? t(LISTING_KEYS[step.listing].found, { count: step.count })
          : t("siteMessage.steps.foundNothing"),
      };
    case "writing":
      return { state: "now", label: t("siteMessage.steps.writing") };
    case "still_working":
      return { state: "now", label: t("siteMessage.steps.stillWorking") };
  }
}
