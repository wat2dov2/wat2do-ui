import { lazy, Suspense } from "react";
import { useSignupPromptDue } from "@/features/auth/hooks/useSignupPrompt";

/** Loaded only once a visitor is due the prompt, so page loads never carry it. */
const SignupPromptDialog = lazy(() =>
  import("@/features/auth/components/SignupPromptDialog").then((module) => ({
    default: module.SignupPromptDialog,
  })),
);

/** Asks a signed-out visitor to make an account once they have browsed a while. */
export function SignupPrompt() {
  const due = useSignupPromptDue();
  return due ? (
    <Suspense fallback={null}>
      <SignupPromptDialog />
    </Suspense>
  ) : null;
}
