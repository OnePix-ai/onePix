import {
  manualProviderModelTypeSchema,
  modelTextSettingsSchema,
  providerTemplateHasEditableModelList,
  providerTemplateSupportsProxy,
  safeProviderProxySchema,
  type ModelTextSettings,
  type ProviderModelTypeAssignment,
} from "@onepix/model-ports";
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
import type { ModelImageInput } from "./ModelCapabilityFields.js";
import { isValidProviderModelId, ProviderModelList, type ProviderModelRow, type ProviderModelTypeState } from "./ProviderModelList.js";
import {
  canonicalProviderAlias,
  providerFieldsValid,
  providerProfileFieldValues,
  providerSettingsFieldTemplate,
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
  onChanged(profile: RendererProviderProfile, token: number, source?: "probe"): void;
  onModelsRefreshed(models: ModelCatalogRefresh["models"], token: number): Promise<void>;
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

function savedModelKey(modelId: string): string {
  return `saved:${modelId}`;
}

function modelRowId(row: ProviderModelRow): string {
  return row.key === savedModelKey(row.modelId) ? row.modelId : row.modelId.trim();
}

export function ProviderProfileCard({
  api,
  beginOperation,
  expanded,
  finishOperation,
  isOperationCurrent,
  onChanged,
  onModelsRefreshed,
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
  const [modelDraft, setModelDraft] = useState<readonly ProviderModelRow[]>();
  const modelDraftRevision = useRef(0);
  const [capabilityDrafts, setCapabilityDrafts] = useState<ReadonlyMap<string, ModelTextSettings>>(() => new Map());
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
  }, [profile, template]);

  const busy = operation !== undefined;
  const templatePlaceholder = template?.model_catalog?.descriptor_source === "provider"
    ? template.profile_defaults.models.find(model => model.catalog_status === "pending" && !model.verified)
    : undefined;
  const availableModels = templatePlaceholder === undefined ? profile.models : profile.models.filter(model =>
    model.model_id !== templatePlaceholder.model_id || model.verified ||
      model.capabilities.length !== templatePlaceholder.capabilities.length
  );
  const eligibleModels = availableModels.filter(model => model.catalog_status !== "pending");
  const pendingModelIds = new Set(availableModels
    .filter(model => model.catalog_status === "pending")
    .map(model => model.model_id));
  const voiceModel = profile.adapter.id === "direct-tts"
    ? eligibleModels.find((model) => model.verified && model.capabilities.includes("speech"))
    : undefined;
  const voiceCatalogSupported = voiceModel !== undefined;
  const showModelRefresh = template?.model_catalog?.mode === "refreshable";
  const modelRefreshUnavailable = hasModelCatalogCredential(profile)
    ? !catalogCredentialConfigured
    : lacksRequiredCredential(profile, credentialConfigured);
  const editableModels = template !== undefined && providerTemplateHasEditableModelList(template);
  const maxModels = template?.model_catalog?.max_models ?? 10_000;
  const modelRows: readonly ProviderModelRow[] = modelDraft ?? availableModels.map(model => ({
    key: savedModelKey(model.model_id),
    modelId: model.model_id,
  }));
  const modelIds = modelRows.map(modelRowId);
  const uniqueIds = new Set(modelIds);
  const modelIdsValid = modelDraft === undefined || (
    modelIds.length <= maxModels && uniqueIds.size === modelIds.length &&
    modelIds.every(isValidProviderModelId)
  );
  const modelsChanged = modelDraft !== undefined && (
    modelIds.length !== availableModels.length ||
    modelIds.some((id, index) => id !== availableModels[index]?.model_id)
  );

  const descriptors = new Map(availableModels.map(model => [model.model_id, model]));
  const modelTypes = new Map<string, ProviderModelTypeState>();
  const modelTypeAssignments: ProviderModelTypeAssignment[] = [];
  const isTokenPlan = template?.provider_id === "aliyun-token-plan";
  const isArkPlan = template?.provider_id === "volcengine-agent-plan";
  const supportsModelTypeAssignment = isTokenPlan || isArkPlan;
  const pinnedModels = template?.model_catalog?.mode === "manual" ? template.profile_defaults.models : undefined;
  const modelChoices = pinnedModels?.flatMap(model => {
    const type = model.capabilities[0];
    return type === undefined ? [] : [{ modelId: model.model_id, type }];
  });
  const knownModels = new Map(template?.profile_defaults.models.map(model => [model.model_id, model]));
  const modelTypeForRow = (row: ProviderModelRow): ProviderModelTypeState | undefined => {
    const modelId = modelRowId(row);
    if (!modelId || (!supportsModelTypeAssignment && pinnedModels === undefined)) return undefined;
    const saved = descriptors.get(modelId);
    const knownType = knownModels.get(modelId)?.capabilities[0] ?? (
      isTokenPlan && saved?.catalog_status === undefined ? saved?.capabilities[0] : undefined
    );
    if (knownType !== undefined) return { editable: false, value: knownType };
    if (!supportsModelTypeAssignment) return undefined;
    const savedType = manualProviderModelTypeSchema.safeParse(saved?.capabilities[0]);
    return { editable: true, value: row.typeDraft?.modelId === modelId ? row.typeDraft.value : savedType.data ?? null };
  };
  for (const row of modelRows) {
    const type = modelTypeForRow(row);
    if (type === undefined) continue;
    modelTypes.set(row.key, type);
    if (type.editable) {
      const modelId = modelRowId(row);
      const savedType = manualProviderModelTypeSchema.safeParse(descriptors.get(modelId)?.capabilities[0]);
      if (type.value !== (savedType.data ?? null)) modelTypeAssignments.push({ model_id: modelId, type: type.value });
    }
  }
  const rowWithModelId = (row: ProviderModelRow, value: string): ProviderModelRow => {
    const modelId = value.trim();
    if (value === row.modelId || modelId === row.modelId) return row;
    return supportsModelTypeAssignment && modelTypes.get(row.key)?.value === "text"
      ? { ...row, modelId, typeDraft: { modelId, value: "text" } }
      : { ...row, modelId };
  };
  const supportsUnlistedTextModel = editableModels && template.model_catalog?.descriptor_source === undefined &&
    template.capabilities.includes("text");
  const settingsForRow = (row: ProviderModelRow): ModelTextSettings | undefined => {
    const modelId = modelRowId(row);
    const descriptor = descriptors.get(modelId);
    const type = modelTypeForRow(row);
    const supportsText = type !== undefined ? type.value === "text"
      : descriptor === undefined ? supportsUnlistedTextModel
        : descriptor.catalog_status !== "pending" && descriptor.capabilities.includes("text");
    if (template === undefined || !supportsText || !modelId) return undefined;
    const draft = capabilityDrafts.get(row.key);
    return draft?.model_id === modelId ? draft : {
      model_id: modelId,
      context_window_tokens: descriptor?.context_window_tokens ?? null,
      reasoning_capability: descriptor?.reasoning_capability ?? null,
      ...(descriptor?.vision_override === undefined ? {} : { vision_override: descriptor.vision_override }),
    };
  };
  const imageInputForRow = (row: ProviderModelRow): ModelImageInput | undefined => {
    if (!template?.capabilities.includes("vision") || !template.capabilities.includes("text")) return undefined;
    const modelId = modelRowId(row);
    const saved = descriptors.get(modelId);
    const probeState = saved?.image_probe_state;
    const canCheck = profile.enabled && probeState !== undefined && row.key === savedModelKey(modelId);
    return {
      supported: saved?.capabilities.includes("vision") === true,
      probeState,
      ...(!canCheck ? {} : {
        check: async () => {
          const token = beginOperation("test");
          if (token === undefined) throw new Error("Provider is busy");
          try {
            const result = await api.providers.probeModelCapabilities({
              schema_version: 1, profile_id: profile.profile_id, model_id: modelId,
              ...(probeState === "unknown" && saved?.planning_capability === "supported" ? { reuse_verified: true as const } : {}),
              probe_authorization: { allow_unknown_cost: true, max_calls: 2 },
            });
            if (result.profile_id !== profile.profile_id || result.model_id !== modelId) throw new Error("Invalid model probe");
            const { profiles } = await api.providers.settings();
            const committed = profiles.find(candidate => candidate.profile_id === profile.profile_id);
            if (!committed || !isOperationCurrent(token)) throw new Error("Stale model probe");
            onChanged(committed, token, "probe");
            if (!result.vision_observation || result.vision_observation.state === "unknown") throw new Error("No image input result");
          } finally {
            finishOperation(token);
          }
        },
      }),
    };
  };
  const capabilityRows = modelRows.flatMap(row => {
    const settings = settingsForRow(row);
    return settings === undefined ? [] : [{ key: row.key, settings }];
  });
  const modelSettings = capabilityRows.map(({ settings }) => settings);
  const profileEditorTemplate = template === undefined ? undefined : providerSettingsFieldTemplate(template);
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
  const proxySupported = template !== undefined && providerTemplateSupportsProxy(template);
  const draftOrigin = typeof values.origin === "string" ? values.origin : undefined;
  const loopbackDraft = draftOrigin?.startsWith("http://127.0.0.1:") === true;
  const showProxy = proxySupported && !loopbackDraft && (
    profile.endpoint.kind === "https" || draftOrigin?.startsWith("https://") === true
  );
  const proxyValue = typeof values.proxy === "string" ? values.proxy : "";
  const proxyError = status?.message === "providers.error.proxyOrigin";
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

  const updateModelDraft = (rows: readonly ProviderModelRow[], change?: { key: string; settings: ModelTextSettings }): void => {
    modelDraftRevision.current += 1;
    if (rows !== modelRows) setModelDraft(rows);
    const idsByKey = new Map(rows.map(row => [row.key, modelRowId(row)]));
    setCapabilityDrafts(current => {
      const next = new Map([...current].filter(([key, settings]) => idsByKey.get(key) === settings.model_id));
      if (change !== undefined) next.set(change.key, change.settings);
      return next;
    });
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
    if (!modelIdsValid) return;
    if (modelSettings.some(value => !modelTextSettingsSchema.safeParse(value).success)) {
      setStatus({ kind: "error", message: "providers.error.editableField" });
      return;
    }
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
          : "providers.error.editableField",
      });
      return;
    }
    const clearProxyForLoopback = proxySupported && loopbackDraft && profile.endpoint.proxy !== null;
    let proxyUpdate: typeof profile.endpoint.proxy | undefined = clearProxyForLoopback ? null : undefined;
    if (showProxy && dirtyFields.current.has("proxy")) {
      const origin = proxyValue.trim();
      const candidate = safeProviderProxySchema.nullable().safeParse(origin === "" ? null : { origin });
      if (!candidate.success) {
        setStatus({ kind: "error", message: "providers.error.proxyOrigin" });
        return;
      }
      proxyUpdate = candidate.data;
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
    const capturedModelRevision = modelDraftRevision.current;
    const savedCapabilities = capabilityRows.filter(({ key, settings }) => capabilityDrafts.get(key) === settings);
    const settings = savedCapabilities.map(({ settings }) => settings);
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
        const committed = await api.providers.update({
          ...updateCommand,
          ...(modelsChanged ? { model_ids: modelIds } : {}),
          ...(modelTypeAssignments.length > 0 ? { model_types: modelTypeAssignments } : {}),
          ...(proxyUpdate === undefined ? {} : { endpoint: { ...updateCommand.endpoint, proxy: proxyUpdate } }),
          ...(settings.length ? { model_settings: settings } : {}),
        });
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
          if (modelDraftRevision.current === capturedModelRevision) setModelDraft(undefined);
          if (savedCapabilities.length > 0) {
            setCapabilityDrafts(current => {
              const remaining = new Map(current);
              for (const { key, settings } of savedCapabilities) {
                if (remaining.get(key) === settings) remaining.delete(key);
              }
              return remaining;
            });
          }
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
    if (busy || !showModelRefresh || modelRefreshUnavailable) return;
    await run("refresh", "providers.refreshingModels", async (token) => {
      try {
        const result: ModelCatalogRefresh = await api.providers.refreshModels(
          profile.profile_id,
        );
        if (result.profile_id !== profile.profile_id || result.stale !== false) {
          throw new Error("Model catalog response is unavailable");
        }
        if (!mounted.current || !isOperationCurrent(token)) return;
        await onModelsRefreshed(result.models, token);
        if (mounted.current && isOperationCurrent(token)) {
          setModelDraft(undefined);
          const retainedKeys = new Set(result.models.filter(model => model.catalog_status !== "pending")
            .map(model => savedModelKey(model.model_id)));
          setCapabilityDrafts(current => new Map(
            [...current].filter(([key]) => retainedKeys.has(key)),
          ));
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
          {capabilities.length > 0 ? ` · ${capabilities.join(", ")}` : null}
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
                value={profile.template_id === "alibaba-qwen" && alias === profile.alias ? profileLabel : alias}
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
              <ProviderEditableFields
                onChange={updateValue}
                template={{ ...profileEditorTemplate, editable_fields: profileEditorTemplate.editable_fields.filter(field => !hasModelCatalogCredential(profile) || field.name !== "model_catalog_edition") }}
                values={values}
              />
            )}
            <ProviderModelList
              choices={modelChoices}
              disabled={operation?.action === "refresh"}
              editable={editableModels}
              invalid={!modelIdsValid}
              maxModels={maxModels}
              onChange={updateModelDraft}
              pendingIds={pendingModelIds}
              pendingLabel={profile.provider_id === "aliyun-token-plan" ? "providers.modelsPendingValidation" : "providers.modelsPendingAdaptation"}
              refreshable={showModelRefresh}
              rowWithModelId={rowWithModelId}
              rows={modelRows}
              settingsForRow={settingsForRow}
              imageInputForRow={imageInputForRow}
              types={modelTypes}
            />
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
            {showProxy ? (
              <label className="field-label">
                <span>{t("providers.proxyUrl")}</span>
                <input
                  aria-invalid={proxyError || undefined}
                  autoComplete="off"
                  onChange={(event) => {
                    updateValue("proxy", event.currentTarget.value);
                    if (proxyError) setStatus(undefined);
                  }}
                  placeholder={t("providers.proxyUrlExample")}
                  type="url"
                  value={proxyValue}
                />
              </label>
            ) : null}
            {profile.result_sources === undefined ? null : (
              <div className="provider-models" role="group" aria-label={t("providers.resultOrigins")}>
                <span className="provider-models__label">{t("providers.resultOrigins")}</span>
                <ul>
                  {profile.result_sources.origins.map((origin) => <li key={origin}>{origin}</li>)}
                  {profile.result_sources.provider_managed ? <li>{t("providers.managedResultOrigins")}</li> : null}
                </ul>
              </div>
            )}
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
            {showModelRefresh ? (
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
            <button className="action-button provider-save-button" disabled={busy || !aliasValid || !fieldsValid || !modelIdsValid} type="submit">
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
