import { useEffect, useState, useSyncExternalStore } from "react";
import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useAuthReady } from "@/app/client-providers";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { fetchEventChat } from "@/features/event-chat/api/eventChat.api";
import type { EventChatSession } from "@/features/event-chat/lib/chatSession";
import type { ChatState } from "@/features/event-chat/lib/chatState";
import { chatSession, hasUnsentMessages, resumeChatSession, watchChatSession } from "@/features/event-chat/store/chatSessions.store";
import { controlBox } from "@/shared/config/controlBox";
import type { ApiEventChatResponse } from "@/shared/generated";
import { queryKeys } from "@/shared/lib/queryKeys";
import { isApiError } from "@/shared/services/apiClient";

const isMissing = (error: unknown) => isApiError(error) && error.status === 404;

/** An event's chat as it stood when the event was opened. It asks once the sign-in is renewed: without it the server answers as to a stranger. */
export function useEventChat(eventId: number) {
  const authReady = useAuthReady();
  const { userId } = useAuthState();
  return useQuery({
    queryKey: queryKeys.eventChats.chat(eventId, userId ?? ""),
    queryFn: authReady ? () => fetchEventChat(eventId) : skipToken,
    staleTime: controlBox.clientCache.liveEventDataStaleMs,
    // A 404 is an answer: this event has no chat for this account.
    retry: (failures, error) => !isMissing(error) && failures < 2,
  });
}

/** What the event shows of its chat from now on: where the reader left it. */
function keepAsRead(queryClient: QueryClient, eventId: number, userId: string, { room, viewer, messages, earlier }: ChatState) {
  queryClient.setQueryData<ApiEventChatResponse>(queryKeys.eventChats.chat(eventId, userId), { room, viewer, messages: [...messages], earlier, fresh: true });
}

/** An event's chat while it is open: connected from the first frame to the last. */
export function useOpenChat(
  eventId: number,
  userId: string,
  response: ApiEventChatResponse,
  readAtMs: number,
): { session: EventChatSession; state: ChatState } {
  const queryClient = useQueryClient();
  const [session] = useState(() => chatSession(eventId, userId, response, readAtMs));
  const state = useSyncExternalStore(session.subscribe, session.getState);
  useEffect(
    () => watchChatSession(eventId, userId, session, ({ getState }) => keepAsRead(queryClient, eventId, userId, getState())),
    [session, queryClient, eventId, userId],
  );
  return { session, state };
}

/** Sends what an earlier page could not, without opening the chat. */
export function useUnsentMessages(eventId: number, response: ApiEventChatResponse | undefined, readAtMs: number): void {
  const queryClient = useQueryClient();
  const { userId } = useAuthState();
  const waiting = response !== undefined && userId !== null;
  useEffect(() => {
    if (!waiting || !hasUnsentMessages(eventId, userId)) return;
    resumeChatSession(eventId, userId, response, readAtMs, ({ getState }) => keepAsRead(queryClient, eventId, userId, getState()));
    // Once for each event and account; what is read later changes nothing about it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, eventId, userId]);
}
