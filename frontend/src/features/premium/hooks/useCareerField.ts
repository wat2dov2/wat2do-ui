import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { readCareerField, type CareerField } from "@/features/premium/lib/careerFields";
import { useCareerChoiceStore } from "@/features/premium/store/careerChoice.store";
import { QP } from "@/shared/constants/queryParams";

/**
 * The offer the visitor is after: what they just answered, else what the link
 * that brought them says (`?for=law`), else what they answered before in this
 * browser, else null. A new answer is kept, and written into an address that
 * names another one, so a reload never goes back to it.
 */
export function useCareerField(): readonly [CareerField | null, (field: CareerField) => void] {
  const named = readCareerField(useSearchParams().get(QP.FOR));
  // The address follows a moment after the tap, which has to show at once.
  const [answered, setAnswered] = useState<CareerField | null>(null);
  // The server and the hydrating page know only the address.
  const kept = useSyncExternalStore(
    useCareerChoiceStore.subscribe,
    () => useCareerChoiceStore.getState().field,
    () => null,
  );
  const keep = useCareerChoiceStore((state) => state.setField);

  // The way back from the payment has no field in its address.
  useEffect(() => {
    if (named) keep(named);
  }, [named, keep]);

  const choose = useCallback((field: CareerField) => {
    setAnswered(field);
    keep(field);
    const url = new URL(window.location.href);
    if (!url.searchParams.has(QP.FOR)) return;
    url.searchParams.set(QP.FOR, field);
    window.history.replaceState(null, "", url);
  }, [keep]);

  return [answered ?? named ?? kept, choose];
}
