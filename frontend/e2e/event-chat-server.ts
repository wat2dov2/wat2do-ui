import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ApiEventChatEvent,
  ApiEventChatMessage,
  ApiEventChatMessagesResponse,
  ApiEventChatPerson,
  ApiEventChatResponse,
  ApiEventChatRoom,
  ApiEventChatSentResponse,
  ApiEventChatViewer,
} from "../src/shared/generated";

/** Somebody with an account, as the chat knows them. */
export interface Member {
  person: ApiEventChatPerson | null;
  role: ApiEventChatViewer["role"];
  photoUrl: string | null;
  suggestedName: string | null;
  muted: boolean;
  readPosition: number;
  blocked: Set<string>;
}

interface Stored {
  id: string;
  position: number;
  revision: number;
  by: string;
  body: string;
  replyTo: string | null;
  reactions: Map<string, string>;
  reporters: Set<string>;
  gone: "deleted" | "removed" | null;
  held: boolean;
  createdAt: string;
  editedAt: string | null;
}

interface Listener {
  userId: string;
  /** Who they were and what they had seen as they came: an open connection learns neither. */
  came: Pick<ApiEventChatViewer, "person" | "read_position">;
  tell: (event: ApiEventChatEvent) => void;
  end: () => void;
}

/** An answer that is not the one that was hoped for. */
export class Refusal extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(code ?? `HTTP ${status}`);
  }
}

const PAGE_SIZE = 50;
const DANGER = /hurt myself/i;
const HELD_AFTER = 3;

/**
 * One event's chat with its server in memory, as the contract with the API has
 * it, for any number of people at once. Tests break it where a real one breaks:
 * its connections, its answers, the whole of it during a release.
 */
export class ChatServer {
  room: ApiEventChatRoom;
  readonly members = new Map<string, Member>();
  private readonly messages: Stored[] = [];
  private readonly listeners = new Set<Listener>();

  /** As during a release: nothing answers and no connection holds. */
  down = false;
  /** This many messages arrive without their answer getting back. */
  lostAnswers = 0;
  /** What the next messages are refused with, one each. */
  refusals: Refusal[] = [];
  /** Messages wait here before they are looked at. */
  gate: Promise<void> | null = null;
  /** Every request, in order: "POST /messages". */
  readonly asked: string[] = [];

  constructor(room: Partial<ApiEventChatRoom> = {}) {
    this.room = {
      revision: 0, message_count: 0, over: false, closes_at: new Date(Date.now() + 9 * 86_400_000).toISOString(),
      cancelled: false, moved: null, slow_seconds: 0, hosts_only: false, host_here: true, ...room,
    };
  }

  // ── Setting it up ─────────────────────────────────────────────────

  join(userId: string, name: string | null, member: Partial<Member> = {}): void {
    this.members.set(userId, {
      person: name === null ? null : { id: `person-${userId}`, name, photo_url: member.photoUrl ?? null },
      role: "person", photoUrl: null, suggestedName: null, muted: false, readPosition: 0, blocked: new Set(), ...member,
    });
  }

  /** Something that was written before anybody looked, or is written by somebody who is not on a page. */
  write(userId: string, body: string, { replyTo = null, minutesAgo = 0, reactions = {} }: {
    replyTo?: string | null; minutesAgo?: number; reactions?: Record<string, string>;
  } = {}): string {
    const id = crypto.randomUUID();
    this.add(userId, id, body, replyTo, new Date(Date.now() - minutesAgo * 60_000).toISOString(), reactions);
    return id;
  }

  /** What everybody wrote, as it is stored. */
  get written(): readonly { id: string; body: string; by: string }[] {
    return this.messages.map(({ id, body, by }) => ({ id, body, by }));
  }

  get listening(): number {
    return this.listeners.size;
  }

  /** Cuts every connection, as a release or a lost network does. */
  cut(): void {
    [...this.listeners].forEach((listener) => {
      this.listeners.delete(listener);
      listener.end();
    });
  }

