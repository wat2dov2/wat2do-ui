import { useTranslation } from "react-i18next";
import type {
  NotificationPreferenceKey,
  NotificationPreferences,
} from "@/features/settings/api/notificationPreferences.api";
import { Button } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { SettingsCard } from "@/features/settings/components/SettingsCard";
import { SwitchField, type SwitchFieldProps } from "@/shared/ui/switch-field";

interface NotificationsTabProps {
  preferences: NotificationPreferences;
  isLoading: boolean;
  isError: boolean;
  disabled: boolean;
  onRetry: () => void;
  onPreferenceChange: (
    key: NotificationPreferenceKey,
    enabled: boolean,
  ) => void;
  /** Words a switch another way than the settings page: the end of sign-up says when each email comes. */
  describe?: (
    key: NotificationPreferenceKey,
  ) => Pick<SwitchFieldProps, "label" | "description" | "children">;
}

export function NotificationsTab({
  preferences,
  isLoading,
  isError,
  disabled,
  onRetry,
  onPreferenceChange,
  describe,
}: NotificationsTabProps) {
  const { t } = useTranslation();

  if (isError) {
    return (
      <Card>
        <CardContent className="space-y-3">
          <p className="text-sm text-destructive">
            {t("settings.notifications.loadFailed")}
          </p>
          <Button type="button" variant="outline" onClick={onRetry}>
            {t("settings.notifications.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const controlsDisabled = isLoading || disabled;
  return (
    <SettingsCard busy={isLoading}>
      <SwitchField
        size="lg"
        id="morning-email"
        label={t("settings.notifications.morningEmail")}
        description={t("settings.notifications.morningEmailDesc")}
        {...describe?.("morningEmail")}
        checked={preferences.morningEmail}
        loading={isLoading}
        disabled={controlsDisabled}
        onCheckedChange={(checked) =>
          onPreferenceChange("morningEmail", checked)
        }
      />
      <SwitchField
        size="lg"
        id="event-reminder"
        label={t("settings.notifications.eventReminder")}
        description={t("settings.notifications.eventReminderDesc")}
        {...describe?.("eventReminder")}
        checked={preferences.eventReminder}
        loading={isLoading}
        disabled={controlsDisabled}
        onCheckedChange={(checked) =>
          onPreferenceChange("eventReminder", checked)
        }
      />
      <SwitchField
        size="lg"
        id="event-change"
        label={t("settings.notifications.eventChange")}
        description={t("settings.notifications.eventChangeDesc")}
        {...describe?.("eventChange")}
        checked={preferences.eventChange}
        loading={isLoading}
        disabled={controlsDisabled}
        onCheckedChange={(checked) =>
          onPreferenceChange("eventChange", checked)
        }
      />
    </SettingsCard>
  );
}
