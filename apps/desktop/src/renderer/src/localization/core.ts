import { messageCatalogs, type MessageKey } from "./catalogs.js";

export type AppLocale = keyof typeof messageCatalogs;
export type LocalePreference = "system" | AppLocale;
export type MessageValues = Readonly<Record<string, number | string>>;
export type Translate = (
  key: MessageKey,
  values?: MessageValues,
) => string;

const LOCALE_PREFERENCES: ReadonlySet<unknown> = new Set([
  "system",
  "en-US",
  "zh-CN",
]);
const TOKEN_PATTERN = /\{([A-Za-z][A-Za-z0-9_]*)\}/gu;

export function isLocalePreference(value: unknown): value is LocalePreference {
  return LOCALE_PREFERENCES.has(value);
}

export function resolveSystemLocale(
  languages: readonly string[],
): AppLocale {
  for (const language of languages) {
    const normalized = language.trim().replaceAll("_", "-").toLowerCase();
    if (normalized === "zh" || normalized.startsWith("zh-")) {
      return "zh-CN";
    }
  }
  return "en-US";
}

export function effectiveLocale(
  preference: LocalePreference,
  languages: readonly string[],
): AppLocale {
  return preference === "system"
    ? resolveSystemLocale(languages)
    : preference;
}

export function createTranslate(locale: AppLocale): Translate {
  const catalog = messageCatalogs[locale];
  return (key, values = {}) => catalog[key].replace(
    TOKEN_PATTERN,
    (token, name: string) => {
      const value = values[name];
      return value === undefined ? token : String(value);
    },
  );
}

export type { MessageKey } from "./catalogs.js";
