import type {
  ThemePreference as ThemePreferenceValue,
} from "@onepix/contracts/settings";

import { useSettings } from "../../settings/SettingsProvider.js";
import { useTheme } from "../../theme/ThemeProvider.js";

const PREFERENCES = [
  ["system", "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
] as const satisfies readonly (readonly [ThemePreferenceValue, string])[];

export function ThemePreference(): React.JSX.Element {
  const settings = useSettings();
  const { preference, setPreference } = useTheme();
  return (
    <div className="theme-preference">
      <span className="theme-preference__label">主题</span>
      <div aria-label="界面主题" className="theme-preference__control" role="group">
        {PREFERENCES.map(([candidate, label]) => (
          <button
            aria-pressed={preference === candidate}
            data-height="32"
            disabled={settings.saving || settings.state === "loading"}
            key={candidate}
            onClick={() => void setPreference(candidate)}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
