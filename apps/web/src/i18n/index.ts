import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { de, type Translation } from "./de.ts";
import { en } from "./en.ts";

export const LANGUAGES = ["de", "en"] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "de";

/** Native names, shown in the language menu. */
export const LANGUAGE_NAMES: Record<Language, string> = { de: "Deutsch", en: "English" };

/** BCP 47 locale used for `Intl` formatting per UI language. */
export const LOCALES: Record<Language, string> = { de: "de-DE", en: "en-GB" };

const STORAGE_KEY = "app.language";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: Translation };
  }
}

function isLanguage(value: unknown): value is Language {
  return LANGUAGES.includes(value as Language);
}

function readStored(): Language | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

/** First supported language in the browser's preference order ("en-US" → "en"). */
export function detectLanguage(preferred: readonly string[] = navigator.languages): Language {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (isLanguage(base)) return base;
  }
  return DEFAULT_LANGUAGE;
}

export function setLanguage(language: Language) {
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // Private mode or blocked storage: the choice just lasts for this session.
  }
  return i18next.changeLanguage(language);
}

i18next.on("languageChanged", (language) => {
  document.documentElement.lang = language;
});

i18next.use(initReactI18next).init({
  resources: { de: { translation: de }, en: { translation: en } },
  lng: readStored() ?? detectLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: LANGUAGES,
  interpolation: { escapeValue: false }, // React escapes
  initAsync: false, // resources are bundled: ready synchronously
});

document.documentElement.lang = i18next.language;

export { i18next };
