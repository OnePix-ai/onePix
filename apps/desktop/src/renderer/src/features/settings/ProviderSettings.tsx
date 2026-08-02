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
  onWorkflowCatalogChanged(): void;
}

interface ProviderEditorProps {
  api: Api;
  availability: WorkflowAvailability | undefined;
  beginOperation(profileId: string, action: RowAction): number | undefined;
  finishOperation(profileId: string, token: number): void;
  isOperationCurrent(profileId: string, token: number): boolean;
  onAvailability(
    profileId: string,
    token: number,
    availability: WorkflowAvailability,
  ): void;
  onProfileCommitted(
    profileId: string,
    token: number,
    profile: RendererProviderProfile,
  ): void;
  operation: ProviderOperation | undefined;
  profile: RendererProviderProfile;
  profileResultToken: number | undefined;
}

interface EditableProvider {
  concurrency: string;
  modelId: string;
  origin: string;
  progress: "http" | "websocket";
  proxyOrigin: string;
  resultOrigins: string;
  supportsJson: boolean;
  timeoutMs: string;
}

interface RowStatus {
  kind: "error" | "pending" | "success";
  message: string;
}

type RowAction = "refresh" | "save" | "test";
type ProviderCredentialInput = Parameters<
  Api["providers"]["setCredential"]
>[1];

interface ProviderOperation {
  readonly action: RowAction;
  readonly token: number;
}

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

function isEdgeSpeech(profile: RendererProviderProfile): boolean {
  return `${profile.adapter.id}@${profile.adapter.version}` ===
      "edge-speech@1.0.0" &&
    profile.provider_id === "edge-speech" &&
    profile.endpoint.kind === "edge-speech";
}

function isKling(profile: RendererProviderProfile): boolean {
  return profile.credential_kind === "kling-access-secret";
}

function isDirectProvider(profile: RendererProviderProfile): boolean {
  return !isOpenAi(profile) && !isEdgeSpeech(profile) &&
    profile.models.some((model) =>
      !model.capabilities.includes("workflow")
    );
}

function isRemoteSafe(profile: RendererProviderProfile): boolean {
  return profile.connection_mode === "remote-safe";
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
    resultOrigins: profile.result_origins.join("\n"),
    supportsJson: model.output_modalities.includes("json"),
    timeoutMs: String(profile.limits.total_timeout_ms),
  };
}

function exactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.hostname.includes("*") &&
      value === url.origin;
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

function parsedResultOrigins(value: string): string[] | undefined {
  const origins = value
    .split(/\r?\n/u)
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  const unique = [...new Set(origins)];
  if (unique.length > 8 || unique.some((origin) => !exactHttpsOrigin(origin))) {
    return undefined;
  }
  return unique.sort();
}

function validationError(
  profile: RendererProviderProfile,
  editable: EditableProvider,
  credentialConfigured: boolean,
  accessKey: string,
  secret: string,
): string | undefined {
  if (!isEdgeSpeech(profile)) {
    if (isComfyUi(profile)) {
      if (!exactComfyUiOrigin(editable.origin)) {
        return "Enter an exact loopback ComfyUI URL.";
      }
    } else if (!exactHttpsOrigin(editable.origin)) {
      return "Enter an exact HTTPS origin.";
    }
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
    !isEdgeSpeech(profile) &&
    editable.proxyOrigin.length > 0 &&
    !exactHttpsOrigin(editable.proxyOrigin)
  ) {
    return "Enter an exact HTTPS proxy origin.";
  }
  if (
    !isComfyUi(profile) &&
    !isEdgeSpeech(profile) &&
    parsedResultOrigins(editable.resultOrigins) === undefined
  ) {
    return "Enter up to 8 exact HTTPS result origins.";
  }
  if (
    isKling(profile) &&
    ((accessKey.length === 0) !== (secret.length === 0) ||
      (!credentialConfigured && (accessKey.length === 0 || secret.length === 0)))
  ) {
    return "Enter both Kling access and secret keys.";
  }
  if (
    !isComfyUi(profile) &&
    !isEdgeSpeech(profile) &&
    !isKling(profile) &&
    !credentialConfigured &&
    secret.length === 0
  ) {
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
    credential_kind: profile.credential_kind,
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
        verified: (isComfyUi(profile) || isRunningHub(profile)) && enabled
          ? true
          : model.verified,
      },
      ...profile.models.slice(1),
    ],
    endpoint: profile.endpoint.kind === "edge-speech"
      ? profile.endpoint
      : isComfyUi(profile)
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
    result_origins: isComfyUi(profile) || isEdgeSpeech(profile)
      ? []
      : parsedResultOrigins(editable.resultOrigins)!,
  };
}

