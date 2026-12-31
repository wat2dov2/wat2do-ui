import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/utils";

interface OnboardingStepsProps {
  /** The name of each step, in order. */
  names: string[];
  currentStep: number;
}

/**
 * Where somebody is in onboarding: one piece of line per step, filled up to
 * this one, with the step's name under it. A phone has room for this step's
 * name only.
 */
export function OnboardingSteps({ names, currentStep }: OnboardingStepsProps) {
  const { t } = useTranslation();
  return (
    <div
      role="progressbar"
      aria-valuenow={currentStep + 1}
      aria-valuemin={1}
      aria-valuemax={names.length}
      aria-valuetext={names[currentStep]}
      aria-label={t("onboarding.stepProgress", { step: currentStep + 1, total: names.length })}
      className="min-w-0 max-w-2xl flex-1"
    >
      <div aria-hidden="true" className="flex gap-1.5">
        {names.map((name, index) => (
          <div key={name} className="min-w-0 flex-1">
            <div className="h-1 overflow-hidden rounded-full bg-secondary">
              <div
                className={cn(
                  "h-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out motion-reduce:transition-none rtl:origin-right",
                  index > currentStep && "scale-x-0",
                )}
              />
            </div>
            <p
              className={cn(
                "mt-2 truncate text-sm leading-5 transition-colors max-sm:hidden",
                index === currentStep ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {name}
            </p>
          </div>
        ))}
      </div>
      <p aria-hidden="true" className="mt-2 truncate text-sm leading-5 text-foreground sm:hidden">{names[currentStep]}</p>
    </div>
  );
}