  // ── What each person sees ─────────────────────────────────────────

  private member(userId: string): Member {
    const member = this.members.get(userId);
    if (!member) throw new Refusal(404);
    return member;
  }

  private find(id: string): Stored {
    const message = this.messages.find((stored) => stored.id === id);
    if (!message) throw new Refusal(404);
    return message;
  }

  private seenBy(userId: string, stored: Stored): ApiEventChatMessage {
    const viewer = this.member(userId);
    const writer = this.member(stored.by);
    const mine = stored.by === userId;
    const state: ApiEventChatMessage["state"] = stored.gone
      ?? (stored.held && viewer.role !== "team" ? "held" : stored.reporters.has(userId) ? "reported" : viewer.blocked.has(stored.by) ? "blocked" : "shown");
    const shown = state === "shown";
    const answered = stored.replyTo === null ? null : this.find(stored.replyTo);
    const counts = new Map<string, { count: number; mine: boolean }>();
    for (const [by, emoji] of stored.reactions) {
      const held = counts.get(emoji) ?? { count: 0, mine: false };
      counts.set(emoji, { count: held.count + 1, mine: held.mine || by === userId });
    }
    return {
      id: stored.id, position: stored.position, revision: stored.revision, state, mine,
      author: shown || mine ? writer.person : null,
      role: writer.role,
      body: shown ? stored.body : null,
      reply: shown && answered
        ? answered.gone ? { id: answered.id, position: answered.position, name: null, body: null }
          : { id: answered.id, position: answered.position, name: this.member(answered.by).person?.name ?? null, body: answered.body }
        : null,
      reactions: shown ? [...counts].map(([emoji, counted]) => ({ emoji, ...counted })) : [],
      reports: viewer.role === "team" ? stored.reporters.size : 0,
      created_at: stored.createdAt,
      edited_at: stored.editedAt,
    };
  }

  private viewer(userId: string): ApiEventChatViewer {
    const member = this.member(userId);
    return {
      person: member.person, suggested_name: member.suggestedName, photo_url: member.photoUrl, role: member.role,
      muted: member.muted, read_position: member.readPosition,
      blocked: [...member.blocked].flatMap((by) => this.member(by).person ?? []),
      muted_people: member.role === "person" ? [] : [...this.members.values()].flatMap(({ muted, person }) => (muted && person ? person.id : [])),
    };
  }

  read(userId: string, after: number | null = null): ApiEventChatResponse {
    const fresh = after === null;
    const messages = fresh ? this.messages.slice(-PAGE_SIZE) : this.messages.filter(({ revision }) => revision > after);
    return {
      room: { ...this.room }, viewer: this.viewer(userId), fresh,
      messages: messages.map((message) => this.seenBy(userId, message)),
      earlier: fresh && this.messages.length > PAGE_SIZE,
    };
  }

  /** Somebody signed out reads how much was written, and none of it. */
  private readSignedOut(): ApiEventChatResponse {
    return { room: { ...this.room }, viewer: null, messages: [], earlier: false, fresh: true };
  }

  earlier(userId: string, before: number): ApiEventChatMessagesResponse {
    const older = this.messages.filter(({ position }) => position < before);
    return { messages: older.slice(-PAGE_SIZE).map((message) => this.seenBy(userId, message)), earlier: older.length > PAGE_SIZE };
  }

