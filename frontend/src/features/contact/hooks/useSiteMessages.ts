import { useState } from "react";
import { useTranslation } from "react-i18next";

import { submitSiteMessage } from "@/features/contact/api/contact.api";
import { buildSiteMessage } from "@/features/contact/lib/siteMessage";
import { toast } from "@/shared/hooks/use-toast";
import { getApiErrorMessage } from "@/shared/services/apiClient";

/** The message bubble's draft and what was sent since the page loaded. A failed message stays in the box. */
export function useSiteMessages({ signedIn }: { signedIn: boolean }) {
  const { t } = useTranslation();
  const [body, setBody] = useState("");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);

  const send = async () => {
    const message = buildSiteMessage({ body, email: signedIn ? "" : email }, window.location);
    if (!message || isSending) return;

    setIsSending(true);
    try {
      await submitSiteMessage(message);
      setSent((earlier) => [...earlier, message.body]);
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
