import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useChat } from "@/features/event-chat/components/ChatContext";
import { ChatNameForm } from "@/features/event-chat/components/ChatNameForm";
import { ChatPage } from "@/features/event-chat/components/ChatPage";
import type { ChatState } from "@/features/event-chat/lib/chatState";
import { chatToast } from "@/features/event-chat/lib/chatToast";
import { controlBox } from "@/shared/config/controlBox";
import type { ApiEventChatPerson, ApiEventChatRoomUpdate } from "@/shared/generated";
import { Section, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import { SwitchField } from "@/shared/ui/switch-field";

const { slowModeSeconds, deletedDaysAfterEnd } = controlBox.eventChats;

/** How the chat runs, for who hosts it. Each press counts at once. */
function HostControls({ state: { room } }: { state: ChatState }) {
  const { t } = useTranslation();
  const { session, failed } = useChat();
  const [asked, setAsked] = useState<ApiEventChatRoomUpdate | null>(null);
  const { slow_seconds: slowSeconds, hosts_only: hostsOnly } = asked ?? room;

  const change = async (update: Partial<ApiEventChatRoomUpdate>) => {
    setAsked({ slow_seconds: slowSeconds, hosts_only: hostsOnly, ...update });
    try {
      await session.changeRoom({ slow_seconds: slowSeconds, hosts_only: hostsOnly, ...update });
    } catch (error) {
      setAsked(null);
      failed(error);
    }
  };

  return (
    <Section variant="divided" title={t("eventChat.settings.host")}>
      <Stack gap={5}>
        <div>
          <p id="chat-slow-mode" className="text-sm font-medium">{t("eventChat.settings.slow")}</p>
          <p className="mb-2 text-sm text-muted-foreground">{t("eventChat.settings.slowNote")}</p>
          <div role="group" aria-labelledby="chat-slow-mode" className="flex gap-2">
            {slowModeSeconds.map((seconds) => (
              <Button
                key={seconds}
                variant={seconds === slowSeconds ? "primary" : "outline"}
                size="sm"
                aria-pressed={seconds === slowSeconds}
                className="flex-1"
                onClick={() => void change({ slow_seconds: seconds })}
              >
                {seconds === 0 ? t("eventChat.settings.slowOff") : t("eventChat.settings.seconds", { count: seconds })}
              </Button>
            ))}
          </div>
        </div>
        <SwitchField
          id="chat-hosts-only"
          label={t("eventChat.settings.hostsOnly")}
          checked={hostsOnly}
          onCheckedChange={(checked) => void change({ hosts_only: checked })}
        />
      </Stack>
    </Section>
  );
}

/** People with one press each to let them back in. */
function People({ title, people, action, onPress }: {
  title: string;
  people: readonly Pick<ApiEventChatPerson, "id" | "name">[];
  action: string;
  onPress: (id: string) => void;
}) {
  if (people.length === 0) return null;
  return (
    <Section variant="divided" title={title}>
      <ul className="space-y-2">
        {people.map(({ id, name }) => (
          <li key={id} className="flex items-center justify-between gap-3 text-sm">
            <span dir="auto" className="truncate font-medium">{name}</span>
            <Button variant="outline" size="sm" onClick={() => onPress(id)}>{action}</Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The reader's name here, how the chat runs, whom they blocked, and what becomes of what is written. */
export function ChatSettings({ state, onDone }: { state: ChatState; onDone: () => void }) {
  const { t } = useTranslation();
  const { session, role, mutedPeople, failed } = useChat();
  const { viewer, messages } = state;
  if (!viewer) return null;
  // Somebody stopped long ago may have nothing on this page that names them.
  const stopped = mutedPeople.map((id) => ({ id, name: messages.find(({ author }) => author?.id === id)?.author?.name ?? t("eventChat.settings.somebody") }));
  return (
    <ChatPage>
      <Section variant="divided" title={t("eventChat.settings.you")}>
        <ChatNameForm
          viewer={viewer}
          saveLabel={t("eventChat.name.save")}
          onSaved={() => {
            chatToast(t("eventChat.name.saved"));
            onDone();
          }}
        />
      </Section>
      {role === "person" ? null : <HostControls state={state} />}
      <People title={t("eventChat.settings.stopped")} people={stopped} action={t("eventChat.settings.letWrite")} onPress={(id) => void session.mute(id, false).catch(failed)} />
      <People title={t("eventChat.settings.blocked")} people={viewer.blocked} action={t("eventChat.settings.unblock")} onPress={(id) => void session.block(id, false).catch(failed)} />
      <Section variant="divided" title={t("eventChat.settings.rules")}>
        <ul className="space-y-1.5 text-sm text-muted-foreground">
          <li>{t("eventChat.settings.readers")}</li>
          <li>{t("eventChat.settings.removal")}</li>
          <li>{t("eventChat.settings.keeps", { count: deletedDaysAfterEnd })}</li>
        </ul>
      </Section>
    </ChatPage>
  );
}
