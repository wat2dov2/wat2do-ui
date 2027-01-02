import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, Settings2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { fetchProfileAPI } from "@/features/auth/api/auth.api";
import { rememberPendingAction, useSignupPromptStore } from "@/features/auth/store/signupPrompt.store";
import { ChatComposer, writingBefore, type Writing } from "@/features/event-chat/components/ChatComposer";
import { ChatContext, type ChatActions } from "@/features/event-chat/components/ChatContext";
import { ChatHelpCard } from "@/features/event-chat/components/ChatHelpCard";
import { ChatMessageList, type ChatMessageListHandle } from "@/features/event-chat/components/ChatMessageList";
import { ChatNameForm } from "@/features/event-chat/components/ChatNameForm";
import { ChatNotice } from "@/features/event-chat/components/ChatNotice";
import { ChatReport } from "@/features/event-chat/components/ChatReport";
import { ChatSettings } from "@/features/event-chat/components/ChatSettings";
import { ChatStatusLine } from "@/features/event-chat/components/ChatStatusLine";
import { useOpenChat } from "@/features/event-chat/hooks/useEventChat";
import { useSlowMode } from "@/features/event-chat/hooks/useSlowMode";
import { problemOf } from "@/features/event-chat/lib/chatSession";
import type { ChatState } from "@/features/event-chat/lib/chatState";
import { chatToast } from "@/features/event-chat/lib/chatToast";
import { openQuestions } from "@/features/event-chat/lib/openQuestions";
import { keepChatDraft, readChatDraft } from "@/features/event-chat/store/chatSessions.store";
import type { ApiEventChatMessage, ApiEventChatReply, ApiEventChatResponse } from "@/shared/generated";
import { COARSE_POINTER_MEDIA } from "@/shared/hooks/useCoarsePointer";
import { useHeightOverKeyboard, useKeyboardCover } from "@/shared/hooks/useKeyboardCover";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Stack } from "@/shared/layout";
import { isApiError } from "@/shared/services/apiClient";
import type { Event } from "@/shared/types";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { DrawerContentNodeContext } from "@/shared/ui/drawer-portal-context";
import { formatOccurrence, getPrimaryOccurrence, hasEventEnded } from "@/shared/utils/date";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

/** What a phone keeps of the page above the panel while its keyboard is open. */
const TOP_STRIP_PX = 12;

type View = { kind: "talk" } | { kind: "settings" } | { kind: "report"; message: ApiEventChatMessage };
type Question = { kind: "remove" | "block"; message: ApiEventChatMessage };

interface EventChatProps {
  event: Event;
  userId: string;
  /** The chat as the event's page read it, which is on screen from the first frame. */
  response: ApiEventChatResponse;
  readAtMs: number;
  /** A question that was pressed, for the text box to begin with; null for what was left in it. */
  start: string | null;
}

/** The title over a chat: the event, when and where it is, and the way to the settings and out. */
function PanelHeader({ title, details, onBack, onSettings, onClose }: {
  title: string;
  details: string | null;
  onBack: (() => void) | null;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-15.5 shrink-0 items-center gap-1 border-b border-border py-2 ps-4 pe-2">
      {onBack ? <Button variant="ghost" size="icon" className="-ms-2.5" aria-label={t("common.back")} onClick={onBack}><ArrowLeft /></Button> : null}
      <div className="min-w-0 flex-1">
        {/* A title in another script runs its own way but starts where the line under it does. */}
        <DialogTitle dir="auto" className="truncate text-left text-base/snug rtl:text-right">{title}</DialogTitle>
        <DialogDescription className={details ? "truncate text-[13px]/snug" : "sr-only"}>{details ?? t("eventChat.title")}</DialogDescription>
      </div>
      {onBack ? null : <Button variant="ghost" size="icon" aria-label={t("eventChat.settings.title")} onClick={onSettings}><Settings2 /></Button>}
      <Button variant="ghost" size="icon" aria-label={t("common.close")} onClick={onClose}><X /></Button>
    </div>
  );
}

