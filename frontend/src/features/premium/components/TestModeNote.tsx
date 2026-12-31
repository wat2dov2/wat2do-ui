import { useTranslation } from "react-i18next";
import { Badge } from "@/shared/ui/badge";

/** Shown by every button that leads to a payment while the server's Stripe key is a test key. */
export function TestModeNote() {
  const { t } = useTranslation();
  return (
    <p data-slot="test-mode" className="text-sm leading-relaxed text-pretty text-muted-foreground">
      <Badge variant="warning" className="me-2 align-middle">{t("premium.testMode.label")}</Badge>
      {t("premium.testMode.note")}
    </p>
  );
}
