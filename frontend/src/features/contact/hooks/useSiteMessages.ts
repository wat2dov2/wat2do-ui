import { useState } from "react";
import { useTranslation } from "react-i18next";

import { submitSiteMessage } from "@/features/contact/api/contact.api";
import { buildSiteMessage, type SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import { toast } from "@/shared/hooks/use-toast";
import { getApiErrorMessage } from "@/shared/services/apiClient";

/** One message and what came back for it. */
export interface SiteMessageExchange {
  body: string;
  /** Null until the answer is there. */
  answer: SiteMessageAnswer | null;
}

/**
 * The message bubble's draft and the conversation since the page loaded. A
 * message shows as soon as it is sent; one that did not reach us goes back to
 * the box, before anything typed since.
 */
export function useSiteMessages() {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const [conversationId] = useState(() => crypto.randomUUID());
  const [exchanges, setExchanges] = useState<SiteMessageExchange[]>([]);
  const isWaiting = exchanges.at(-1)?.answer === null;

  const send = async () => {
    const message = buildSiteMessage({ conversationId, body }, window.location);
    if (!message || isWaiting) return;

    setBody("");
    setExchanges((earlier) => [...earlier, { body: message.body, answer: null }]);
    try {
      const answer = await submitSiteMessage(message);
      setExchanges((shown) => [...shown.slice(0, -1), { body: message.body, answer }]);
    } catch (error) {
      setExchanges((shown) => shown.slice(0, -1));
      setBody((typed) => (typed ? `${message.body}\n${typed}` : message.body));
      toast({
        description: getApiErrorMessage(error, t("contact.form.error")),
        variant: "destructive",
        // The panel holds the bottom corner, with the message back in its box.
        position: "top-center",
      });
    }
  };

  return { body, setBody, exchanges, canSend: !isWaiting && body.trim() !== "", send };
}
