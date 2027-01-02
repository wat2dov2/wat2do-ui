import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useChat } from "@/features/event-chat/components/ChatContext";
import { ChatPage } from "@/features/event-chat/components/ChatPage";
import { chatToast } from "@/features/event-chat/lib/chatToast";
import type { ApiEventChatMessage, ApiEventChatReportReason } from "@/shared/generated";
import { LoadingButton } from "@/shared/ui/loading-button";
import { RadioOptionGroup } from "@/shared/ui/radio-option-group";
import { SwitchField } from "@/shared/ui/switch-field";

const REASONS: ApiEventChatReportReason[] = ["harassment", "sexual", "spam", "danger", "other"];

/** Why a message should be looked at. It is gone for who reports it at once. */
export function ChatReport({ message, onDone }: { message: ApiEventChatMessage; onDone: () => void }) {
  const { t } = useTranslation();
  const { session, failed } = useChat();
  const [reason, setReason] = useState<ApiEventChatReportReason | null>(null);
  const [blocks, setBlocks] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const { author } = message;

  async function send() {
    if (!reason) return;
    setIsSending(true);
    try {
      await session.report(message.id, reason);
      if (blocks && author) await session.block(author.id, true);
      chatToast(t("eventChat.report.thanks"));
      onDone();
    } catch (error) {
      failed(error);
      setIsSending(false);
    }
  }

  return (
    <ChatPage>
      <blockquote dir="auto" className="line-clamp-4 border-s-2 border-border ps-3 text-sm wrap-anywhere text-muted-foreground">{message.body}</blockquote>
      <RadioOptionGroup
        name="chat-report-reason"
        options={REASONS.map((value) => ({ value, label: t(`eventChat.report.${value}`) }))}
        value={reason}
        onChange={(value) => setReason(value)}
      />
      {author ? <SwitchField id="chat-report-block" label={t("eventChat.report.alsoBlock", { name: author.name })} checked={blocks} onCheckedChange={setBlocks} /> : null}
      <LoadingButton size="lg" disabled={!reason} isLoading={isSending} loadingText={t("common.submitting")} onClick={() => void send()}>
        {t("common.report")}
      </LoadingButton>
    </ChatPage>
  );
}
