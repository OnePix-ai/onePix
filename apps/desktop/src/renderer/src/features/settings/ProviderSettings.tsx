import { ChevronDown, KeyRound, PlugZap, Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Api = Window["onePix"];
type RendererProviderProfile =
  Awaited<ReturnType<Api["providers"]["list"]>>[number];
type RendererProviderDraft = Parameters<Api["providers"]["upsert"]>[0];

interface ProviderSettingsProps {
  api: Api;
}

interface ProviderEditorProps {
  api: Api;
  profile: RendererProviderProfile;
}

interface EditableProvider {
  concurrency: string;
  modelId: string;
  origin: string;
  proxyOrigin: string;
  supportsJson: boolean;
  timeoutMs: string;
}

interface RowStatus {
  kind: "error" | "pending" | "success";
  message: string;
}

function editableProvider(profile: RendererProviderProfile): EditableProvider {
  const model = profile.models[0]!;
  return {
    concurrency: String(profile.limits.concurrency),
    modelId: model.model_id,
    origin: profile.endpoint.origin,
    proxyOrigin: profile.endpoint.kind === "https" ? profile.endpoint.proxy?.origin ?? "" : "",
    supportsJson: model.output_modalities.includes("json"),
    timeoutMs: String(profile.limits.total_timeout_ms),
  };
}

function exactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "";
  } catch {
    return false;
  }
}

