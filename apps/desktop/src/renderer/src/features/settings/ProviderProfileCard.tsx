import { modelTextSettingsSchema, type ModelTextSettings } from "@onepix/model-ports";
import { ModelCapabilityFields } from "./ModelCapabilityFields.js";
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
import { localizedProviderAlias, localizedProviderName } from "../../localization/provider-names.js";
import { CREDENTIAL_MASK } from "./credential-mask.js";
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

function hasModelCatalogCredential(profile: RendererProviderProfile): boolean {
  return profile.template_id === "volcengine-agent-plan";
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
  const { t, locale } = useI18n();
  const [alias, setAlias] = useState(profile.alias);
  const [modelSettings, setModelSettings] = useState<readonly ModelTextSettings[]>(() => profile.models.filter(model => model.catalog_status !== "pending" && model.capabilities.includes("text")).map(model => ({ model_id: model.model_id, context_window_tokens: model.context_window_tokens ?? null, reasoning_capability: model.reasoning_capability ?? null })));
  const [modelSettingsDirty, setModelSettingsDirty] = useState(false);
  const modelSettingsRevisions = useRef(new Map<string, number>());
  const [values, setValues] = useState<ProviderFieldValues>(() =>
    template === undefined ? {} : providerProfileFieldValues(template, profile)
  );
  const [credentialConfigured, setCredentialConfigured] = useState(
    profile.credential_configured,
  );
  const [accessKey, setAccessKey] = useState("");
  const [secret, setSecret] = useState("");
  const [catalogCredentialConfigured, setCatalogCredentialConfigured] = useState(profile.model_catalog_credential_configured === true);
  const [catalogAccessKey, setCatalogAccessKey] = useState("");
  const [catalogSecret, setCatalogSecret] = useState("");
  const [status, setStatus] = useState<Status | undefined>();
  const [availability, setAvailability] = useState<WorkflowAvailability | undefined>();
  const [voiceCatalog, setVoiceCatalog] = useState<VoiceCatalogResult>();
  const [voiceCatalogError, setVoiceCatalogError] = useState(false);
  const [voiceCatalogLoading, setVoiceCatalogLoading] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const mounted = useRef(true);
  const accessKeyRevision = useRef(0);
  const secretRevision = useRef(0);
  const catalogAccessKeyRevision = useRef(0);
  const catalogSecretRevision = useRef(0);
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
    setCatalogCredentialConfigured(profile.model_catalog_credential_configured === true);
    const incomingModels = profile.models.filter(model => model.catalog_status !== "pending" && model.capabilities.includes("text")).map(model => ({ model_id: model.model_id, context_window_tokens: model.context_window_tokens ?? null, reasoning_capability: model.reasoning_capability ?? null }));
    const incomingIds = new Set(incomingModels.map(model => model.model_id));
    // A refreshed identity is a different model. Retain drafts only for exact
    // surviving IDs, and expose newly discovered models with their own defaults.
    for (const modelId of modelSettingsRevisions.current.keys()) {
      if (!incomingIds.has(modelId)) modelSettingsRevisions.current.delete(modelId);
    }
    setModelSettings(current => {
      const drafts = new Map(current.map(model => [model.model_id, model]));
      return incomingModels.map(model => modelSettingsRevisions.current.has(model.model_id) ? drafts.get(model.model_id) ?? model : model);
    });
    setModelSettingsDirty(modelSettingsRevisions.current.size > 0);
  }, [profile, template, modelSettingsDirty]);

  const busy = operation !== undefined;
  const providerDiscoveredCatalog = template?.model_catalog?.descriptor_source === "provider";
  const catalogPending = providerDiscoveredCatalog &&
    profile.models.length === 1 &&
    template?.profile_defaults.models.length === 1 &&
    profile.models[0]?.model_id === template.profile_defaults.models[0]?.model_id &&
    profile.models[0]?.verified === false;
  const availableModels = catalogPending ? [] : profile.models;
  const eligibleModels = availableModels.filter(model => model.catalog_status !== "pending");
  const voiceModel = profile.adapter.id === "direct-tts"
    ? eligibleModels.find((model) =>
        model.verified && model.capabilities.includes("speech")
      )
    : undefined;
  const voiceCatalogSupported = voiceModel !== undefined;
  const modelRefreshSupported = template?.model_catalog?.mode === "refreshable";
  const modelRefreshUnavailable = hasModelCatalogCredential(profile)
    ? !catalogCredentialConfigured
    : !profile.enabled && !providerDiscoveredCatalog || lacksRequiredCredential(profile, credentialConfigured);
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
  const fieldsValid = profileEditorTemplate === undefined ||
    providerFieldsValid(profileEditorTemplate, values);
  const fixedOriginLabelId = `${profile.profile_id}-origin-label`;
  const fixedOriginHintId = `${profile.profile_id}-origin-hint`;
  const klingCredentialError = status?.kind === "error" &&
    status.message === "providers.error.klingKeys";
  const klingCredentialErrorId = `${profile.profile_id}-kling-credential-error`;
  const catalogCredentialError = status?.kind === "error" && status.message === "providers.error.catalogKeys";
  const catalogCredentialErrorId = `${profile.profile_id}-catalog-credential-error`;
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
    if (modelSettings.some(value => !modelTextSettingsSchema.safeParse(value).success)) { setStatus({ kind: "error", message: "providers.error.editableField" }); return; }
    if (!aliasValid || !fieldsValid || busy || canonicalAlias === undefined) {
      const invalidField = profileEditorTemplate?.editable_fields.find((field) => {
        const selected = values[field.name];
        return selected === undefined ||
          !providerFieldsValid({ ...profileEditorTemplate, editable_fields: [field] }, {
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
    if (hasModelCatalogCredential(profile) && ((catalogAccessKey.length > 0) !== (catalogSecret.length > 0))) {
      setStatus({ kind: "error", message: "providers.error.catalogKeys" });
      return;
    }
    const capturedAccessKey = accessKey;
    const capturedSecret = secret;
    const capturedAccessKeyRevision = accessKeyRevision.current;
    const capturedSecretRevision = secretRevision.current;
    const capturedCatalogAccessKey = catalogAccessKey;
    const capturedCatalogSecret = catalogSecret;
    const capturedCatalogAccessKeyRevision = catalogAccessKeyRevision.current;
    const capturedCatalogSecretRevision = catalogSecretRevision.current;
    const capturedAliasRevision = aliasRevision.current;
    const capturedDirtyFields = new Set(dirtyFields.current);
    const capturedFieldRevisions = new Map(fieldRevisions.current);
    const capturedModelSettingsRevisions = new Map(modelSettingsRevisions.current);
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
        if (hasModelCatalogCredential(profile) && capturedCatalogAccessKey.length > 0 && capturedCatalogSecret.length > 0) {
          await api.providers.setCredential(profile.profile_id, { kind: "volcengine-access-secret", access_key: capturedCatalogAccessKey, secret_key: capturedCatalogSecret }, "model-catalog");
          if (mounted.current && isOperationCurrent(token)) {
            setCatalogCredentialConfigured(true);
            if (catalogAccessKeyRevision.current === capturedCatalogAccessKeyRevision) setCatalogAccessKey("");
            if (catalogSecretRevision.current === capturedCatalogSecretRevision) setCatalogSecret("");
          }
        }
        const updateCommand = template === undefined
          ? { alias: canonicalAlias, profile_id: profile.profile_id }
          : providerUpdateCommand(
              template,
              canonicalAlias,
              values,
              profile.profile_id,
            );
        const modelSlots = new Map(profile.models.map((model, index) => [model.model_id, index]));
        const settings = modelSettings.filter(value => capturedModelSettingsRevisions.has(value.model_id) && modelSlots.has(value.model_id)).map(value => {
          // Editable model IDs name the replacement model at the same template slot.
          // Refreshed catalogs omit model_ids and retain exact descriptor identities.
          const slot = modelSlots.get(value.model_id)!;
          return { ...value, model_id: updateCommand.model_ids?.[slot] ?? value.model_id };
        });
        const committed = await api.providers.update({ ...updateCommand, ...(settings.length ? { model_settings: settings } : {}) });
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
          for (const [modelId, revision] of capturedModelSettingsRevisions) {
            if (modelSettingsRevisions.current.get(modelId) === revision) modelSettingsRevisions.current.delete(modelId);
          }
          setModelSettingsDirty(modelSettingsRevisions.current.size > 0);
          onChanged(committed, token);
          setCredentialConfigured(committed.credential_configured);
          setCatalogCredentialConfigured(committed.model_catalog_credential_configured === true);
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
    if (busy || !modelRefreshSupported || modelRefreshUnavailable) return;
    await run("refresh", "providers.refreshingModels", async (token) => {
      try {
        const result: ModelCatalogRefresh = await api.providers.refreshModels(
          profile.profile_id,
        );
        if (result.profile_id !== profile.profile_id || result.stale !== false) throw new Error("Model catalog response is unavailable");
        if (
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
  const capabilities = [...new Set(eligibleModels.flatMap(
    ({ capabilities: value }) => value,
  ))].sort((left, right) =>
    capabilityOrder.indexOf(left) - capabilityOrder.indexOf(right)
  );
  const providerName = localizedProviderName(profile, locale);
  const profileLabel = localizedProviderAlias(profile, locale);
  const triggerName = profileLabel === providerName ? profileLabel : `${profileLabel} ${providerName}`;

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
          <strong>{profileLabel}</strong>
          {profileLabel === providerName ? null : <small>{providerName}</small>}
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
          {profile.template_id === "volcengine-agent-plan" ? (
            <p className="quiet-text provider-status">{t("providers.arkAgentPlanNotice")}</p>
          ) : null}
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
                <span id={fixedOriginLabelId}>{t("providers.baseUrl")}</span>
                <input
                  aria-describedby={fixedOriginHintId}
                  aria-labelledby={fixedOriginLabelId}
                  autoComplete="url"
                  readOnly
                  type="url"
                  value={profile.template_id === "volcengine-agent-plan" ? `${profile.endpoint.origin}/api/plan/v3` : profile.endpoint.origin}
                />
                <small id={fixedOriginHintId}>{t("providers.fixedOriginHint")}</small>
              </label>
            )}
            {profileEditorTemplate === undefined ? null : (
              <><ProviderEditableFields
                onChange={updateValue}
                template={{ ...profileEditorTemplate, editable_fields: profileEditorTemplate.editable_fields.filter(field => !hasModelCatalogCredential(profile) || field.name !== "model_catalog_edition") }}
                values={values}
              />
              <ModelCapabilityFields values={modelSettings} disabled={busy} onChange={values => {
                for (const value of values) {
                  const previous = modelSettings.find(entry => entry.model_id === value.model_id);
                  if (JSON.stringify(value) !== JSON.stringify(previous)) modelSettingsRevisions.current.set(value.model_id, (modelSettingsRevisions.current.get(value.model_id) ?? 0) + 1);
                }
                setModelSettings(values);
                setModelSettingsDirty(modelSettingsRevisions.current.size > 0);
              }} /></>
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
                    {model.catalog_status === "pending" ? <small>{t("providers.modelsPendingAdaptation")}</small> : null}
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
          {hasModelCatalogCredential(profile) ? (
            <details className="provider-catalog-configuration">
              <summary>{t("providers.catalogRefreshOptional")}</summary>
              <p className="quiet-text">{t("providers.catalogRefreshAuthentication")}</p>
              <div className="provider-editor__fields">
                {profileEditorTemplate === undefined ? null : <ProviderEditableFields
                  onChange={updateValue}
                  template={{ ...profileEditorTemplate, editable_fields: profileEditorTemplate.editable_fields.filter(field => field.name === "model_catalog_edition") }}
                  values={values}
                />}
                <label className="field-label provider-secret-label">
                  <span>{t("providers.catalogAccessKey")}</span>
                  <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                    <input
                      aria-describedby={catalogCredentialError ? catalogCredentialErrorId : undefined}
                      aria-invalid={catalogCredentialError || undefined}
                      autoComplete="new-password"
                      onChange={event => { catalogAccessKeyRevision.current += 1; setCatalogAccessKey(event.currentTarget.value); if (catalogCredentialError) setStatus(undefined); }}
                      placeholder={catalogCredentialConfigured ? CREDENTIAL_MASK : undefined}
                      type="password"
                      value={catalogAccessKey}
                    />
                  </span>
                </label>
                <label className="field-label provider-secret-label">
                  <span>{t("providers.catalogSecretKey")}</span>
                  <span className="secret-field"><KeyRound aria-hidden="true" size={16} />
                    <input
                      aria-describedby={catalogCredentialError ? catalogCredentialErrorId : undefined}
                      aria-invalid={catalogCredentialError || undefined}
                      autoComplete="new-password"
                      onChange={event => { catalogSecretRevision.current += 1; setCatalogSecret(event.currentTarget.value); if (catalogCredentialError) setStatus(undefined); }}
                      placeholder={catalogCredentialConfigured ? CREDENTIAL_MASK : undefined}
                      type="password"
                      value={catalogSecret}
                    />
                  </span>
                </label>
              </div>
              <p className="quiet-text provider-status">{t(catalogCredentialConfigured ? "providers.catalogCredentialConfigured" : "providers.catalogCredentialMissing")}</p>
            </details>
          ) : null}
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
                  modelRefreshUnavailable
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
              aria-label={t(isRemoteSafe(profile) ? "providers.testNamed" : "providers.validateNamed", { provider: profileLabel })}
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
              aria-label={t(profile.enabled ? "providers.disableNamed" : "providers.enableNamed", { provider: profileLabel })}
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
            <button
              aria-label={t(confirmingRemove ? "providers.confirmRemoveNamed" : "providers.removeNamed", { provider: profileLabel })}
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
                id={klingCredentialError ? klingCredentialErrorId : catalogCredentialError ? catalogCredentialErrorId : undefined}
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
