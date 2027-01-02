import type {
  ApiEventChatEvent,
  ApiEventChatMessage,
  ApiEventChatReply,
  ApiEventChatReportReason,
  ApiEventChatResponse,
  ApiEventChatRoomUpdate,
  ApiEventChatSentResponse,
  ApiEventChatPerson,
} from "@/shared/generated";
import type { EventChatServer } from "@/features/event-chat/api/eventChat.api";
import {
  chatState,
  withJoined,
  withMessages,
  withNews,
  withPage,
  withRoom,
  withTyping,
  withoutBefore,
  type ChatState,
  type OutgoingMessage,
  type SendProblem,
} from "@/features/event-chat/lib/chatState";
import { controlBox } from "@/shared/config/controlBox";
import { isApiError } from "@/shared/services/apiClient";

/** How long the chat waits for what. Tests run it faster. */
const PACE = {
  /** Before the first try again, after each connection that held. Doubles with every try that fails. */
  retryMs: 300,
  longestRetryMs: 10_000,
  /** A connection that held this long was a good one. */
  heldMs: 5_000,
  /** A connection that has not begun by then never will. */
  beginMs: 10_000,
  /** Two missed signs of life and a bit: the connection is dead, whatever the browser says. */
  silentMs: controlBox.eventChats.pingMs * 2 + 5_000,
  /** Back from the background, a connection silent for this long is not worth waiting for. */
  staleMs: controlBox.eventChats.pingMs + 5_000,
  /** Away for longer than this, the page reads the newest messages anew: an account deleted meanwhile leaves no trace to catch up on. */
  awayMs: 60_000,
  /** A connection is missed for this long before the page says so. */
  lostMs: 1_500,
  /** A message that reaches nobody for this long, while the browser is online, waits for its writer. */
  giveUpMs: 60_000,
  /** What a full or slowed down chat asks to wait. */
  tooFastMs: 5_000,
  /** How often others are told that the reader still types. */
  typingMs: 3_000,
  /** Seen messages are reported together. */
  readMs: 800,
};

interface SessionOptions {
  /** When `response` was read. */
  readAtMs?: number;
  /** What an earlier page could not send. */
  outgoing?: readonly OutgoingMessage[];
  /** Keeps what has not arrived, so that it outlives the page. */
  keep?: (outgoing: readonly OutgoingMessage[]) => void;
  pace?: Partial<typeof PACE>;
}

const PROBLEMS: ReadonlySet<string> = new Set<SendProblem>([
  "over", "muted", "hosts_only", "name_needed", "links_too_early", "refused_word", "same_text_again",
]);

/** The server's reason for refusing what somebody wrote, or null when it gave none. */
export function problemOf(error: unknown): SendProblem | null {
  if (!isApiError(error) || error.status !== 400) return null;
  const code = (error.body as { code?: unknown } | null)?.code;
  return typeof code === "string" && PROBLEMS.has(code) ? (code as SendProblem) : null;
}

const statusOf = (error: unknown) => (isApiError(error) ? error.status : null);

/** Somewhere between half of it and all of it, so that the readers a release cut off do not all come back at once. */
const spread = (ms: number) => ms * (0.5 + Math.random() / 2);

/** `done` also when it will not be sent as it is. */
type Delivery = "done" | "too_fast" | "unreachable";

/**
 * One event's chat in this page: its connection, what has been said, and what
 * the reader wrote that has not arrived yet.
 *
 * Nothing is lost or doubled, whatever happens to the connection: a message
 * keeps the id it was given here however often it is sent, leaves the waiting
 * ones only once the server has it, and survives a reload; and every connection
 * names the last change it heard of and is told all that came after it.
 */
export class EventChatSession {
  private state: ChatState;
  private readonly listeners = new Set<() => void>();
  private readonly pace: typeof PACE;
  private readonly keep: NonNullable<SessionOptions["keep"]>;

  private watchers = 0;
  private connection: AbortController | null = null;
  private lastHeardMs: number;
  /** There is a reason to connect again at once. */
  private hurries = false;
  /** Everything is to be read anew, by the next connection that holds. */
  private startsOver = false;
  private listening = false;
  private sending = false;
  private sentAtMs = 0;
  private typedAtMs = 0;
  private readUntil = 0;

