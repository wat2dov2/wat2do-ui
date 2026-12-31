import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useQuickUi } from "@/shared/store/quickUi.store";

/**
 * The names of onboarding's steps, for the accounts that try out the named
 * steps (`useQuickUi`). These begin with the first question: the greeting
 * without one is gone. Null for everyone else, who gets the dots.
 */
export function useOnboardingStepNames(school: string): string[] | null {
  const { t } = useTranslation();
  const { schoolBySlug } = useSchoolDirectory();
  const { userId } = useAuthState();
  const quickUi = useQuickUi();
  if (!quickUi) return null;
  const hasFaculties = (schoolBySlug.get(school)?.faculties ?? []).length > 0;
  return [
    t("onboarding.steps.year"),
    t("settings.profile.interests"),
    t("navigation.events"),
    ...(hasFaculties ? [t("settings.profile.faculty")] : []),
    // Emails go to an account, so a visitor who skipped sign-in has none to turn off.
    ...(userId !== null ? [t("onboarding.steps.emails")] : []),
  ];
}