function availabilityText(summary: WorkflowAvailability): string {
  return `${summary.ready} ready, ${summary.mapping_required} mapping required, ` +
    `${summary.unsupported_output} unsupported`;
}

function pendingActionMessage(
  action: RowAction,
  profile: RendererProviderProfile,
): string {
  switch (action) {
    case "refresh":
      return "Refreshing workflows";
    case "save":
      return "Saving provider";
    case "test":
      return isRemoteSafe(profile)
        ? "Testing connection"
        : "Validating configuration";
  }
}

function credentialForSave(
  profile: RendererProviderProfile,
  accessKey: string,
  secret: string,
): ProviderCredentialInput | undefined {
  if (isComfyUi(profile) || isEdgeSpeech(profile)) return undefined;
  if (isKling(profile)) {
    return accessKey.length === 0 || secret.length === 0
      ? undefined
      : {
          access_key: accessKey,
          kind: "kling-access-secret",
          secret_key: secret,
        };
  }
  return secret.length === 0 ? undefined : { kind: "bearer", secret };
}

function ProviderEditor({
  api,
  availability,
  beginOperation,
  finishOperation,
  isOperationCurrent,
  onAvailability,
  onProfileCommitted,
  operation,
  profile,
  profileResultToken,
}: ProviderEditorProps): React.JSX.Element {
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [editable, setEditable] = useState(() => editableProvider(profile));
  const [enabled, setEnabled] = useState(profile.enabled);
  const [accessKey, setAccessKey] = useState("");
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<RowStatus | undefined>();
  const editableRef = useRef(editable);
  const mounted = useRef(false);
  const ownedOperationTokens = useRef(new Set<number>());
  const credentialEditRevision = useRef(0);
  const editableRevision = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (
      profileResultToken === undefined ||
      ownedOperationTokens.current.has(profileResultToken)
    ) {
      return;
    }
    const canonicalEditable = editableProvider(profile);
    editableRef.current = canonicalEditable;
    setEditable(canonicalEditable);
    setCredentialConfigured(profile.credential_configured);
    setEnabled(profile.enabled);
  }, [profile, profileResultToken]);

  const updateEditable = (
    update: (current: EditableProvider) => EditableProvider,
  ): void => {
    editableRevision.current += 1;
    const next = update(editableRef.current);
    editableRef.current = next;
    setEditable(next);
  };

  const startAction = (next: RowAction, message: string): number | undefined => {
    const token = beginOperation(profile.profile_id, next);
    if (token === undefined) return undefined;
    ownedOperationTokens.current.add(token);
    setStatus({ kind: "pending", message });
    return token;
  };

  const finishAction = (token: number): void => {
    finishOperation(profile.profile_id, token);
  };

  const saveProvider = async (): Promise<void> => {
    if (operation !== undefined) return;
    const capturedEditable = editableRef.current;
    const capturedAccessKey = accessKey;
    const capturedSecret = secret;
    const capturedCredentialRevision = credentialEditRevision.current;
    const capturedEditableRevision = editableRevision.current;
    const error = validationError(
      profile,
      capturedEditable,
      credentialConfigured,
      capturedAccessKey,
      capturedSecret,
    );
    if (error !== undefined) {
      setStatus({ kind: "error", message: error });
      return;
    }

    const capturedDraft = providerDraft(
      profile,
      capturedEditable,
      enabled,
    );
    const token = startAction("save", "Saving provider");
    if (token === undefined) return;
    try {
      const credential = credentialForSave(
        profile,
        capturedAccessKey,
        capturedSecret,
      );
      if (credential !== undefined) {
        await api.providers.setCredential(profile.profile_id, credential);
        if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
          setCredentialConfigured(true);
          if (credentialEditRevision.current === capturedCredentialRevision) {
            setAccessKey("");
            setSecret("");
          }
        }
      }
      const committedProfile = await api.providers.upsert(capturedDraft);
      onProfileCommitted(profile.profile_id, token, committedProfile);
      if (
        mounted.current &&
        committedProfile.profile_id === profile.profile_id &&
        isOperationCurrent(profile.profile_id, token)
      ) {
        if (editableRevision.current === capturedEditableRevision) {
          const canonicalEditable = editableProvider(committedProfile);
          editableRef.current = canonicalEditable;
          setEditable(canonicalEditable);
        }
        setCredentialConfigured(committedProfile.credential_configured);
        setEnabled(committedProfile.enabled);
        setStatus({ kind: "success", message: "Provider saved" });
      }
    } catch {
      if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
        setStatus({ kind: "error", message: "Provider could not be saved." });
      }
    } finally {
      finishAction(token);
    }
  };

  const testProvider = async (): Promise<void> => {
    if (
      operation !== undefined ||
      !enabled ||
      (!isComfyUi(profile) &&
        !isEdgeSpeech(profile) &&
        !credentialConfigured)
    ) {
      return;
    }
    const token = startAction(
      "test",
      isRemoteSafe(profile) ? "Testing connection" : "Validating configuration",
    );
    if (token === undefined) return;
    try {
      const result = await api.providers.test(profile.profile_id);
      if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
        setStatus({
          kind: "success",
          message: result.mode === "remote-safe"
            ? "Connection successful"
            : "Configuration valid",
        });
      }
    } catch {
      if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
        setStatus({
          kind: "error",
          message: isRemoteSafe(profile)
            ? "Connection test failed."
            : "Configuration validation failed.",
        });
      }
    } finally {
      finishAction(token);
    }
  };

  const refreshWorkflows = async (): Promise<void> => {
    if (
      operation !== undefined ||
      !isRunningHub(profile) ||
      !credentialConfigured
    ) {
      return;
    }
    const token = startAction("refresh", "Refreshing workflows");
    if (token === undefined) return;
    try {
      const result = await api.providers.refreshWorkflows(profile.profile_id);
      if (result.profile_id === profile.profile_id) {
        onAvailability(profile.profile_id, token, result.workflow_availability);
        if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
          setStatus({ kind: "success", message: "Workflows refreshed" });
        }
      }
    } catch {
      if (mounted.current && isOperationCurrent(profile.profile_id, token)) {
        setStatus({ kind: "error", message: "Workflow refresh failed." });
      }
    } finally {
      finishAction(token);
    }
  };

  const busy = operation !== undefined;
  const visibleStatus = status ?? (operation === undefined
    ? undefined
    : {
        kind: "pending",
        message: pendingActionMessage(operation.action, profile),
      } as const);
  const statusRole = visibleStatus?.kind === "error" ? "alert" : "status";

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
        {isEdgeSpeech(profile) ? (
          <label className="field-label provider-service-label">
            <span>Service</span>
            <input
              className="provider-service-control"
              name="service"
              readOnly
              type="text"
              value="Microsoft Edge Speech"
            />
          </label>
        ) : (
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
        )}
        <label className="provider-checkbox provider-enabled-control">
          <input
            checked={enabled}
            disabled={busy}
            name="enabled"
            onChange={(event) => setEnabled(event.currentTarget.checked)}
            type="checkbox"
          />
          <span>Enabled</span>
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
        {isDirectProvider(profile) ? (
          <div className="provider-models" data-provider-models>
            <span className="provider-models__label">Models</span>
            <ul>
              {profile.models.map((model) => (
                <li key={model.model_id}>{model.model_id}</li>
              ))}
            </ul>
          </div>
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
        {!isComfyUi(profile) && !isEdgeSpeech(profile) ? (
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
            <label className="field-label provider-result-origins-label">
              <span>Result origins</span>
              <textarea
                autoComplete="off"
                name="result_origins"
                onChange={(event) => {
                  updateEditable((current) => ({
                    ...current,
                    resultOrigins: event.target.value,
                  }));
                }}
                rows={2}
                value={editable.resultOrigins}
                wrap="soft"
              />
            </label>
            {isKling(profile) ? (
              <>
                <label className="field-label provider-secret-label">
                  <span>Access Key</span>
                  <span className="secret-field">
                    <KeyRound aria-hidden="true" size={16} />
                    <input
                      autoComplete="new-password"
                      maxLength={256}
                      name="access_key"
                      onChange={(event) => {
                        credentialEditRevision.current += 1;
                        setAccessKey(event.target.value);
                      }}
                      type="password"
                      value={accessKey}
                    />
                  </span>
                </label>
                <label className="field-label provider-secret-label">
                  <span>Secret Key</span>
                  <span className="secret-field">
                    <KeyRound aria-hidden="true" size={16} />
                    <input
                      autoComplete="new-password"
                      maxLength={512}
                      name="secret_key"
                      onChange={(event) => {
                        credentialEditRevision.current += 1;
                        setSecret(event.target.value);
                      }}
                      type="password"
                      value={secret}
                    />
                  </span>
                </label>
              </>
            ) : (
              <label className="field-label provider-secret-label">
                <span>API key</span>
                <span className="secret-field">
                  <KeyRound aria-hidden="true" size={16} />
                  <input
                    autoComplete="new-password"
                    maxLength={65_536}
                    name="api_key"
                    onChange={(event) => {
                      credentialEditRevision.current += 1;
                      setSecret(event.target.value);
                    }}
                    type="password"
                    value={secret}
                  />
                </span>
              </label>
            )}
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
          aria-label={`${isRemoteSafe(profile) ? "Test" : "Validate"} ${profile.display_name}`}
          className="secondary-button provider-test-button"
          disabled={
            busy ||
            !enabled ||
            (!isComfyUi(profile) &&
              !isEdgeSpeech(profile) &&
              !credentialConfigured)
          }
          onClick={() => void testProvider()}
          title={isRemoteSafe(profile) ? "Test connection" : "Validate configuration"}
          type="button"
        >
          <PlugZap aria-hidden="true" size={17} />
          <span>{isRemoteSafe(profile) ? "Test" : "Validate"}</span>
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
        {visibleStatus !== undefined ? (
          <span
            className={
              visibleStatus.kind === "error"
                ? "error-text provider-status"
                : visibleStatus.kind === "success"
                  ? "success-text provider-status"
                  : "quiet-text provider-status"
            }
            data-provider-status
            role={statusRole}
          >
            {visibleStatus.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function ProviderSettings({
  api,
  onWorkflowCatalogChanged,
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
  const [providerOperations, setProviderOperations] = useState<
    Readonly<Record<string, ProviderOperation | undefined>>
  >({});
  const [profileResultTokens, setProfileResultTokens] = useState<
    Readonly<Record<string, number | undefined>>
  >({});
  const loadGeneration = useRef(0);
  const mounted = useRef(false);
  const operationCounter = useRef(0);
  const providerOperationsRef = useRef<
    Readonly<Record<string, ProviderOperation | undefined>>
  >({});

  const beginOperation = (
    profileId: string,
    action: RowAction,
  ): number | undefined => {
    if (providerOperationsRef.current[profileId] !== undefined) {
      return undefined;
    }
    const operation = Object.freeze({
      action,
      token: ++operationCounter.current,
    });
    const next = { ...providerOperationsRef.current, [profileId]: operation };
    providerOperationsRef.current = next;
    setProviderOperations(next);
    return operation.token;
  };

  const isOperationCurrent = (profileId: string, token: number): boolean =>
    providerOperationsRef.current[profileId]?.token === token;

  const finishOperation = (profileId: string, token: number): void => {
    if (!isOperationCurrent(profileId, token)) return;
    const next = { ...providerOperationsRef.current };
    delete next[profileId];
    providerOperationsRef.current = next;
    if (mounted.current) setProviderOperations(next);
  };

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
                    beginOperation={beginOperation}
                    finishOperation={finishOperation}
                    isOperationCurrent={isOperationCurrent}
                    onAvailability={(profileId, token, availability) => {
                      if (
                        !mounted.current ||
                        !isOperationCurrent(profileId, token)
                      ) return;
                      setWorkflowAvailability((current) => ({
                        ...current,
                        [profileId]: availability,
                      }));
                      onWorkflowCatalogChanged();
                    }}
                    onProfileCommitted={(profileId, token, committedProfile) => {
                      if (
                        !mounted.current ||
                        committedProfile.profile_id !== profileId ||
                        !isOperationCurrent(profileId, token)
                      ) {
                        return;
                      }
                      setProfiles((current) => current.map((candidate) =>
                        candidate.profile_id === profileId
                          ? committedProfile
                          : candidate
                      ));
                      setProfileResultTokens((current) => ({
                        ...current,
                        [profileId]: token,
                      }));
                      onWorkflowCatalogChanged();
                    }}
                    operation={providerOperations[profile.profile_id]}
                    profile={profile}
                    profileResultToken={profileResultTokens[profile.profile_id]}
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
