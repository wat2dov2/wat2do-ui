import type { ComponentType } from "react";
import type { TFunction } from "i18next";
import {
  BadgeCheck, Bell, Bookmark, CalendarDays, Info, Languages, LogIn, Mail, Map, QrCode, School, Shapes, Shield, Store, Ticket, Tickets, Users,
} from "lucide-react";

import { appendSafeReturnTo } from "@/features/auth/utils/returnTo";
import { claimClubHref } from "@/features/clubs/lib/claimClub";
import { prepareEventsPage } from "@/features/contact/lib/siteLists";
import type { SiteMessageCards, SiteMessagePlace } from "@/features/contact/lib/siteMessage";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { EXTERNAL_LINKS, schoolInstagramHandle, schoolInstagramUrl } from "@/shared/constants/links";
import { EVENTS_RESULTS_PATH, profileTabPath, ROUTES, SETTINGS_TABS } from "@/shared/constants/routes";
import { getBrandCanonicalUrl } from "@/shared/lib/seo";
import { InstagramIcon, LinkedInIcon } from "@/shared/ui/platform-icons";

/** Who reads the answer, and where: what a place's link depends on. */
export interface PlaceReader {
  school: string;
  /** The school's day ("2027-01-08"). */
  today: string;
  /** The page the chat is open on, which signing in comes back to. */
  path: string;
  signedIn: boolean;
  /** Whether they run a club. */
  hasClub: boolean;
}

interface PlaceLink {
  href: string;
  /** Opens in a tab of its own: a page that is not Wat2Do's. */
  newTab?: boolean;
  /** Sets the page up as its link is followed. */
  prepare?: () => void;
}

/** A place on the site, ready to be drawn. */
export type PlaceCard = {
  icon: ComponentType<{ className?: string }>;
  title: string;
} & (
  /** A row that opens it, with one line of what is there. */
  | (PlaceLink & { kind: "link"; line?: string })
  /** How it is done, and the button that starts it. */
  | (PlaceLink & { kind: "steps"; steps: string[]; action: string })
  /** The language menu itself: no page of its own to open. */
  | { kind: "language" }
);

/** The places that are a list are drawn as one (`siteLists.ts`), and those that are people to call as theirs (`help.ts`). */
type OtherPlace = Exclude<SiteMessagePlace, "events" | "clubs" | "roles" | "help_911" | "help_now" | "help_assault">;

/**
 * Every place an answer can show, with its exact link. Null for one the reader
 * has no use for: signing in again.
 */
