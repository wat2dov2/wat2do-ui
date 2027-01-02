import contactControl from "../../../../../backend/controlbox/contact.json" with { type: "json" };
import { solveProofOfWork } from "@/features/contact/lib/proofOfWork";
import { sendFailure } from "@/features/contact/lib/sendFailure";
import type { SiteMessage, SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import type { SiteMessageStep } from "@/features/contact/lib/steps";
import type { SchoolSummary } from "@/shared/api/schools.api";
import type { components } from "@/shared/generated/api-types";
import { api } from "@/shared/services/apiClient";

export type ContactMessage = components["schemas"]["ContactCreate"];

export interface BusinessSupportNomination {
  businessName: string;
  location: string;
  website: string;
  discount: string;
  reasonForSupport: string;
  proposedBannerText: string;
  studentTrafficPerWeek: string;
  email: string;
}

export const BUSINESS_SUPPORT_FIELD_LIMITS = {
  businessName: contactControl.business_support.business_name,
  location: contactControl.business_support.location,
  website: contactControl.business_support.website,
  discount: contactControl.business_support.discount,
  reasonForSupport: contactControl.business_support.reason_for_support,
  proposedBannerText: contactControl.business_support.proposed_banner_text,
  studentTrafficPerWeek: contactControl.business_support.student_traffic_per_week,
  email: contactControl.business_support.email,
} satisfies Record<keyof BusinessSupportNomination, number>;

/** The existing contact inbox receives one readable nomination, with campus context. */
export function buildBusinessSupportMessage(
  nomination: BusinessSupportNomination,
  school: SchoolSummary | undefined,
): ContactMessage {
  const message = [
    "Local business banner nomination",
    `Business: ${nomination.businessName.trim()}`,
    `Location or address: ${nomination.location.trim()}`,
    `Website or social link: ${nomination.website.trim() || "Not provided"}`,
    `Discount for wat2do users: ${nomination.discount.trim() || "Not provided"}`,
    `Why support is needed:\n${nomination.reasonForSupport.trim()}`,
    `Suggested banner text:\n${nomination.proposedBannerText.trim()}`,
    `Estimated student visits per week: ${nomination.studentTrafficPerWeek.trim()}`,
    `Campus: ${school ? school.name : "Not selected"}`,
    `City: ${school?.city?.trim() || "Not specified"}`,
  ].join("\n\n");

  if (message.length > contactControl.maximum_message_length) {
    throw new RangeError("Business nomination exceeds the contact message limit");
  }

  return { email: nomination.email.trim(), message };
}

export async function submitContactMessage(
  message: ContactMessage,
): Promise<void> {
  await api.post<components["schemas"]["MessageResponse"]>(
    "/contact/",
    message,
  );
}

const EMPTY_ANSWER: SiteMessageAnswer = {
  reply: null,
  message_id: null,
  unanswered: null,
  events: [],
  positions: [],
  cards: { clubs: [], lists: [], places: [], help: null, noted: null, questions: [] },
  can_write_back: false,
};

/** How long a challenge may take. */
const CHALLENGE_LIMIT_MS = 15_000;
/** The API answers within 25 seconds: a connection that says nothing for this long is dead, as after a phone slept. */
const SILENCE_LIMIT_MS = 45_000;

async function sendWithProof(message: SiteMessage, onStep: (step: SiteMessageStep) => void): Promise<SiteMessageAnswer> {
  const challenge = await api.get<components["schemas"]["SiteMessageChallenge"]>(
    "/site-messages/challenge",
    AbortSignal.timeout(CHALLENGE_LIMIT_MS),
  );
  const payload: components["schemas"]["SiteMessageCreate"] = {
    ...message,
    proof: await solveProofOfWork(challenge),
  };
  // Once the events have begun, the message is kept: without its answer only that is lost.
  let answer: SiteMessageAnswer = { ...EMPTY_ANSWER, unanswered: { type: "lost", seconds: null } };
  const connection = new AbortController();
  const hearing = () => setTimeout(() => connection.abort(), SILENCE_LIMIT_MS);
  let silence = hearing();
  try {
    await api.postForEvents<components["schemas"]["SiteMessageEvent"]>("/site-messages/", payload, (event) => {
      clearTimeout(silence);
      silence = hearing();
      // The page and the API go live minutes apart: what an older API does not send yet stays empty.
      if (event.type === "answer") answer = { ...EMPTY_ANSWER, ...event };
      else if (event.type === "reading") answer = { ...answer, cards: event.cards ?? EMPTY_ANSWER.cards };
      else onStep(event);
    }, connection.signal);
  } finally {
    clearTimeout(silence);
  }
  return answer;
}

/**
 * Sends a message and returns what answers it, or why nothing does. That can
 * take the AI some seconds, and `onStep` hears what it does. It fails only for a
 * message that did not go out (`sendFailure`).
 */
export async function submitSiteMessage(
  message: SiteMessage,
  onStep: (step: SiteMessageStep) => void,
): Promise<SiteMessageAnswer> {
  try {
    return await sendWithProof(message, onStep);
  } catch (error) {
    // A proof can run out on the way, which a new one mends without a word.
    if (sendFailure(error).reason !== "refused") throw error;
    console.error("A site message was refused and is sent once more:", error);
    return sendWithProof(message, onStep);
  }
}

/** Keeps what the visitor thinks of the answer to a message, in place of what they thought before. */
export async function rateSiteMessage(
  messageId: string,
  update: components["schemas"]["SiteMessageRatingUpdate"],
): Promise<void> {
  await api.put<void>(`/site-messages/${messageId}/rating`, update);
}

export async function submitBusinessSupportNomination(
  nomination: BusinessSupportNomination,
  school: SchoolSummary,
): Promise<void> {
  const payload: components["schemas"]["SponsorSubmissionCreate"] = {
    ...buildBusinessSupportMessage(nomination, school),
    business_name: nomination.businessName.trim(),
    school: school.slug,
  };
  await api.post<components["schemas"]["MessageResponse"]>("/sponsor-submissions/", payload);
}
