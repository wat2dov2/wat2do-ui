import type { TFunction } from "i18next";

import type { SiteMessageCards, SiteMessagePlace } from "@/features/contact/lib/siteMessage";

const HELP_PLACES = ["help_911", "help_now", "help_assault"] as const satisfies SiteMessagePlace[];
type HelpPlace = (typeof HELP_PLACES)[number];

/** Whether a place is a card of people to call, and no page. */
export function isHelpPlace(place: SiteMessagePlace): place is HelpPlace {
  return (HELP_PLACES as readonly SiteMessagePlace[]).includes(place);
}

interface HelpAction {
  label: string;
  /** What a screen reader says for a label that stands beside several names. */
  name?: string;
  href: string;
}

/** Someone who helps, and every way to reach them from here. */
export interface HelpLine {
  title: string;
  line: string;
  /** Their number or address, for a computer that cannot call. */
  reach: string;
  actions: HelpAction[];
  /** The ones to turn to first. */
  isMain?: boolean;
}

const ASSAULT_HOTLINE = "800-656-4673";

/**
 * Who a card of help names, in its order; none for any other card. An office we
 * know no number of is left out, never guessed. 911 is only ever called: texts
 * to it reach nobody in most of Canada.
 */
export function helpLines({ places, help }: Pick<SiteMessageCards, "places" | "help">, t: TFunction): HelpLine[] {
  const place = places.find(isHelpPlace);
  if (!place) return [];
  const isUs = help?.country === "US";
  const call = (name: string, number: string): HelpAction => ({
    label: t("siteMessage.help.call"),
    name: t("siteMessage.help.callNumber", { number: name }),
    href: `tel:${number}`,
  });
  const crisis: HelpLine = {
    title: isUs ? t("siteMessage.help.crisisLineUs") : t("siteMessage.help.crisisLineCa"),
    line: t("siteMessage.help.anyTime"),
    reach: "988",
    actions: [
      { label: t("siteMessage.help.callNumber", { number: "988" }), href: "tel:988" },
      { label: t("siteMessage.help.textNumber", { number: "988" }), href: "sms:988" },
    ],
  };
  const emergency: HelpLine = {
    title: t("siteMessage.help.inDanger"),
    line: t("siteMessage.help.emergency"),
    reach: "911",
    actions: [{ label: t("siteMessage.help.callNumber", { number: "911" }), href: "tel:911" }],
  };
  const office: HelpLine[] = [];
  const own = help?.office;
  if (own?.dial && own.number) {
    office.push({ title: own.name, line: own.number, reach: own.number, actions: [call(own.name, own.dial)] });
  } else if (own?.email) {
    office.push({
      title: own.name,
      line: own.email,
      reach: own.email,
      actions: [{ label: t("siteMessage.help.email"), name: `${t("siteMessage.help.email")}: ${own.name}`, href: `mailto:${own.email}` }],
    });
  }
  switch (place) {
    case "help_911":
      return [{ ...emergency, isMain: true }, ...office, crisis];
    case "help_now":
      return [{ ...crisis, isMain: true }, emergency, ...office];
    case "help_assault": {
      const hotline = t("siteMessage.help.assaultHotline");
      return [
        { ...emergency, isMain: office.length === 0 },
        ...office.map((line) => ({ ...line, isMain: true })),
        ...(isUs
          ? [{
              title: hotline,
              line: t("siteMessage.help.allDay", { number: `\u2068${ASSAULT_HOTLINE}\u2069` }),
              reach: ASSAULT_HOTLINE,
              actions: [call(hotline, `+1${ASSAULT_HOTLINE.replaceAll("-", "")}`)],
            }]
          : []),
        crisis,
      ];
    }
  }
}
