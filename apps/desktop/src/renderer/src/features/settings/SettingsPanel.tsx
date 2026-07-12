import { KeyRound, Save, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Api = Window["onePix"];
type SettingsRecord = Awaited<ReturnType<Api["settings"]["get"]>>;

interface SettingsPanelProps {
  api: Api;
}

const sensitiveKeyParts = [
  "authorization",
  "bearer",
  "cookie",
  "setcookie",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "password",
  "secret",
  "token",
] as const;

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return sensitiveKeyParts.some((part) => normalized.includes(part));
}

function sanitizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeJson);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !isSensitiveKey(key))
        .map(([key, nested]) => [key, sanitizeJson(nested)]),
    );
  }
  return value;
}

function sanitizeSettings(settings: SettingsRecord): SettingsRecord {
  return sanitizeJson(settings) as SettingsRecord;
}

function providerUrl(settings: SettingsRecord): string {
  return typeof settings.provider_url === "string" ? settings.provider_url : "";
}

export function SettingsPanel({ api }: SettingsPanelProps): React.JSX.Element {
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const apiKeyRef = useRef("");
  const baselineRef = useRef<SettingsRecord>({});
  const loadGeneration = useRef(0);
  const mounted = useRef(false);
  const saveGeneration = useRef(0);
  const saveInFlight = useRef(false);
  const urlRef = useRef("");

  useEffect(() => {
    let active = true;
    const generation = ++loadGeneration.current;
    mounted.current = true;
    void (async () => {
      try {
        const settings = await api.settings.get();
        if (active && mounted.current && generation === loadGeneration.current) {
          const safeSettings = sanitizeSettings(settings);
          const nextUrl = providerUrl(safeSettings);
          baselineRef.current = safeSettings;
          urlRef.current = nextUrl;
          setUrl(nextUrl);
        }
      } catch {
        if (active && mounted.current && generation === loadGeneration.current) {
          setError("Settings could not be loaded.");
        }
      } finally {
        if (active && mounted.current && generation === loadGeneration.current) {
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
      mounted.current = false;
      loadGeneration.current += 1;
      saveGeneration.current += 1;
      saveInFlight.current = false;
    };
  }, [api]);

  const saveSettings = async (): Promise<void> => {
    if (loading || saveInFlight.current) {
      return;
    }
    saveInFlight.current = true;
    const generation = ++saveGeneration.current;
    const capturedApiKey = apiKeyRef.current;
    const capturedUrl = urlRef.current;
    setError(undefined);
    setSaved(false);
    setSaving(true);
    const next: SettingsRecord = { ...baselineRef.current, provider_url: capturedUrl };
    if (capturedApiKey.length > 0) {
      next.api_key = capturedApiKey;
    }
    try {
      const updated = await api.settings.update(next);
      if (mounted.current && generation === saveGeneration.current) {
        const safeSettings = sanitizeSettings(updated);
        baselineRef.current = safeSettings;
        if (urlRef.current === capturedUrl) {
          const nextUrl = providerUrl(safeSettings) || capturedUrl;
          urlRef.current = nextUrl;
          setUrl(nextUrl);
        }
        if (apiKeyRef.current === capturedApiKey) {
          apiKeyRef.current = "";
          setApiKey("");
        }
        setSaved(true);
      }
    } catch {
      if (mounted.current && generation === saveGeneration.current) {
        setError("Settings could not be saved.");
      }
    } finally {
      if (mounted.current && generation === saveGeneration.current) {
        saveInFlight.current = false;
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
                onChange={(event) => {
                  urlRef.current = event.target.value;
                  setUrl(event.target.value);
                }}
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
                  onChange={(event) => {
                    apiKeyRef.current = event.target.value;
                    setApiKey(event.target.value);
                  }}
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
