import { lazy, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { ProfileTab } from "@/features/settings/components/ProfileTab";
import { NotificationsTab } from "@/features/settings/components/NotificationsTab";
import { AppearanceTab } from "@/features/settings/components/AppearanceTab";
import { PromoterProgramTab } from "@/features/settings/components/PromoterProgramTab";
import { SaveBar } from "@/shared/ui/save-bar";
import type { SettingsForm } from "@/features/settings/hooks/useSettingsForm";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { usePromoterState } from "@/features/posters";
import { BillingSkeleton } from "@/features/premium/components/BillingPanel";
import { useCareerTierShown } from "@/features/premium/hooks/usePremium";
import { QP } from "@/shared/constants/queryParams";
import { useMutableSearchParams } from "@/shared/hooks/useMutableSearchParams";
import { SETTINGS_TABS } from "@/shared/constants/routes";
import { Stack } from "@/shared/layout";

const SETTINGS_TAB_VALUES = Object.values(SETTINGS_TABS);

const BillingTab = lazy(() =>
  import("@/features/premium/components/BillingTab").then((module) => ({ default: module.BillingTab })),
);

/**
 * The visitor's settings, one tab each, as the profile page shows them. The
 * page owns the settings form, since its header edits the photo in it.
 */
export function SettingsTabs({ settings }: { settings: SettingsForm }) {
  const promoter = usePromoterState();
  const { premiumBilling } = useAuthState();
  const careerTierShown = useCareerTierShown();
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useMutableSearchParams();
  // The profile's tab parameter names a settings tab here, or Settings as a whole, which opens on Profile.
  const tabValue = searchParams.get(QP.TAB);
  const requestedTab = SETTINGS_TAB_VALUES.find((tab) => tab === tabValue) ?? SETTINGS_TABS.PROFILE;
  // A tab this account does not have. Billing is there by its address for whoever could have a plan,
  // and until that is known its loading shape stands there.
  const isMissing =
    (requestedTab === SETTINGS_TABS.PROMOTER && !promoter.isEnrolled) ||
    (requestedTab === SETTINGS_TABS.BILLING && !premiumBilling && careerTierShown === false);
  const tabParam = isMissing ? SETTINGS_TABS.PROFILE : requestedTab;

  useEffect(() => {
    if (isMissing) {
      setSearchParams(
        { [QP.TAB]: SETTINGS_TABS.PROFILE },
        { replace: true },
      );
    }
  }, [isMissing, setSearchParams]);

  const handleTabChange = (value: string) => {
    setSearchParams({ [QP.TAB]: value });
  };

  return (
    <>
      <Tabs value={tabParam} onValueChange={handleTabChange}>
        <Stack gap={6}>
          <TabsList aria-label={t("profile.settings")}>
            <TabsTrigger value={SETTINGS_TABS.PROFILE}>
              {t("settings.tabs.profile")}
            </TabsTrigger>
            <TabsTrigger value={SETTINGS_TABS.NOTIFICATIONS}>
              {t("settings.tabs.notifications")}
            </TabsTrigger>
            <TabsTrigger value={SETTINGS_TABS.APPEARANCE}>
              {t("settings.tabs.appearance")}
            </TabsTrigger>
            {promoter.isEnrolled && (
              <TabsTrigger
                value={SETTINGS_TABS.PROMOTER}
                data-testid="settings-promoter-tab"
              >
                {t("settings.tabs.promoter")}
              </TabsTrigger>
            )}
            {premiumBilling ? <TabsTrigger value={SETTINGS_TABS.BILLING}>{t("premium.billing.tab")}</TabsTrigger> : null}
          </TabsList>
          <TabsContent value={SETTINGS_TABS.PROFILE}>
            <ProfileTab
              profile={settings.values.profile}
              isLoading={settings.isProfileLoading}
              disabled={settings.isSaving}
              onProfileChange={settings.updateProfile}
            />
          </TabsContent>
          <TabsContent value={SETTINGS_TABS.NOTIFICATIONS}>
            <NotificationsTab
              preferences={settings.values.notifications}
              isLoading={settings.isNotificationLoading}
              isError={settings.isNotificationError}
              disabled={settings.isSaving}
              onRetry={() => void settings.retryNotifications()}
              onPreferenceChange={settings.updateNotification}
            />
          </TabsContent>
          <TabsContent value={SETTINGS_TABS.APPEARANCE}>
            <AppearanceTab
              appearance={settings.values.appearance}
              disabled={settings.isSaving}
              onAppearanceChange={settings.updateAppearance}
            />
          </TabsContent>
          {promoter.isEnrolled && (
            <TabsContent value={SETTINGS_TABS.PROMOTER}>
              <PromoterProgramTab />
            </TabsContent>
          )}
          <TabsContent value={SETTINGS_TABS.BILLING}>
            <Suspense fallback={<BillingSkeleton />}>
              {premiumBilling || careerTierShown ? <BillingTab /> : <BillingSkeleton />}
            </Suspense>
          </TabsContent>
        </Stack>
      </Tabs>
      {settings.isDirty && (
        <SaveBar
          isSaving={settings.isSaving}
          onDiscard={settings.cancel}
          onSave={settings.save}
        />
      )}
    </>
  );
}
