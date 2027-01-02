import { LifeBuoy, X } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";

const CALL = { "911": "tel:911", "988": "tel:988", text: "sms:988" } as const;

/** Where help is, for whoever wrote something that sounded like danger. Only they see it. */
export function ChatHelpCard({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const link = (to: keyof typeof CALL) => <a href={CALL[to]} className="font-semibold underline underline-offset-2" />;
  return (
    <div className="px-3 pb-2">
      <Alert variant="warning" role="status" className="grid-cols-[auto_1fr_auto]">
        <LifeBuoy aria-hidden="true" />
        <div>
          <p className="font-semibold">{t("eventChat.help.title")}</p>
          <p className="mt-0.5">
            <Trans t={t} i18nKey="eventChat.help.text" components={{ emergency: link("911"), call: link("988"), text: link("text") }} />
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={onClose} className="-me-2 -mt-1"><X /></Button>
      </Alert>
    </div>
  );
}
