import { Settings } from "lucide-react";

import { useI18n } from "../../localization/LocaleProvider.js";
import { LanguagePreference } from "./LanguagePreference.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { SearchConnectorSettings } from "./SearchConnectorSettings.js";
import { SendShortcutPreference } from "./SendShortcutPreference.js";
import { TaskConfigurationSettings } from "./TaskConfigurationSettings.js";
import { ThemePreference } from "./ThemePreference.js";

interface SettingsPanelProps {
  api: Window["onePix"];
  onWorkflowCatalogChanged(): void;
}

export function SettingsPanel({
  api,
  onWorkflowCatalogChanged,
}: SettingsPanelProps): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section className="settings-band settings-surface" id="settings" aria-labelledby="settings-heading">
      <div className="band-content settings-content">
        <div className="section-heading">
          <h2 id="settings-heading">{t("settings.heading")}</h2>
          <Settings aria-hidden="true" className="section-icon" size={20} />
        </div>
        <ThemePreference />
        <LanguagePreference />
        <SendShortcutPreference />
        <TaskConfigurationSettings />
        {api.searchConnectors === undefined
          ? null
          : <SearchConnectorSettings api={api.searchConnectors} />}
        <ProviderSettings
          api={api}
          onWorkflowCatalogChanged={onWorkflowCatalogChanged}
        />
      </div>
    </section>
  );
}
