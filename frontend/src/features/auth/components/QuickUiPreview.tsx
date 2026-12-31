import { useEffect } from "react";

import { usePreviewAccount } from "@/features/auth/hooks/usePreviewAccount";
import { setQuickUi, useQuickUi } from "@/shared/store/quickUi.store";

/**
 * Turns the ten fast-app changes on while the preview account is signed in, and
 * off once any other account is. Signed out, the browser keeps what it had, so
 * the preview account sees its sign-in screens too. While they are on, the page
 * carries `data-quick-ui`, which styles/quick-ui.css hangs its rules on.
 */
export function QuickUiPreview(): null {
  const preview = usePreviewAccount();
  useEffect(() => {
    if (preview !== null) setQuickUi(preview);
  }, [preview]);

  const on = useQuickUi();
  useEffect(() => {
    document.documentElement.toggleAttribute("data-quick-ui", on);
  }, [on]);
  return null;
}
