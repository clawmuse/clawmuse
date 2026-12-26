import type { AppLanguage } from "@/i18n/locales";

// Use endonyms, like the app language selector. Region labels distinguish
// variants even on Hermes builds without Intl.DisplayNames.
export const APPLE_SPEECH_PRESETS = {
  "zh-CN": { value: "zh-CN", label: "简体中文（中国大陆）" },
  "zh-TW": { value: "zh-TW", label: "繁體中文（台灣）" },
  "zh-HK": { value: "zh-HK", label: "繁體中文（香港）" },
  en: { value: "en-US", label: "English (US)" },
  "en-GB": { value: "en-GB", label: "English (UK)" },
  ja: { value: "ja-JP", label: "日本語" },
  ko: { value: "ko-KR", label: "한국어" },
  fr: { value: "fr-FR", label: "Français (France)" },
  es: { value: "es-ES", label: "Español (España)" },
  de: { value: "de-DE", label: "Deutsch" },
  it: { value: "it-IT", label: "Italiano" },
  "pt-BR": { value: "pt-BR", label: "Português (Brasil)" },
  ru: { value: "ru-RU", label: "Русский" },
  ar: { value: "ar-SA", label: "العربية (السعودية)" },
};

// An empty locale on the native bridge uses Locale.current, preserving
// the device's dialect when the app follows iOS.
export function resolveAppleSpeechLocale(settings: {
  language: AppLanguage;
  appleSpeechLocale: string;
}): string {
  const override = settings.appleSpeechLocale.trim();
  if (override || settings.language === "system") return override;
  return APPLE_SPEECH_PRESETS[settings.language].value;
}
