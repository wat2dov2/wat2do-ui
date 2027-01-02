import { usePreviewAccount } from "@/features/auth/hooks/usePreviewAccount";
import { controlBox } from "@/shared/config/controlBox";

/**
 * Whether events have chats for whoever is looking: for everybody once they are
 * open (the server's own switch, so the page and the API open together), until
 * then for the preview account alone. Worked out with no request, so
 * nobody else's browser ever asks for one.
 */
export function useEventChatShown(): boolean {
  const preview = usePreviewAccount();
  return controlBox.eventChats.open || preview === true;
}