export function placeCard(place: SiteMessagePlace, reader: PlaceReader, t: TFunction, clubs: SiteMessageCards["clubs"] = []): PlaceCard | null {
  const { school, today } = reader;
  const signIn = appendSafeReturnTo(ROUTES.LOGIN, reader.path);
  switch (place as OtherPlace) {
    case "map":
      return {
        kind: "link",
        icon: Map,
        title: hasCampusWorld(school) ? t("events.views.campusWorld") : t("events.views.map"),
        line: t("siteMessage.places.map"),
        href: EVENTS_RESULTS_PATH,
        prepare: () => prepareEventsPage(school, "map", today),
      };
    case "calendar":
      return {
        kind: "link",
        icon: CalendarDays,
        title: t("events.views.calendar"),
        line: t("siteMessage.places.calendar"),
        href: EVENTS_RESULTS_PATH,
        prepare: () => prepareEventsPage(school, "calendar", today),
      };
    case "add_event":
      return { kind: "link", icon: Ticket, title: t("events.submitEvent"), line: t("siteMessage.places.addEvent"), href: ROUTES.EVENT_SUBMIT };
    case "add_club":
      return { kind: "link", icon: Shapes, title: t("clubs.addClub"), line: t("siteMessage.places.addClub"), href: ROUTES.CLUB_CREATE };
    case "add_role":
      return { kind: "link", icon: Users, title: t("positions.addPosition"), line: t("siteMessage.places.addRole"), href: ROUTES.POSITION_SUBMIT };
    case "sign_in":
      return reader.signedIn ? null : { kind: "link", icon: LogIn, title: t("modals.signIn.title"), line: t("siteMessage.places.signIn"), href: signIn };
    case "saved":
      return { kind: "link", icon: Bookmark, title: t("navigation.profile"), line: t("siteMessage.places.saved"), href: ROUTES.PROFILE };
    case "email_settings":
      return {
        kind: "link",
        icon: Mail,
        title: t("settings.notifications.title"),
        line: t("settings.notifications.description"),
        href: profileTabPath(SETTINGS_TABS.NOTIFICATIONS),
      };
    case "language":
      return { kind: "language", icon: Languages, title: t("settings.appearance.language") };
    case "tickets":
      return { kind: "link", icon: Tickets, title: t("tickets.title"), line: t("siteMessage.places.tickets"), href: ROUTES.TICKETS };
    case "schools":
      return { kind: "link", icon: School, title: t("footer.allCampuses"), line: t("siteMessage.places.schools"), href: getBrandCanonicalUrl(ROUTES.SCHOOLS) };
    case "about":
      return { kind: "link", icon: Info, title: t("navigation.about"), line: t("siteMessage.places.about"), href: ROUTES.ABOUT };
    case "data_policy":
      return { kind: "link", icon: Shield, title: t("footer.dataPolicy"), line: t("siteMessage.places.dataPolicy"), href: ROUTES.DATA_POLICY };
    case "nominate_business":
      return { kind: "link", icon: Store, title: t("footer.supportLocal"), line: t("siteMessage.places.nominateBusiness"), href: ROUTES.SUPPORT_LOCAL };
    case "posters":
      return { kind: "link", icon: QrCode, title: t("footer.promote"), line: t("siteMessage.places.posters"), href: ROUTES.PROMOTE };
    case "instagram":
      return {
        kind: "link",
        icon: InstagramIcon,
        title: t("siteMessage.places.onPlatform", { platform: "Instagram" }),
        line: `\u2068@${schoolInstagramHandle(school)}\u2069`,
        href: schoolInstagramUrl(school),
        newTab: true,
      };
    case "linkedin":
      return { kind: "link", icon: LinkedInIcon, title: t("siteMessage.places.onPlatform", { platform: "LinkedIn" }), href: EXTERNAL_LINKS.LINKEDIN, newTab: true };
    case "how_to_add_event":
      return {
        kind: "steps",
        icon: Ticket,
        title: t("siteMessage.howTo.addEvent.title"),
        steps: [t("siteMessage.howTo.addEvent.picture"), t("siteMessage.howTo.addEvent.details"), t("siteMessage.howTo.addEvent.check")],
        action: t("events.submitEvent"),
        href: ROUTES.EVENT_SUBMIT,
      };
    case "how_to_claim_club": {
      // The one club the answer names: straight to its form, under the name its page's own button has.
      const club = clubs.length === 1 ? clubs[0].club : undefined;
      const button = club?.verified ? t("clubs.memberRequest.open") : t("clubs.claimClub");
      return {
        kind: "steps",
        icon: BadgeCheck,
        title: t("siteMessage.howTo.claimClub.title"),
        steps: [
          t("siteMessage.howTo.claimClub.open"),
          t("siteMessage.howTo.claimClub.claim", { button }),
          t("siteMessage.howTo.claimClub.check"),
        ],
        action: club ? button : t("siteMessage.howTo.findClub"),
        href: club ? claimClubHref({ id: club.id, school: club.school ?? school }, school) : ROUTES.CLUBS,
      };
    }
    case "how_to_get_reminders":
      return {
        kind: "steps",
        icon: Bell,
        title: t("siteMessage.howTo.getReminders.title"),
        steps: [
          ...(reader.signedIn ? [] : [t("siteMessage.howTo.getReminders.signIn")]),
          t("siteMessage.howTo.getReminders.going", { button: t("events.notifyMe.action") }),
          t("siteMessage.howTo.getReminders.email"),
        ],
        action: reader.signedIn ? t("clubs.claimLink.browseEvents") : t("modals.signIn.title"),
        href: reader.signedIn ? ROUTES.EVENTS : signIn,
      };
    case "how_to_give_tickets":
      return {
        kind: "steps",
        icon: Tickets,
        title: t("siteMessage.howTo.giveTickets.title"),
        steps: [
          ...(reader.hasClub ? [] : [t("siteMessage.howTo.giveTickets.claim")]),
          t("siteMessage.howTo.giveTickets.event", { option: t("tickets.desk.title") }),
          t("siteMessage.howTo.giveTickets.scan"),
        ],
        action: reader.hasClub ? t("navigation.clubPanel") : t("siteMessage.howTo.findClub"),
        href: reader.hasClub ? ROUTES.CLUB_PANEL : ROUTES.CLUBS,
      };
    default:
      // A place newer than this page.
      return null;
  }
}
