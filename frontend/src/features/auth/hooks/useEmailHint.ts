import { useEffect, useState } from "react";

import {
  emailHint,
  emailHintDelay,
  emailProblemAfterEdit,
  type EmailHint,
  type EmailProblem,
} from "@/features/auth/lib/emailHint";

interface UseEmailHintOptions {
  email: string;
  schoolDomain: string;
  enabled: boolean;
}

/**
 * Says what an unfinished address is missing once the person rests or leaves
 * the box, and takes it back as soon as it is typed.
 */
export function useEmailHint({ email, schoolDomain, enabled }: UseEmailHintOptions) {
  const [shown, setShown] = useState<EmailProblem | null>(null);
  const [hasLeft, setHasLeft] = useState(false);
  const missing = enabled ? emailHint(email, schoolDomain) : null;
  const problem = missing?.problem ?? null;

  useEffect(() => {
    const delay = problem === shown ? null : emailHintDelay(problem, hasLeft);
    if (delay === null) return;
    const timer = window.setTimeout(() => setShown(problem), delay);
    return () => window.clearTimeout(timer);
    // Each edit starts the pause again.
  }, [email, hasLeft, problem, shown]);

  const hint: EmailHint | null = problem !== null && problem === shown ? missing : null;
  return {
    hint,
    onEdit: (typed: string) => setShown((current) => emailProblemAfterEdit(current, typed, schoolDomain)),
    onEnterField: () => setHasLeft(false),
    onLeaveField: () => setHasLeft(true),
    /** Pressing Enter asks to go on, so what is missing shows at once. */
    showNow: () => setShown(problem),
  };
}
