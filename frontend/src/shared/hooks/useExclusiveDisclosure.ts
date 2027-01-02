import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from "react";

const EXCLUSIVE_DISCLOSURE_OPEN_EVENT = "wat2do:exclusive-disclosure-open";
const DEFAULT_DISCLOSURE_SCOPE = "floating-disclosure";

/** The ids of the disclosures that what is rendered here sits in. */
export const DisclosurePathContext = createContext<readonly string[]>([]);

interface ExclusiveDisclosureDetail {
  /** The opened disclosure, after the ones it sits in. */
  path: readonly string[];
  scope: string;
}

interface UseExclusiveDisclosureOptions {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  scope?: string;
}

/**
 * One open disclosure at a time, and the ones it sits in: a menu in a panel
 * leaves the panel open. What has other disclosures in it hands them the
 * returned path by `DisclosurePathContext`.
 */
export function useExclusiveDisclosure({
  open,
  defaultOpen = false,
  onOpenChange,
  scope = DEFAULT_DISCLOSURE_SCOPE,
}: UseExclusiveDisclosureOptions) {
  const id = useId();
  const parents = useContext(DisclosurePathContext);
  const path = useMemo(() => [...parents, id], [parents, id]);
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const currentOpen = isControlled ? open : uncontrolledOpen;

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);

      if (nextOpen && typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<ExclusiveDisclosureDetail>(EXCLUSIVE_DISCLOSURE_OPEN_EVENT, {
            detail: { path, scope },
          }),
        );
      }
    },
    [path, isControlled, onOpenChange, scope],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const closeWhenAnotherDisclosureOpens = (event: Event) => {
      const detail = (event as CustomEvent<ExclusiveDisclosureDetail>).detail;
      if (!detail || detail.scope !== scope || detail.path.includes(id)) return;

      setOpen(false);
    };

    window.addEventListener(EXCLUSIVE_DISCLOSURE_OPEN_EVENT, closeWhenAnotherDisclosureOpens);
    return () => {
      window.removeEventListener(EXCLUSIVE_DISCLOSURE_OPEN_EVENT, closeWhenAnotherDisclosureOpens);
    };
  }, [id, setOpen, scope]);

  return [currentOpen, setOpen, path] as const;
}
