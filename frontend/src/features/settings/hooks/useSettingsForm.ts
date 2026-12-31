import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";

import {
  fetchProfileAPI,
  getLastProfileFetchAt,
  useAuthState,
  updateProfileAPI,
  type UserProfile,
} from "@/features/auth";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  fetchNotificationPreferences,
  saveNotificationPreferences,
  type NotificationPreferenceKey,
  type NotificationPreferences,
} from "@/features/settings/api/notificationPreferences.api";
import {
  loadProfile,
  saveProfile,
} from "@/features/settings/api/settings.api";
import { controlBox } from "@/shared/config/controlBox";
import { DEFAULT_SCHOOL } from "@/shared/constants/schools";
import {
  isSupportedLanguage,
  type SupportedLanguage,
} from "@/shared/constants/languages";
import { toast } from "@/shared/hooks/use-toast";
import appI18n from "@/shared/lib/i18n";
import { loadLanguage } from "@/shared/lib/loadLanguage";
import { saveLanguage } from "@/shared/services/preferencesStorage";
import { queryKeys } from "@/shared/lib/queryKeys";
import { uploadAvatar } from "@/shared/services/uploadService";

const DEFAULT_PROFILE: UserProfile = {
  id: "",
  fullName: null,
  avatarUrl: null,
  faculty: "",
  interests: [],
  isFirstYear: false,
  school: DEFAULT_SCHOOL,
  role: "user",
  hasClub: false,
  clubs: [],
  clubId: null,
  clubName: null,
  payoutEmail: null,
  promoterTosAcceptedAt: null,
  promoterTosVersion: null,
  campusEvents: false,
  premiumMember: false,
  premiumBilling: false,
};

export interface AppearanceSettingsDraft {
  language: SupportedLanguage;
}

interface SettingsFormValues {
  profile: UserProfile;
  notifications: NotificationPreferences;
  appearance: AppearanceSettingsDraft;
  avatarFile: File | null;
}

interface SavedSettings {
  values: SettingsFormValues;
  profileChanged: boolean;
  notificationsChanged: boolean;
}

function resolveLanguage(language: string): SupportedLanguage {
  return isSupportedLanguage(language) ? language : "en";
}

