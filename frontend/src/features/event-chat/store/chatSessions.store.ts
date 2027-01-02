import type { ApiEventChatResponse } from "@/shared/generated";
import { eventChatServer } from "@/features/event-chat/api/eventChat.api";
import { EventChatSession } from "@/features/event-chat/lib/chatSession";
import type { OutgoingMessage } from "@/features/event-chat/lib/chatState";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { StorageService } from "@/shared/services/storageService";

/** What somebody wrote in one chat that has not arrived. */
interface Unsent {
  /** What is in the text box. */
  draft: string;
  outgoing: readonly OutgoingMessage[];
}

const NOTHING: Unsent = { draft: "", outgoing: [] };

/** Of one account in one event's chat, by `chatKey`. */
const sessions = new Map<string, EventChatSession>();

const chatKey = (eventId: number, userId: string) => `${userId}/${eventId}`;

const readAll = () => StorageService.getSessionItem<Record<string, Unsent>>(STORAGE_KEYS.EVENT_CHATS_UNSENT, {});

function keep(key: string, change: Partial<Unsent>): void {
  const { [key]: held = NOTHING, ...others } = readAll();
  const unsent = { ...held, ...change };
  const empty = unsent.draft === "" && unsent.outgoing.length === 0;
  StorageService.setSessionItem(STORAGE_KEYS.EVENT_CHATS_UNSENT, empty ? others : { ...others, [key]: unsent });
}

export function readChatDraft(eventId: number, userId: string): string {
  return readAll()[chatKey(eventId, userId)]?.draft ?? "";
}

export function keepChatDraft(eventId: number, userId: string, draft: string): void {
  keep(chatKey(eventId, userId), { draft });
}

/** Whether an earlier page left messages that still have to go. */
export function hasUnsentMessages(eventId: number, userId: string): boolean {
  return (readAll()[chatKey(eventId, userId)]?.outgoing ?? []).some(({ problem }) => problem === null);
}

/** The event's chat for this account: the one that is still sending, or a new one from what was just read. */
export function chatSession(
  eventId: number,
  userId: string,
  response: ApiEventChatResponse,
  readAtMs: number,
): EventChatSession {
  const key = chatKey(eventId, userId);
  const held = sessions.get(key);
  if (held) return held;
  const session = new EventChatSession(eventChatServer(eventId), response, {
    readAtMs,
    outgoing: readAll()[key]?.outgoing,
    keep: (outgoing) => keep(key, { outgoing }),
  });
  sessions.set(key, session);
  return session;
}

/** Lets go of a chat as soon as nobody watches it and nothing of it is on its way; `onDone` then runs once. */
function release(key: string, session: EventChatSession, onDone: (session: EventChatSession) => void): void {
  const letGo = () => {
    if (!session.idle) return;
    stop();
    if (sessions.get(key) === session) sessions.delete(key);
    onDone(session);
  };
  const stop = session.subscribe(letGo);
  letGo();
}

/** Keeps the chat connected until the returned function is called. What is still being sent then goes on. */
export function watchChatSession(
  eventId: number,
  userId: string,
  session: EventChatSession,
  onDone: (session: EventChatSession) => void,
): () => void {
  const key = chatKey(eventId, userId);
  sessions.set(key, session);
  const stop = session.watch();
  return () => {
    stop();
    release(key, session, onDone);
  };
}

/** Sends what an earlier page left behind, without opening the chat. */
export function resumeChatSession(
  eventId: number,
  userId: string,
  response: ApiEventChatResponse,
  readAtMs: number,
  onDone: (session: EventChatSession) => void,
): void {
  const session = chatSession(eventId, userId, response, readAtMs);
  session.resume();
  release(chatKey(eventId, userId), session, onDone);
}

if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => {
    sessions.forEach((session) => session.end());
    sessions.clear();
    StorageService.removeSessionItem(STORAGE_KEYS.EVENT_CHATS_UNSENT);
  });
}
