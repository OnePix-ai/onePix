import {
  ChevronDown,
  KeyRound,
  PlugZap,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import {
  canonicalProviderAlias,
  providerAliasConflict,
  safeProviderErrorCode,
  type ProviderOperationState,
  type RendererProviderProfile,
  type RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];
type Credential = Parameters<Api["providers"]["setCredential"]>[1];
type WorkflowAvailability = Awaited<
  ReturnType<Api["providers"]["refreshWorkflows"]>
>["workflow_availability"];

interface ProviderProfileCardProps {
  api: Api;
  beginOperation(action: ProviderOperationState["action"]): number | undefined;
  expanded: boolean;
  finishOperation(token: number): void;
  isOperationCurrent(token: number): boolean;
  onChanged(profile: RendererProviderProfile, token: number): void;
  onRemoved(profileId: string, token: number): void;
  onToggle(): void;
  onWorkflowCatalogChanged(): void;
  operation: ProviderOperationState | undefined;
  profile: RendererProviderProfile;
  profiles: readonly RendererProviderProfile[];
  template: RendererProviderTemplate | undefined;
}

interface Status {
  readonly kind: "error" | "pending" | "success";
  readonly message: MessageKey;
}

function isComfyUi(profile: RendererProviderProfile): boolean {
  return profile.endpoint.kind === "comfyui-local";
}

function isEdgeSpeech(profile: RendererProviderProfile): boolean {
  return profile.endpoint.kind === "edge-speech";
}

function isRunningHub(profile: RendererProviderProfile): boolean {
  return profile.template_id === "runninghub" || profile.provider_id === "runninghub";
}

function isKling(profile: RendererProviderProfile): boolean {
  return profile.credential_kind === "kling-access-secret";
}

function isRemoteSafe(profile: RendererProviderProfile): boolean {
  return profile.connection_mode === "remote-safe";
}

function hasEditable(
  template: RendererProviderTemplate | undefined,
  kind: RendererProviderTemplate["editable_fields"][number]["kind"],
  name: string,
): boolean {
  return template?.editable_fields.some((field) =>
    field.kind === kind && field.name === name
  ) ?? false;
}

function exactOrigin(value: string, profile: RendererProviderProfile): boolean {
  if (isComfyUi(profile)) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
    return match !== null && Number(match[1]) <= 65_535;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && value === url.origin && !url.hostname.includes("*");
  } catch {
    return false;
  }
}

function credentialForSave(
  profile: RendererProviderProfile,
  accessKey: string,
  secret: string,
): Credential | undefined {
  if (profile.credential_kind === "none") return undefined;
  if (isKling(profile)) {
    return accessKey.length > 0 && secret.length > 0
      ? { access_key: accessKey, kind: "kling-access-secret", secret_key: secret }
      : undefined;
  }
  return secret.length > 0 ? { kind: "bearer", secret } : undefined;
}

function errorMessage(error: unknown, fallback: MessageKey): MessageKey {
  switch (safeProviderErrorCode(error)) {
    case "PROVIDER_ALIAS_CONFLICT":
      return "providers.error.aliasConflict";
    case "PROVIDER_PROFILE_REFERENCED":
      return "providers.error.referenced";
    case "PROVIDER_PROFILE_DEFAULT":
      return "providers.error.defaultReferenced";
    default:
      return fallback;
  }
}

