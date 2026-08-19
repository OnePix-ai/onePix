import type { ThemePreference } from "@onepix/contracts";
import { themePreferenceSchema } from "@onepix/contracts";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

import { useSettings } from "../settings/SettingsProvider.js";

export type EffectiveTheme = Exclude<ThemePreference, "system">;

export interface ThemeContextValue {
  readonly preference: ThemePreference;
  readonly theme: EffectiveTheme;
  setPreference(preference: ThemePreference): Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const settings = useSettings();
  const parsedPreference = themePreferenceSchema.safeParse(settings.snapshot.ui_theme);
  const preference: ThemePreference = parsedPreference.success
    ? parsedPreference.data
    : "system";
  const [, setMediaRevision] = useState(0);
  const media = useMemo(() => {
    if (
      settings.state !== "ready" ||
      preference !== "system" ||
      typeof window.matchMedia !== "function"
    ) return undefined;
    return window.matchMedia("(prefers-color-scheme: dark)");
  }, [preference, settings.state]);

  useLayoutEffect(() => {
    if (media === undefined) return;
    const changed = (): void => {
      setMediaRevision((revision) => revision + 1);
    };
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [media]);

  const theme: EffectiveTheme = preference === "system"
    ? media?.matches ? "dark" : "light"
    : preference;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const setPreference = useCallback((next: ThemePreference) =>
    settings.patch({ ui_theme: next }), [settings.patch]);
  const value = useMemo<ThemeContextValue>(() => ({
    preference,
    setPreference,
    theme,
  }), [preference, setPreference, theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === undefined) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return value;
}
