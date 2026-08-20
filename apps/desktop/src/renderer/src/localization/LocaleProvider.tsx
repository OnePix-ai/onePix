import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

import {
  SettingsProvider,
  type SettingsPort,
  useSettings,
} from "../settings/SettingsProvider.js";
import {
  createTranslate,
  effectiveLocale,
  isLocalePreference,
  type AppLocale,
  type LocalePreference,
  type Translate,
} from "./core.js";

export interface LocaleContextValue {
  readonly locale: AppLocale;
  readonly preference: LocalePreference;
  readonly saving: boolean;
  readonly settingsError: "load" | "save" | undefined;
  readonly settingsState: "error" | "loading" | "ready";
  readonly t: Translate;
  retrySettings(): void;
  setPreference(preference: LocalePreference): Promise<void>;
}

interface LocaleProviderProps {
  readonly children: React.ReactNode;
  readonly settings?: SettingsPort;
  readonly systemLanguages?: readonly string[];
}

const english = createTranslate("en-US");
const defaultContext: LocaleContextValue = Object.freeze({
  locale: "en-US",
  preference: "system",
  retrySettings: () => undefined,
  saving: false,
  setPreference: async () => undefined,
  settingsError: undefined,
  settingsState: "ready",
  t: english,
});

const LocaleContext = createContext<LocaleContextValue>(defaultContext);

function browserLanguages(): readonly string[] {
  return typeof navigator === "undefined" ? [] : navigator.languages;
}

function SharedLocaleProvider({
  children,
  systemLanguages,
}: Omit<LocaleProviderProps, "settings">): React.JSX.Element {
  const settings = useSettings();
  const languages = useRef([...(systemLanguages ?? browserLanguages())]);
  const preference = isLocalePreference(settings.snapshot.ui_language)
    ? settings.snapshot.ui_language
    : "system";
  const locale = effectiveLocale(preference, languages.current);
  const t = useMemo(() => createTranslate(locale), [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setPreference = useCallback((next: LocalePreference) =>
    settings.patch({ ui_language: next }), [settings.patch]);

  const value = useMemo<LocaleContextValue>(() => ({
    locale,
    preference,
    retrySettings: settings.retry,
    saving: settings.saving,
    setPreference,
    settingsError: settings.error,
    settingsState: settings.state,
    t,
  }), [locale, preference, setPreference, settings, t]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function LocaleProvider({
  children,
  settings,
  systemLanguages,
}: LocaleProviderProps): React.JSX.Element {
  if (settings !== undefined) {
    return (
      <SettingsProvider settings={settings}>
        <SharedLocaleProvider {...(systemLanguages === undefined
          ? {}
          : { systemLanguages })}>
          {children}
        </SharedLocaleProvider>
      </SettingsProvider>
    );
  }
  return (
    <SharedLocaleProvider {...(systemLanguages === undefined
      ? {}
      : { systemLanguages })}>
      {children}
    </SharedLocaleProvider>
  );
}

export function useI18n(): LocaleContextValue {
  return useContext(LocaleContext);
}
