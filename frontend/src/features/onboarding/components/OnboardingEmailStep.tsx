import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Bell, CalendarClock, Mail, type LucideIcon } from "lucide-react";
import {
  EMAIL_TIMES,
  formatHourOfDay,
  formatLeadTime,
  NotificationsTab,
  useSettingsForm,
} from "@/features/settings";
import { FieldDescription } from "@/shared/ui/field";
import { GooseDialogue } from "./GooseDialogue";
import { OnboardingFrame } from "./OnboardingFrame";

interface OnboardingEmailStepProps {
  totalSteps: number;
  stepNames: string[] | null;
  /** Absent when the step was opened by its address, with no step before it. */
  onBack?: () => void;
  onDone: () => void;
}

/**
 * Onboarding's last step: the emails every new account gets, on their settings
 * page switches, so nobody finds out from their inbox (Tony, 2026-12-24). A
 * switch turned here is saved to the account as the settings page saves it.
 */
export function OnboardingEmailStep({ totalSteps, stepNames, onBack, onDone }: OnboardingEmailStepProps) {
  const { t, i18n } = useTranslation();
  const settings = useSettingsForm();
  const { savedNotifications, isNotificationError } = settings;

  // What the goose says is settled by what was on when the step opened, not by the switches turned since.
  const [allWereOn, setAllWereOn] = useState<boolean | null>(null);
  if (allWereOn === null && (savedNotifications || isNotificationError)) {
    setAllWereOn(savedNotifications ? Object.values(savedNotifications).every(Boolean) : false);
  }
  const message = allWereOn ? t("onboarding.emails.turnedOn") : t("onboarding.emails.current");

  const row = (Icon: LucideIcon, label: string, when: string, what: string) => ({
    label: (
      <>
        <Icon className="size-5 shrink-0" aria-hidden />
        {label}
      </>
    ),
    description: when,
    children: <FieldDescription>{what}</FieldDescription>,
  });
  const rows = {
    morningEmail: row(
      Mail,
      t("settings.notifications.morningEmail"),
      t("onboarding.emails.morningWhen", { time: formatHourOfDay(EMAIL_TIMES.morningHour, i18n.language) }),
      t("onboarding.emails.morningWhat"),
    ),
    eventReminder: row(
      Bell,
      t("settings.notifications.eventReminder"),
      t("onboarding.emails.reminderWhen", {
        time: formatLeadTime(EMAIL_TIMES.reminderLeadMinutes, i18n.language),
      }),
      t("onboarding.emails.pickedEvents"),
    ),
    eventChange: row(
      CalendarClock,
      t("settings.notifications.eventChange"),
      t("onboarding.emails.changeWhen"),
      t("onboarding.emails.pickedEvents"),
    ),
  };

  return (
    <OnboardingFrame
      currentStep={totalSteps - 1}
      totalSteps={totalSteps}
      stepNames={stepNames}
      dialogue={
        <GooseDialogue
          message={allWereOn === null ? undefined : message}
          onBack={onBack}
          onNext={() => (settings.isDirty ? settings.saveThen(onDone) : onDone())}
          showBack={onBack !== undefined}
          nextLabel={t("onboarding.emails.done")}
          isNextBusy={settings.isSaving}
        />
      }
    >
      <div className="mx-auto w-full max-w-md">
        <NotificationsTab
          preferences={settings.values.notifications}
          isLoading={settings.isNotificationLoading}
          isError={isNotificationError}
          disabled={settings.isSaving}
          onRetry={() => void settings.retryNotifications()}
          onPreferenceChange={settings.updateNotification}
          describe={(key) => rows[key]}
        />
      </div>
    </OnboardingFrame>
  );
}