  /** Tells this person everything from now on, after what they missed. Returns how they leave. */
  listen(userId: string, after: number | null, tell: Listener["tell"], end: () => void): () => void {
    if (this.down) throw new Refusal(503);
    const { person, read_position } = this.viewer(userId);
    const listener = { userId, came: { person, read_position }, tell, end };
    tell({ type: "joined", ...this.read(userId, after) });
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  // ── What they do ──────────────────────────────────────────────────

  private changed(stored: Stored): void {
    stored.revision = this.room.revision += 1;
    this.listeners.forEach(({ userId, tell }) =>
      tell({ type: "messages", messages: [this.seenBy(userId, stored)], message_count: this.room.message_count }));
  }

  private add(by: string, id: string, body: string, replyTo: string | null, createdAt: string, reactions: Record<string, string> = {}): Stored {
    const stored: Stored = {
      id, position: (this.messages.at(-1)?.position ?? 0) + 1, revision: 0, by, body, replyTo, createdAt, editedAt: null,
      reactions: new Map(Object.entries(reactions)), reporters: new Set(), gone: null, held: false,
    };
    this.messages.push(stored);
    this.room.message_count += 1;
    this.changed(stored);
    return stored;
  }

  async send(userId: string, { id, body, reply_to: replyTo = null }: { id: string; body: string; reply_to?: string | null }): Promise<ApiEventChatSentResponse> {
    await this.gate;
    if (this.down) throw new Refusal(503);
    const refusal = this.refusals.shift();
    if (refusal) throw refusal;
    if (!this.member(userId).person) throw new Refusal(400, "name_needed");
    const known = this.messages.find((stored) => stored.id === id);
    const stored = known ?? this.add(userId, id, body, replyTo, new Date().toISOString());
    if (!known && this.lostAnswers > 0) {
      this.lostAnswers -= 1;
      throw new TypeError("The answer got lost");
    }
    return { message: this.seenBy(userId, stored), offer_help: DANGER.test(body) };
  }

  edit(userId: string, id: string, body: string): ApiEventChatSentResponse {
    const stored = this.find(id);
    stored.body = body;
    stored.editedAt = new Date().toISOString();
    this.changed(stored);
    return { message: this.seenBy(userId, stored), offer_help: false };
  }

  /** One change to one message, told to everybody. */
  change(userId: string, id: string, how: (stored: Stored) => void): ApiEventChatMessage {
    const stored = this.find(id);
    how(stored);
    this.changed(stored);
    return this.seenBy(userId, stored);
  }

  remove(userId: string, id: string): ApiEventChatMessage {
    return this.change(userId, id, (stored) => { stored.gone = stored.by === userId ? "deleted" : "removed"; });
  }

  react(userId: string, id: string, emoji: string | null): ApiEventChatMessage {
    return this.change(userId, id, ({ reactions }) => void (emoji === null ? reactions.delete(userId) : reactions.set(userId, emoji)));
  }

  report(userId: string, id: string): ApiEventChatMessage {
    return this.change(userId, id, (stored) => {
      stored.reporters.add(userId);
      stored.held = stored.reporters.size >= HELD_AFTER;
    });
  }

  keep(userId: string, id: string): ApiEventChatMessage {
    return this.change(userId, id, (stored) => {
      stored.reporters.clear();
      stored.held = false;
    });
  }

  typing(userId: string): void {
    const { person } = this.member(userId);
    if (!person) return;
    this.listeners.forEach((listener) => {
      if (listener.came.person?.id !== person.id) listener.tell({ type: "typing", person_id: person.id, name: person.name });
    });
  }

  seen(userId: string, position: number): void {
    const member = this.member(userId);
    member.readPosition = Math.max(member.readPosition, position);
  }

  /** Whoever has this person's id. */
  private userOf(personId: string): string {
    const found = [...this.members].find(([, { person }]) => person?.id === personId)?.[0];
    if (!found) throw new Refusal(404);
    return found;
  }

  mute(personId: string, muted: boolean): void {
    this.member(this.userOf(personId)).muted = muted;
    this.changeRoom({});
  }

  block(userId: string, personId: string, blocked: boolean): void {
    const { blocked: people } = this.member(userId);
    const other = this.userOf(personId);
    if (blocked) people.add(other);
    else people.delete(other);
  }

  changeRoom(change: Partial<ApiEventChatRoom>): void {
    Object.assign(this.room, change);
    this.listeners.forEach(({ userId, came, tell }) => tell({ type: "room", room: { ...this.room }, viewer: { ...this.viewer(userId), ...came } }));
  }

  /** An account is deleted, and with it everything it wrote: no change tells of it. */
  deleteAccount(userId: string): void {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) if (this.messages[index]!.by === userId) this.messages.splice(index, 1);
  }

