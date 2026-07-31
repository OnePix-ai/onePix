import {
  ChevronDown,
  KeyRound,
  PlugZap,
  RefreshCw,
  Save,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Api = Window["onePix"];
type RendererProviderProfile =
  Awaited<ReturnType<Api["providers"]["list"]>>[number];
type RendererProviderDraft = Parameters<Api["providers"]["upsert"]>[0];
type WorkflowAvailability = Awaited<
  ReturnType<Api["providers"]["refreshWorkflows"]>
>["workflow_availability"];

interface ProviderSettingsProps {
  api: Api;
}

interface ProviderEditorProps {
  api: Api;
  availability: WorkflowAvailability | undefined;
  onAvailability(
    profileId: string,
    availability: WorkflowAvailability,
  ): void;
  onProfileCommitted(profile: RendererProviderProfile): void;
  profile: RendererProviderProfile;
}

interface EditableProvider {
  concurrency: string;
  modelId: string;
  origin: string;
  progress: "http" | "websocket";
  proxyOrigin: string;
  supportsJson: boolean;
  timeoutMs: string;
}

interface RowStatus {
  kind: "error" | "pending" | "success";
  message: string;
}

type RowAction = "refresh" | "save" | "test";

function isOpenAi(profile: RendererProviderProfile): boolean {
  return `${profile.adapter.id}@${profile.adapter.version}` ===
    "openai-compatible@1.0.0";
}

function isRunningHub(profile: RendererProviderProfile): boolean {
  return `${profile.adapter.id}@${profile.adapter.version}` ===
    "runninghub@1.0.0";
}

function isComfyUi(profile: RendererProviderProfile): boolean {
  return `${profile.adapter.id}@${profile.adapter.version}` ===
    "comfyui@1.0.0" && profile.endpoint.kind === "comfyui-local";
}

function editableProvider(profile: RendererProviderProfile): EditableProvider {
  const model = profile.models[0]!;
  return {
    concurrency: String(profile.limits.concurrency),
    modelId: model.model_id,
    origin: profile.endpoint.origin,
    progress: profile.endpoint.kind === "comfyui-local"
      ? profile.endpoint.progress
      : "http",
    proxyOrigin: profile.endpoint.kind === "https"
      ? profile.endpoint.proxy?.origin ?? ""
      : "",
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

function exactComfyUiOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  if (match === null) return false;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port <= 65_535;
}

function positiveInteger(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function validationError(
  profile: RendererProviderProfile,
  editable: EditableProvider,
  credentialConfigured: boolean,
  secret: string,
): string | undefined {
  if (isComfyUi(profile)) {
    if (!exactComfyUiOrigin(editable.origin)) {
      return "Enter an exact loopback ComfyUI URL.";
    }
  } else if (!exactHttpsOrigin(editable.origin)) {
    return "Enter an exact HTTPS origin.";
  }
  if (
    isOpenAi(profile) &&
    (editable.modelId.length === 0 || editable.modelId.length > 128)
  ) {
    return "Enter a model ID.";
  }
  if (positiveInteger(editable.timeoutMs) === undefined) {
    return "Timeout must be a positive integer.";
  }
  if (positiveInteger(editable.concurrency) === undefined) {
    return "Concurrency must be a positive integer.";
  }
  if (
    !isComfyUi(profile) &&
    editable.proxyOrigin.length > 0 &&
    !exactHttpsOrigin(editable.proxyOrigin)
  ) {
    return "Enter an exact HTTPS proxy origin.";
  }
  if (!isComfyUi(profile) && !credentialConfigured && secret.length === 0) {
    return "Enter an API key.";
  }
  return undefined;
}

function providerDraft(
  profile: RendererProviderProfile,
  editable: EditableProvider,
  enabled: boolean,
): RendererProviderDraft {
  const model = profile.models[0]!;
  const outputModalities = !isOpenAi(profile)
    ? model.output_modalities
    : editable.supportsJson
      ? [...new Set([...model.output_modalities, "json" as const])]
      : model.output_modalities.filter((modality) => modality !== "json");
  return {
    adapter: profile.adapter,
    display_name: profile.display_name,
    enabled,
    limits: {
      ...profile.limits,
      concurrency: positiveInteger(editable.concurrency)!,
      total_timeout_ms: positiveInteger(editable.timeoutMs)!,
    },
    models: [
      {
        ...model,
        model_id: isOpenAi(profile) ? editable.modelId : model.model_id,
        output_modalities: outputModalities,
      },
      ...profile.models.slice(1),
    ],
    endpoint: isComfyUi(profile)
      ? {
          kind: "comfyui-local",
          origin: editable.origin,
          progress: editable.progress,
          proxy: null,
        }
      : {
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

function availabilityText(summary: WorkflowAvailability): string {
  return `${summary.ready} ready, ${summary.mapping_required} mapping required, ` +
    `${summary.unsupported_output} unsupported`;
}

function ProviderEditor({
  api,
  availability,
  onAvailability,
  onProfileCommitted,
  profile,
}: ProviderEditorProps): React.JSX.Element {
  const [action, setAction] = useState<RowAction | null>(null);
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [editable, setEditable] = useState(() => editableProvider(profile));
  const [enabled, setEnabled] = useState(profile.enabled);
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<RowStatus | undefined>();
  const actionGeneration = useRef(0);
  const actionInFlight = useRef(false);
  const editableRef = useRef(editable);
  const mounted = useRef(false);
  const secretEditRevision = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionGeneration.current += 1;
      actionInFlight.current = false;
    };
  }, []);

  const updateEditable = (
    update: (current: EditableProvider) => EditableProvider,
  ): void => {
    const next = update(editableRef.current);
    editableRef.current = next;
    setEditable(next);
  };

  const startAction = (next: RowAction, message: string): number | undefined => {
    if (actionInFlight.current) return undefined;
    actionInFlight.current = true;
    const generation = ++actionGeneration.current;
    setAction(next);
    setStatus({ kind: "pending", message });
    return generation;
  };

  const finishAction = (generation: number): void => {
    if (mounted.current && generation === actionGeneration.current) {
      actionInFlight.current = false;
      setAction(null);
    }
  };

  const saveProvider = async (): Promise<void> => {
    if (actionInFlight.current) return;
    const capturedEditable = editableRef.current;
    const capturedSecret = secret;
    const capturedSecretRevision = secretEditRevision.current;
    const error = validationError(
      profile,
      capturedEditable,
      credentialConfigured,
      capturedSecret,
    );
    if (error !== undefined) {
      setStatus({ kind: "error", message: error });
      return;
    }

    const canEnable = !isRunningHub(profile) ||
      enabled ||
      (availability !== undefined &&
        availability.mapping_required === 0 &&
        availability.ready > 0);
    const capturedDraft = providerDraft(
      profile,
      capturedEditable,
      canEnable,
    );
    const generation = startAction("save", "Saving provider");
    if (generation === undefined) return;
    try {
      if (!isComfyUi(profile) && capturedSecret.length > 0) {
        await api.providers.setCredential(profile.profile_id, capturedSecret);
        if (mounted.current && generation === actionGeneration.current) {
          setCredentialConfigured(true);
          if (secretEditRevision.current === capturedSecretRevision) {
            setSecret("");
          }
        }
      }
      const committedProfile = await api.providers.upsert(capturedDraft);
      onProfileCommitted(committedProfile);
      if (mounted.current && generation === actionGeneration.current) {
        setCredentialConfigured(committedProfile.credential_configured);
        setEnabled(committedProfile.enabled);
        setStatus({ kind: "success", message: "Provider saved" });
      }
    } catch {
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({ kind: "error", message: "Provider could not be saved." });
      }
    } finally {
      finishAction(generation);
    }
  };

  const testProvider = async (): Promise<void> => {
    if (
      actionInFlight.current ||
      !enabled ||
      (!isComfyUi(profile) && !credentialConfigured)
    ) {
      return;
    }
    const generation = startAction("test", "Testing connection");
    if (generation === undefined) return;
    try {
      await api.providers.test(profile.profile_id);
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({ kind: "success", message: "Connection successful" });
      }
    } catch {
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({ kind: "error", message: "Connection test failed." });
      }
    } finally {
      finishAction(generation);
    }
  };

  const refreshWorkflows = async (): Promise<void> => {
    if (
      actionInFlight.current ||
      !isRunningHub(profile) ||
      !credentialConfigured
    ) {
      return;
    }
    const generation = startAction("refresh", "Refreshing workflows");
    if (generation === undefined) return;
    try {
      const result = await api.providers.refreshWorkflows(profile.profile_id);
      if (result.profile_id === profile.profile_id) {
        onAvailability(profile.profile_id, result.workflow_availability);
        if (mounted.current && generation === actionGeneration.current) {
          setStatus({ kind: "success", message: "Workflows refreshed" });
        }
      }
    } catch {
      if (mounted.current && generation === actionGeneration.current) {
        setStatus({ kind: "error", message: "Workflow refresh failed." });
      }
    } finally {
      finishAction(generation);
    }
  };

  const busy = action !== null;
  const statusRole = status?.kind === "error" ? "alert" : "status";

  return (
    <form
      className="provider-editor"
      data-provider-editor
      data-testid="provider-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void saveProvider();
      }}
    >
      <div className="provider-editor__fields">
        <label className="field-label provider-origin-label">
          <span>{isComfyUi(profile) ? "ComfyUI URL" : "Base URL"}</span>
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
        {isComfyUi(profile) ? (
          <label className="field-label">
            <span>Progress mode</span>
            <select
              name="progress"
              onChange={(event) => {
                updateEditable((current) => ({
                  ...current,
                  progress: event.target.value as "http" | "websocket",
                }));
              }}
              value={editable.progress}
            >
              <option value="http">HTTP</option>
              <option value="websocket">WebSocket</option>
            </select>
          </label>
        ) : null}
        {isOpenAi(profile) ? (
          <>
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
          </>
        ) : null}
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
        {!isComfyUi(profile) ? (
          <>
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
          </>
        ) : null}
      </div>
      {isComfyUi(profile) ? (
        <p className="provider-availability provider-availability--ready">
          Local workflows are ready.
        </p>
      ) : isRunningHub(profile) ? (
        <p
          className={
            availability === undefined
              ? "provider-availability provider-availability--stale"
              : "provider-availability provider-availability--ready"
          }
          data-provider-availability
        >
          {availability === undefined
            ? "Workflow mappings need refresh."
            : availabilityText(availability)}
        </p>
      ) : null}
      <div
        aria-busy={busy}
        className="provider-actions"
        data-provider-actions
      >
        {isRunningHub(profile) ? (
          <button
            className="secondary-button provider-refresh-button"
            disabled={busy || !credentialConfigured}
            onClick={() => void refreshWorkflows()}
            title="Refresh workflows"
            type="button"
          >
            <RefreshCw aria-hidden="true" size={17} />
            <span>Refresh workflows</span>
          </button>
        ) : null}
        <button
          className="secondary-button provider-test-button"
          disabled={
            busy || !enabled || (!isComfyUi(profile) && !credentialConfigured)
          }
          onClick={() => void testProvider()}
          title="Test connection"
          type="button"
        >
          <PlugZap aria-hidden="true" size={17} />
          <span>Test Connection</span>
        </button>
        <button
          className="action-button provider-save-button"
          disabled={busy}
          title="Save provider"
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
  const [workflowAvailability, setWorkflowAvailability] = useState<
    Readonly<Record<string, WorkflowAvailability | undefined>>
  >({});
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
                  <span title={profile.display_name}>{profile.display_name}</span>
                  <ChevronDown aria-hidden="true" size={18} />
                </button>
                {expanded ? (
                  <ProviderEditor
                    api={api}
                    availability={workflowAvailability[profile.profile_id]}
                    onAvailability={(profileId, availability) => {
                      setWorkflowAvailability((current) => ({
                        ...current,
                        [profileId]: availability,
                      }));
                    }}
                    onProfileCommitted={(committedProfile) => {
                      setProfiles((current) => current.map((candidate) =>
                        candidate.profile_id === committedProfile.profile_id
                          ? committedProfile
                          : candidate
                      ));
                    }}
                    profile={profile}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