/** Why nobody, or not this reader, can write; null when they can. */
function closedReason({ room, viewer, ended }: ChatState): "over" | "muted" | "hosts_only" | "signed_out" | "missing" | null {
  if (ended) return ended;
  if (room.over) return "over";
  if (viewer?.muted) return "muted";
  if (room.hosts_only && viewer?.role === "person") return "hosts_only";
  return null;
}

function OpenChat({ event, userId, response, readAtMs, start, panel, onClose }: EventChatProps & {
  panel: HTMLElement | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const openSignup = useSignupPromptStore((store) => store.open);
  const { session, state } = useOpenChat(event.id, userId, response, readAtMs);
  const [view, setView] = useState<View>({ kind: "talk" });
  // What was asked last stays after it was answered, so that the dialog closes with the words it had.
  const [question, setQuestion] = useState<Question | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [asksName, setAsksName] = useState(false);
  const [writing, setWriting] = useState<Writing>(() => {
    const draft = { body: readChatDraft(event.id, userId), reply: null };
    return start === null ? { ...draft, editing: null, setAside: null } : { body: start, reply: null, editing: null, setAside: draft.body ? draft : null };
  });
  const textBox = useRef<HTMLTextAreaElement>(null);
  const list = useRef<ChatMessageListHandle>(null);

  const { room, viewer, messages, outgoing, offersHelp } = state;
  const closed = closedReason(state);
  const slowSeconds = useSlowMode(session, state);
  const locale = i18n.language;
  const timeZone = getSchoolTimezone(event.school);
  const occurrence = getPrimaryOccurrence(event);
  const details = [occurrence && formatOccurrence({ dtstart_utc: occurrence.dtstart_utc }, timeZone, locale), event.location].filter(Boolean).join(" \u00b7 ");

  // A question nobody added a word to is there to press again.
  const draft = (writing.setAside ?? writing).body;
  useEffect(() => keepChatDraft(event.id, userId, draft === start ? "" : draft), [event.id, userId, draft, start]);

  // A computer's text box is ready at once; on a phone that would raise the keyboard over what there is to read.
  useEffect(() => {
    if (!window.matchMedia(COARSE_POINTER_MEDIA).matches) textBox.current?.focus();
  }, []);

  const failed = useCallback((error: unknown) => {
    const problem = problemOf(error);
    chatToast(t(problem ? `eventChat.problems.${problem}` : "eventChat.failed"), "destructive");
  }, [t]);

  const focusText = useCallback(() => textBox.current?.focus(), []);
  const write = useCallback((change: (held: Writing) => Writing) => {
    setWriting(change);
    // A phone raises its keyboard only for the press itself.
    focusText();
  }, [focusText]);
  /** Opens one of the reader's own messages with these words for it. */
  const reopen = useCallback((message: NonNullable<Writing["editing"]>, words: string) => write(({ body, reply, setAside }) => (
    { body: words, reply: null, editing: message, setAside: setAside ?? { body, reply } }
  )), [write]);

  const ask = useCallback((next: Question) => {
    setQuestion(next);
    setIsAsking(true);
  }, []);

  const actions = useMemo<ChatActions>(() => ({
    reply: ({ id, position, author, body }) => write((held) => (
      { ...(held.editing ? writingBefore(held) : held), reply: { id, position, name: author?.name ?? null, body } }
    )),
    edit: (message) => reopen(message, message.body ?? ""),
    remove: (message) => ask({ kind: "remove", message }),
    block: (message) => ask({ kind: "block", message }),
    report: (message) => setView({ kind: "report", message }),
    focusText,
    jumpTo: (reply: ApiEventChatReply) => void list.current?.show(reply.id),
    failed,
  }), [write, reopen, ask, focusText, failed]);

  const role = viewer?.role ?? "person";
  const mutedPeople = viewer?.muted_people;
  const canWrite = closed === null;
  const context = useMemo(() => {
    const time = dateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
    return { ...actions, session, role, canWrite, mutedPeople: mutedPeople ?? [], formatTime: (at: string) => time.format(new Date(at)) };
  }, [actions, session, role, canWrite, mutedPeople, locale]);

  const words = writing.body.trim();
  const { editing } = writing;
  /** One that was refused goes as a new message does. */
  const isSent = editing !== null && "position" in editing;
  const canSend = words !== "" && (isSent ? words !== editing.body : slowSeconds === 0);

  const send = () => {
    if (isSent) {
      setWriting(writingBefore);
      session.edit(editing.id, words).catch((error: unknown) => {
        failed(error);
        reopen(editing, words);
      });
      return;
    }
    if (!viewer?.person) {
      setAsksName(true);
      return;
    }
    if (editing) session.discard(editing.id);
    session.send(words, (editing ?? writing).reply);
    setWriting(writingBefore);
  };

  /** Asks who is signed in, which tells the whole site when nobody is; then the sign-in opens, and after it the chat. */
  const signInAgain = () => void fetchProfileAPI().then(
    () => session.begin(),
    (error: unknown) => {
      if (!isApiError(error) || error.status !== 401) return failed(error);
      rememberPendingAction({ kind: "openChat", eventId: event.id });
      openSignup({ reason: "account" });
    },
  );

  const confirm = () => {
    if (!question || !isAsking) return;
    const { kind, message } = question;
    setIsAsking(false);
    const done = kind === "remove" ? session.remove(message.id) : message.author ? session.block(message.author.id, true) : Promise.resolve();
    done.catch(failed);
  };

  const isFirst = messages.length === 0 && outgoing.length === 0;
  const viewTitle = { talk: event.title, settings: t("eventChat.settings.title"), report: t("eventChat.report.title") }[view.kind];
  // The day itself: "tomorrow" says nothing of a time that no longer counts.
  const formatMoment = (at: string) => dateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(new Date(at));
  const formatDay = (at: string) => dateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", timeZone }).format(new Date(at));
  const covered = view.kind !== "talk";

  return (
    // Menus open inside the panel: in the drawer behind it, which would otherwise hold them, they would be covered.
    <DrawerContentNodeContext.Provider value={panel}>
      <ChatContext.Provider value={context}>
        <PanelHeader
          title={viewTitle}
          details={view.kind === "talk" ? details || null : null}
          onBack={view.kind === "talk" ? null : () => setView({ kind: "talk" })}
          onSettings={() => setView({ kind: "settings" })}
          onClose={onClose}
        />
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* React 18 has no `inert` prop, so the attribute is set on the element directly. */}
          <div ref={(node) => void node?.toggleAttribute("inert", covered)} className="flex min-h-0 flex-1 flex-col">
            <ChatNotice room={room} ended={hasEventEnded(event, pageClock())} formatMoment={formatMoment} formatDay={formatDay} />
            <ChatMessageList
              handle={list}
              state={state}
              covered={covered}
              empty={<NobodyYet hostHere={room.host_here} closed={!canWrite} />}
            />
            <div className="shrink-0 pb-[max(--spacing(3),env(safe-area-inset-bottom))]">
              <ChatStatusLine state={state} note={slowSeconds > 0 && canWrite ? t("eventChat.status.slow", { count: slowSeconds }) : null} />
              {offersHelp ? <ChatHelpCard onClose={() => session.closeHelp()} /> : null}
              {closed ? (
                <ClosedComposer>
                  {t(`eventChat.closed.${closed}`)}
                  {closed === "signed_out" ? <Button size="sm" onClick={signInAgain}>{t("eventChat.signIn")}</Button> : null}
                </ClosedComposer>
              ) : asksName && viewer && !viewer.person ? (
                <div className="px-4 pt-1">
                  <p className="mb-3 text-base font-semibold">{t("eventChat.name.title")}</p>
                  <ChatNameForm
                    viewer={viewer}
                    message={words}
                    autoFocus
                    saveLabel={t("eventChat.name.saveAndSend")}
                    onSaved={() => {
                      session.send(words, writing.reply);
                      // The text box is back before it gets the focus.
                      flushSync(() => {
                        setAsksName(false);
                        setWriting(writingBefore);
                      });
                      focusText();
                    }}
                  />
                </div>
              ) : (
                <>
                  {isFirst && words === "" ? (
                    <Stack direction="horizontal" gap={2} wrap className="px-3 pb-2.5">
                      {openQuestions(event, pageClock()).map((key) => (
                        <Button key={key} variant="outline" size="question" onClick={(press) => {
                          // A laptop's press would take the focus back from the text box.
                          press.preventDefault();
                          write((held) => ({ ...held, body: t(`eventChat.questions.${key}`) }));
                        }}>
                          {t(`eventChat.questions.${key}`)}
                        </Button>
                      ))}
                    </Stack>
                  ) : null}
                  <ChatComposer
                    textRef={textBox}
                    writing={writing}
                    isFirst={isFirst}
                    canSend={canSend}
                    onChange={(body) => {
                      setWriting((held) => ({ ...held, body }));
                      if (body !== "" && !editing) session.typed();
                    }}
                    onCancel={() => setWriting((held) => held.editing ? writingBefore(held) : { ...held, reply: null })}
                    onSend={send}
                  />
                </>
              )}
            </div>
          </div>
          {view.kind === "settings" ? <ChatSettings state={state} onDone={() => setView({ kind: "talk" })} /> : null}
          {view.kind === "report" ? <ChatReport message={view.message} onDone={() => setView({ kind: "talk" })} /> : null}
        </div>
        <ConfirmDialog
          isOpen={isAsking}
          onClose={() => setIsAsking(false)}
          onConfirm={confirm}
          onCloseAutoFocus={(event) => {
            // The message's menu, which asked, can be gone with what it was for.
            event.preventDefault();
            list.current?.focus();
          }}
          {...confirmWords(question, t)}
        />
      </ChatContext.Provider>
    </DrawerContentNodeContext.Provider>
  );
}

