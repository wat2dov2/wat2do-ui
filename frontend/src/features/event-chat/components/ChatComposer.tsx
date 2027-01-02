import type { ReactNode, Ref } from "react";
import { Pencil, Reply, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { controlBox } from "@/shared/config/controlBox";
import type { OutgoingMessage } from "@/features/event-chat/lib/chatState";
import type { ApiEventChatMessage, ApiEventChatReply } from "@/shared/generated";
import { Button } from "@/shared/ui/button";
import { MessageBox } from "@/shared/ui/message-box";

/** A new message, or an answer to one. */
interface Draft {
  body: string;
  reply: ApiEventChatReply | null;
}

/** What is in the text box: a draft, or one of the reader's own messages again. */
export interface Writing extends Draft {
  editing: ApiEventChatMessage | OutgoingMessage | null;
  /** The draft that was in it before, which comes back. */
  setAside: Draft | null;
}

/** The text box once its words are sent or given up. */
export function writingBefore({ setAside }: Writing): Writing {
  return { ...(setAside ?? { body: "", reply: null }), editing: null, setAside: null };
}

/** The characters that are left are only said once they run out. */
const FEW_LEFT = 100;

/** What the words in the box belong to, over it, with the way out of it. */
function WritingAbout({ icon, title, words, closeLabel, onClose }: {
  icon: ReactNode;
  title: string;
  words: string | null;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <div className="mb-1.5 flex items-center gap-2.5 ps-3 text-[13px]/snug text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0">
      {icon}
      <div className="min-w-0 flex-1">
        <p dir="auto" className="truncate font-semibold text-foreground">{title}</p>
        {words ? <p dir="auto" className="truncate">{words}</p> : null}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={closeLabel} onClick={onClose}><X /></Button>
    </div>
  );
}

/** Where the reader writes. */
export function ChatComposer({ writing, onChange, onCancel, onSend, canSend, isFirst, textRef }: {
  writing: Writing;
  onChange: (body: string) => void;
  /** Leaves the answer or the edit. */
  onCancel: () => void;
  onSend: () => void;
  canSend: boolean;
  /** Nobody has written yet. */
  isFirst: boolean;
  textRef: Ref<HTMLTextAreaElement>;
}) {
  const { t } = useTranslation();
  const { body, reply, editing } = writing;
  const left = controlBox.eventChats.maximumBodyLength - body.length;
  return (
    <div className="px-3">
      {editing ? (
        <WritingAbout icon={<Pencil />} title={t("eventChat.compose.editing")} words={editing.body} closeLabel={t("common.cancel")} onClose={onCancel} />
      ) : reply ? (
        <WritingAbout
          icon={<Reply className="rtl:-scale-x-100" />}
          title={t("eventChat.compose.replying", { name: reply.name })}
          words={reply.body}
          closeLabel={t("common.cancel")}
          onClose={onCancel}
        />
      ) : null}
      <MessageBox
        textRef={textRef}
        value={body}
        onChange={onChange}
        onSend={onSend}
        canSend={canSend}
        label={t(isFirst ? "eventChat.compose.ask" : "eventChat.compose.write")}
        sendLabel={t(editing && "position" in editing ? "eventChat.compose.save" : "eventChat.compose.send")}
        maxLength={controlBox.eventChats.maximumBodyLength}
      />
      {left <= FEW_LEFT ? (
        <p className="pt-1 pe-3 text-end text-xs text-muted-foreground tabular-nums">{t("eventChat.compose.left", { count: left })}</p>
      ) : null}
      {/* A screen reader hears why typing stops, not of every character before. */}
      <span role="status" className="sr-only">{left <= 0 ? t("eventChat.compose.left", { count: 0 }) : null}</span>
    </div>
  );
}
