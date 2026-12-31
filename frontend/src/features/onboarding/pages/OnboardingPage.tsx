import { lazy, Suspense, useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { ROUTES } from "@/shared/constants/routes";
import { QP } from "@/shared/constants/queryParams";
import { LazyMotion, domAnimation } from "framer-motion";
import { useOnboardingFlow } from "../hooks/useOnboardingFlow";
import { useOnboardingSchool } from "../hooks/useOnboardingSchool";
import { useOnboardingStepNames } from "../hooks/useOnboardingStepNames";
import { useUpdateProfile } from "../hooks/useUpdateProfile";
import { getUserProfile, useAuthState } from "@/features/auth";
import { EMAIL_STEP } from "../constants";
import { OnboardingEventGrid } from "../components/OnboardingEventGrid";
import { OnboardingFacultyStep } from "../components/OnboardingFacultyStep";
import { GooseDialogue } from "../components/GooseDialogue";
import { OnboardingFrame } from "../components/OnboardingFrame";
import { OnboardingYearStep } from "../components/OnboardingYearStep";
import { MultiSelect } from "@/shared/ui/multi-select";
import { StepTransition } from "@/shared/ui/step-transition";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { getSafeReturnTo } from "@/features/auth/utils/returnTo";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { queryKeys } from "@/shared/lib/queryKeys";
import { useQuickUi } from "@/shared/store/quickUi.store";

/** The email switches bring the settings form's code, so only who sees that step loads it. */
const loadEmailStep = () => import("../components/OnboardingEmailStep");
const OnboardingEmailStep = lazy(() =>
  loadEmailStep().then((module) => ({ default: module.OnboardingEmailStep })),
);

const waitForStep = () => {};

const schoolEventsPath = (school: string) => `${ROUTES.EVENTS}?${new URLSearchParams({ [QP.SCHOOL]: school })}`;

const GOOSE_MESSAGE_KEYS: Record<number, string> = {
  0: "onboarding.gooseStep0",
  1: "onboarding.gooseStep1",
  2: "onboarding.gooseStep2",
  4: "onboarding.gooseStep4",
};

export function OnboardingPage() {
  const { event_categories: eventCategories } = useAppConstants();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { persistProfile } = useUpdateProfile();
  const { getSchoolName } = useSchoolDirectory();

  const initialSchool = useOnboardingSchool();
  const returnTo = useMemo(
    () => getSafeReturnTo(searchParams.get(QP.RETURN_TO)),
    [searchParams],
  );

  // Emails go to an account, so a visitor who skipped sign-in has none to turn off.
  const { userId } = useAuthState();
  const quickUi = useQuickUi();
  const hasEmailStep = quickUi && userId !== null;
  const isEmailStep = hasEmailStep && searchParams.get(QP.ONBOARDING_STEP) === EMAIL_STEP;
  useEffect(() => {
    if (hasEmailStep) void loadEmailStep();
  }, [hasEmailStep]);

  const handleComplete = useCallback(
    (data: {
      school: string;
      interests: string[];
      faculty: string;
      isFirstYear: boolean;
    }) => {
      const homeWithSchool = schoolEventsPath(data.school);

      // Anonymous preview (reached via the "continue without signing in" path):
      // there is no account to attach preferences to, so send them straight to
      // their school feed instead of persisting an ownerless profile.
      const currentProfile = getUserProfile();
      const userId = currentProfile?.id;
      if (!userId) {
        router.push(homeWithSchool);
        return;
      }

      const profile = {
        ...currentProfile,
        id: userId,
        fullName: currentProfile?.fullName ?? null,
        avatarUrl: currentProfile?.avatarUrl ?? null,
        faculty: data.faculty,
        interests: data.interests,
        isFirstYear: data.isFirstYear,
        school: data.school,
        role: "user" as const,
        hasClub: false,
        clubs: [],
        clubId: null,
        clubName: null,
        payoutEmail: currentProfile?.payoutEmail ?? null,
        promoterTosAcceptedAt: currentProfile?.promoterTosAcceptedAt ?? null,
        promoterTosVersion: currentProfile?.promoterTosVersion ?? null,
        campusEvents: currentProfile?.campusEvents ?? false,
      };

      // Persist to localStorage before navigate so `useAuthState` sees
      // `profileCompleted` (mirrors authenticated session) on the next render.
      persistProfile(profile);
      if (hasEmailStep) {
        // The step's settings form reads the profile: it starts from the one just
        // saved, not from an answer that left the server before it.
        queryClient.setQueryData(queryKeys.user.all, profile);
        const params = new URLSearchParams(searchParams);
        params.set(QP.ONBOARDING_STEP, EMAIL_STEP);
        window.history.pushState(null, "", `${pathname}?${params}`);
        return;
      }
      router.push(returnTo ?? homeWithSchool);
    },
    [router, persistProfile, returnTo, hasEmailStep, queryClient, searchParams, pathname]
  );

  const stepNames = useOnboardingStepNames(initialSchool);
  const isNamed = stepNames !== null;
  const firstStep = isNamed ? 1 : 0;
  const flow = useOnboardingFlow({ onComplete: handleComplete, initialSchool, firstStep });

  const totalSteps = flow.totalSteps + (hasEmailStep ? 1 : 0);
  const isDoneStep = flow.currentStep === totalSteps - 1;
  // With named steps the button says when a question is left out, and the year is asked for: it has no "neither".
  const isUnanswered = isNamed && [
    false,
    flow.isFirstYear === null,
    flow.selectedTopics.length === 0,
    flow.selectedEventIds.length === 0,
    flow.faculty === "",
  ][flow.currentStep]!;
  const isYearMissing = isUnanswered && flow.currentStep === 1;
  const nextLabel = isDoneStep
    ? t("onboarding.doneNextLabel")
    : isUnanswered && !isYearMissing
      ? t("onboarding.skip")
      : undefined;

  const stepContent: Record<number, JSX.Element> = {
    0: <div className="w-full min-h-[120px]" aria-hidden />,
    1: (
      <OnboardingYearStep
        isFirstYear={flow.isFirstYear}
        onChange={flow.setIsFirstYear}
      />
    ),
    2: (
      <MultiSelect
        className="max-w-md mx-auto"
        options={eventCategories}
        selected={flow.selectedTopics}
        onToggle={flow.toggleTopic}
        translationKeyPrefix="categories"
      />
    ),
    3: (
      <OnboardingEventGrid
        selectedEventIds={flow.selectedEventIds}
        onToggleEvent={flow.toggleEvent}
      />
    ),
    4: (
      <OnboardingFacultyStep
        school={flow.school}
        faculty={flow.faculty}
        onFacultyChange={flow.setFaculty}
      />
    ),
  };

  const gooseMessage = useMemo(() => {
    if (flow.currentStep === 3) {
      // The other line counts students nobody has counted.
      return flow.school && !isNamed
        ? t("onboarding.gooseStep3WithSchool", { school: getSchoolName(flow.school) })
        : t("onboarding.gooseStep3Default");
    }
    const key = GOOSE_MESSAGE_KEYS[flow.currentStep];
    return key ? t(key) : "";
  }, [flow.currentStep, flow.school, isNamed, getSchoolName, t]);

  if (isEmailStep) {
    return (
      <Suspense
        fallback={
          <OnboardingFrame
            currentStep={totalSteps - 1 - firstStep}
            totalSteps={totalSteps - firstStep}
            stepNames={stepNames}
            dialogue={<GooseDialogue onNext={waitForStep} showBack={false} />}
          >
            <div className="w-full min-h-[120px]" aria-hidden />
          </OnboardingFrame>
        }
      >
        <OnboardingEmailStep
          totalSteps={totalSteps - firstStep}
          stepNames={stepNames}
          // Past the first step means the earlier ones were answered on this page.
          onBack={flow.currentStep > firstStep ? () => window.history.back() : undefined}
          onDone={() => router.push(returnTo ?? schoolEventsPath(flow.school))}
        />
      </Suspense>
    );
  }

  return (
    <LazyMotion features={domAnimation} strict>
      <OnboardingFrame
        currentStep={flow.currentStep - firstStep}
        totalSteps={totalSteps - firstStep}
        stepNames={stepNames}
        dialogue={
          <GooseDialogue
            message={gooseMessage}
            onBack={flow.goBack}
            onNext={flow.goNext}
            showBack={flow.currentStep > firstStep}
            nextLabel={nextLabel}
            isNextDisabled={isYearMissing}
          />
        }
      >
        <StepTransition step={flow.currentStep}>
          {stepContent[flow.currentStep]}
        </StepTransition>
      </OnboardingFrame>
    </LazyMotion>
  );
}
