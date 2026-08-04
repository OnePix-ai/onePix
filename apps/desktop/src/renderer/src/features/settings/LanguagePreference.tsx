import { Languages, RefreshCw } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { LocalePreference } from "../../localization/core.js";

const PREFERENCES: readonly LocalePreference[] = [
  "system",
  "en-US",
  "zh-CN",
];

export function LanguagePreference(): React.JSX.Element {
  const {
    preference,
    retrySettings,
    saving,
    setPreference,
    settingsError,
    settingsState,
    t,
  } = useI18n();
  const disabled = saving || settingsState === "loading";

  return (
    <div className="language-preference">
      <div className="language-preference__label">
        <Languages aria-hidden="true" size={17} />
        <span>{t("settings.language")}</span>
      </div>
      <div
        aria-label={t("settings.languageGroup")}
        className="segmented-control language-preference__control"
        role="group"
      >
        {PREFERENCES.map((candidate) => (
          <button
            aria-pressed={preference === candidate}
            disabled={disabled}
            key={candidate}
            onClick={() => void setPreference(candidate)}
            type="button"
          >
            {t(`settings.language.${candidate}`)}
          </button>
        ))}
      </div>
      {settingsState === "loading" ? (
        <span className="quiet-text" role="status">
          {t("settings.language.loading")}
        </span>
      ) : saving ? (
        <span className="quiet-text" role="status">
          {t("settings.language.saving")}
        </span>
      ) : settingsError === "load" ? (
        <span className="language-preference__error">
          <span className="error-text" role="alert">
            {t("settings.language.loadError")}
          </span>
          <button
            aria-label={t("common.retry")}
            className="icon-button"
            onClick={retrySettings}
            title={t("common.retry")}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={15} />
          </button>
        </span>
      ) : settingsError === "save" ? (
        <span className="error-text" role="alert">
          {t("settings.language.error")}
        </span>
      ) : null}
    </div>
  );
}
