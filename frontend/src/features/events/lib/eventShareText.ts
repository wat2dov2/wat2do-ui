import { describeEventWhen } from "@/features/events/lib/eventShareWhen";
import { buildEventShareUrl } from "@/features/events/lib/eventUrls";
import type { Event } from "@/shared/types";
import { plainText } from "@/shared/utils/string";

/** What is said about an event when it is shared, wherever it goes. */
export interface EventShareMessage {
  title: string;
  /** When it is, where, and who runs it: whichever of them the event has, in that order. */
  facts: string[];
  /** The event's page on its school's own site. */
  url: string;
}

interface EventShareVoice {
  /** The school's time zone, whose clock the event runs on. */
  timeZone: string;
  locale: string;
  /** "Cancelled", in the same language. */
  cancelledLabel: string;
}

export function buildEventShareMessage(event: Event, { timeZone, locale, cancelledLabel }: EventShareVoice, now?: Date): EventShareMessage {
  const when = describeEventWhen(event, timeZone, locale, now)?.line;
  const facts = [
    [event.cancelled ? cancelledLabel : null, when].filter(Boolean).join(" · "),
    plainText(event.location ?? ""),
    plainText(event.club ?? ""),
  ];
  return {
    // A title that is only decoration is still the event's name.
    title: plainText(event.title) || event.title.trim(),
    facts: facts.filter(Boolean),
    url: buildEventShareUrl(event),
  };
}

/** The message without its link, for apps that take the link apart from it. */
export function eventShareWords({ title, facts }: Pick<EventShareMessage, "title" | "facts">): string {
  return [title, ...facts].join("\n");
}

/** The whole message, its link last, where apps look for the page to preview. */
export function eventShareText(message: EventShareMessage): string {
  return `${eventShareWords(message)}\n${message.url}`;
}

const X_LIMIT = 280;
/** X counts every link as this many characters, however long it is. */
const X_LINK_LENGTH = 23;
/** The code points X counts once, from and to; it counts every other one twice. https://docs.x.com/fundamentals/counting-characters */
const X_SINGLE = [[0, 0x10ff], [0x2000, 0x200d], [0x2010, 0x201f], [0x2032, 0x2037]] as const;

function lengthOnX(text: string): number {
  return [...text.normalize("NFC")].reduce((sum, character) => {
    const code = character.codePointAt(0)!;
    return sum + (X_SINGLE.some(([from, to]) => code >= from && code <= to) ? 1 : 2);
  }, 0);
}

/**
 * The message as a post on X, which allows 280 characters: the host goes first
 * when it is too long, then the place, and only then is the title cut. A
 * handle in a club's name is an Instagram one, so its "@" is left out rather
 * than naming whoever has it on X.
 */
export function eventShareTextForX(message: EventShareMessage): string {
  const room = X_LIMIT - X_LINK_LENGTH - 1;
  const unnamed = (text: string) => text.replace(/(^|[^\p{L}\p{N}_])@(?=[\p{L}\p{N}_])/gu, "$1");
  const title = unnamed(message.title);
  const facts = message.facts.map(unnamed);
  while (facts.length > 1 && lengthOnX(eventShareWords({ title, facts })) > room) facts.pop();
  let words = eventShareWords({ title, facts });
  const letters = [...title];
  while (letters.length > 1 && lengthOnX(words) > room) {
    letters.pop();
    words = eventShareWords({ title: `${letters.join("").trimEnd()}…`, facts });
  }
  return `${words}\n${message.url}`;
}

/** The apps that open on a ready message from a link of their own. */
export type LinkedShareApp = "messages" | "whatsapp" | "x" | "linkedin" | "facebook" | "email" | "line";

/** The address that opens `app` with the message in it. Facebook takes the link alone. */
export function eventShareHref(app: LinkedShareApp, message: EventShareMessage): string {
  const text = encodeURIComponent(eventShareText(message));
  const url = encodeURIComponent(message.url);
  switch (app) {
    // iPhones read the text after "&", Android after "?".
    case "messages": return `sms:?&body=${text}`;
    case "whatsapp": return `https://wa.me/?text=${text}`;
    case "x": return `https://x.com/intent/post?text=${encodeURIComponent(eventShareTextForX(message))}`;
    case "linkedin": return `https://www.linkedin.com/feed/?shareActive=true&text=${text}`;
    case "facebook": return `https://www.facebook.com/sharer/sharer.php?u=${url}`;
    case "email": return `mailto:?subject=${encodeURIComponent(message.title)}&body=${text}`;
    case "line": return `https://social-plugins.line.me/lineit/share?url=${url}&text=${encodeURIComponent(eventShareWords(message))}`;
  }
}
