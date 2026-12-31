import { Clock } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { JoinState } from "@/features/premium/hooks/usePremium";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Spinner } from "@/shared/ui/spinner";

/** Says that a payment is still being confirmed, back from Stripe. */
export function JoinAlert({ state }: { state: JoinState }) {
  const { t } = useTranslation();
  if (state !== "waiting" && state !== "late") return null;
  return (
    <Alert role="status">
      {state === "waiting" ? <Spinner /> : <Clock aria-hidden="true" />}
      <AlertDescription className="text-balance">{t(`premium.joined.${state}`)}</AlertDescription>
    </Alert>
  );
}