function confirmWords(question: Question | null, t: ReturnType<typeof useTranslation>["t"]) {
  if (question?.kind === "block") {
    const name = question.message.author?.name ?? "";
    return { title: t("eventChat.confirm.blockTitle", { name }), description: t("eventChat.confirm.blockText"), confirmLabel: t("eventChat.confirm.block") };
  }
  return question?.message.mine === false
    ? { title: t("eventChat.confirm.removeTitle"), description: t("eventChat.confirm.removeText"), confirmLabel: t("eventChat.confirm.remove") }
    : { title: t("eventChat.confirm.deleteTitle"), description: t("eventChat.confirm.deleteText") };
}

/** A chat before its first message: what will become of one. */
function NobodyYet({ hostHere, closed }: { hostHere: boolean; closed: boolean }) {
  const { t } = useTranslation();
  return (
    <Stack gap={1} align="center" className="my-auto px-6 py-8 text-center text-balance">
      <p className="text-base font-semibold">{t("eventChat.empty.title")}</p>
      {closed ? null : (
        <p className="text-sm text-muted-foreground">
          {t("eventChat.empty.stays")}{hostHere ? ` ${t("eventChat.empty.host")}` : null}
        </p>
      )}
    </Stack>
  );
}

/** Stands where the text box was. */
function ClosedComposer({ children }: { children: ReactNode }) {
  return <p role="status" className="mx-3 flex min-h-12 items-center justify-between gap-3 rounded-3xl bg-secondary px-4 py-2 text-sm text-muted-foreground">{children}</p>;
}

/**
 * An event's chat: almost the whole screen of a phone, over the page's end on a
 * computer. Over a phone's keyboard it takes what the keyboard leaves.
 */
export function EventChatPanel({ open, onClose, returnsFocusTo, ...chat }: EventChatProps & {
  open: boolean;
  onClose: () => void;
  /** What was pressed to open it, for who goes on with the keyboard. */
  returnsFocusTo: RefObject<HTMLElement | null>;
}) {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const keyboardCover = useKeyboardCover();
  const heightLeft = useHeightOverKeyboard();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        variant="side"
        showCloseButton={false}
        data-chat=""
        onOpenAutoFocus={(event) => {
          // The panel itself and none of its buttons, which would say what it is for.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnsFocusTo.current?.focus({ preventScroll: true });
        }}
        style={heightLeft === null ? undefined : { bottom: keyboardCover, height: heightLeft - TOP_STRIP_PX }}
      >
        <div ref={setPanel} className="flex min-h-0 flex-1 flex-col">
          <OpenChat {...chat} panel={panel} onClose={onClose} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
