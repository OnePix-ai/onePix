import { Settings } from "lucide-react";

import { LanguagePreference } from "./LanguagePreference.js";
import { ProviderSettings } from "./ProviderSettings.js";

interface SettingsPanelProps {
  api: Window["onePix"];
  onWorkflowCatalogChanged(): void;
}

export function SettingsPanel({
  api,
  onWorkflowCatalogChanged,
}: SettingsPanelProps): React.JSX.Element {
  return (
    <section className="workbench-band settings-band" id="settings" aria-labelledby="settings-heading">
      <div className="band-content settings-content">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Settings</p>
            <h2 id="settings-heading">Providers</h2>
          </div>
          <Settings aria-hidden="true" className="section-icon" size={20} />
        </div>
        <LanguagePreference />
        <ProviderSettings
          api={api}
          onWorkflowCatalogChanged={onWorkflowCatalogChanged}
        />
      </div>
    </section>
  );
}
