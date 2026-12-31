import { GooseDialogue } from "./GooseDialogue";
import { OnboardingFrame } from "./OnboardingFrame";
import { useOnboardingStepCount } from "../hooks/useOnboardingFlow";
import { useOnboardingSchool } from "../hooks/useOnboardingSchool";
import { useOnboardingStepNames } from "../hooks/useOnboardingStepNames";

const waitForPage = () => {};

/**
 * Onboarding before its page's code arrives: the page's own frame at its first
 * step, with the goose's line still to come.
 */
export function OnboardingLoading() {
  const school = useOnboardingSchool();
  const totalSteps = useOnboardingStepCount(school);
  const stepNames = useOnboardingStepNames(school);
  return (
    <OnboardingFrame currentStep={0} totalSteps={totalSteps} stepNames={stepNames} dialogue={<GooseDialogue onNext={waitForPage} showBack={false} />}>
      <div className="w-full min-h-[120px]" aria-hidden />
    </OnboardingFrame>
  );
}