export function useSettingsForm() {
  const { i18n, t } = useTranslation();
  const auth = useAuthState();
  const queryClient = useQueryClient();
  const [cachedProfile] = useState(() => loadProfile());
  // English until the reader's own language has loaded.
  const pageLanguage = resolveLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [initialValues] = useState<SettingsFormValues>(() => ({
    profile: cachedProfile ?? DEFAULT_PROFILE,
    notifications: DEFAULT_NOTIFICATION_PREFERENCES,
    appearance: { language: pageLanguage },
    avatarFile: null,
  }));
  const initialValuesRef = useRef(initialValues);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const avatarPreviewUrlRef = useRef<string | null>(null);

  const profileQuery = useQuery({
    queryKey: queryKeys.user.all,
    queryFn: fetchProfileAPI,
    enabled: Boolean(auth.userId),
    initialData: cachedProfile ?? undefined,
    initialDataUpdatedAt: getLastProfileFetchAt() || undefined,
    staleTime: controlBox.clientCache.profileStaleMs,
  });
  const notificationQueryKey = queryKeys.notificationPreferences.byUser(
    auth.userId ?? "",
  );
  const notificationQuery = useQuery({
    queryKey: notificationQueryKey,
    queryFn: fetchNotificationPreferences,
    enabled: Boolean(auth.userId),
  });

  const form = useForm<SettingsFormValues>({
    defaultValues: initialValues,
  });
  const { isDirty, dirtyFields } = form.formState;
  const profile = useWatch({ control: form.control, name: "profile" });
  const notifications = useWatch({
    control: form.control,
    name: "notifications",
  });
  const appearance = useWatch({
    control: form.control,
    name: "appearance",
  });

  useEffect(() => {
    return () => {
      if (avatarPreviewUrlRef.current) {
        URL.revokeObjectURL(avatarPreviewUrlRef.current);
      }
    };
  }, []);

  const clearAvatarPreview = useCallback(() => {
    if (avatarPreviewUrlRef.current) {
      URL.revokeObjectURL(avatarPreviewUrlRef.current);
      avatarPreviewUrlRef.current = null;
    }
    setAvatarPreviewUrl(null);
  }, []);

  useEffect(() => {
    const hydratedValues: SettingsFormValues = {
      ...initialValuesRef.current,
      profile: profileQuery.data ?? initialValuesRef.current.profile,
      notifications: notificationQuery.data ?? initialValuesRef.current.notifications,
      appearance: { language: pageLanguage },
    };
    initialValuesRef.current = hydratedValues;
    form.reset(hydratedValues, { keepDirtyValues: true });
  }, [
    form,
    notificationQuery.data,
    pageLanguage,
    profileQuery.data,
  ]);

  const saveMutation = useMutation({
    mutationFn: async (nextValues: SettingsFormValues): Promise<SavedSettings> => {
      const profileChanged = Boolean(dirtyFields.profile);
      const notificationsChanged = Boolean(dirtyFields.notifications);
      const appearanceChanged = Boolean(dirtyFields.appearance);
      let uploadedAvatarUrl: string | null = null;
      const requests: Promise<unknown>[] = [];

      if (profileChanged) {
        requests.push(updateProfileAPI(nextValues.profile));
      }
      if (notificationsChanged) {
        requests.push(saveNotificationPreferences(
          nextValues.notifications,
          initialValuesRef.current.notifications,
        ));
      }
      if (nextValues.avatarFile) {
        requests.push(
          uploadAvatar(nextValues.avatarFile).then((url) => {
            uploadedAvatarUrl = url;
          }),
        );
      }

      await Promise.all(requests);

      if (appearanceChanged) {
        await loadLanguage(nextValues.appearance.language);
        await appI18n.changeLanguage(nextValues.appearance.language);
        saveLanguage(nextValues.appearance.language);
      }

      return {
        values: {
          ...nextValues,
          profile: {
            ...nextValues.profile,
            avatarUrl: uploadedAvatarUrl ?? nextValues.profile.avatarUrl,
          },
          avatarFile: null,
        },
        profileChanged: profileChanged || Boolean(uploadedAvatarUrl),
        notificationsChanged,
      };
    },
    onSuccess: ({ values: savedValues, profileChanged, notificationsChanged }) => {
      if (profileChanged) {
        saveProfile(savedValues.profile);
        queryClient.setQueryData(queryKeys.user.all, savedValues.profile);
      }
      if (notificationsChanged) {
        queryClient.setQueryData(
          notificationQueryKey,
          savedValues.notifications,
        );
      }
      initialValuesRef.current = savedValues;
      form.reset(savedValues);
      clearAvatarPreview();
      toast({
        variant: "success",
        description: t("settings.saveSuccess"),
      });
    },
    onError: () => {
      toast({
        variant: "destructive",
        description: t("settings.saveError"),
      });
    },
  });

  const updateProfile = useCallback(
    (updates: Partial<UserProfile>) => {
      form.setValue(
        "profile",
        { ...form.getValues("profile"), ...updates },
        { shouldDirty: true },
      );
    },
    [form],
  );

  const updateNotification = useCallback(
    (key: NotificationPreferenceKey, enabled: boolean) => {
      form.setValue(`notifications.${key}`, enabled, { shouldDirty: true });
    },
    [form],
  );

  const updateAppearance = useCallback(
    (updates: Partial<AppearanceSettingsDraft>) => {
      const nextAppearance = {
        ...form.getValues("appearance"),
        ...updates,
      };
      form.setValue("appearance", nextAppearance, { shouldDirty: true });
    },
    [form],
  );

  const selectAvatar = useCallback(
    (file: File) => {
      if (avatarPreviewUrlRef.current) {
        URL.revokeObjectURL(avatarPreviewUrlRef.current);
      }
      const previewUrl = URL.createObjectURL(file);
      avatarPreviewUrlRef.current = previewUrl;
      setAvatarPreviewUrl(previewUrl);
      form.setValue("avatarFile", file, { shouldDirty: true });
    },
    [form],
  );

  const cancel = useCallback(() => {
    form.reset(initialValuesRef.current);
    clearAvatarPreview();
  }, [clearAvatarPreview, form]);

  const save = form.handleSubmit((nextValues) => {
    saveMutation.mutate(nextValues);
  });

  /** Saves as `save` does, then goes on; a failure says so and stays, with the changes kept. */
  const saveThen = (onSaved: () => void) =>
    void form.handleSubmit((nextValues) => {
      saveMutation.mutate(nextValues, { onSuccess: onSaved });
    })();

  return {
    values: {
      profile,
      notifications,
      appearance,
    },
    avatarPreviewUrl,
    isDirty,
    isProfileLoading: profileQuery.isLoading,
    /** The account's saved choices, without the edits on screen; undefined until they load. */
    savedNotifications: notificationQuery.data,
    isNotificationLoading: notificationQuery.isLoading,
    isNotificationError: notificationQuery.isError,
    isSaving: saveMutation.isPending,
    updateProfile,
    updateNotification,
    updateAppearance,
    selectAvatar,
    retryNotifications: notificationQuery.refetch,
    cancel,
    save,
    saveThen,
  };
}

/** The settings form one profile page shares between its header (the photo) and its settings tabs. */
export type SettingsForm = ReturnType<typeof useSettingsForm>;
