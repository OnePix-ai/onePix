import { SunMoon } from "lucide-react";
import { ManagementChoice } from "@onepix/dsh-integration/client";

import type {
  ThemePreference as ThemePreferenceValue,
} from "@onepix/contracts/settings";

import { useI18n } from "../../localization/LocaleProvider.js";
import { useSettings } from "../../settings/SettingsProvider.js";
import { useTheme } from "../../theme/ThemeProvider.js";

const PREFERENCES: readonly ThemePreferenceValue[] = ["system", "light", "dark"];

export function ThemePreference(): React.JSX.Element {
  const { t } = useI18n();
  const settings = useSettings();
  const { preference, setPreference } = useTheme();
  return (
    <div className="theme-preference">
      <div className="theme-preference__label">
        <SunMoon aria-hidden="true" size={17} />
        <span>{t("settings.theme")}</span>
      </div>
      <div aria-label={t("settings.themeGroup")} className="management-theme" role="group">
        {PREFERENCES.map((candidate) => (
          <ManagementChoice
            aria-pressed={preference === candidate}
            data-height="32"
            disabled={settings.saving || settings.state === "loading"}
            key={candidate}
            onClick={() => void setPreference(candidate)}
            type="button"
          >
            {t(`settings.theme.${candidate}`)}
          </ManagementChoice>
        ))}
      </div>
    </div>
  );
}
