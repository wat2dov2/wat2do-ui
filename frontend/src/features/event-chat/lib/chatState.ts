import type {
  ApiEventChatMessage,
  ApiEventChatMessagesResponse,
  ApiEventChatReply,
  ApiEventChatResponse,
  ApiEventChatRoom,
  ApiEventChatViewer,
} from "@/shared/generated";

/** Why a message did not go: nobody could be reached, or what the server said about it. */
export type SendProblem =
  | "unreachable"
  | "over"
  | "muted"
  | "hosts_only"
  | "name_needed"
  | "links_too_early"
  | "refused_word"
  | "same_text_again";

/** A message of the reader's own that the server has not confirmed yet. */
export interface OutgoingMessage {
  /** Made here, so sending it again can never make a second one. */
  id: string;
  body: string;
  reply: ApiEventChatReply | null;
  writtenAt: string;
  /** Null while it is being sent; with one it waits for its writer. */
  problem: SendProblem | null;
}

export interface TypingPerson {
  id: string;
  name: string;
}

export interface ChatState {
  room: ApiEventChatRoom;
  /** Null when nobody is signed in. */
  viewer: ApiEventChatViewer | null;
  /** In their places, first to last, with no gap between them. */
  messages: readonly ApiEventChatMessage[];
  /** There are messages before these. */
  earlier: boolean;
  outgoing: readonly OutgoingMessage[];
  /** The last change the connection told us about: where to go on from after a gap. */
  heard: number;
  /** `lost` only once it has been gone for long enough to say so. */
  link: "joining" | "live" | "lost";
  online: boolean;
  typing: readonly TypingPerson[];
  /** Nothing more can come of it: the chat is not there, or the sign-in has run out. */
  ended: "missing" | "signed_out" | null;
  /** What the reader wrote sounded like somebody in danger. */
  offersHelp: boolean;
}

export function chatState(response: ApiEventChatResponse, outgoing: readonly OutgoingMessage[] = []): ChatState {
  return {
    room: response.room,
    viewer: response.viewer,
    messages: response.messages,
    earlier: response.earlier,
    outgoing: withoutArrived(outgoing, response.messages),
    heard: response.room.revision,
    link: "joining",
    online: true,
    typing: [],
    ended: null,
    offersHelp: false,
  };
}

function withoutArrived(outgoing: readonly OutgoingMessage[], messages: readonly ApiEventChatMessage[]) {
  if (outgoing.length === 0) return outgoing;
  const arrived = new Set(messages.map(({ id }) => id));
  return outgoing.some(({ id }) => arrived.has(id)) ? outgoing.filter(({ id }) => !arrived.has(id)) : outgoing;
}

/** Of two copies of a message the one that changed last counts, whichever came first. */
function merged(held: readonly ApiEventChatMessage[], news: readonly ApiEventChatMessage[]) {
  const byId = new Map(held.map((message) => [message.id, message]));
  for (const message of news) {
    const known = byId.get(message.id);
    if (!known || message.revision >= known.revision) byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => a.position - b.position);
}

/** New and changed messages, from the connection or as the answer to the reader's own change. */
export function withMessages(state: ChatState, news: readonly ApiEventChatMessage[]): ChatState {
  // A change to a message further up than the page has loaded comes with that page.
  const first = state.messages[0];
  const shown = first && state.earlier ? news.filter(({ position }) => position >= first.position) : news;
  const writers = new Set(news.map(({ author }) => author?.id));
  return {
    ...state,
    messages: shown.length === 0 ? state.messages : merged(state.messages, shown),
    outgoing: withoutArrived(state.outgoing, news),
    typing: state.typing.some(({ id }) => writers.has(id)) ? state.typing.filter(({ id }) => !writers.has(id)) : state.typing,
  };
}

/** The room and the reader as the server has them now. It hears last of what the reader has seen, so that never goes back. */
export function withRoom(state: ChatState, { room, viewer }: Pick<ApiEventChatResponse, "room" | "viewer">): ChatState {
  const seen = state.viewer?.read_position ?? 0;
  return { ...state, room, viewer: viewer && viewer.read_position < seen ? { ...viewer, read_position: seen } : viewer };
}

/**
 * The newest messages anew. What is held further up stays above them until it
 * is read again too (`withPage`), so that nobody who reads there loses their place.
 */
function withNewest(state: ChatState, { messages, earlier }: ApiEventChatMessagesResponse): ChatState {
  const first = messages[0];
  const last = state.messages.at(-1);
  const above = earlier && first && last && last.position >= first.position - 1
    ? state.messages.filter(({ position }) => position < first.position)
    : [];
  return {
    ...state,
    messages: [...above, ...messages],
    earlier: above.length > 0 ? state.earlier : earlier,
    outgoing: withoutArrived(state.outgoing, messages),
    typing: [],
  };
}

/** What the connection begins with: what was missed, or the newest messages anew. */
export function withJoined(state: ChatState, response: ApiEventChatResponse): ChatState {
  const caughtUp = response.fresh ? withNewest(state, response) : withMessages(state, response.messages);
  return { ...withRoom(caughtUp, response), heard: response.room.revision, link: "live" };
}

/** Changes the connection told us about, which the next one goes on from. */
export function withNews(state: ChatState, news: readonly ApiEventChatMessage[], messageCount: number): ChatState {
  return {
    ...withMessages(state, news),
    heard: news.reduce((heard, { revision }) => Math.max(heard, revision), state.heard),
    room: state.room.message_count === messageCount ? state.room : { ...state.room, message_count: messageCount },
  };
}

/** The page before a place, in place of what was held there. */
export function withPage(state: ChatState, page: ApiEventChatMessagesResponse, before: number): ChatState {
  const from = page.earlier ? page.messages[0]?.position ?? before : 0;
  const there = new Set(page.messages.map(({ id }) => id));
  const held = state.messages.filter(({ id, position }) => position < from || position >= before || there.has(id));
  const reachesFurther = (held[0]?.position ?? before) < from;
  return { ...state, messages: merged(held, page.messages), earlier: reachesFurther ? state.earlier : page.earlier };
}

/** Lets go of everything before a place, which can be loaded again. */
export function withoutBefore(state: ChatState, before: number): ChatState {
  return { ...state, messages: state.messages.filter(({ position }) => position >= before), earlier: true };
}

export function withTyping(state: ChatState, person: TypingPerson): ChatState {
  return state.typing.some(({ id }) => id === person.id) ? state : { ...state, typing: [...state.typing, person] };
}

/** The messages held that are by others and not seen yet. */
export function unreadMessages({ messages, viewer }: Pick<ChatState, "messages" | "viewer">): readonly ApiEventChatMessage[] {
  return viewer ? messages.filter(({ position, mine, state }) => !mine && state === "shown" && position > viewer.read_position) : [];
}