  private lostTimer: ReturnType<typeof setTimeout> | undefined;
  private readTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly waits = new Set<() => void>();

  constructor(
    private readonly server: EventChatServer,
    response: ApiEventChatResponse,
    { readAtMs = Date.now(), outgoing = [], keep = () => undefined, pace }: SessionOptions = {},
  ) {
    this.pace = { ...PACE, ...pace };
    this.keep = keep;
    this.lastHeardMs = readAtMs;
    this.state = chatState(response, outgoing);
    this.readUntil = response.viewer?.read_position ?? 0;
  }

  // ── What the page reads ───────────────────────────────────────────

  readonly getState = (): ChatState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** When the reader's last message arrived, for slow mode. */
  get lastSentMs(): number {
    return this.sentAtMs;
  }

  private set(state: ChatState): void {
    if (state === this.state) return;
    const outgoing = this.state.outgoing;
    this.state = state;
    if (state.outgoing !== outgoing) this.keep(state.outgoing);
    this.listeners.forEach((listener) => listener());
  }

  // ── The connection ────────────────────────────────────────────────

  /** Opens the connection for as long as somebody watches; the returned function ends that. */
  readonly watch = (): (() => void) => {
    this.watchers += 1;
    if (this.watchers === 1) {
      window.addEventListener("online", this.onOnline);
      window.addEventListener("offline", this.onOffline);
      window.addEventListener("pageshow", this.onReturn);
      document.addEventListener("visibilitychange", this.onReturn);
      this.begin();
    }
    return () => {
      this.watchers -= 1;
      if (this.watchers > 0) return;
      window.removeEventListener("online", this.onOnline);
      window.removeEventListener("offline", this.onOffline);
      window.removeEventListener("pageshow", this.onReturn);
      document.removeEventListener("visibilitychange", this.onReturn);
      this.reportRead();
      this.connection?.abort();
      this.wake();
    };
  };

  /** Connects and sends what waits; also again, once a sign-in that had run out is back. */
  begin(): void {
    this.set({ ...this.state, online: navigator.onLine, ended: null });
    this.hurries = true;
    void this.listen();
    this.resume();
  }

  /** Ends it for good as its writer signs out: nothing they wrote may go out under the next one's name. */
  end(): void {
    this.set({ ...this.state, outgoing: [], ended: "signed_out" });
    this.reconnect();
  }

  /** Nobody watches it and nothing is on its way, so nothing is lost when the page lets go of it. */
  get idle(): boolean {
    return this.watchers === 0 && !this.sending;
  }

  /** Goes on sending what waits, watched or not. */
  resume(): void {
    void this.flush();
  }

  private readonly onOnline = () => {
    this.set({ ...this.state, online: true });
    this.reconnect();
  };

  private readonly onOffline = () => {
    this.set({ ...this.state, online: false });
  };

