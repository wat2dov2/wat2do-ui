import { useTranslation } from "react-i18next";

import { setCookieChoice, useCookieChoice } from "@/shared/store/cookieChoice.store";
import { Button } from "@/shared/ui/button";
import { FieldLegend, FieldSet } from "@/shared/ui/field";

const ANSWERS = [
  { choice: "rejected", label: "cookieChoice.reject" },
  { choice: "accepted", label: "cookieChoice.accept" },
] as const;

/**
 * This browser's answer about optional cookies, changed with one press (Tony,
 * 2027-01-02). Neither is chosen until someone has answered, nor in the
 * server's HTML, and choosing one only changes its colours, so nothing moves.
 */
export function CookieChoiceControl() {
  const { t } = useTranslation();
  const current = useCookieChoice();
  return (
    <FieldSet>
      <FieldLegend variant="label">{t("cookieChoice.label")}</FieldLegend>
      <div className="grid w-fit grid-cols-2 gap-2">
        {ANSWERS.map(({ choice, label }) => (
          <Button
            key={choice}
            variant={choice === current ? "primary" : "outline"}
            aria-pressed={choice === current}
            onClick={() => setCookieChoice(choice)}
          >
            {t(label)}
          </Button>
        ))}
      </div>
    </FieldSet>
  );
}