function positiveInteger(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function validationError(
  editable: EditableProvider,
  credentialConfigured: boolean,
  secret: string,
): string | undefined {
  if (!exactHttpsOrigin(editable.origin)) {
    return "Enter an exact HTTPS origin.";
  }
  if (editable.modelId.length === 0 || editable.modelId.length > 128) {
    return "Enter a model ID.";
  }
  if (positiveInteger(editable.timeoutMs) === undefined) {
    return "Timeout must be a positive integer.";
  }
  if (positiveInteger(editable.concurrency) === undefined) {
    return "Concurrency must be a positive integer.";
  }
  if (
    editable.proxyOrigin.length > 0 &&
    !exactHttpsOrigin(editable.proxyOrigin)
  ) {
    return "Enter an exact HTTPS proxy origin.";
  }
  if (!credentialConfigured && secret.length === 0) {
    return "Enter an API key.";
  }
  return undefined;
}

function providerDraft(
  profile: RendererProviderProfile,
  editable: EditableProvider,
): RendererProviderDraft {
  const model = profile.models[0]!;
  const outputModalities = editable.supportsJson
    ? [...new Set([...model.output_modalities, "json" as const])]
    : model.output_modalities.filter((modality) => modality !== "json");
  return {
    adapter: profile.adapter,
    display_name: profile.display_name,
    enabled: true,
    limits: {
      ...profile.limits,
      concurrency: positiveInteger(editable.concurrency)!,
      total_timeout_ms: positiveInteger(editable.timeoutMs)!,
    },
    models: [
      {
        ...model,
        model_id: editable.modelId,
        output_modalities: outputModalities,
      },
      ...profile.models.slice(1),
    ],
    endpoint: {
      kind: "https",
      origin: editable.origin,
      proxy: editable.proxyOrigin.length === 0
        ? null
        : { origin: editable.proxyOrigin },
    },
    profile_id: profile.profile_id,
    provider_id: profile.provider_id,
  };
}

function ProviderEditor({
  api,
  profile,
}: ProviderEditorProps): React.JSX.Element {
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [editable, setEditable] = useState(() => editableProvider(profile));
  const [enabled, setEnabled] = useState(profile.enabled);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<RowStatus | undefined>();
  const [testing, setTesting] = useState(false);
  const actionGeneration = useRef(0);
  const editableRef = useRef(editable);
  const mounted = useRef(false);
  const saveInFlight = useRef(false);
  const secretEditRevision = useRef(0);
  const testInFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionGeneration.current += 1;
      saveInFlight.current = false;
      testInFlight.current = false;
    };
  }, []);

  const updateEditable = (
    update: (current: EditableProvider) => EditableProvider,
  ): void => {
    const next = update(editableRef.current);
    editableRef.current = next;
    setEditable(next);
  };

  const saveProvider = async (): Promise<void> => {
    if (saveInFlight.current || testInFlight.current) return;
    const capturedEditable = editableRef.current;
    const capturedSecret = secret;
    const capturedSecretRevision = secretEditRevision.current;
    const error = validationError(
      capturedEditable,
      credentialConfigured,
      capturedSecret,
    );
    if (error !== undefined) {
      setStatus({ kind: "error", message: error });
      return;
    }

    const capturedDraft = providerDraft(profile, capturedEditable);
    saveInFlight.current = true;
    const generation = ++actionGeneration.current;
    setSaving(true);
    setStatus({ kind: "pending", message: "Saving provider" });
    try {
      if (capturedSecret.length > 0) {
        await api.providers.setCredential(profile.profile_id, capturedSecret);
      }
      await api.providers.upsert(capturedDraft);
      if (mounted.current && generation === actionGeneration.current) {
        if (capturedSecret.length > 0) {
          setCredentialConfigured(true);
        }
        setEnabled(true);
        if (secretEditRevision.current === capturedSecretRevision) {
          setSecret("");
        }
        setStatus({ kind: "success", message: "Provider saved" });
      }
    } catch {
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({
          kind: "error",
          message: "Provider could not be saved.",
        });
      }
    } finally {
      if (mounted.current && generation === actionGeneration.current) {
        saveInFlight.current = false;
        setSaving(false);
      }
    }
  };

  const testProvider = async (): Promise<void> => {
    if (
      testInFlight.current ||
      saveInFlight.current ||
      !credentialConfigured ||
      !enabled
    ) {
      return;
    }
    testInFlight.current = true;
    const generation = ++actionGeneration.current;
    setTesting(true);
    setStatus({ kind: "pending", message: "Testing connection" });
    try {
      await api.providers.test(profile.profile_id);
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({ kind: "success", message: "Connection successful" });
      }
    } catch {
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({
          kind: "error",
          message: "Connection test failed.",
        });
      }
    } finally {
      if (mounted.current && generation === actionGeneration.current) {
        testInFlight.current = false;
        setTesting(false);
      }
    }
  };

  const busy = saving || testing;
  const statusRole = status?.kind === "error" ? "alert" : "status";

  return (
    <form
      className="provider-editor"
      data-provider-editor
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void saveProvider();
      }}
    >
      <div className="provider-editor__fields">
        <label className="field-label">
          <span>Base URL</span>
          <input
            autoComplete="url"
            name="origin"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                origin: event.target.value,
              }));
            }}
            type="url"
            value={editable.origin}
          />
        </label>
        <label className="field-label">
          <span>Model ID</span>
          <textarea
            autoComplete="off"
            className="provider-model-control"
            maxLength={128}
            name="model_id"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                modelId: event.target.value,
              }));
            }}
            rows={1}
            value={editable.modelId}
            wrap="soft"
          />
        </label>
        <label className="provider-checkbox">
          <input
            checked={editable.supportsJson}
            name="supports_json"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                supportsJson: event.target.checked,
              }));
            }}
            type="checkbox"
          />
          <span>JSON response support</span>
        </label>
        <label className="field-label">
          <span>Timeout (ms)</span>
          <input
            inputMode="numeric"
            min="1"
            name="timeout_ms"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                timeoutMs: event.target.value,
              }));
            }}
            step="1"
            type="number"
            value={editable.timeoutMs}
          />
        </label>
        <label className="field-label">
          <span>Concurrency</span>
          <input
            inputMode="numeric"
            min="1"
            name="concurrency"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                concurrency: event.target.value,
              }));
            }}
            step="1"
            type="number"
            value={editable.concurrency}
          />
        </label>
        <label className="field-label">
          <span>Proxy URL (optional)</span>
          <input
            autoComplete="url"
            name="proxy_origin"
            onChange={(event) => {
              updateEditable((current) => ({
                ...current,
                proxyOrigin: event.target.value,
              }));
            }}
            type="url"
            value={editable.proxyOrigin}
          />
        </label>
        <label className="field-label provider-secret-label">
          <span>API key</span>
          <span className="secret-field">
            <KeyRound aria-hidden="true" size={16} />
            <input
              autoComplete="new-password"
              maxLength={65_536}
              name="api_key"
              onChange={(event) => {
                secretEditRevision.current += 1;
                setSecret(event.target.value);
              }}
              type="password"
              value={secret}
            />
          </span>
        </label>
      </div>
      <div
        aria-busy={busy}
        className="provider-actions"
        data-provider-actions
      >
        <button
          className="secondary-button provider-test-button"
          disabled={busy || !credentialConfigured || !enabled}
          onClick={() => void testProvider()}
          type="button"
        >
          <PlugZap aria-hidden="true" size={17} />
          <span>Test Connection</span>
        </button>
        <button
          className="action-button provider-save-button"
          disabled={busy}
          type="submit"
        >
          <Save aria-hidden="true" size={17} />
          <span>Save Provider</span>
        </button>
        {status !== undefined ? (
          <span
            className={
              status.kind === "error"
                ? "error-text provider-status"
                : status.kind === "success"
                  ? "success-text provider-status"
                  : "quiet-text provider-status"
            }
            data-provider-status
            role={statusRole}
          >
            {status.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function ProviderSettings({
  api,
}: ProviderSettingsProps): React.JSX.Element {
  const [error, setError] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profiles, setProfiles] = useState<readonly RendererProviderProfile[]>(
    [],
  );
  const loadGeneration = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    let active = true;
    const generation = ++loadGeneration.current;
    mounted.current = true;
    void (async () => {
      try {
        const loaded = await api.providers.list();
        if (active && mounted.current && generation === loadGeneration.current) {
          setProfiles(loaded);
          setError(false);
        }
      } catch {
        if (active && mounted.current && generation === loadGeneration.current) {
          setError(true);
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
    };
  }, [api]);

  return (
    <section className="provider-settings" data-provider-settings>
      {loading ? <p className="quiet-text" role="status">Loading providers</p> : null}
      {error ? (
        <p className="error-text" role="alert">
          Providers could not be loaded.
        </p>
      ) : null}
      {!loading && !error && profiles.length === 0 ? (
        <p className="quiet-text">No providers configured.</p>
      ) : null}
      {!error && profiles.length > 0 ? (
        <ul className="provider-list">
          {profiles.map((profile) => {
            const expanded = expandedId === profile.profile_id;
            return (
              <li
                className="provider-row"
                data-provider-row
                key={profile.profile_id}
              >
                <button
                  aria-expanded={expanded}
                  className="provider-row__trigger"
                  onClick={() => {
                    setExpandedId((current) =>
                      current === profile.profile_id
                        ? null
                        : profile.profile_id
                    );
                  }}
                  type="button"
                >
                  <span>{profile.display_name}</span>
                  <ChevronDown aria-hidden="true" size={18} />
                </button>
                {expanded ? <ProviderEditor api={api} profile={profile} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
