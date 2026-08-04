import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  createTranslate,
  effectiveLocale,
  isLocalePreference,
  type AppLocale,
  type LocalePreference,
  type Translate,
} from "./core.js";

type OrdinarySettings = Awaited<
  ReturnType<Window["onePix"]["settings"]["get"]>
>;

interface LocaleSettingsPort {
  get(): Promise<OrdinarySettings>;
  update(settings: OrdinarySettings): Promise<OrdinarySettings>;
}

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
  readonly settings: LocaleSettingsPort;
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

export function LocaleProvider({
  children,
  settings,
  systemLanguages,
}: LocaleProviderProps): React.JSX.Element {
  const languages = useRef([...(systemLanguages ?? browserLanguages())]);
  const [preference, setPreferenceState] = useState<LocalePreference>("system");
  const [saving, setSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<
    "load" | "save" | undefined
  >();
  const [settingsState, setSettingsState] = useState<
    "error" | "loading" | "ready"
  >("loading");
  const loadGeneration = useRef(0);
  const mounted = useRef(false);
  const persistedPreference = useRef<LocalePreference>("system");
  const saveGeneration = useRef(0);
  const settingsSnapshot = useRef<OrdinarySettings>({});
  const writes = useRef<Promise<void>>(Promise.resolve());
  const locale = effectiveLocale(preference, languages.current);
  const t = useMemo(() => createTranslate(locale), [locale]);

  const loadSettings = useCallback(() => {
    const generation = ++loadGeneration.current;
    setSettingsState("loading");
    setSettingsError(undefined);
    void settings.get().then(
      (loaded) => {
        if (!mounted.current || generation !== loadGeneration.current) return;
        const next = isLocalePreference(loaded.ui_language)
          ? loaded.ui_language
          : "system";
        settingsSnapshot.current = { ...loaded };
        persistedPreference.current = next;
        setPreferenceState(next);
        setSettingsState("ready");
      },
      () => {
        if (!mounted.current || generation !== loadGeneration.current) return;
        setSettingsError("load");
        setSettingsState("error");
      },
    );
  }, [settings]);

  useEffect(() => {
    mounted.current = true;
    loadSettings();
    return () => {
      mounted.current = false;
      loadGeneration.current += 1;
      saveGeneration.current += 1;
    };
  }, [loadSettings]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setPreference = useCallback((next: LocalePreference): Promise<void> => {
    const generation = ++saveGeneration.current;
    const candidate: OrdinarySettings = {
      ...settingsSnapshot.current,
      ui_language: next,
    };
    setPreferenceState(next);
    setSaving(true);
    setSettingsError(undefined);

    const operation = writes.current.then(async () => {
      try {
        const saved = await settings.update(candidate);
        settingsSnapshot.current = { ...saved };
        persistedPreference.current = isLocalePreference(saved.ui_language)
          ? saved.ui_language
          : next;
        if (mounted.current && generation === saveGeneration.current) {
          setPreferenceState(persistedPreference.current);
          setSettingsState("ready");
        }
      } catch {
        if (mounted.current && generation === saveGeneration.current) {
          setPreferenceState(persistedPreference.current);
          setSettingsError("save");
          setSettingsState("ready");
        }
      } finally {
        if (mounted.current && generation === saveGeneration.current) {
          setSaving(false);
        }
      }
    });
    writes.current = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }, [settings]);

  const value = useMemo<LocaleContextValue>(() => ({
    locale,
    preference,
    retrySettings: loadSettings,
    saving,
    setPreference,
    settingsError,
    settingsState,
    t,
  }), [
    loadSettings,
    locale,
    preference,
    saving,
    setPreference,
    settingsError,
    settingsState,
    t,
  ]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useI18n(): LocaleContextValue {
  return useContext(LocaleContext);
}
