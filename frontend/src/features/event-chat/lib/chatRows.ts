import type { ApiEventChatMessage } from "@/shared/generated";
import type { OutgoingMessage } from "@/features/event-chat/lib/chatState";

/** Messages of one person further apart than this stand under a name and time of their own. */
const GROUP_MS = 5 * 60 * 1000;

export type ChatRow =
  | { kind: "day"; key: string; at: string }
  | { kind: "unread"; key: string }
  | { kind: "message"; key: string; message: ApiEventChatMessage | OutgoingMessage; /** The first of its writer's run, which has their name. */ leads: boolean };

const dayOf = (at: string) => new Date(at).toDateString();

/**
 * The lines of a chat, first to last: its messages, a line wherever a new day
 * begins, and one over the first message the reader had not seen as they came.
 */
export function chatRows(
  messages: readonly ApiEventChatMessage[],
  outgoing: readonly OutgoingMessage[],
  /** The place of the last message they had seen; null draws no line. */
  readUntil: number | null,
): ChatRow[] {
  const rows: ChatRow[] = [];
  let day = "";
  let writer: string | null = null;
  let writtenMs = 0;
  let unreadDrawn = readUntil === null;

  /** Draws what comes before a message, and says whether it begins a run. */
  const lead = (at: string, by: string, unread: boolean): boolean => {
    const ms = Date.parse(at);
    let broken = by !== writer || ms - writtenMs > GROUP_MS;
    if (dayOf(at) !== day) {
      day = dayOf(at);
      rows.push({ kind: "day", key: `day-${day}`, at });
      broken = true;
    }
    if (unread && !unreadDrawn) {
      unreadDrawn = true;
      rows.push({ kind: "unread", key: "unread" });
      broken = true;
    }
    writer = by;
    writtenMs = ms;
    return broken;
  };

  for (const message of messages) {
    const by = message.mine ? "me" : message.author?.id ?? `hidden-${message.id}`;
    const unread = !message.mine && message.state === "shown" && readUntil !== null && message.position > readUntil;
    const leads = lead(message.created_at, by, unread);
    rows.push({ kind: "message", key: message.id, message, leads });
  }
  for (const message of outgoing) {
    const leads = lead(message.writtenAt, "me", false);
    // The same key as the message it becomes, so its line stays the one it was.
    rows.push({ kind: "message", key: message.id, message, leads });
  }
  return rows;
}
