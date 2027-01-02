import { createContext, useContext } from "react";

import type { EventChatSession } from "@/features/event-chat/lib/chatSession";
import type { OutgoingMessage } from "@/features/event-chat/lib/chatState";
import type { ApiEventChatMessage, ApiEventChatReply, ApiEventChatViewer } from "@/shared/generated";

/** What a message can be asked to do, which the panel sees to. */
export interface ChatActions {
  reply: (message: ApiEventChatMessage) => void;
  /** Opens one of the reader's own in the text box, sent or refused. */
  edit: (message: ApiEventChatMessage | OutgoingMessage) => void;
  /** Asks first, then deletes the reader's own message or removes another's. */
  remove: (message: ApiEventChatMessage) => void;
  report: (message: ApiEventChatMessage) => void;
  block: (message: ApiEventChatMessage) => void;
  /** Puts the focus into the text box. */
  focusText: () => void;
  /** Goes to a message, also to one further up than the page has loaded. */
  jumpTo: (reply: ApiEventChatReply) => void;
  /** Says that something did not work. */
  failed: (error: unknown) => void;
}

/** What every line of a chat needs and hardly ever changes, so that a new message redraws no other. */
interface ChatContextValue extends ChatActions {
  session: EventChatSession;
  role: ApiEventChatViewer["role"];
  /** The reader can write, react and change what they wrote. */
  canWrite: boolean;
  mutedPeople: readonly string[];
  /** "3:42 PM" */
  formatTime: (at: string) => string;
}

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error("useChat needs an open chat");
  return chat;
}
