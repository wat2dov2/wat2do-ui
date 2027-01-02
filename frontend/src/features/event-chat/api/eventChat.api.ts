import type {
  ApiEventChatEvent,
  ApiEventChatMessage,
  ApiEventChatMessagesResponse,
  ApiEventChatPerson,
  ApiEventChatReportReason,
  ApiEventChatResponse,
  ApiEventChatRoomUpdate,
  ApiEventChatSentResponse,
} from "@/shared/generated";
import { requestDirectly } from "@/shared/services/apiClient";

/** A phone that changed networks can leave a request hanging for minutes: after this long it counts as lost. */
const ANSWER_MS = 10_000;

function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  return requestDirectly<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(ANSWER_MS),
  });
}

export function fetchEventChat(eventId: number): Promise<ApiEventChatResponse> {
  return send("GET", `/event-chats/${eventId}`);
}

/** Changes the reader's name and photo in every chat. */
export function saveChatProfile(name: string, showsPhoto: boolean): Promise<ApiEventChatPerson> {
  return send("PUT", "/event-chat-profile", { name, shows_photo: showsPhoto });
}

/** One event's chat on the server, as `EventChatSession` talks to it. */
export interface EventChatServer {
  /**
   * Hands over everything that happens, from the change after `after` on, or
   * with the newest messages when that is null. Ends when the connection does.
   */
  listen: (after: number | null, signal: AbortSignal, onEvent: (event: ApiEventChatEvent) => void) => Promise<void>;
  earlier: (before: number) => Promise<ApiEventChatMessagesResponse>;
  send: (message: { id: string; body: string; replyTo: string | null }) => Promise<ApiEventChatSentResponse>;
  edit: (messageId: string, body: string) => Promise<ApiEventChatSentResponse>;
  remove: (messageId: string) => Promise<ApiEventChatMessage>;
  react: (messageId: string, emoji: string | null) => Promise<ApiEventChatMessage>;
  report: (messageId: string, reason: ApiEventChatReportReason) => Promise<ApiEventChatMessage>;
  keep: (messageId: string) => Promise<ApiEventChatMessage>;
  typing: () => Promise<void>;
  read: (position: number) => Promise<void>;
  mute: (personId: string, muted: boolean) => Promise<void>;
  block: (personId: string, blocked: boolean) => Promise<void>;
  change: (room: ApiEventChatRoomUpdate) => Promise<void>;
}

export function eventChatServer(eventId: number): EventChatServer {
  const chat = `/event-chats/${eventId}`;
  const message = (id: string) => `${chat}/messages/${id}`;
  return {
    listen: (after, signal, onEvent) =>
      requestDirectly<void>(
        after === null ? `${chat}/stream` : `${chat}/stream?after=${after}`,
        { method: "GET", signal },
        (event) => onEvent(event as ApiEventChatEvent),
      ),
    earlier: (before) => send("GET", `${chat}/messages?before=${before}`),
    send: ({ id, body, replyTo }) => send("POST", `${chat}/messages`, { id, body, reply_to: replyTo }),
    edit: (id, body) => send("PATCH", message(id), { body }),
    remove: (id) => send("DELETE", message(id)),
    react: (id, emoji) => send("PUT", `${message(id)}/reaction`, { emoji }),
    report: (id, reason) => send("POST", `${message(id)}/report`, { reason }),
    keep: (id) => send("POST", `${message(id)}/keep`),
    typing: () => send("POST", `${chat}/typing`),
    read: (position) => send("PUT", `${chat}/read`, { position }),
    mute: (personId, muted) => send("PUT", `${chat}/people/${personId}/mute`, { muted }),
    block: (personId, blocked) => send(blocked ? "PUT" : "DELETE", `/event-chat-blocks/${personId}`),
    change: (room) => send("PATCH", chat, room),
  };
}
