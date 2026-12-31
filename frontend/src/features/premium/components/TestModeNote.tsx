import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/badge";

/** One line above everything else on a page that leads to a payment, while the server's Stripe key is a test key. */
export function TestModeNote() {
  const { t } = useTranslation();
  return (
    <div data-slot="test-mode" className="flex items-baseline gap-2 text-sm leading-5 text-muted-foreground">
      <Badge variant="warning" className="shrink-0">{t("premium.testMode.label")}</Badge>
      <p className="text-pretty">{t("premium.testMode.note")}</p>
    </div>
  );
}
