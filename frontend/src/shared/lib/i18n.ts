import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import {
  loadLanguage,
} from "@/shared/services/preferencesStorage";
import {
  getLanguageByCode,
  isSupportedLanguage,
  type SupportedLanguage,
} from "@/shared/constants/languages";

// Device language preference, or English when unset.
export const getStoredLanguage = (defaultLanguage: SupportedLanguage = "en"): SupportedLanguage => {
  return loadLanguage(defaultLanguage);
};

i18n
  .use(initReactI18next)
  .init({
    fallbackLng: "en",
    lng: "en", // As the server draws every page; ClientProviders switches to the reader's language.
    interpolation: {
      escapeValue: false, // React already escapes values
      // A number in a sentence gets the digits its language writes ("۵ رویداد"), like the numbers beside it.
      alwaysFormat: true,
      format: (value, _format, language) =>
        typeof value === "number" && language ? new Intl.NumberFormat(language, { useGrouping: false }).format(value) : value,
    },
    resources: {}, // Start with empty resources, load languages dynamically
    returnEmptyString: false, // Return key if translation is missing
    returnNull: false, // Return key if translation is missing
  });

/** The same translations, always in English: what a page is drawn with until the reader's language is on. Only the default export changes language. */
export const englishI18n = i18n.cloneInstance({ lng: "en" });

i18n.on("languageChanged", (lng: string) => {
  if (isSupportedLanguage(lng)) {
    if (typeof document !== "undefined") {
      const language = getLanguageByCode(lng);
      document.documentElement.lang = lng;
      document.documentElement.dir = language?.direction ?? "ltr";
    }
  }
});

export default i18n;
