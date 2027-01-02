import { useState } from "react";
import { useTranslation } from "react-i18next";

import { submitSiteMessage } from "@/features/contact/api/contact.api";
import { prefetchList } from "@/features/contact/hooks/useListTotal";
import { buildSiteMessage, type SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import { paceSteps, type SiteMessageStep } from "@/features/contact/lib/steps";
import { toast } from "@/shared/hooks/use-toast";
import { getApiErrorMessage } from "@/shared/services/apiClient";

/** One message and what came back for it. */
export interface SiteMessageExchange {
  body: string;
  /** What is being done about it, or was last; null while there is nothing to say yet. */
  step: SiteMessageStep | null;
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

  /** Sends what the box holds, or a tapped `question`, which leaves the box as it is. */
  const send = async (question?: string) => {
    const message = buildSiteMessage({ conversationId, body: question ?? body }, window.location);
    if (!message || isWaiting) return;

    if (question === undefined) setBody("");
    setExchanges((earlier) => [...earlier, { body: message.body, step: null, answer: null }]);
    const updateNewest = (news: Partial<SiteMessageExchange>) =>
      setExchanges((shown) => shown.map((exchange, index) => (index === shown.length - 1 ? { ...exchange, ...news } : exchange)));
    const steps = paceSteps((step) => updateNewest({ step }));
    // Said from the start, so the API's own "reading" adds nothing.
    steps.add({ type: "reading" });
    try {
      const answer = await submitSiteMessage(message, (step) => {
        if (step.type !== "reading") steps.add(step);
        if (step.type === "searching") prefetchList(step.listing, message.school);
      });
      steps.stop();
      updateNewest({ answer });
    } catch (error) {
      steps.stop();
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
