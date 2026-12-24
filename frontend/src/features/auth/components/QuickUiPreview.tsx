import { useEffect } from "react";

import { useUserEmail } from "@/features/auth/hooks/useAuthState";
import { isPreviewAccount } from "@/features/auth/lib/previewAccount";
import { setQuickUi, useQuickUi } from "@/shared/store/quickUi.store";

/**
 * Turns the ten fast-app changes on while the preview account is signed in, and
 * off once any other account is. Signed out, the browser keeps what it had, so
 * the preview account sees its sign-in screens too. While they are on, the page
 * carries `data-quick-ui`, which styles/quick-ui.css hangs its rules on.
 */
export function QuickUiPreview(): null {
  const email = useUserEmail();
  useEffect(() => {
    if (email === null) return;
    let current = true;
    void isPreviewAccount(email).then((preview) => {
      if (current) setQuickUi(preview);
    });
    return () => {
      current = false;
    };
  }, [email]);

  const on = useQuickUi();
  useEffect(() => {
    document.documentElement.toggleAttribute("data-quick-ui", on);
  }, [on]);
  return null;
}
