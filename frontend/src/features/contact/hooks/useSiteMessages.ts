import { useState } from "react";
import { useTranslation } from "react-i18next";

import { submitSiteMessage } from "@/features/contact/api/contact.api";
import { buildSiteMessage } from "@/features/contact/lib/siteMessage";
import { toast } from "@/shared/hooks/use-toast";
import { getApiErrorMessage } from "@/shared/services/apiClient";

interface SentMessage {
  body: string;
  /** The AI's answer, or null when only a person will answer. */
  reply: string | null;
}

/**
 * The message bubble's draft and the conversation since the page loaded. A
 * message that did not reach us stays in the box.
 */
export function useSiteMessages({ signedIn }: { signedIn: boolean }) {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const [email, setEmail] = useState("");
  const [conversationId] = useState(() => crypto.randomUUID());
  const [sent, setSent] = useState<SentMessage[]>([]);
  const [isSending, setIsSending] = useState(false);

  const send = async () => {
    const message = buildSiteMessage(
      { conversationId, body, email: signedIn ? "" : email },
      window.location,
    );
    if (!message || isSending) return;

    setIsSending(true);
    try {
      const reply = await submitSiteMessage(message);
      setSent((earlier) => [...earlier, { body: message.body, reply }]);
      setBody("");
    } catch (error) {
      toast({
        description: getApiErrorMessage(error, t("contact.form.error")),
        variant: "destructive",
      });
    } finally {
      setIsSending(false);
    }
  };

  return { body, setBody, email, setEmail, sent, isSending, send };
}
