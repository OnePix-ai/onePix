import { KeyRound, Save, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Api = Window["onePix"];
type SettingsRecord = Awaited<ReturnType<Api["settings"]["get"]>>;

interface SettingsPanelProps {
  api: Api;
}

function removeCredentials(settings: SettingsRecord): SettingsRecord {
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => !/(api[_-]?key|credential|secret|token|password)/i.test(key)),
  );
}

function providerUrl(settings: SettingsRecord): string {
  return typeof settings.provider_url === "string" ? settings.provider_url : "";
}

export function SettingsPanel({ api }: SettingsPanelProps): React.JSX.Element {
  const [baseline, setBaseline] = useState<SettingsRecord>({});
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const disposed = useRef(false);

  useEffect(() => {
    disposed.current = false;
    void (async () => {
      try {
        const settings = await api.settings.get();
        if (!disposed.current) {
          const safeSettings = removeCredentials(settings);
          setBaseline(safeSettings);
          setUrl(providerUrl(safeSettings));
        }
      } catch {
        if (!disposed.current) {
          setError("Settings could not be loaded.");
        }
      } finally {
        if (!disposed.current) {
          setLoading(false);
        }
      }
    })();
    return () => {
      disposed.current = true;
    };
  }, [api]);

  const saveSettings = async (): Promise<void> => {
    setError(undefined);
    setSaved(false);
    setSaving(true);
    const next: SettingsRecord = { ...baseline, provider_url: url };
    if (apiKey.length > 0) {
      next.api_key = apiKey;
    }
    try {
      const updated = await api.settings.update(next);
      if (!disposed.current) {
        const safeSettings = removeCredentials(updated);
        setBaseline(safeSettings);
        setUrl(providerUrl(safeSettings));
        setApiKey("");
        setSaved(true);
      }
    } catch {
      if (!disposed.current) {
        setError("Settings could not be saved.");
      }
    } finally {
      if (!disposed.current) {
        setSaving(false);
      }
    }
  };

  return (
    <section className="workbench-band settings-band" id="settings" aria-labelledby="settings-heading">
      <div className="band-content settings-content">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Settings</p>
            <h2 id="settings-heading">Connection</h2>
          </div>
          <Settings aria-hidden="true" className="section-icon" size={20} />
        </div>
        <form
          className="settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveSettings();
          }}
        >
          <div className="settings-grid">
            <label className="field-label">
              <span>Provider URL</span>
              <input
                disabled={loading}
                name="provider_url"
                onChange={(event) => setUrl(event.target.value)}
                type="url"
                value={url}
              />
            </label>
            <label className="field-label">
              <span>API key</span>
              <div className="secret-field">
                <KeyRound aria-hidden="true" size={16} />
                <input
                  autoComplete="new-password"
                  disabled={loading}
                  name="api_key"
                  onChange={(event) => setApiKey(event.target.value)}
                  type="password"
                  value={apiKey}
                />
              </div>
            </label>
          </div>
          <div className="settings-actions">
            <button className="action-button" disabled={loading || saving} type="submit">
              <Save aria-hidden="true" size={17} />
              <span>Save settings</span>
            </button>
            {saved ? <span className="success-text" role="status">Settings saved</span> : null}
            {error !== undefined ? <p className="error-text" role="alert">{error}</p> : null}
          </div>
        </form>
      </div>
    </section>
  );
}
