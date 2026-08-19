import { Languages, RefreshCw } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { LocalePreference } from "../../localization/core.js";

const PREFERENCES: readonly LocalePreference[] = [
  "system",
  "zh-CN",
  "en-US",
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
      <select
        aria-label={t("settings.languageGroup")}
        className="language-preference__control"
        disabled={disabled}
        onChange={(event) => {
          void setPreference(event.currentTarget.value as LocalePreference);
        }}
        value={preference}
      >
        {PREFERENCES.map((candidate) => (
          <option key={candidate} value={candidate}>
            {t(`settings.language.${candidate}`)}
          </option>
        ))}
      </select>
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
