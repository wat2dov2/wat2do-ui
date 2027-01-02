import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { saveChatProfile } from "@/features/event-chat/api/eventChat.api";
import { ChatAvatar } from "@/features/event-chat/components/ChatAvatar";
import { useChat } from "@/features/event-chat/components/ChatContext";
import { controlBox } from "@/shared/config/controlBox";
import type { ApiEventChatViewer } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { isApiError } from "@/shared/services/apiClient";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { LoadingButton } from "@/shared/ui/loading-button";
import { SwitchField } from "@/shared/ui/switch-field";

const { minimumNameLength, maximumNameLength } = controlBox.eventChats;

/**
 * What the reader is called in every chat: typed by themselves, never taken
 * from their account, and shown exactly as others will see it. Their photo
 * stays out unless they put it in.
 */
export function ChatNameForm({ viewer, message, saveLabel, autoFocus = false, onSaved }: {
  viewer: ApiEventChatViewer;
  /** What they are about to say under that name. */
  message?: string;
  saveLabel: string;
  autoFocus?: boolean;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const { session } = useChat();
  const id = useId();
  const [name, setName] = useState(viewer.person?.name ?? viewer.suggested_name ?? "");
  const [showsPhoto, setShowsPhoto] = useState(Boolean(viewer.person?.photo_url));
  const save = useMutation({
    mutationFn: () => saveChatProfile(name.trim(), showsPhoto),
    onSuccess: (person) => {
      session.takeName(person);
      onSaved();
    },
  });
  const isLongEnough = [...name.trim()].length >= minimumNameLength;
  const problem = save.error && (isApiError(save.error) && save.error.status === 400
    ? t("eventChat.name.notAllowed")
    : t("eventChat.failed"));

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (isLongEnough && !save.isPending) save.mutate();
      }}
    >
      <Stack gap={4}>
        <Field data-invalid={Boolean(problem) || undefined}>
          <FieldLabel htmlFor={`${id}-name`}>{t("eventChat.name.label")}</FieldLabel>
          <Input
            id={`${id}-name`}
            dir="auto"
            size="lg"
            value={name}
            onChange={(event) => { setName(event.target.value); save.reset(); }}
            maxLength={maximumNameLength}
            autoComplete="nickname"
            autoFocus={autoFocus}
            aria-invalid={Boolean(problem) || undefined}
            aria-describedby={`${id}-note`}
          />
          {problem ? <FieldError>{problem}</FieldError> : null}
          <FieldDescription id={`${id}-note`}>{t("eventChat.name.note")}</FieldDescription>
        </Field>
        {viewer.photo_url ? (
          <SwitchField id={`${id}-photo`} label={t("eventChat.name.photo")} checked={showsPhoto} onCheckedChange={setShowsPhoto} />
        ) : null}
        <Stack direction="horizontal" gap={3} align="center" justify="between">
          <Stack direction="horizontal" gap={2} align="center" className="min-w-0 text-sm/snug">
            <ChatAvatar name={name.trim()} photoUrl={showsPhoto ? viewer.photo_url : null} />
            <div className="min-w-0">
              <span className="sr-only">{t("eventChat.name.preview")}</span>
              <p dir="auto" className="truncate text-left font-semibold rtl:text-right">{name.trim()}</p>
              {message ? <p dir="auto" className="truncate text-left text-muted-foreground rtl:text-right">{message}</p> : null}
            </div>
          </Stack>
          <LoadingButton type="submit" disabled={!isLongEnough} isLoading={save.isPending} loadingText={t("common.saving")}>
            {saveLabel}
          </LoadingButton>
        </Stack>
      </Stack>
    </form>
  );
}