  /** Back from the background, where a phone lets connections die without a word. */
  private readonly onReturn = () => {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - this.lastHeardMs > this.pace.staleMs) this.reconnect();
  };

  private reconnect(): void {
    this.hurries = true;
    this.connection?.abort();
    this.wake();
  }

  /** Reads everything anew, after a change that leaves old messages different for this reader alone. */
  private startOver(): void {
    this.startsOver = true;
    this.reconnect();
  }

  private async listen(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    let failures = 0;
    while (this.watchers > 0 && !this.state.ended) {
      const startedMs = Date.now();
      this.hurries = false;
      this.noteLost();
      await this.connect();
      failures = this.lastHeardMs - startedMs > this.pace.heldMs ? 0 : failures + 1;
      if (this.hurries || this.watchers === 0 || this.state.ended) continue;
      this.noteLost();
      await this.wait(spread(Math.min(this.pace.retryMs * 2 ** Math.max(0, failures - 1), this.pace.longestRetryMs)));
    }
    clearTimeout(this.lostTimer);
    this.lostTimer = undefined;
    this.listening = false;
  }

  /** One connection, from its beginning to its end. */
  private async connect(): Promise<void> {
    const connection = new AbortController();
    this.connection = connection;
    const anew = this.startsOver || Date.now() - this.lastHeardMs > this.pace.awayMs;
    let silence = setTimeout(() => connection.abort(), this.pace.beginMs);
    try {
      await this.server.listen(anew ? null : this.state.heard, connection.signal, (event) => {
        // What was already on its way when this connection was given up belongs to the next one.
        if (connection.signal.aborted) return;
        this.lastHeardMs = Date.now();
        clearTimeout(silence);
        silence = setTimeout(() => connection.abort(), this.pace.silentMs);
        this.hear(event);
      });
    } catch (error) {
      if (!connection.signal.aborted) this.noteEnd(error);
    } finally {
      clearTimeout(silence);
    }
  }

  private hear(event: ApiEventChatEvent): void {
    switch (event.type) {
      case "joined":
        clearTimeout(this.lostTimer);
        this.lostTimer = undefined;
        this.set(withJoined(this.state, event));
        if (event.fresh) {
          this.startsOver = false;
          void this.readAgain(event.messages[0]?.position ?? 0);
        }
        // What the server knows was seen; a report of more can have got lost.
        this.readUntil = event.viewer?.read_position ?? 0;
        this.reportRead();
        // Whoever can be heard can be reached.
        this.wake();
        return;
      case "messages":
        this.set(withNews(this.state, event.messages, event.message_count));
        return;
      case "typing": {
        const person = { id: event.person_id, name: event.name };
        this.set(withTyping(this.state, person));
        clearTimeout(this.typingTimers.get(person.id));
        this.typingTimers.set(person.id, setTimeout(() => {
          this.typingTimers.delete(person.id);
          this.set({ ...this.state, typing: this.state.typing.filter(({ id }) => id !== person.id) });
        }, controlBox.eventChats.typingMs));
        return;
      }
      case "room":
        this.set(withRoom(this.state, event));
        return;
      case "ping":
    }
  }

  private noteLost(): void {
    if (this.state.link === "live") this.set({ ...this.state, link: "joining", typing: [] });
    this.lostTimer ??= setTimeout(() => {
      this.lostTimer = undefined;
      if (this.state.link === "joining" && this.watchers > 0) this.set({ ...this.state, link: "lost" });
    }, this.pace.lostMs);
  }

  /** Two answers mean that trying again changes nothing. */
  private noteEnd(error: unknown): void {
    const status = statusOf(error);
    if (status === 404) this.set({ ...this.state, ended: "missing" });
    if (status === 401) this.set({ ...this.state, ended: "signed_out" });
  }

  /** Waits that long, or until `wake`. */
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waits.add(done);
    });
  }

  private wake(): void {
    [...this.waits].forEach((done) => done());
  }

  // ── Writing ───────────────────────────────────────────────────────

  /** Puts a message on the page at once and sends it, now or as soon as somebody can be reached. */
  send(body: string, reply: ApiEventChatReply | null): void {
    const message: OutgoingMessage = {
      id: crypto.randomUUID(), body, reply, writtenAt: new Date().toISOString(), problem: null,
    };
    this.typedAtMs = 0;
    this.set({ ...this.state, outgoing: [...this.state.outgoing, message] });
    void this.flush();
  }

  retry(id: string): void {
    this.changeOutgoing(id, { problem: null });
    void this.flush();
  }

  discard(id: string): void {
    this.set({ ...this.state, outgoing: this.state.outgoing.filter((message) => message.id !== id) });
  }

  private changeOutgoing(id: string, change: Partial<OutgoingMessage>): void {
    this.set({
      ...this.state,
      outgoing: this.state.outgoing.map((message) => (message.id === id ? { ...message, ...change } : message)),
    });
  }

  /** Sends what waits, one after the other, so that it arrives in the order it was written. */
  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    let unreachableSinceMs: number | null = null;
    let failures = 0;
    for (;;) {
      const next = this.state.outgoing.find(({ problem }) => problem === null);
      if (!next || this.state.ended) break;
      const outcome = await this.deliverOrHear(next);
      if (outcome === "done") {
        unreachableSinceMs = null;
        failures = 0;
        continue;
      }
      if (outcome === "too_fast") {
        await this.wait(Math.max(this.pace.tooFastMs, this.state.room.slow_seconds * 1000));
        continue;
      }
      // Offline it waits for as long as that takes, and the page says so.
      if (!navigator.onLine) unreachableSinceMs = null;
      else unreachableSinceMs ??= Date.now();
      if (unreachableSinceMs !== null && Date.now() - unreachableSinceMs > this.pace.giveUpMs) {
        unreachableSinceMs = null;
        this.changeOutgoing(next.id, { problem: "unreachable" });
        continue;
      }
      failures += 1;
      await this.wait(spread(Math.min(this.pace.retryMs * 2 ** failures, this.pace.longestRetryMs)));
    }
    this.sending = false;
    // The store lets go of a closed chat once nothing of it is on its way.
    this.listeners.forEach((listener) => listener());
  }

  private isWaiting(id: string): boolean {
    return this.state.outgoing.some((message) => message.id === id);
  }

  /** The connection can bring the message before its answer comes, or when the answer got lost. */
  private async deliverOrHear(message: OutgoingMessage): Promise<Delivery> {
    let stop = () => {};
    const heard = new Promise<Delivery>((resolve) => {
      stop = this.subscribe(() => {
        if (!this.isWaiting(message.id)) resolve("done");
      });
    });
    const outcome = await Promise.race([this.deliver(message), heard]);
    stop();
    if (!this.isWaiting(message.id)) this.sentAtMs = Date.now();
    return outcome;
  }

  private async deliver(message: OutgoingMessage): Promise<Delivery> {
    try {
      this.confirm(await this.server.send({ id: message.id, body: message.body, replyTo: message.reply?.id ?? null }));
      return "done";
    } catch (error) {
      if (!this.isWaiting(message.id)) return "done";
      const problem = problemOf(error);
      const status = statusOf(error);
      if (problem) this.changeOutgoing(message.id, { problem });
      else if (status === 401 || status === 404) this.noteEnd(error);
      else if (status === 409) this.changeOutgoing(message.id, { id: crypto.randomUUID() });
      else if (status === 429) return "too_fast";
      else if (status !== null && status < 500) this.changeOutgoing(message.id, { problem: "unreachable" });
      else return "unreachable";
      return "done";
    }
  }

  private confirm({ message, offer_help: offersHelp }: ApiEventChatSentResponse): void {
    const state = withMessages(this.state, [message]);
    this.set(offersHelp ? { ...state, offersHelp } : state);
  }

  closeHelp(): void {
    this.set({ ...this.state, offersHelp: false });
  }

  /** Called with every change of the text box. */
  typed(): void {
    if (Date.now() - this.typedAtMs < this.pace.typingMs || !this.state.viewer?.person || this.state.link !== "live") return;
    this.typedAtMs = Date.now();
    // Nobody misses it.
    this.server.typing().catch(() => undefined);
  }

  // ── Changing what is there ────────────────────────────────────────

  /**
   * Shows a change at once, and takes it back if the server does not agree.
   * Rejects with what went wrong, for the page to say.
   */
  private async change(
    id: string,
    draft: (message: ApiEventChatMessage) => ApiEventChatMessage,
    ask: () => Promise<ApiEventChatMessage | ApiEventChatSentResponse>,
  ): Promise<void> {
    // One that the page let go of meanwhile is still there to change.
    const before = this.state.messages.find((message) => message.id === id);
    const shown = before && draft(before);
    const put = (from: ApiEventChatMessage | undefined, to: ApiEventChatMessage | undefined) => {
      if (from && to) this.set({ ...this.state, messages: this.state.messages.map((message) => (message === from ? to : message)) });
    };
    put(before, shown);
    try {
      const answer = await ask();
      if ("offer_help" in answer) this.confirm(answer);
      else this.set(withMessages(this.state, [answer]));
    } catch (error) {
      put(shown, before);
      throw error;
    }
  }

  edit(id: string, body: string): Promise<void> {
    return this.change(
      id,
      (message) => ({ ...message, body, edited_at: new Date().toISOString() }),
      () => this.server.edit(id, body),
    );
  }

  /** Deletes the reader's own message, or removes somebody else's. */
  remove(id: string): Promise<void> {
    return this.change(
      id,
      (message) => ({ ...message, state: message.mine ? "deleted" : "removed", body: null, reply: null, reactions: [] }),
      () => this.server.remove(id),
    );
  }

  /** Each reader has one reaction to a message; the same one again takes it back. */
  react(id: string, emoji: string): Promise<void> {
    const mine = this.state.messages.find((message) => message.id === id)?.reactions.find((reaction) => reaction.mine)?.emoji;
    const wanted = mine === emoji ? null : emoji;
    return this.change(
      id,
      (message) => ({ ...message, reactions: reacted(message.reactions, mine ?? null, wanted) }),
      () => this.server.react(id, wanted),
    );
  }

  report(id: string, reason: ApiEventChatReportReason): Promise<void> {
    return this.change(id, (message) => ({ ...message, state: "reported", body: null, reactions: [] }), () => this.server.report(id, reason));
  }

  /** What was reported is fine and comes back for everybody. */
  async approve(id: string): Promise<void> {
    const kept = await this.server.keep(id);
    this.set(withMessages(this.state, [kept]));
  }

  async loadEarlier(): Promise<void> {
    const first = this.state.messages[0];
    if (first) await this.readBefore(first.position);
  }

  /** Reads the page before a place, and says where it begins. */
  private async readBefore(before: number): Promise<number> {
    const page = await this.server.earlier(before);
    const first = this.state.messages[0];
    // Everything can have been read anew meanwhile: then this page may no longer meet what is held.
    if (first && first.position <= before) this.set(withPage(this.state, page, before));
    return page.messages[0]?.position ?? 0;
  }

  /** Reads what is held before a place again, page by page. What cannot be read goes, since it may have changed. */
  private async readAgain(before: number): Promise<void> {
    let from = before;
    try {
      while (from > (this.state.messages[0]?.position ?? from)) from = await this.readBefore(from);
    } catch {
      this.set(withoutBefore(this.state, from));
    }
  }

  // ── The people in it ──────────────────────────────────────────────

  async block(personId: string, blocked: boolean): Promise<void> {
    await this.server.block(personId, blocked);
    this.startOver();
  }

  mute(personId: string, muted: boolean): Promise<void> {
    return this.server.mute(personId, muted);
  }

  changeRoom(room: ApiEventChatRoomUpdate): Promise<void> {
    return this.server.change(room);
  }

  /** The reader's name as they just saved it, and with it whatever waited for one. */
  takeName(person: ApiEventChatPerson): void {
    const { viewer } = this.state;
    if (!viewer) return;
    const renamed = viewer.person !== null;
    this.set({
      ...this.state,
      viewer: { ...viewer, person },
      outgoing: this.state.outgoing.map((message) => (message.problem === "name_needed" ? { ...message, problem: null } : message)),
    });
    void this.flush();
    if (renamed) this.startOver();
    // The open connection takes them for somebody without a name.
    else this.reconnect();
  }

  /** The reader has seen everything up to this place. */
  seen(position: number): void {
    const { viewer } = this.state;
    if (!viewer || position <= viewer.read_position) return;
    this.set({ ...this.state, viewer: { ...viewer, read_position: position } });
    this.readTimer ??= setTimeout(() => this.reportRead(), this.pace.readMs);
  }

  private reportRead(): void {
    clearTimeout(this.readTimer);
    this.readTimer = undefined;
    const position = this.state.viewer?.read_position ?? 0;
    if (position <= this.readUntil || this.state.ended) return;
    this.readUntil = position;
    // The next connection says it again.
    this.server.read(position).catch(() => undefined);
  }
}

function reacted(reactions: ApiEventChatMessage["reactions"], from: string | null, to: string | null) {
  const less = reactions
    .map((reaction) => (reaction.emoji === from ? { ...reaction, count: reaction.count - 1, mine: false } : reaction))
    .filter(({ count }) => count > 0);
  if (to === null) return less;
  return less.some(({ emoji }) => emoji === to)
    ? less.map((reaction) => (reaction.emoji === to ? { ...reaction, count: reaction.count + 1, mine: true } : reaction))
    : [...less, { emoji: to, count: 1, mine: true }];
}
