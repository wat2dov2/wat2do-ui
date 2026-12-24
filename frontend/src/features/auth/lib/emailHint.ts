/** What is missing or wrong in an email address as typed so far. */
export type EmailProblem = "at" | "oneAt" | "space" | "start" | "dots" | "school" | "ending";

export interface EmailHint {
  problem: EmailProblem;
  /** What the missing part looks like: the school's domain, or an ending such as ".ca". */
  example: string;
}

/** Mail anyone can have, whose ending is not the school's. */
const PERSONAL_MAIL = /^(gmail|googlemail|hotmail|icloud|live|outlook|yahoo)$/;

/** How long typing rests before the box says what is missing. */
export const TYPING_PAUSE_MS = 1000;
/** Leaving the box waits for the press that left it to land, since the line under the box moves what is below. */
export const LEFT_FIELD_MS = 250;

/**
 * What an address still needs, or null for an empty box or a whole address.
 * The endings it refuses are the ones the API refuses too (`email_address.rs`),
 * plus a one-letter ending, which is an ending still being typed.
 */
export function emailHint(typed: string, schoolDomain: string): EmailHint | null {
  const email = typed.trim().toLowerCase();
  if (!email) return null;
  const [name, host, ...more] = email.split("@");
  if (host === undefined) return { problem: "at", example: schoolDomain };
  if (more.length > 0) return { problem: "oneAt", example: schoolDomain };
  if (/\s/.test(email)) return { problem: "space", example: schoolDomain };
  if (!name) return { problem: "start", example: schoolDomain };
  if (/^\.|\.\.|\.@|@\.|,/.test(email)) return { problem: "dots", example: schoolDomain };

  const labels = host.split(".");
  if (labels.length > 1 && labels[labels.length - 1].length > 1) return null;
  // Without the dot, or the lone letter, that starts an ending.
  const place = labels.length > 1 ? labels.slice(0, -1).join(".") : host;
  if (schoolDomain.startsWith(`${place}.`)) {
    return { problem: "ending", example: schoolDomain.slice(place.length) };
  }
  if (schoolDomain.startsWith(place)) return { problem: "school", example: schoolDomain };
  return {
    problem: "ending",
    example: PERSONAL_MAIL.test(place) ? ".com" : schoolDomain.slice(schoolDomain.lastIndexOf(".")),
  };
}

/**
 * How long to wait before saying what is missing, or null not to say it yet:
 * until the @ is typed they are still writing the first part, so that one waits
 * until they leave the box.
 */
export function emailHintDelay(problem: EmailProblem | null, hasLeft: boolean): number | null {
  if (problem === null) return null;
  if (hasLeft) return LEFT_FIELD_MS;
  return problem === "at" ? null : TYPING_PAUSE_MS;
}

/** The problem still shown after an edit: the same one while it stands, else none until the next pause. */
export function emailProblemAfterEdit(
  shown: EmailProblem | null,
  typed: string,
  schoolDomain: string,
): EmailProblem | null {
  if (shown === null || shown === "at") return null;
  return emailHint(typed, schoolDomain)?.problem === shown ? shown : null;
}
