import { useTranslation } from "react-i18next";
import type { JoinState } from "@/features/premium/hooks/usePremium";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Spinner } from "@/shared/ui/spinner";

/** Says that a payment is still being confirmed, back from Stripe. */
export function JoinAlert({ state }: { state: JoinState }) {
  const { t } = useTranslation();
  if (state !== "waiting" && state !== "late") return null;
  return (
    <Alert className="mb-6" role="status">
      {state === "waiting" ? <Spinner /> : null}
      <AlertDescription>{t(`premium.joined.${state}`)}</AlertDescription>
    </Alert>
  );
}