  takeProfile(userId: string, { name, shows_photo: showsPhoto }: { name: string; shows_photo: boolean }): ApiEventChatPerson {
    if (/^(admin|wat2do)$/i.test(name)) throw new Refusal(400, "name_not_allowed");
    const member = this.member(userId);
    member.person = { id: `person-${userId}`, name, photo_url: showsPhoto ? member.photoUrl : null };
    return member.person;
  }

  // ── Over HTTP, for a browser ──────────────────────────────────────

  private http: Server | null = null;

  /** Starts listening; the returned address takes `/<user><path of the API>`. */
  async open(): Promise<string> {
    this.http = createServer((request, response) => void this.answer(request, response));
    await new Promise<void>((resolve) => void this.http!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.cut();
    this.http?.closeAllConnections();
    await new Promise<void>((resolve) => void this.http?.close(() => resolve()));
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://chat");
    const [, userId = "", area = "", ...rest] = url.pathname.split("/");
    const path = area === "event-chats" ? rest.slice(1) : rest;
    this.asked.push(`${request.method} ${url.pathname.slice(userId.length + 1)}`);
    const json = (status: number, body?: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const body = (text ? JSON.parse(text) : {}) as never;
    try {
      if (this.down) return void response.destroy();
      if (userId === "nobody") return json(path.length === 0 ? 200 : 401, this.readSignedOut());
      if (!this.members.has(userId)) throw new Refusal(404);
      if (area === "event-chats" && path[0] === "stream") return this.stream(userId, url, response);
      const answer = await this.route(userId, `${request.method} ${area}`, path, url, body);
      return json(request.method === "POST" && path.length === 1 && path[0] === "messages" ? 201 : answer === undefined ? 204 : 200, answer);
    } catch (error) {
      if (!(error instanceof Refusal)) return void response.destroy();
      json(error.status, { detail: error.message, ...(error.code && { code: error.code }) });
    }
  }

  private async route(userId: string, asked: string, path: string[], url: URL, body: never): Promise<unknown> {
    const [kind = "", id = "", part = ""] = path;
    switch (`${asked}/${[kind, id && ":id", part].filter(Boolean).join("/")}`) {
      case "GET event-chats/": return this.read(userId);
      case "PATCH event-chats/": return this.changeRoom(body);
      case "GET event-chats/messages": return this.earlier(userId, Number(url.searchParams.get("before")));
      case "POST event-chats/messages": return this.send(userId, body);
      case "PATCH event-chats/messages/:id": return this.edit(userId, id, (body as { body: string }).body);
      case "DELETE event-chats/messages/:id": return this.remove(userId, id);
      case "PUT event-chats/messages/:id/reaction": return this.react(userId, id, (body as { emoji: string | null }).emoji);
      case "POST event-chats/messages/:id/report": return this.report(userId, id);
      case "POST event-chats/messages/:id/keep": return this.keep(userId, id);
      case "POST event-chats/typing": return this.typing(userId);
      case "PUT event-chats/read": return this.seen(userId, (body as { position: number }).position);
      case "PUT event-chats/people/:id/mute": return this.mute(id, (body as { muted: boolean }).muted);
      case "PUT event-chat-profile/": return this.takeProfile(userId, body);
      case `PUT event-chat-blocks/${kind}`: return this.block(userId, kind, true);
      case `DELETE event-chat-blocks/${kind}`: return this.block(userId, kind, false);
      default: throw new Refusal(404);
    }
  }

  private stream(userId: string, url: URL, response: ServerResponse): void {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const after = url.searchParams.get("after");
    const stop = this.listen(userId, after === null ? null : Number(after), (event) => void response.write(`data: ${JSON.stringify(event)}\n\n`), () => void response.destroy());
    response.on("close", stop);
  }
}
