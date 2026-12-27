import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { QP } from "@/shared/constants/queryParams";
import { dropQueryParam } from "@/shared/utils/url";

/**
 * Whether an event's share window is open. The code in a computer's share
 * window (`eventShareWindowUrl`) leads a phone to the event with it open
 * already; the marker then leaves the address, so whoever copies it from there
 * sends the plain link.
 */
export function useShareWindow() {
  const requested = useSearchParams().get(QP.SHARE) !== null;
  const state = useState(requested);
  useEffect(() => {
    if (requested) dropQueryParam(QP.SHARE);
  }, [requested]);
  return state;
}
