import { useCallback } from "react";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useUIStore } from "@/shared/store/ui.store";

/**
 * Whether the visitor is signed in, asking them to sign in over the page when
 * they are not. Forms call it when they are sent, so a signed-out visitor
 * fills the form first and signs in only to send it.
 */
export function useRequireSignIn() {
  const { isAuthenticated } = useAuthState();
  const promptSignIn = useUIStore((state) => state.promptSignIn);
  return useCallback(
    () => (isAuthenticated ? Promise.resolve(true) : promptSignIn()),
    [isAuthenticated, promptSignIn],
  );
}
