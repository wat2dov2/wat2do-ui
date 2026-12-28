import { StorageService } from "@/shared/services/storageService";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { writeSiteCookie } from "@/shared/services/siteCookie";
import {
  isSupportedLanguage,
  type SupportedLanguage,
} from "@/shared/constants/languages";

type ThemePreference = "dark" | "light";

const THEME_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function saveTheme(theme: ThemePreference): void {
  StorageService.setItem(STORAGE_KEYS.THEME_CHOICE, theme);
  writeSiteCookie(STORAGE_KEYS.THEME, theme, THEME_COOKIE_MAX_AGE_SECONDS);
}

export function loadLanguage(defaultLanguage: SupportedLanguage = 'en'): SupportedLanguage {
  const saved = StorageService.getItem<string | null>(STORAGE_KEYS.LANGUAGE, null);
  if (saved && isSupportedLanguage(saved)) {
    return saved;
  }
  return defaultLanguage;
}

export function saveLanguage(language: SupportedLanguage): void {
  StorageService.setItem(STORAGE_KEYS.LANGUAGE, language);
}