export function ProviderProfileCard({
  api,
  beginOperation,
  expanded,
  finishOperation,
  isOperationCurrent,
  onChanged,
  onRemoved,
  onToggle,
  onWorkflowCatalogChanged,
  operation,
  profile,
  profiles,
  template,
}: ProviderProfileCardProps): React.JSX.Element {
  const { t } = useI18n();
  const [alias, setAlias] = useState(profile.alias);
  const [origin, setOrigin] = useState(profile.endpoint.origin);
  const [progress, setProgress] = useState(profile.endpoint.kind === "comfyui-local"
    ? profile.endpoint.progress
    : "http");
  const [modelId, setModelId] = useState(profile.models[0]?.model_id ?? "");
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [accessKey, setAccessKey] = useState("");
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<Status | undefined>();
  const [availability, setAvailability] = useState<WorkflowAvailability | undefined>();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const mounted = useRef(true);
  const credentialRevision = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setAlias(profile.alias);
    setOrigin(profile.endpoint.origin);
    setProgress(profile.endpoint.kind === "comfyui-local" ? profile.endpoint.progress : "http");
    setModelId(profile.models[0]?.model_id ?? "");
    setCredentialConfigured(profile.credential_configured);
  }, [profile]);

  const busy = operation !== undefined;
  const canonicalAlias = canonicalProviderAlias(alias);
  const aliasConflict = canonicalAlias !== undefined && providerAliasConflict(
    alias,
    profile.provider_id,
    profiles,
    profile.profile_id,
  );
  const aliasValid = canonicalAlias !== undefined && !aliasConflict;
  const originValid = !hasEditable(template, "origin", "origin") || exactOrigin(origin, profile);
  const modelValid = !hasEditable(template, "model-id", "model_id") ||
    (modelId.length >= 1 && modelId.length <= 128);

  const run = async (
    action: ProviderOperationState["action"],
    pending: MessageKey,
    execute: (token: number) => Promise<void>,
  ): Promise<void> => {
    const token = beginOperation(action);
    if (token === undefined) return;
    setStatus({ kind: "pending", message: pending });
    try {
      await execute(token);
    } finally {
      finishOperation(token);
    }
  };

  const save = async (): Promise<void> => {
    if (!aliasValid || !originValid || !modelValid || busy || canonicalAlias === undefined) {
      setStatus({
        kind: "error",
        message: aliasConflict
          ? "providers.error.aliasConflict"
          : !aliasValid
          ? "providers.error.alias"
          : !originValid
          ? isComfyUi(profile) ? "providers.error.comfyOrigin" : "providers.error.httpsOrigin"
          : "providers.error.modelId",
      });
      return;
    }
    const capturedAccessKey = accessKey;
    const capturedSecret = secret;
    const capturedCredentialRevision = credentialRevision.current;
    await run("save", "providers.saving", async (token) => {
      try {
        const credential = credentialForSave(profile, capturedAccessKey, capturedSecret);
        if (credential !== undefined) {
          await api.providers.setCredential(profile.profile_id, credential);
          if (mounted.current && isOperationCurrent(token)) {
            setCredentialConfigured(true);
            if (credentialRevision.current === capturedCredentialRevision) {
              setAccessKey("");
              setSecret("");
            }
          }
        }
        const committed = await api.providers.update({
          alias: canonicalAlias,
          ...(hasEditable(template, "origin", "origin")
            ? { endpoint: {
                origin,
                ...(hasEditable(template, "enum", "progress") ? { progress } : {}),
              } }
            : hasEditable(template, "enum", "progress") ? { endpoint: { progress } } : {}),
          ...(hasEditable(template, "model-id", "model_id")
            ? { model_ids: [modelId] }
            : {}),
          profile_id: profile.profile_id,
        });
        if (mounted.current && isOperationCurrent(token)) {
          onChanged(committed, token);
          setCredentialConfigured(committed.credential_configured);
          setStatus({ kind: "success", message: "providers.saved" });
        }
      } catch (error) {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: errorMessage(error, "providers.saveFailed") });
        }
      }
    });
  };

  const testProvider = async (): Promise<void> => {
    if (busy || (profile.credential_kind !== "none" && !credentialConfigured)) return;
    await run(
      "test",
      isRemoteSafe(profile) ? "providers.testing" : "providers.validating",
      async (token) => {
        try {
          const result = await api.providers.test(profile.profile_id);
          if (mounted.current && isOperationCurrent(token)) {
            setStatus({
              kind: "success",
              message: result.mode === "remote-safe"
                ? "providers.connectionSuccessful"
                : "providers.configurationValid",
            });
          }
        } catch {
          if (mounted.current && isOperationCurrent(token)) {
            setStatus({
              kind: "error",
              message: isRemoteSafe(profile)
                ? "providers.connectionFailed"
                : "providers.validationFailed",
            });
          }
        }
      },
    );
  };

  const changeEnablement = async (): Promise<void> => {
    const enabling = !profile.enabled;
    if (busy || (enabling && profile.credential_kind !== "none" && !credentialConfigured)) {
      return;
    }
    await run(enabling ? "enable" : "disable", enabling
      ? "providers.enabling"
      : "providers.disabling", async (token) => {
      try {
        const committed = await api.providers.update({
          enabled: enabling,
          profile_id: profile.profile_id,
        });
        if (mounted.current && isOperationCurrent(token)) {
          onChanged(committed, token);
          setStatus({
            kind: "success",
            message: enabling ? "providers.enabledStatus" : "providers.disabledStatus",
          });
        }
      } catch (error) {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: errorMessage(error, "providers.enableFailed") });
        }
      }
    });
  };

  const refresh = async (): Promise<void> => {
    if (busy || !credentialConfigured) return;
    await run("refresh", "providers.refreshing", async (token) => {
      try {
        const result = await api.providers.refreshWorkflows(profile.profile_id);
        if (
          result.profile_id === profile.profile_id &&
          mounted.current &&
          isOperationCurrent(token)
        ) {
          setAvailability(result.workflow_availability);
          setStatus({ kind: "success", message: "providers.refreshed" });
          onWorkflowCatalogChanged();
        }
      } catch {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: "providers.refreshFailed" });
        }
      }
    });
  };

  const setDefault = async (capability: string, selectedModelId: string): Promise<void> => {
    if (busy || capability === "workflow") return;
    await run("default", "providers.settingDefault", async (token) => {
      try {
        await api.providers.setDefault({
          capability: capability as Parameters<Api["providers"]["setDefault"]>[0]["capability"],
          model_id: selectedModelId,
          profile_id: profile.profile_id,
        });
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "success", message: "providers.defaultSet" });
        }
      } catch (error) {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: errorMessage(error, "providers.defaultFailed") });
        }
      }
    });
  };

  const remove = async (): Promise<void> => {
    if (!confirmingRemove) {
      setConfirmingRemove(true);
      return;
    }
    await run("remove", "providers.removing", async (token) => {
      try {
        await api.providers.remove({ profile_id: profile.profile_id });
        if (mounted.current && isOperationCurrent(token)) onRemoved(profile.profile_id, token);
      } catch (error) {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: errorMessage(error, "providers.removeFailed") });
          setConfirmingRemove(false);
        }
      }
    });
  };

  const capabilities = [...new Set(profile.models.flatMap(({ capabilities: value }) => value))];
  const defaults = profile.models.flatMap((model) => model.capabilities
    .filter((capability) => capability !== "workflow")
    .map((capability) => ({ capability, modelId: model.model_id })));
  const triggerName = profile.alias === profile.display_name
    ? profile.alias
    : `${profile.alias} ${profile.display_name}`;

  return (
    <li className="provider-row" data-provider-row>
      <button
        aria-expanded={expanded}
        aria-label={triggerName}
        className="provider-row__trigger"
        onClick={onToggle}
        type="button"
      >
        <span className="provider-row__identity" title={triggerName}>
          <strong>{profile.alias}</strong>
          {profile.alias === profile.display_name ? null : <small>{profile.display_name}</small>}
        </span>
        <span className="provider-row__summary" aria-hidden="true">
          {profile.enabled ? t("providers.enabledStatus") : t("providers.disabledStatus")}
          {" · "}{capabilities.join(", ")}
        </span>
        <ChevronDown aria-hidden="true" size={18} />
      </button>
      {expanded ? (
        <form
          className="provider-editor"
          data-provider-editor
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="provider-profile-facts" aria-label={t("providers.safeSummary")}>
            <span>{profile.endpoint.origin}</span>
            <span>{t(profile.credential_configured
              ? "providers.credentialConfigured"
              : "providers.credentialMissing")}</span>
            <span>{t("providers.limitSummary", {
              concurrency: profile.limits.concurrency,
              timeout: profile.limits.total_timeout_ms,
            })}</span>
          </div>
          <div className="provider-editor__fields">
            <label className="field-label">
              <span>{t("providers.alias")}</span>
              <input
                autoComplete="off"
                maxLength={64}
                onChange={(event) => setAlias(event.currentTarget.value)}
                value={alias}
              />
            </label>
            {isEdgeSpeech(profile) ? (
              <label className="field-label provider-service-label">
                <span>{t("providers.service")}</span>
                <input readOnly type="text" value={t("providers.name.edgeSpeech")} />
              </label>
            ) : (
              <label className="field-label provider-origin-label">
                <span>{t(isComfyUi(profile) ? "providers.comfyUrl" : "providers.baseUrl")}</span>
                <input
                  autoComplete="url"
                  onChange={(event) => setOrigin(event.currentTarget.value)}
                  readOnly={!hasEditable(template, "origin", "origin")}
                  type="url"
                  value={origin}
                />
              </label>
            )}
            {isComfyUi(profile) ? (
              <label className="field-label">
                <span>{t("providers.progressMode")}</span>
                <select
                  disabled={!hasEditable(template, "enum", "progress")}
                  onChange={(event) => setProgress(event.currentTarget.value as "http" | "websocket")}
                  value={progress}
                >
                  <option value="http">HTTP</option>
                  <option value="websocket">WebSocket</option>
                </select>
              </label>
            ) : null}
            {hasEditable(template, "model-id", "model_id") ? (
              <label className="field-label">
                <span>{t("providers.modelId")}</span>
                <textarea
                  className="provider-model-control"
                  maxLength={128}
                  onChange={(event) => setModelId(event.currentTarget.value)}
                  rows={1}
                  value={modelId}
                />
              </label>
            ) : (
              <div className="provider-models" data-provider-models>
                <span className="provider-models__label">{t("providers.models")}</span>
                <ul>{profile.models.map((model) => <li key={model.model_id}>{model.model_id}</li>)}</ul>
              </div>
            )}
            <label className="field-label">
              <span>{t("providers.timeout")}</span>
              <input readOnly type="number" value={profile.limits.total_timeout_ms} />
            </label>
            <label className="field-label">
              <span>{t("providers.concurrency")}</span>
              <input readOnly type="number" value={profile.limits.concurrency} />
            </label>
            {!isComfyUi(profile) && !isEdgeSpeech(profile) ? (
              <>
                <label className="field-label">
                  <span>{t("providers.proxyUrl")}</span>
                  <input readOnly type="url" value={profile.endpoint.kind === "https"
                    ? profile.endpoint.proxy?.origin ?? ""
                    : ""} />
                </label>
                <label className="field-label provider-result-origins-label">
                  <span>{t("providers.resultOrigins")}</span>
                  <textarea readOnly rows={2} value={profile.result_origins.join("\n")} />
                </label>
                {isKling(profile) ? (
                  <>
                    <label className="field-label provider-secret-label">
                      <span>{t("providers.accessKey")}</span>
                      <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                        <input autoComplete="new-password" onChange={(event) => {
                          credentialRevision.current += 1;
                          setAccessKey(event.currentTarget.value);
                        }} type="password" value={accessKey} />
                      </span>
                    </label>
                    <label className="field-label provider-secret-label">
                      <span>{t("providers.secretKey")}</span>
                      <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                        <input autoComplete="new-password" onChange={(event) => {
                          credentialRevision.current += 1;
                          setSecret(event.currentTarget.value);
                        }} type="password" value={secret} />
                      </span>
                    </label>
                  </>
                ) : (
                  <label className="field-label provider-secret-label">
                    <span>{t("providers.apiKey")}</span>
                    <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                      <input autoComplete="new-password" onChange={(event) => {
                        credentialRevision.current += 1;
                        setSecret(event.currentTarget.value);
                      }} type="password" value={secret} />
                    </span>
                  </label>
                )}
              </>
            ) : null}
          </div>
          {isComfyUi(profile) ? (
            <p className="provider-availability provider-availability--ready">
              {t("providers.localReady")}
            </p>
          ) : isRunningHub(profile) ? (
            <p className={availability === undefined
              ? "provider-availability provider-availability--stale"
              : "provider-availability provider-availability--ready"} data-provider-availability>
              {availability === undefined
                ? t("providers.mappingRefresh")
                : t("providers.workflowSummary", {
                    mapping: availability.mapping_required,
                    ready: availability.ready,
                    unsupported: availability.unsupported_output,
                  })}
            </p>
          ) : null}
          {aliasConflict || canonicalAlias === undefined ? (
            <p className="error-text provider-status" role="alert">
              {t(aliasConflict ? "providers.error.aliasConflict" : "providers.error.alias")}
            </p>
          ) : null}
          <div aria-busy={busy} className="provider-actions" data-provider-actions>
            {isRunningHub(profile) ? (
              <button className="secondary-button provider-refresh-button" disabled={busy || !credentialConfigured} onClick={() => void refresh()} type="button">
                <RefreshCw aria-hidden="true" size={17} /> {t("providers.refreshWorkflows")}
              </button>
            ) : null}
            <button
              aria-label={t(isRemoteSafe(profile) ? "providers.testNamed" : "providers.validateNamed", { provider: profile.alias })}
              className="secondary-button provider-test-button"
              disabled={busy || (profile.credential_kind !== "none" && !credentialConfigured)}
              onClick={() => void testProvider()}
              type="button"
            >
              <PlugZap aria-hidden="true" size={17} />
              {t(isRemoteSafe(profile) ? "providers.test" : "providers.validate")}
            </button>
            <button className="action-button provider-save-button" disabled={busy || !aliasValid || !originValid || !modelValid} type="submit">
              <Save aria-hidden="true" size={17} /> {t("providers.save")}
            </button>
            <button
              aria-label={t(profile.enabled ? "providers.disableNamed" : "providers.enableNamed", { provider: profile.alias })}
              className="secondary-button"
              disabled={busy || (!profile.enabled && profile.credential_kind !== "none" && !credentialConfigured)}
              onClick={() => void changeEnablement()}
              type="button"
            >
              {t(profile.enabled ? "providers.disable" : "providers.enable")}
            </button>
            {defaults.map(({ capability, modelId: selectedModelId }) => (
              <button
                aria-label={t("providers.setDefaultNamed", {
                  capability,
                  model: selectedModelId,
                  provider: profile.alias,
                })}
                className="secondary-button"
                disabled={busy || !profile.enabled}
                key={`${capability}:${selectedModelId}`}
                onClick={() => void setDefault(capability, selectedModelId)}
                type="button"
              >
                {t("providers.setDefault", { capability })}
              </button>
            ))}
            <button
              aria-label={t(confirmingRemove ? "providers.confirmRemoveNamed" : "providers.removeNamed", { provider: profile.alias })}
              className="secondary-button provider-remove-button"
              disabled={busy}
              onClick={() => void remove()}
              type="button"
            >
              <Trash2 aria-hidden="true" size={17} />
              {t(confirmingRemove ? "providers.confirmRemove" : "providers.remove")}
            </button>
            {confirmingRemove ? (
              <button className="secondary-button" disabled={busy} onClick={() => setConfirmingRemove(false)} type="button">
                {t("common.cancel")}
              </button>
            ) : null}
            {status === undefined ? null : (
              <span className={status.kind === "error"
                ? "error-text provider-status"
                : status.kind === "success"
                ? "success-text provider-status"
                : "quiet-text provider-status"} data-provider-status role={status.kind === "error" ? "alert" : "status"}>
                {t(status.message)}
              </span>
            )}
          </div>
        </form>
      ) : null}
    </li>
  );
}
