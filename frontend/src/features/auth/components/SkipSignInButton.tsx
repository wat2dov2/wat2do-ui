import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { isPreviewAccount } from "@/features/auth/lib/previewAccount";
import { setQuickUi } from "@/shared/store/quickUi.store";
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
    void isPreviewAccount(email).then((allowed) => {
      if (!current) return;
      setAllowedEmail(allowed ? email : null);
      if (allowed) setQuickUi(true);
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
