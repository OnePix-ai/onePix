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
import { ProviderEditableFields } from "./ProviderEditableFields.js";
import {
  canonicalProviderAlias,
  providerFieldsValid,
  providerProfileFieldValues,
  providerAliasConflict,
  providerUpdateCommand,
  safeProviderErrorCode,
  type ProviderFieldValue,
  type ProviderFieldValues,
  type ProviderOperationState,
  type RendererProviderProfile,
  type RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];
type Credential = Parameters<Api["providers"]["setCredential"]>[1];
type WorkflowAvailability = Awaited<
  ReturnType<Api["providers"]["refreshWorkflows"]>
>["workflow_availability"];
type ModelCatalogRefresh = Awaited<ReturnType<Api["providers"]["refreshModels"]>>;
type VoiceCatalogResult = Awaited<ReturnType<Api["providers"]["voices"]>>;
type ManagedToolName = NonNullable<
  RendererProviderProfile["models"][number]["managed_tools"]
>[number];

const CREDENTIAL_MASK = "••••••••••••";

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

function isLocalEndpoint(profile: RendererProviderProfile): boolean {
  return profile.endpoint.kind === "comfyui-local" ||
    profile.endpoint.kind === "local-http";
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
  if (secret.length === 0) return undefined;
  return profile.credential_kind === "api-key"
    ? { kind: "api-key", secret }
    : { kind: "bearer", secret };
}

