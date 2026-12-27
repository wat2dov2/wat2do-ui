import { useTranslation } from "react-i18next";

import { askCookieChoice } from "@/shared/store/cookieChoice.store";
import { Button } from "@/shared/ui/button";

/** Opens the cookie box again, from the policy's cookie section. */
export function CookieChoiceButton() {
  const { t } = useTranslation();
  return (
    <Button variant="outline" className="self-start" onClick={askCookieChoice}>
      {t("cookieChoice.change")}
    </Button>
  );
}
