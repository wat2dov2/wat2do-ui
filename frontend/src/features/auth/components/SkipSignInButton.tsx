import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { maySkipSignIn } from "@/features/auth/lib/skipSignIn";
import { Button } from "@/shared/ui/button";

interface SkipSignInButtonProps {
  email: string;
  onSkip: () => void;
}

/** "Continue without signing in", drawn only once the allowed email is typed. */
export function SkipSignInButton({ email, onSkip }: SkipSignInButtonProps) {
  const { t } = useTranslation();
  const [allowedEmail, setAllowedEmail] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void maySkipSignIn(email).then((allowed) => {
      if (current) setAllowedEmail(allowed ? email : null);
    });
    return () => {
      current = false;
    };
  }, [email]);

  if (allowedEmail !== email) return null;
  return (
    <Button type="button" variant="outline" onClick={onSkip} className="w-full">
      {t("auth.skipToOnboarding")}
    </Button>
  );
}