function lacksRequiredCredential(
  profile: RendererProviderProfile,
  credentialConfigured: boolean,
): boolean {
  return profile.credential_kind !== "none" &&
    profile.credential_required !== false &&
    !credentialConfigured;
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
  const [values, setValues] = useState<ProviderFieldValues>(() =>
    template === undefined ? {} : providerProfileFieldValues(template, profile)
  );
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [accessKey, setAccessKey] = useState("");
  const [secret, setSecret] = useState("");
  const [status, setStatus] = useState<Status | undefined>();
  const [availability, setAvailability] = useState<WorkflowAvailability | undefined>();
  const [voiceCatalog, setVoiceCatalog] = useState<VoiceCatalogResult>();
  const [voiceCatalogError, setVoiceCatalogError] = useState(false);
  const [voiceCatalogLoading, setVoiceCatalogLoading] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [selectedDefaults, setSelectedDefaults] = useState<Readonly<Record<string, string>>>({});
  const [selectedAgentModel, setSelectedAgentModel] = useState(
    profile.agent_default?.model_id ?? "",
  );
  const [selectedAgentTools, setSelectedAgentTools] = useState<
    readonly ManagedToolName[]
  >(profile.agent_default?.managed_tools?.tools ?? []);
  const [selectedAgentToolBudget, setSelectedAgentToolBudget] = useState(
    profile.agent_default?.managed_tools?.max_calls ?? 1,
  );
  const mounted = useRef(true);
  const accessKeyRevision = useRef(0);
  const secretRevision = useRef(0);
  const aliasRevision = useRef(0);
  const aliasDirty = useRef(false);
  const fieldRevisions = useRef(new Map<string, number>());
  const dirtyFields = useRef(new Set<string>());
  const voiceRequest = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      voiceRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    setAlias((current) => aliasDirty.current ? current : profile.alias);
    const incoming = template === undefined
      ? {}
      : providerProfileFieldValues(template, profile);
    setValues((current) => Object.fromEntries(
      Object.entries(incoming).map(([name, value]) => [
        name,
        dirtyFields.current.has(name) && current[name] !== undefined
          ? current[name]
          : value,
      ]),
    ));
    setCredentialConfigured(profile.credential_configured);
    setSelectedAgentModel(profile.agent_default?.model_id ?? "");
    setSelectedAgentTools(profile.agent_default?.managed_tools?.tools ?? []);
    setSelectedAgentToolBudget(profile.agent_default?.managed_tools?.max_calls ?? 1);
  }, [profile, template]);

  const busy = operation !== undefined;
  const providerDiscoveredCatalog = template?.model_catalog?.descriptor_source === "provider";
  const catalogPending = providerDiscoveredCatalog &&
    profile.models.length === 1 &&
    template?.profile_defaults.models.length === 1 &&
    profile.models[0]?.model_id === template.profile_defaults.models[0]?.model_id &&
    profile.models[0]?.verified === false;
  const availableModels = catalogPending ? [] : profile.models;
  const voiceModel = profile.adapter.id === "direct-tts"
    ? availableModels.find((model) =>
        model.verified && model.capabilities.includes("speech")
      )
    : undefined;
  const voiceCatalogSupported = voiceModel !== undefined;
  const modelRefreshSupported = template?.model_catalog?.mode === "refreshable";
  const profileEditorTemplate = modelRefreshSupported && template !== undefined
    ? {
        ...template,
        editable_fields: template.editable_fields.filter(
          (field) => field.kind !== "model-id",
        ),
      }
    : template;
  const canonicalAlias = canonicalProviderAlias(alias);
  const aliasConflict = canonicalAlias !== undefined && providerAliasConflict(
    alias,
    profile.provider_id,
    profiles,
    profile.profile_id,
  );
  const aliasValid = canonicalAlias !== undefined && !aliasConflict;
  const fieldsValid = template === undefined || providerFieldsValid(template, values);
  const klingCredentialError = status?.kind === "error" &&
    status.message === "providers.error.klingKeys";
  const klingCredentialErrorId = `${profile.profile_id}-kling-credential-error`;
  const updateValue = (name: string, value: ProviderFieldValue): void => {
    fieldRevisions.current.set(name, (fieldRevisions.current.get(name) ?? 0) + 1);
    dirtyFields.current.add(name);
    setValues((current) => ({ ...current, [name]: value }));
  };
  const updateAlias = (value: string): void => {
    aliasRevision.current += 1;
    aliasDirty.current = true;
    setAlias(value);
  };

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
    if (!aliasValid || !fieldsValid || busy || canonicalAlias === undefined) {
      const invalidField = template?.editable_fields.find((field) => {
        const selected = values[field.name];
        return selected === undefined ||
          !providerFieldsValid({ ...template, editable_fields: [field] }, {
            [field.name]: selected,
          });
      });
      setStatus({
        kind: "error",
        message: aliasConflict
          ? "providers.error.aliasConflict"
          : !aliasValid
          ? "providers.error.alias"
          : invalidField?.kind === "origin"
          ? profile.endpoint.kind === "comfyui-local"
            ? "providers.error.comfyOrigin"
            : profile.endpoint.kind === "local-http"
            ? "providers.error.localOrigin"
            : "providers.error.httpsOrigin"
          : invalidField?.kind === "model-id"
          ? "providers.error.modelId"
          : "providers.error.editableField",
      });
      return;
    }
    if (isKling(profile) && ((accessKey.length > 0) !== (secret.length > 0))) {
      setStatus({ kind: "error", message: "providers.error.klingKeys" });
      return;
    }
    const capturedAccessKey = accessKey;
    const capturedSecret = secret;
    const capturedAccessKeyRevision = accessKeyRevision.current;
    const capturedSecretRevision = secretRevision.current;
    const capturedAliasRevision = aliasRevision.current;
    const capturedDirtyFields = new Set(dirtyFields.current);
    const capturedFieldRevisions = new Map(fieldRevisions.current);
    await run("save", "providers.saving", async (token) => {
      try {
        const credential = credentialForSave(profile, capturedAccessKey, capturedSecret);
        if (credential !== undefined) {
          await api.providers.setCredential(profile.profile_id, credential);
          if (mounted.current && isOperationCurrent(token)) {
            setCredentialConfigured(true);
            if (accessKeyRevision.current === capturedAccessKeyRevision) {
              setAccessKey("");
            }
            if (secretRevision.current === capturedSecretRevision) {
              setSecret("");
            }
          }
        }
        const committed = await api.providers.update(template === undefined
          ? { alias: canonicalAlias, profile_id: profile.profile_id }
          : providerUpdateCommand(
              template,
              canonicalAlias,
              values,
              profile.profile_id,
            ));
        if (mounted.current && isOperationCurrent(token)) {
          if (aliasRevision.current === capturedAliasRevision) {
            aliasDirty.current = false;
            setAlias(committed.alias);
          }
          const committedValues = template === undefined
            ? {}
            : providerProfileFieldValues(template, committed);
          setValues((current) => Object.fromEntries(
            Object.entries(committedValues).map(([name, value]) => [
              name,
              fieldRevisions.current.get(name) !== capturedFieldRevisions.get(name) &&
                  current[name] !== undefined
                ? current[name]
                : value,
            ]),
          ));
          for (const name of capturedDirtyFields) {
            if (
              fieldRevisions.current.get(name) === capturedFieldRevisions.get(name)
            ) {
              dirtyFields.current.delete(name);
            }
          }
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
    if (busy || lacksRequiredCredential(profile, credentialConfigured)) return;
    await run(
      "test",
      isRemoteSafe(profile) ? "providers.testing" : "providers.validating",
      async (token) => {
        try {
          if (providerDiscoveredCatalog) {
            const result = await api.providers.refreshModels(profile.profile_id);
            if (
              result.profile_id === profile.profile_id &&
              result.stale === false &&
              mounted.current &&
              isOperationCurrent(token)
            ) {
              onChanged(profileWithModels(profile, result.models), token);
              setStatus({ kind: "success", message: "providers.connectionSuccessful" });
            }
            return;
          }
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
    if (busy || (enabling && lacksRequiredCredential(profile, credentialConfigured))) {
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

  const refreshModels = async (): Promise<void> => {
    if (busy || !modelRefreshSupported || !profile.enabled && !providerDiscoveredCatalog || lacksRequiredCredential(
      profile,
      credentialConfigured,
    )) return;
    await run("refresh", "providers.refreshingModels", async (token) => {
      try {
        const result: ModelCatalogRefresh = await api.providers.refreshModels(
          profile.profile_id,
        );
        if (
          result.profile_id === profile.profile_id &&
          result.stale === false &&
          mounted.current &&
          isOperationCurrent(token)
        ) {
          onChanged(profileWithModels(profile, result.models), token);
          setStatus({ kind: "success", message: "providers.modelsRefreshed" });
        }
      } catch {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: "providers.modelRefreshFailed" });
        }
      }
    });
  };

  useEffect(() => {
    const request = ++voiceRequest.current;
    setVoiceCatalog(undefined);
    setVoiceCatalogError(false);
    if (!expanded || !profile.enabled || voiceModel === undefined) {
      setVoiceCatalogLoading(false);
      return;
    }
    setVoiceCatalogLoading(true);
    void api.providers.voices(profile.profile_id, voiceModel.model_id).then(
      (result) => {
        if (mounted.current && request === voiceRequest.current) {
          const valid = matchesVoiceCatalog(
            result,
            profile.profile_id,
            profile.provider_id,
            voiceModel.model_id,
          );
          setVoiceCatalog(valid ? result : undefined);
          setVoiceCatalogError(!valid);
          setVoiceCatalogLoading(false);
        }
      },
      () => {
        if (mounted.current && request === voiceRequest.current) {
          setVoiceCatalogError(true);
          setVoiceCatalogLoading(false);
        }
      },
    );
  }, [api, expanded, profile.enabled, profile.profile_id, voiceModel?.model_id]);

  const refreshVoices = async (): Promise<void> => {
    if (
      busy ||
      !profile.enabled ||
      voiceModel === undefined ||
      lacksRequiredCredential(profile, credentialConfigured)
    ) return;
    const modelId = voiceModel.model_id;
    await run("refresh", "providers.refreshingVoices", async (token) => {
      try {
        const result = await api.providers.refreshVoices(
          profile.profile_id,
          modelId,
        );
        if (mounted.current && isOperationCurrent(token)) {
          const valid = matchesVoiceCatalog(
            result,
            profile.profile_id,
            profile.provider_id,
            modelId,
          );
          setVoiceCatalog(valid ? result : undefined);
          setVoiceCatalogError(!valid);
          setStatus({
            kind: valid ? "success" : "error",
            message: valid
              ? "providers.voicesRefreshed"
              : "providers.voiceRefreshFailed",
          });
        }
      } catch {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "error", message: "providers.voiceRefreshFailed" });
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

  const setAgentDefault = async (selectedModelId: string): Promise<void> => {
    if (busy) return;
    await run("default", "providers.settingAgentDefault", async (token) => {
      try {
        await api.providers.setAgentDefault({
          ...(selectedAgentTools.length === 0
            ? {}
            : {
                managed_tools: {
                  max_calls: selectedAgentToolBudget,
                  tools: selectedAgentTools,
                },
              }),
          model_id: selectedModelId,
          profile_id: profile.profile_id,
        });
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({ kind: "success", message: "providers.agentDefaultSet" });
        }
      } catch (error) {
        if (mounted.current && isOperationCurrent(token)) {
          setStatus({
            kind: "error",
            message: errorMessage(error, "providers.agentDefaultFailed"),
          });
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

  const capabilityOrder = [
    "text",
    "vision",
    "image",
    "video",
    "speech",
    "transcription",
    "realtime-speech",
    "workflow",
  ];
  const capabilities = [...new Set(availableModels.flatMap(
    ({ capabilities: value }) => value,
  ))].sort((left, right) =>
    capabilityOrder.indexOf(left) - capabilityOrder.indexOf(right)
  );
  const directEnabled = template?.invocation_scopes.includes("direct") ?? true;
  const agentEnabled = template?.invocation_scopes.includes("agent-interactive") ?? false;
  const defaults = directEnabled ? capabilities
    .filter((capability) => capability !== "workflow")
    .map((capability) => ({
      capability,
      models: availableModels.filter((model) =>
        model.verified && model.capabilities.includes(capability)
      ),
    }))
    .filter(({ models }) => models.length > 0) : [];
  const agentPlanningModels = agentEnabled ? availableModels.filter((model) =>
    model.verified && model.capabilities.includes("text")
  ) : [];
  const toggleAgentManagedTool = (
    tool: ManagedToolName,
    availableTools: readonly ManagedToolName[],
  ): void => {
    setSelectedAgentTools((current) => {
      const selected = new Set(current);
      if (selected.has(tool)) {
        selected.delete(tool);
        if (tool === "web_search") selected.delete("web_extractor");
      } else {
        selected.add(tool);
        if (
          tool === "web_extractor" &&
          availableTools.includes("web_search")
        ) selected.add("web_search");
      }
      return availableTools.filter((candidate) => selected.has(candidate));
    });
  };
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
            <span>{t(credentialConfigured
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
                onChange={(event) => updateAlias(event.currentTarget.value)}
                value={alias}
              />
            </label>
            {isEdgeSpeech(profile) ? (
              <label className="field-label provider-service-label">
                <span>{t("providers.service")}</span>
                <input readOnly type="text" value={t("providers.name.edgeSpeech")} />
              </label>
            ) : hasEditable(template, "origin", "origin") ? null : (
              <label className="field-label provider-origin-label">
                <span>{t("providers.baseUrl")}</span>
                <input
                  autoComplete="url"
                  readOnly
                  type="url"
                  value={profile.endpoint.origin}
                />
              </label>
            )}
            {profileEditorTemplate === undefined ? null : (
              <ProviderEditableFields
                onChange={updateValue}
                template={profileEditorTemplate}
                values={values}
              />
            )}
            {hasEditable(template, "model-id", "model_id") && !modelRefreshSupported ? (
              null
            ) : (
              <div className="provider-models" data-provider-models>
                <span className="provider-models__label">{t("providers.models")}</span>
                {availableModels.length === 0 ? (
                  <small>{t("providers.modelsPending")}</small>
                ) : <ul>{availableModels.map((model) => (
                  <li key={model.model_id}>
                    <span>{model.model_id}</span>
                  </li>
                ))}</ul>}
              </div>
            )}
            {hasEditable(template, "integer", "total_timeout_ms") ? null : (
              <label className="field-label">
                <span>{t("providers.timeout")}</span>
                <input readOnly type="number" value={profile.limits.total_timeout_ms} />
              </label>
            )}
            {hasEditable(template, "integer", "concurrency") ? null : (
              <label className="field-label">
                <span>{t("providers.concurrency")}</span>
                <input readOnly type="number" value={profile.limits.concurrency} />
              </label>
            )}
            {!voiceCatalogSupported ? null : (
              <div className="provider-models provider-voices" data-provider-voices>
                <span className="provider-models__label">{t("providers.voices")}</span>
                {voiceCatalogLoading ? (
                  <small>{t("common.loading")}</small>
                ) : voiceCatalogError ? (
                  <small>{t("providers.voiceCatalogUnavailable")}</small>
                ) : voiceCatalog?.catalog === null || voiceCatalog === undefined ? (
                  <small>{t("providers.noVoices")}</small>
                ) : (
                  <>
                    <ul>{voiceCatalog.catalog.voices.map((voice) => (
                      <li key={voice.voice_id}>{voice.display_name}</li>
                    ))}</ul>
                    {voiceCatalog.catalog.stale ? (
                      <small>{t("providers.voiceCatalogStale")}</small>
                    ) : null}
                  </>
                )}
                {voiceCatalog?.custom_voice_id_allowed ? (
                  <small>{t("providers.customVoiceAllowed")}</small>
                ) : null}
              </div>
            )}
            {!isLocalEndpoint(profile) && !isEdgeSpeech(profile) ? (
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
              </>
            ) : null}
            {profile.credential_kind === "none" ? null : isKling(profile) ? (
              <>
                <label className="field-label provider-secret-label">
                  <span>{t("providers.accessKey")}</span>
                  <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                    <input
                      aria-describedby={klingCredentialError
                        ? klingCredentialErrorId
                        : undefined}
                      aria-invalid={klingCredentialError || undefined}
                      autoComplete="new-password"
                      onChange={(event) => {
                      accessKeyRevision.current += 1;
                      setAccessKey(event.currentTarget.value);
                      if (klingCredentialError) setStatus(undefined);
                      }}
                      placeholder={credentialConfigured ? CREDENTIAL_MASK : undefined}
                      type="password"
                      value={accessKey}
                    />
                  </span>
                </label>
                <label className="field-label provider-secret-label">
                  <span>{t("providers.secretKey")}</span>
                  <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                    <input
                      aria-describedby={klingCredentialError
                        ? klingCredentialErrorId
                        : undefined}
                      aria-invalid={klingCredentialError || undefined}
                      autoComplete="new-password"
                      onChange={(event) => {
                      secretRevision.current += 1;
                      setSecret(event.currentTarget.value);
                      if (klingCredentialError) setStatus(undefined);
                      }}
                      placeholder={credentialConfigured ? CREDENTIAL_MASK : undefined}
                      type="password"
                      value={secret}
                    />
                  </span>
                </label>
              </>
            ) : (
              <label className="field-label provider-secret-label">
                <span>{t("providers.apiKey")}</span>
                <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                  <input autoComplete="new-password" onChange={(event) => {
                    secretRevision.current += 1;
                    setSecret(event.currentTarget.value);
                  }} placeholder={credentialConfigured
                    ? CREDENTIAL_MASK
                    : undefined} type="password" value={secret} />
                </span>
              </label>
            )}
          </div>
          {isLocalEndpoint(profile) ? (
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
            {modelRefreshSupported ? (
              <button
                className="secondary-button provider-refresh-button"
                disabled={
                  busy ||
                  !profile.enabled && !providerDiscoveredCatalog ||
                  lacksRequiredCredential(profile, credentialConfigured)
                }
                onClick={() => void refreshModels()}
                type="button"
              >
                <RefreshCw aria-hidden="true" size={17} /> {t("providers.refreshModels")}
              </button>
            ) : null}
            {voiceCatalogSupported ? (
              <button
                className="secondary-button provider-refresh-button"
                disabled={
                  busy ||
                  !profile.enabled ||
                  lacksRequiredCredential(profile, credentialConfigured)
                }
                onClick={() => void refreshVoices()}
                type="button"
              >
                <RefreshCw aria-hidden="true" size={17} /> {t("providers.refreshVoices")}
              </button>
            ) : null}
            <button
              aria-label={t(isRemoteSafe(profile) ? "providers.testNamed" : "providers.validateNamed", { provider: profile.alias })}
              className="secondary-button provider-test-button"
              disabled={busy || lacksRequiredCredential(profile, credentialConfigured)}
              onClick={() => void testProvider()}
              type="button"
            >
              <PlugZap aria-hidden="true" size={17} />
              {t(isRemoteSafe(profile) ? "providers.test" : "providers.validate")}
            </button>
            <button className="action-button provider-save-button" disabled={busy || !aliasValid || !fieldsValid} type="submit">
              <Save aria-hidden="true" size={17} /> {t("providers.save")}
            </button>
            <button
              aria-label={t(profile.enabled ? "providers.disableNamed" : "providers.enableNamed", { provider: profile.alias })}
              className="secondary-button"
              disabled={busy || (!profile.enabled && lacksRequiredCredential(
                profile,
                credentialConfigured,
              ))}
              onClick={() => void changeEnablement()}
              type="button"
            >
              {t(profile.enabled ? "providers.disable" : "providers.enable")}
            </button>
            {defaults.map(({ capability, models }) => {
              const selectedModelId = models.some(({ model_id }) =>
                model_id === selectedDefaults[capability]
              ) ? selectedDefaults[capability]! : models[0]!.model_id;
              return (
                <div className="provider-default-control" key={capability}>
                  <select
                    aria-label={t("providers.defaultModelSelector", { capability })}
                    disabled={busy || !profile.enabled}
                    onChange={(event) => setSelectedDefaults((current) => ({
                      ...current,
                      [capability]: event.currentTarget.value,
                    }))}
                    value={selectedModelId}
                  >
                    {models.map(({ model_id }) => (
                      <option key={model_id} value={model_id}>{model_id}</option>
                    ))}
                  </select>
                  <button
                    aria-label={t("providers.setDefaultNamed", {
                      capability,
                      model: selectedModelId,
                      provider: profile.alias,
                    })}
                    className="secondary-button"
                    disabled={busy || !profile.enabled}
                    onClick={() => void setDefault(capability, selectedModelId)}
                    type="button"
                  >
                    {t("providers.setDefault", { capability })}
                  </button>
                </div>
              );
            })}
            {agentPlanningModels.length === 0 ? null : (() => {
              const selectedModelId = agentPlanningModels.some(({ model_id }) =>
                model_id === selectedAgentModel
              ) ? selectedAgentModel : agentPlanningModels[0]!.model_id;
              const selectedModel = agentPlanningModels.find(({ model_id }) =>
                model_id === selectedModelId
              )!;
              const availableManagedTools = selectedModel.managed_tools ?? [];
              return (
                <div className="provider-default-control provider-default-control--agent">
                  <div className="provider-default-control__selection">
                    <select
                      aria-label={t("providers.agentModelSelector")}
                      disabled={busy || !profile.enabled}
                      onChange={(event) => {
                        setSelectedAgentModel(event.currentTarget.value);
                        setSelectedAgentTools([]);
                        setSelectedAgentToolBudget(1);
                      }}
                      value={selectedModelId}
                    >
                      {agentPlanningModels.map(({ model_id }) => (
                        <option key={model_id} value={model_id}>{model_id}</option>
                      ))}
                    </select>
                    <button
                      aria-label={t("providers.setAgentDefaultNamed", {
                        model: selectedModelId,
                        provider: profile.alias,
                      })}
                      className="secondary-button"
                      disabled={busy || !profile.enabled}
                      onClick={() => void setAgentDefault(selectedModelId)}
                      type="button"
                    >
                      {t("providers.setAgentDefault")}
                    </button>
                  </div>
                  {availableManagedTools.length === 0 ? null : (
                    <fieldset
                      aria-label={t("agent.managedTools.group")}
                      className="provider-managed-tools"
                      disabled={busy || !profile.enabled}
                    >
                      <legend>{t("agent.managedTools.group")}</legend>
                      <p className="quiet-text">{t("agent.managedTools.notice")}</p>
                      <div className="provider-managed-tools__choices">
                        {availableManagedTools.map((tool) => (
                          <label key={tool}>
                            <input
                              checked={selectedAgentTools.includes(tool)}
                              onChange={() => toggleAgentManagedTool(
                                tool,
                                availableManagedTools,
                              )}
                              type="checkbox"
                            />
                            <span>{t(`agent.managedTools.${tool}`)}</span>
                          </label>
                        ))}
                      </div>
                      <label className="field-label">
                        <span>{t("agent.managedTools.budget")}</span>
                        <select
                          disabled={selectedAgentTools.length === 0}
                          onChange={(event) => setSelectedAgentToolBudget(
                            Number(event.currentTarget.value),
                          )}
                          value={selectedAgentToolBudget}
                        >
                          {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
                            <option key={value} value={value}>{value}</option>
                          ))}
                        </select>
                      </label>
                    </fieldset>
                  )}
                </div>
              );
            })()}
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
              <span
                className={status.kind === "error"
                  ? "error-text provider-status"
                  : status.kind === "success"
                  ? "success-text provider-status"
                  : "quiet-text provider-status"}
                data-provider-status
                id={klingCredentialError ? klingCredentialErrorId : undefined}
                role={status.kind === "error" ? "alert" : "status"}
              >
                {t(status.message)}
              </span>
            )}
          </div>
        </form>
      ) : null}
    </li>
  );
}

function profileWithModels(
  profile: RendererProviderProfile,
  models: ModelCatalogRefresh["models"],
): RendererProviderProfile {
  return {
    ...profile,
    models: models.map((model) => ({
      ...model,
      adapter: { ...model.adapter },
      capabilities: [...model.capabilities],
      input_modalities: [...model.input_modalities],
      output_modalities: [...model.output_modalities],
    })),
  };
}

function matchesVoiceCatalog(
  result: VoiceCatalogResult,
  profileId: string,
  providerId: string,
  modelId: string,
): boolean {
  return result.catalog === null || (
    result.catalog.profile_id === profileId &&
    result.catalog.provider_id === providerId &&
    result.catalog.model_id === modelId
  );
}
