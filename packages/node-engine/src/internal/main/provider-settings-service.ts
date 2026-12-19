import {
  credentialRefSchema,
  isBailianChatOrigin,
  isBailianMediaOrigin,
  isProviderModelAvailableForScope,
  isModelCapabilityCandidate,
  isExactSingleLabelHttpsOrigin,
  modelDescriptorSchema,
  providerConfigSnapshotBodySchema,
  providerAliasSchema,
  providerProfileDraftSchema,
  providerProfileIdSchema,
  providerTemplateHasEditableModelList,
  providerTemplateSupportsProxy,
  safeProviderProfileV4Schema,
  normalizeProviderAlias,
  type CredentialRef,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
  type ProviderAgentDefaults,
  type ProviderProfileDraft,
  type ProviderProfileId,
  type ProviderModelTypeAssignment,
  type ModelDescriptor,
  type ModelCapabilityObservationV1,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  arkAgentPlanManualModelDescriptor,
  arkAgentPlanPendingModelDescriptor,
  assertProfileMatchesProviderTemplate,
  canonicalProviderTemplateLimits,

  canonicalProviderJson,
  createProfileFromProviderTemplate,
  listTokenPlanReviewedModelDescriptors,
  providerTemplateById,
  tokenPlanManualModelDescriptor,
} from "@onepix/provider-adapters";

import type { AtomicFileAdapter } from "./credential-service.js";
import {
  loadProviderSettingsCatalog,
} from "./provider-settings-catalog.js";
import {
  providerAgentDefaultSetCommandSchema,
  providerDefaultSetCommandSchema,
  providerGlobalModelSettingsSchema,
  providerProfileCreateCommandSchema,
  providerProfileRemoveCommandSchema,
  providerProfileUpdateCommandSchema,
  type ProviderAgentDefaultSetCommand,
  type ProviderDefaultSetCommand,
  type ProviderGlobalModelSettings,
  type ProviderProfileCreateCommand,
  type ProviderProfileRemoveCommand,
  type ProviderProfileUpdateCommand,
} from "./provider-profile-mutations.js";

import { applyModelCapabilityObservation, mergeModelCapabilityEvidence, normalizeEditableModelCapabilities } from "./provider-model-capabilities.js";
export { applyModelCapabilityObservation, mergeModelCapabilityEvidence } from "./provider-model-capabilities.js";

const MAX_ISSUED_PREPARED_SETTINGS_IDS = 4_096;

interface CredentialIndex {
  configured(reference: CredentialRef): Promise<boolean>;
}

interface PersistentProviderSettingsOptions {
  readonly createSnapshot: (
    body: ProviderConfigSnapshotBody,
  ) => ProviderConfigSnapshot;
  readonly credentials: CredentialIndex;
  readonly file: AtomicFileAdapter;
  readonly nextPreparedSettingsId: () => string;
  readonly nextProfileId: () => ProviderProfileId;
  readonly templateById?: (templateId: string) => ProviderTemplate;
}

export interface PreparedProviderSettingsUpdate {
  readonly prepared_settings_id: string;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot: ProviderConfigSnapshot;
}

export interface PersistentProviderSettingsServiceContract {
  commitPrepared(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate>;
  current(): ProviderConfigSnapshot;
  discardPrepared(preparedSettingsId: string): Promise<void>;
  prepareCreate?(
    command: ProviderProfileCreateCommand,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareAttachCredential?(
    profileId: ProviderProfileId,
    credentialRef: CredentialRef,
    purpose?: "model-catalog",
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareRemove?(
    command: ProviderProfileRemoveCommand,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareSetDefault?(
    command: ProviderDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareSetAgentDefault?(
    command: ProviderAgentDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareSetGlobalModelSettings?(
    command: ProviderGlobalModelSettings,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareUpdate?(
    command: ProviderProfileUpdateCommand,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareModelCapability?(
    profileId: ProviderProfileId,
    modelId: string,
    observation: ModelCapabilityObservationV1,
    additionalObservation?: ModelCapabilityObservationV1,
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareModelRefresh?(
    profileId: ProviderProfileId,
    models: readonly ModelDescriptor[],
  ): Promise<PreparedProviderSettingsUpdate>;
  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate>;
  restoreSnapshot?(snapshot: ProviderConfigSnapshot): Promise<void>;
}

type PreparedMutationKind = "agent-defaults" | "attach-credential" | "create" | "defaults" | "global-model-settings" | "model-refresh" | "model-capability" |
  "remove" | "update" | "upsert";

interface StoredPreparedProviderSettingsUpdate {
  readonly kind: PreparedMutationKind;
  readonly prepared: PreparedProviderSettingsUpdate;
}

export class ProviderSettingsServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ProviderSettingsServiceError";
  }
}

export class PersistentProviderSettingsService
implements PersistentProviderSettingsServiceContract {
  readonly #createSnapshot: PersistentProviderSettingsOptions["createSnapshot"];
  readonly #credentials: CredentialIndex;
  readonly #file: AtomicFileAdapter;
  readonly #nextPreparedSettingsId: () => string;
  readonly #nextProfileId: () => ProviderProfileId;
  readonly #templateById: (templateId: string) => ProviderTemplate;
  readonly #issuedPreparedSettingsIds = new Set<string>();
  #candidate: StoredPreparedProviderSettingsUpdate | undefined;
  #current: ProviderConfigSnapshot;
  #lane: Promise<void> = Promise.resolve();

  private constructor(
    options: PersistentProviderSettingsOptions,
    current: ProviderConfigSnapshot,
  ) {
    this.#createSnapshot = options.createSnapshot;
    this.#credentials = options.credentials;
    this.#file = options.file;
    this.#nextPreparedSettingsId = options.nextPreparedSettingsId;
    this.#nextProfileId = options.nextProfileId;
    this.#templateById = options.templateById ?? providerTemplateById;
    this.#current = current;
  }

  static async create(
    options: PersistentProviderSettingsOptions,
  ): Promise<PersistentProviderSettingsService> {
    let encoded: Uint8Array | undefined;
    try {
      encoded = await options.file.readAtomic();
    } catch {
      throw persistenceFailure();
    }

    if (encoded !== undefined) {
      try {
        const parsed: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(encoded),
        );
        const templateById = options.templateById ?? providerTemplateById;
        const body = loadProviderSettingsCatalog(parsed, templateById);
        const snapshot = deepFreeze(options.createSnapshot(body));
        return new PersistentProviderSettingsService(options, snapshot);
      } catch (error) {
        if (error instanceof ProviderSettingsServiceError) throw error;
        throw invalidSettings();
      }
    }

    const initialBody: ProviderConfigSnapshotBody = {
      agent_defaults: {},
      defaults: {},
      profiles: [],
      revision: 0,
      schema_version: 6,
    };
    try {
      const initial = deepFreeze(options.createSnapshot(initialBody));
      if (await options.file.writeNewAtomic(encodeSnapshotBody(initial))) {
        return new PersistentProviderSettingsService(options, initial);
      }
    } catch {
      throw persistenceFailure();
    }

    try {
      const winner = await options.file.readAtomic();
      if (winner === undefined) throw persistenceFailure();
      const parsed: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(winner),
      );

      const templateById = options.templateById ?? providerTemplateById;
      const body = loadProviderSettingsCatalog(parsed, templateById);
      const snapshot = deepFreeze(options.createSnapshot(body));

      return new PersistentProviderSettingsService(options, snapshot);
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw invalidSettings();
    }
  }

  current(): ProviderConfigSnapshot {
    return this.#current;
  }

  list(): readonly SafeProviderProfileV4[] {
    return this.#current.profiles;
  }

  prepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareUpsert(draft));
  }

  prepareCreate(
    command: ProviderProfileCreateCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareCreate(command));
  }

  prepareAttachCredential(
    profileId: ProviderProfileId,
    credentialRef: CredentialRef,
    purpose?: "model-catalog",
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() =>
      this.#performPrepareAttachCredential(profileId, credentialRef, purpose)
    );
  }

  prepareUpdate(
    command: ProviderProfileUpdateCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareUpdate(command));
  }

  prepareModelCapability(
    profileId: ProviderProfileId,
    modelId: string,
    observation: ModelCapabilityObservationV1,
    additionalObservation?: ModelCapabilityObservationV1,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(async () => {
      const current = this.#current.profiles.find((profile) => profile.profile_id === profileId);
      if (current === undefined) throw profileNotFound();
      const observed = applyModelCapabilityObservation(current, modelId, observation);
      const profile = additionalObservation === undefined ? observed : applyModelCapabilityObservation(observed, modelId, additionalObservation);
      return this.#prepareCandidate(profile, {
        ...snapshotBody(this.#current),
        defaults: reconcileDefaults(this.#current.defaults, profile),
        profiles: this.#current.profiles.map((entry) => entry.profile_id === profileId ? profile : entry),
        revision: this.#current.revision + 1,
      }, "model-capability");
    });
  }

  prepareModelRefresh(
    profileId: ProviderProfileId,
    models: readonly ModelDescriptor[],
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareModelRefresh(profileId, models));
  }

  prepareSetDefault(
    command: ProviderDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareSetDefault(command));
  }

  prepareSetAgentDefault(
    command: ProviderAgentDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareSetAgentDefault(command));
  }

  prepareSetGlobalModelSettings(
    command: ProviderGlobalModelSettings,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareSetGlobalModelSettings(command));
  }

  prepareRemove(
    command: ProviderProfileRemoveCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performPrepareRemove(command));
  }

  commitPrepared(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate> {
    return this.#enqueue(() => this.#performCommit(preparedSettingsId));
  }

  discardPrepared(preparedSettingsId: string): Promise<void> {
    const operation = this.#lane.then(() => {
      if (
        this.#candidate !== undefined &&
        this.#candidate.prepared.prepared_settings_id === preparedSettingsId
      ) {
        this.#candidate = undefined;
      }
    });
    this.#lane = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  restoreSnapshot(snapshot: ProviderConfigSnapshot): Promise<void> {
    return this.#enqueue(async () => {
      let canonicalSnapshot: ProviderConfigSnapshot;
      try {
        const parsedBody = providerConfigSnapshotBodySchema.parse(
          snapshotBody(snapshot),
        ) as ProviderConfigSnapshotBody;
        const strictBody = providerConfigSnapshotBodySchema.parse({
          ...parsedBody,
          profiles: parsedBody.profiles.map((profile) => this.#assertProfile(profile)),
        }) as ProviderConfigSnapshotBody;
        canonicalSnapshot = deepFreeze(this.#createSnapshot(strictBody));
        if (canonicalSnapshot.snapshot_id !== snapshot.snapshot_id) {
          throw invalidSettings();
        }
      } catch {
        throw invalidSettings();
      }
      try {
        await this.#file.writeAtomic(encodeSnapshotBody(canonicalSnapshot));
      } catch {
        throw persistenceFailure();
      }
      this.#candidate = undefined;
      this.#current = canonicalSnapshot;
    });
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#lane.then(operation);
    this.#lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #performPrepareUpsert(
    draft: ProviderProfileDraft,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const parsedDraft = providerProfileDraftSchema.parse(draft);
      const profileId = providerProfileIdSchema.parse(
        parsedDraft.profile_id ?? this.#nextProfileId(),
      );
      if (
        parsedDraft.credential_ref !== undefined && !(await this.#credentials.configured(parsedDraft.credential_ref)) ||
        parsedDraft.model_catalog_credential_ref !== undefined && !(await this.#credentials.configured(parsedDraft.model_catalog_credential_ref))
      ) {
        throw invalidSettings();
      }
      const currentProfile = providerProfileDraftSchema
        .required({ profile_id: true })
        .parse({ ...parsedDraft, profile_id: profileId }) as SafeProviderProfileV4;
      const existingIndex = this.#current.profiles.findIndex(
        (candidate) => candidate.profile_id === currentProfile.profile_id,
      );
      const existing = this.#current.profiles[existingIndex];
      const profile = existing === undefined
        ? this.#assertProfile(currentProfile)
        : this.#assertProfile({
            ...currentProfile,
            alias: existing.alias,
            config: existing.config,
            display_name: existing.display_name,
            template_id: existing.template_id,
            template_version: existing.template_version,
          });
      const profiles = [...this.#current.profiles];
      if (existingIndex === -1) {
        profiles.push(profile);
      } else {
        profiles[existingIndex] = profile;
      }
      return this.#prepareCandidate(profile, {
        agent_defaults: updateAgentDefaults(this.#current.agent_defaults, profile),
        defaults: reconcileDefaults(this.#current.defaults, profile),
        profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "upsert");
    } catch {
      throw invalidSettings();
    }
  }

  async #performPrepareCreate(
    commandValue: ProviderProfileCreateCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerProfileCreateCommandSchema.parse(commandValue);
      const template = this.#templateById(command.template_id);
      const profileId = providerProfileIdSchema.parse(this.#nextProfileId());
      if (this.#current.profiles.some(({ profile_id }) => profile_id === profileId)) {
        throw invalidSettings();
      }
      const alias = command.alias === undefined
        ? allocateLowestUnusedAlias(
            template.display_name,
            this.#current.profiles,
            template.provider_id,
          )
        : assertAliasAvailable(
            command.alias,
            this.#current.profiles,
            template.provider_id,
          );
      const canonical = {
        ...createProfileFromProviderTemplate({
          alias,
          profile_id: profileId,
          template_id: template.template_id,
        }, template),
        enabled: false,
      };
      const profile = reconstructEditableProfile(canonical, template, {
        ...(command.config === undefined ? {} : { config: command.config }),
        ...(command.endpoint === undefined ? {} : { endpoint: command.endpoint }),
        ...(command.limits === undefined ? {} : { limits: command.limits }),
        ...((command.model_ids !== undefined || (providerTemplateHasEditableModelList(template) &&
          template.model_catalog?.descriptor_source !== "pinned" && template.template_id !== "openai-image" && template.template_id !== "alibaba-qwen"))
          ? { model_ids: command.model_ids ?? [] }
          : {}),
        ...(command.model_settings === undefined ? {} : { model_settings: command.model_settings }),
        alias,
        profile_id: profileId,
      });
      return this.#prepareCandidate(profile, {
        agent_defaults: updateAgentDefaults(this.#current.agent_defaults, profile),
        defaults: reconcileDefaults(this.#current.defaults, profile),
        profiles: [...this.#current.profiles, profile],
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "create");
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderSettingsServiceError(
        "PROVIDER_PROFILE_CREATE_INVALID",
        "Provider profile create command is invalid",
      );
    }
  }

  async #performPrepareAttachCredential(
    profileIdValue: ProviderProfileId,
    credentialRefValue: CredentialRef,
    purpose?: "model-catalog",
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const profileId = providerProfileIdSchema.parse(profileIdValue);
      const credentialRef = credentialRefSchema.parse(credentialRefValue);
      const existingIndex = this.#current.profiles.findIndex(
        ({ profile_id }) => profile_id === profileId,
      );
      const current = this.#current.profiles[existingIndex];
      if (current === undefined) throw profileNotFound();
      if (
        (purpose === "model-catalog" ? current.provider_id !== "volcengine-agent-plan" || current.template_id !== "volcengine-agent-plan" : current.credential_kind === "none") ||
        !(await this.#credentials.configured(credentialRef))
      ) {
        throw new ProviderSettingsServiceError(
          "PROVIDER_CREDENTIAL_INVALID",
          "Provider credential is not configured",
        );
      }
      const profile = this.#assertProfile(normalizeEditableModelCapabilities({
        ...current,
        ...(purpose === "model-catalog" ? { model_catalog_credential_ref: credentialRef } : { credential_ref: credentialRef }),
      }, current));
      const profiles = [...this.#current.profiles];
      profiles[existingIndex] = profile;
      return this.#prepareCandidate(profile, {
        agent_defaults: updateAgentDefaults(this.#current.agent_defaults, profile),
        defaults: reconcileDefaults(this.#current.defaults, profile),
        profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "attach-credential");
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderSettingsServiceError(
        "PROVIDER_CREDENTIAL_INVALID",
        "Provider credential is not configured",
      );
    }
  }

  async #performPrepareUpdate(
    commandValue: ProviderProfileUpdateCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerProfileUpdateCommandSchema.parse(commandValue);
      const existingIndex = this.#current.profiles.findIndex(
        ({ profile_id }) => profile_id === command.profile_id,
      );
      const current = this.#current.profiles[existingIndex];
      if (current === undefined) throw profileNotFound();
      const template = this.#templateById(current.template_id);
      const profile = reconstructEditableProfile(current, template, command);
      assertAliasAvailable(
        profile.alias,
        this.#current.profiles,
        profile.provider_id,
        profile.profile_id,
      );
      if (
        profile.credential_ref !== undefined && !(await this.#credentials.configured(profile.credential_ref)) ||
        profile.model_catalog_credential_ref !== undefined && !(await this.#credentials.configured(profile.model_catalog_credential_ref))
      ) {
        throw new ProviderSettingsServiceError(
          "PROVIDER_CREDENTIAL_INVALID",
          "Provider credential is not configured",
        );
      }
      const profiles = [...this.#current.profiles];
      profiles[existingIndex] = profile;
      return this.#prepareCandidate(profile, {
        agent_defaults: updateAgentDefaults(this.#current.agent_defaults, profile),
        defaults: reconcileDefaults(this.#current.defaults, profile),
        profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "update");
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderSettingsServiceError(
        "PROVIDER_PROFILE_UPDATE_INVALID",
        "Provider profile update command is invalid",
      );
    }
  }

  async #performPrepareModelRefresh(
    profileIdValue: ProviderProfileId,
    modelsValue: readonly ModelDescriptor[],
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const profileId = providerProfileIdSchema.parse(profileIdValue);
      const models = modelDescriptorSchema.array().max(10_000).parse(modelsValue);
      const existingIndex = this.#current.profiles.findIndex(
        ({ profile_id }) => profile_id === profileId,
      );
      const current = this.#current.profiles[existingIndex];
      if (current === undefined) throw profileNotFound();
      const template = this.#templateById(current.template_id);
      if (template.model_catalog?.mode !== "refreshable") throw invalidSettings();
      const profile = assertProfileMatchesProviderTemplate(
        mergeModelCapabilityEvidence(current, models), template,
      );
      const defaults = Object.fromEntries(Object.entries(this.#current.defaults).filter(
        ([capability, selection]) => selection?.profile_id !== profileId ||
          profile.models.some((model) =>
            model.model_id === selection.model_id &&
            (model.verified || capability === "text") && model.catalog_status !== "pending" &&
            model.capabilities.some((candidate) => candidate === capability)
          ),
      ));
      const agentDefaults = updateAgentDefaults(
        this.#current.agent_defaults,
        profile,
      );
      const profiles = [...this.#current.profiles];
      profiles[existingIndex] = profile;
      return this.#prepareCandidate(profile, {
        agent_defaults: agentDefaults,
        defaults,
        profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "model-refresh");
    } catch (error) {
      if (
        error instanceof ProviderSettingsServiceError &&
        error.code === "PROVIDER_PROFILE_NOT_FOUND"
      ) {
        throw error;
      }
      throw new ProviderSettingsServiceError(
        "PROVIDER_MODEL_REFRESH_INVALID",
        "Provider model refresh is invalid",
      );
    }
  }

  async #performPrepareSetDefault(
    commandValue: ProviderDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerDefaultSetCommandSchema.parse(commandValue);
      const profile = this.#current.profiles.find(
        ({ profile_id }) => profile_id === command.profile_id,
      );
      if (profile === undefined) throw profileNotFound();
      const template = this.#templateById(profile.template_id);
      const models = profile.models.filter(({ model_id }) =>
        model_id === command.model_id
      );
      const model = models[0];
      if (
        !template.invocation_scopes.includes("direct") ||
        models.length !== 1 ||
        model === undefined ||
        !profile.enabled ||
        !isProviderModelAvailableForScope(profile, model.model_id, "direct") ||
        !isModelCapabilityCandidate(model, command.capability)
      ) {
        throw new ProviderSettingsServiceError(
          "PROVIDER_DEFAULT_INVALID",
          "Provider default selection is invalid",
        );
      }
      const selection = {
        model_id: model.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
        ...(command.workflow_id === undefined
          ? {}
          : { workflow_id: command.workflow_id }),
      };
      return this.#prepareCandidate(profile, {
        agent_defaults: this.#current.agent_defaults,
        defaults: {
          ...this.#current.defaults,
          [command.capability]: selection,
        },
        profiles: this.#current.profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "defaults");
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderSettingsServiceError(
        "PROVIDER_DEFAULT_INVALID",
        "Provider default selection is invalid",
      );
    }
  }

  async #performPrepareSetAgentDefault(
    commandValue: ProviderAgentDefaultSetCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerAgentDefaultSetCommandSchema.parse(commandValue);
      const profile = this.#current.profiles.find(
        ({ profile_id }) => profile_id === command.profile_id,
      );
      if (profile === undefined) throw profileNotFound();
      const template = this.#templateById(profile.template_id);
      const models = profile.models.filter(({ model_id }) =>
        model_id === command.model_id
      );
      const model = models[0];
      if (
        !template.invocation_scopes.includes("agent-interactive") ||
        models.length !== 1 ||
        model === undefined ||
        !profile.enabled ||
        !isModelCapabilityCandidate(model, "text") ||
        command.managed_tools?.tools.some((tool) =>
          !model.managed_tools?.includes(tool)
        ) === true
      ) {
        throw invalidSettings();
      }
      return this.#prepareCandidate(profile, {
        agent_defaults: {
          ...(this.#current.agent_defaults.reasoning_mode === undefined ? {} : { reasoning_mode: this.#current.agent_defaults.reasoning_mode }),
          ...(command.managed_tools === undefined
            ? {}
            : { managed_tools: command.managed_tools }),
          planning: {
            model_id: model.model_id,
            profile_id: profile.profile_id,
            provider_id: profile.provider_id,
          },
        },
        defaults: this.#current.defaults,
        profiles: this.#current.profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "agent-defaults");
    } catch (error) {
      if (
        error instanceof ProviderSettingsServiceError &&
        error.code === "PROVIDER_PROFILE_NOT_FOUND"
      ) {
        throw error;
      }
      throw new ProviderSettingsServiceError(
        "PROVIDER_AGENT_DEFAULT_INVALID",
        "Provider Agent default selection is invalid",
      );
    }
  }

  async #performPrepareSetGlobalModelSettings(
    commandValue: ProviderGlobalModelSettings,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerGlobalModelSettingsSchema.parse(commandValue);
      assertGlobalModelSettingScopes(command, this.#current.profiles, this.#templateById);
      const anchorSelection = command.agent_defaults.planning ??
        Object.values(command.defaults).find((selection) => selection !== undefined);
      const profile = anchorSelection === undefined
        ? this.#current.profiles[0]
        : this.#current.profiles.find(
            ({ profile_id }) => profile_id === anchorSelection.profile_id,
          );
      if (profile === undefined) {
        throw new ProviderSettingsServiceError(
          "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
          "Provider global model settings require an existing profile",
        );
      }
      return this.#prepareCandidate(profile, {
        agent_defaults: command.agent_defaults,
        defaults: command.defaults,
        profiles: this.#current.profiles,
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "global-model-settings");
    } catch (error) {
      if (
        error instanceof ProviderSettingsServiceError &&
        error.code === "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID"
      ) {
        throw error;
      }
      throw new ProviderSettingsServiceError(
        "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
        "Provider global model settings are invalid",
      );
    }
  }

  async #performPrepareRemove(
    commandValue: ProviderProfileRemoveCommand,
  ): Promise<PreparedProviderSettingsUpdate> {
    try {
      const command = providerProfileRemoveCommandSchema.parse(commandValue);
      const profile = this.#current.profiles.find(
        ({ profile_id }) => profile_id === command.profile_id,
      );
      if (profile === undefined) throw profileNotFound();
      return this.#prepareCandidate(profile, {
        agent_defaults: clearAgentDefaultsForProfile(
          this.#current.agent_defaults,
          profile.profile_id,
        ),
        defaults: Object.fromEntries(Object.entries(this.#current.defaults).filter(
          ([, selection]) => selection?.profile_id !== profile.profile_id,
        )),
        profiles: this.#current.profiles.filter(
          ({ profile_id }) => profile_id !== profile.profile_id,
        ),
        revision: this.#current.revision + 1,
        schema_version: 6,
      }, "remove");
    } catch (error) {
      if (error instanceof ProviderSettingsServiceError) throw error;
      throw new ProviderSettingsServiceError(
        "PROVIDER_PROFILE_REMOVE_INVALID",
        "Provider profile remove command is invalid",
      );
    }
  }

  #prepareCandidate(
    profileValue: SafeProviderProfileV4,
    body: ProviderConfigSnapshotBody,
    kind: PreparedMutationKind,
  ): PreparedProviderSettingsUpdate {
    const profile = this.#assertProfile(normalizeEditableModelCapabilities(profileValue));
    const snapshot = deepFreeze(this.#createSnapshot({
      ...body,
      profiles: body.profiles.map((entry) => this.#assertProfile(normalizeEditableModelCapabilities(entry))),
    }));
    const canonicalProfile = kind === "remove"
      ? profile
      : snapshot.profiles.find(
          (candidate) => candidate.profile_id === profile.profile_id,
        );
    if (
      canonicalProfile === undefined ||
      (kind === "remove" && snapshot.profiles.some(
        ({ profile_id }) => profile_id === profile.profile_id,
      ))
    ) {
      throw invalidSettings();
    }
    const preparedSettingsId = this.#nextPreparedSettingsId();
    if (
      typeof preparedSettingsId !== "string" ||
      preparedSettingsId.length === 0 ||
      preparedSettingsId.length > 256 ||
      this.#issuedPreparedSettingsIds.size >= MAX_ISSUED_PREPARED_SETTINGS_IDS ||
      this.#issuedPreparedSettingsIds.has(preparedSettingsId)
    ) {
      throw invalidSettings();
    }
    this.#issuedPreparedSettingsIds.add(preparedSettingsId);
    const prepared = Object.freeze({
      prepared_settings_id: preparedSettingsId,
      profile: canonicalProfile,
      snapshot,
    });
    this.#candidate = Object.freeze({ kind, prepared });
    return prepared;
  }

  async #performCommit(
    preparedSettingsId: string,
  ): Promise<PreparedProviderSettingsUpdate> {
    const stored = this.#candidate;
    if (
      stored === undefined ||
      stored.prepared.prepared_settings_id !== preparedSettingsId
    ) {
      throw invalidSettings();
    }
    this.#candidate = undefined;
    const candidate = stored.prepared;
    let canonicalSnapshot: ProviderConfigSnapshot;
    let canonicalProfile: SafeProviderProfileV4;
    try {
      const parsedBody = providerConfigSnapshotBodySchema.parse(
        snapshotBody(candidate.snapshot),
      ) as ProviderConfigSnapshotBody;
      const strictBody = providerConfigSnapshotBodySchema.parse({
        ...parsedBody,
        profiles: parsedBody.profiles.map((profile) => this.#assertProfile(profile)),
      }) as ProviderConfigSnapshotBody;
      canonicalSnapshot = deepFreeze(this.#createSnapshot(strictBody));
      if (canonicalSnapshot.snapshot_id !== candidate.snapshot.snapshot_id) {
        throw invalidSettings();
      }
      const matchingProfile = canonicalSnapshot.profiles.find(
        (profile) => profile.profile_id === candidate.profile.profile_id,
      );
      if (
        (stored.kind === "remove") === (matchingProfile !== undefined) ||
        (matchingProfile !== undefined && canonicalProviderJson(matchingProfile) !==
          canonicalProviderJson(candidate.profile))
      ) {
        throw invalidSettings();
      }
      canonicalProfile = stored.kind === "remove"
        ? this.#assertProfile(candidate.profile)
        : matchingProfile!;
    } catch {
      throw invalidSettings();
    }
    try {
      await this.#file.writeAtomic(encodeSnapshotBody(canonicalSnapshot));
    } catch {
      throw persistenceFailure();
    }
    this.#current = canonicalSnapshot;
    return Object.freeze({
      prepared_settings_id: candidate.prepared_settings_id,
      profile: canonicalProfile,
      snapshot: canonicalSnapshot,
    });
  }

  #assertProfile(profile: SafeProviderProfileV4): SafeProviderProfileV4 {
    return assertProfileMatchesProviderTemplate(
      profile,
      this.#templateById(profile.template_id),
    );
  }
}

export function reconstructEditableProfile(
  currentValue: SafeProviderProfileV4,
  template: ProviderTemplate,
  command: ProviderProfileUpdateCommand,
): SafeProviderProfileV4 {
  const current = safeProviderProfileV4Schema.parse(currentValue) as SafeProviderProfileV4;
  if (
    current.template_id !== template.template_id ||
    current.template_version !== template.template_version ||
    current.provider_id !== template.provider_id
  ) {
    throw new TypeError("Provider template identity changed");
  }
  const alias = providerAliasSchema.parse(command.alias ?? current.alias);
  const base = createProfileFromProviderTemplate({
    alias,
    profile_id: current.profile_id,
    template_id: template.template_id,
  }, template);
  let endpoint = base.endpoint;
  if (hasEditableField(template, "origin", "origin")) {
    endpoint = replaceEndpointOrigin(endpoint, current.endpoint.origin, template);
  }
  if (
    hasEditableField(template, "enum", "progress") &&
    endpoint.kind === "comfyui-local" &&
    current.endpoint.kind === "comfyui-local"
  ) {
    endpoint = { ...endpoint, progress: current.endpoint.progress };
  }
  if (command.endpoint?.origin !== undefined) {
    if (!hasEditableField(template, "origin", "origin")) {
      throw new TypeError("Provider endpoint origin is not editable");
    }
    endpoint = replaceEndpointOrigin(endpoint, command.endpoint.origin, template);
  }
  if (command.endpoint?.progress !== undefined) {
    if (
      !hasEditableField(template, "enum", "progress") ||
      endpoint.kind !== "comfyui-local"
    ) {
      throw new TypeError("Provider endpoint progress is not editable");
    }
    endpoint = { ...endpoint, progress: command.endpoint.progress };
  }
  const proxyUpdate = command.endpoint?.proxy;
  if (proxyUpdate !== undefined && !providerTemplateSupportsProxy(template)) {
    throw new TypeError("Provider endpoint proxy is not editable");
  }
  const proxy = proxyUpdate === undefined ? current.endpoint.proxy : proxyUpdate;
  if (endpoint.kind === "https") {
    endpoint = { ...endpoint, proxy };
  } else if (proxy !== null) {
    throw new TypeError("Provider endpoint proxy requires HTTPS");
  }

  const membership = command.model_ids === undefined
    ? current.models
    : replaceModelMembership(current.models, base.models, template, command.model_ids);
  let models = mergeModelCapabilityEvidence(current, membership).models;
  if (command.model_types !== undefined) {
    models = applyManualModelTypes(models, template, command.model_types);
  }
  if (command.model_settings !== undefined) {
    if (new Set(command.model_settings.map(value => value.model_id)).size !== command.model_settings.length) throw new TypeError("Model settings must be unique");
    for (const settings of command.model_settings) {
      if (!models.some(model => model.model_id === settings.model_id && model.capabilities.includes("text"))) throw new TypeError("Text model settings require a configured Text model");
    }
    models = models.map(model => {
      const settings = command.model_settings?.find(value => value.model_id === model.model_id);
      if (!settings) return model;
      const { context_window_tokens, reasoning_capability, vision_override, ...baseModel } = model;
      const imageInput = settings.vision_override === undefined ? vision_override : settings.vision_override;
      const window = settings.context_window_tokens === undefined ? context_window_tokens : settings.context_window_tokens;
      const reasoning = settings.reasoning_capability === undefined ? reasoning_capability : settings.reasoning_capability;
      return { ...baseModel,
        ...(imageInput == null ? {} : { vision_override: imageInput }),
        ...(window == null ? {} : { context_window_tokens: window }),
        ...(reasoning == null ? {} : { reasoning_capability: reasoning }) };
    });
  }
  const config = mergeEditableConfig(base.config, current.config, template, command.config);
  const limits = mergeEditableLimits(base.limits, current.limits, template, command.limits);

  return assertProfileMatchesProviderTemplate(normalizeEditableModelCapabilities({
    ...base,
    ...(current.credential_ref === undefined
      ? {}
      : { credential_ref: current.credential_ref }),
    ...(current.model_catalog_credential_ref === undefined ? {} : { model_catalog_credential_ref: current.model_catalog_credential_ref }),
    alias,
    config,
    enabled: command.enabled ?? current.enabled,
    endpoint,
    limits,
    models,
    result_origins: editableResultOrigins(endpoint, template),
  }, current), template);
}

function replaceModelMembership(
  current: readonly ModelDescriptor[],
  canonical: readonly ModelDescriptor[],
  template: ProviderTemplate,
  modelIds: readonly string[],
): readonly ModelDescriptor[] {
  if (!providerTemplateHasEditableModelList(template) || new Set(modelIds).size !== modelIds.length ||
      modelIds.some((id) => id.trim() !== id || /[\p{Cc}\p{Cf}]/u.test(id))) {
    throw new TypeError("Provider model list is invalid or fixed by the adapter");
  }
  const known = new Map(canonical.map((model) => [model.model_id, model]));
  for (const model of current) known.set(model.model_id, model);
  return [...modelIds].sort().map((modelId) => {
    const existing = known.get(modelId);
    if (existing !== undefined) return existing;
    if (template.provider_id === "aliyun-token-plan") return tokenPlanManualModelDescriptor(modelId);
    if (template.provider_id === "volcengine-agent-plan") return arkAgentPlanPendingModelDescriptor(modelId);
    const [prototype] = canonical;
    if (prototype === undefined || template.model_catalog?.descriptor_source !== undefined) {
      throw new TypeError("Provider adapter has no model descriptor for this ID");
    }
    return { ...prototype, model_id: modelId };
  });
}

function applyManualModelTypes(
  models: readonly ModelDescriptor[],
  template: ProviderTemplate,
  assignments: readonly ProviderModelTypeAssignment[],
): readonly ModelDescriptor[] {
  const tokenPlan = template.provider_id === "aliyun-token-plan";
  if (!tokenPlan && template.provider_id !== "volcengine-agent-plan") {
    throw new TypeError("This provider does not support manual model types");
  }
  const reviewed = tokenPlan ? listTokenPlanReviewedModelDescriptors() : template.profile_defaults.models;
  const reviewedIds = new Set(reviewed.map(({ model_id }) => model_id));
  const configuredIds = new Set(models.map(({ model_id }) => model_id));
  const types = new Map(assignments.map(({ model_id, type }) => [model_id, type]));
  for (const modelId of types.keys()) {
    if (!configuredIds.has(modelId) || (!tokenPlan && reviewedIds.has(modelId))) {
      throw new TypeError("Manual model types require an unclassified configured model");
    }
  }
  return models.map((model) => {
    const type = types.get(model.model_id);
    if (type === undefined || (model.catalog_status === "available" && model.capabilities[0] === type)) return model;
    if (tokenPlan) {
      if (reviewedIds.has(model.model_id) || model.catalog_status === undefined) return model;
      return tokenPlanManualModelDescriptor(model.model_id, type, model.catalog_status === "available");
    }
    return type === null
      ? arkAgentPlanPendingModelDescriptor(model.model_id)
      : arkAgentPlanManualModelDescriptor(model.model_id, type);
  });
}

function mergeEditableLimits(
  base: SafeProviderProfileV4["limits"],
  current: SafeProviderProfileV4["limits"],
  template: ProviderTemplate,
  command: ProviderProfileUpdateCommand["limits"],
): SafeProviderProfileV4["limits"] {
  const fields = new Map<
    keyof SafeProviderProfileV4["limits"],
    ProviderTemplate["editable_fields"][number]
  >();
  for (const field of template.editable_fields) {
    if (field.kind === "integer" && isLimitName(field.name)) {
      fields.set(field.name, field);
    }
  }
  const limits = { ...base };
  for (const name of fields.keys()) limits[name] = current[name];
  if (command === undefined) return canonicalProviderTemplateLimits(limits, template);
  for (const [name, value] of Object.entries(command)) {
    if (!isLimitName(name)) {
      throw new TypeError("Provider execution limit is not editable");
    }
    const field = fields.get(name);
    if (
      field === undefined ||
      typeof value !== "number" ||
      !editableValueMatches(field, value)
    ) {
      throw new TypeError("Provider execution limit is not editable");
    }
    limits[name] = value;
  }
  return canonicalProviderTemplateLimits(limits, template);
}

function mergeEditableConfig(
  base: SafeProviderProfileV4["config"],
  current: SafeProviderProfileV4["config"],
  template: ProviderTemplate,
  command: ProviderProfileUpdateCommand["config"],
): SafeProviderProfileV4["config"] {
  const fields = new Map(template.editable_fields.filter((field) =>
    field.kind !== "origin" &&
    field.kind !== "model-id" &&
    !(field.kind === "enum" && field.name === "progress") &&
    !(field.kind === "integer" && isLimitName(field.name))
  ).map((field) => [field.name, field]));
  const merged: Record<string, SafeProviderProfileV4["config"][string]> = {
    ...base,
  };
  for (const source of [current, command ?? {}]) {
    for (const [name, value] of Object.entries(source)) {
      const field = fields.get(name);
      if (field === undefined || !editableValueMatches(field, value)) {
        throw new TypeError("Provider config field is not editable");
      }
      merged[name] = value;
    }
  }
  for (const name of fields.keys()) {
    if (!(name in merged)) {
      throw new TypeError("Provider config field is required");
    }
  }
  return merged;
}

function editableValueMatches(
  field: ProviderTemplate["editable_fields"][number],
  value: unknown,
): boolean {
  switch (field.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        (field.minimum === undefined || value >= field.minimum) &&
        (field.maximum === undefined || value <= field.maximum);
    case "single-line":
      return typeof value === "string" &&
        !/[\r\n\p{Cc}\p{Cf}]/u.test(value) &&
        (!closedResourceIdentifierNames.has(field.name) ||
          isClosedResourceIdentifier(value)) &&
        (field.minimum === undefined || [...value].length >= field.minimum) &&
        (field.maximum === undefined || [...value].length <= field.maximum);
    case "enum":
      return typeof value === "string" && field.options.includes(value);
    case "model-id":
    case "origin":
      return false;
  }
}

const closedResourceIdentifierNames = new Set(["account_id"]);

function isClosedResourceIdentifier(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/u.test(value);
}

function replaceEndpointOrigin(
  endpoint: SafeProviderProfileV4["endpoint"],
  origin: string,
  template: ProviderTemplate,
): SafeProviderProfileV4["endpoint"] {
  const chat = template.editable_fields.some(field => field.kind === "origin" && field.endpoint_policy === "bailian-chat");
  if (chat || template.editable_fields.some(field => field.kind === "origin" && field.endpoint_policy === "bailian-media")) {
    if (!(chat ? isBailianChatOrigin(origin) : isBailianMediaOrigin(origin))) throw new TypeError("Invalid Bailian workspace endpoint");
    return { kind: "https", origin, proxy: endpoint.proxy };
  }
  const suffixPolicy = singleLabelHttpsSuffixPolicy(template);
  if (suffixPolicy !== undefined) {
    if (isExactSingleLabelHttpsOrigin(origin, suffixPolicy.hostname_suffixes)) {
      return { kind: "https", origin, proxy: null };
    }
    throw new TypeError("Provider endpoint origin is outside its closed policy");
  }
  if (hasHttpsOrLoopbackOrigin(template)) {
    if (isExactHttpsOrigin(origin)) {
      return { kind: "https", origin, proxy: null };
    }
    if (isExactLoopbackOrigin(origin)) {
      return { kind: "local-http", origin, proxy: null };
    }
    throw new TypeError("Provider endpoint origin is outside its closed policy");
  }
  const closedOriginField = template.editable_fields.find((field) =>
    field.kind === "origin" && field.name === "origin"
  );
  if (
    closedOriginField?.kind === "origin" &&
    closedOriginField.options !== undefined &&
    !closedOriginField.options.includes(origin)
  ) {
    throw new TypeError("Provider endpoint origin is outside its closed policy");
  }
  switch (endpoint.kind) {
    case "https":
    case "comfyui-local":
    case "local-http":
      return { ...endpoint, origin };
    case "edge-speech":
      throw new TypeError("Edge Speech origin is fixed");
  }
}

function hasHttpsOrLoopbackOrigin(template: ProviderTemplate): boolean {
  return hasOriginPolicy(template, "https-or-loopback");
}

function hasOriginPolicy(
  template: ProviderTemplate,
  policy: "https-or-loopback",
): boolean {
  return template.editable_fields.some((field) =>
    field.kind === "origin" &&
    field.name === "origin" &&
    field.endpoint_policy === policy
  );
}

function singleLabelHttpsSuffixPolicy(template: ProviderTemplate):
  | Extract<ProviderTemplate["editable_fields"][number], { kind: "origin" }>
  | undefined {
  const field = template.editable_fields.find((candidate) =>
    candidate.kind === "origin" &&
    candidate.name === "origin" &&
    candidate.endpoint_policy === "single-label-https-suffix"
  );
  return field?.kind === "origin" ? field : undefined;
}

function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.hostname.includes("*") &&
      value === url.origin;
  } catch {
    return false;
  }
}

function isExactLoopbackOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  return match !== null && Number(match[1]) <= 65_535;
}

function editableResultOrigins(
  endpoint: SafeProviderProfileV4["endpoint"],
  template: ProviderTemplate,
): readonly string[] {
  const canonical = template.profile_defaults;
  if (
    endpoint.kind === "https" &&
    canonical.endpoint.kind === "https" &&
    hasEditableField(template, "origin", "origin") &&
    canonical.result_origins.length === 1 &&
    canonical.result_origins[0] === canonical.endpoint.origin
  ) {
    return [endpoint.origin];
  }
  return canonical.result_origins;
}

function hasEditableField(
  template: ProviderTemplate,
  kind: ProviderTemplate["editable_fields"][number]["kind"],
  name: string,
): boolean {
  return template.editable_fields.some(
    (field) => field.kind === kind && field.name === name,
  );
}

function isLimitName(
  value: string,
): value is keyof SafeProviderProfileV4["limits"] {
  return [
    "concurrency",
    "connect_timeout_ms",
    "first_byte_timeout_ms",
    "idle_timeout_ms",
    "max_attempts",
    "retry_base_delay_ms",
    "retry_max_delay_ms",
    "total_timeout_ms",
  ].includes(value);
}

function assertAliasAvailable(
  aliasValue: string,
  profiles: readonly SafeProviderProfileV4[],
  providerId: string,
  exceptProfileId?: ProviderProfileId,
): string {
  const alias = providerAliasSchema.parse(aliasValue);
  const normalized = normalizeProviderAlias(alias);
  if (profiles.some((profile) =>
    profile.provider_id === providerId &&
    profile.profile_id !== exceptProfileId &&
    normalizeProviderAlias(profile.alias) === normalized
  )) {
    throw new ProviderSettingsServiceError(
      "PROVIDER_ALIAS_CONFLICT",
      "Provider alias is already in use",
    );
  }
  return alias;
}

function allocateLowestUnusedAlias(
  displayName: string,
  profiles: readonly SafeProviderProfileV4[],
  providerId: string,
): string {
  const base = providerAliasSchema.parse(displayName);
  const used = new Set(profiles.filter(({ provider_id }) =>
    provider_id === providerId
  ).map(({ alias }) => normalizeProviderAlias(alias)));
  if (!used.has(normalizeProviderAlias(base))) return base;
  for (let ordinal = 2; ordinal <= profiles.length + 2; ordinal += 1) {
    const candidate = providerAliasSchema.parse(`${base} ${ordinal}`);
    if (!used.has(normalizeProviderAlias(candidate))) return candidate;
  }
  throw new ProviderSettingsServiceError(
    "PROVIDER_ALIAS_EXHAUSTED",
    "Provider alias allocation is exhausted",
  );
}

function profileNotFound(): ProviderSettingsServiceError {
  return new ProviderSettingsServiceError(
    "PROVIDER_PROFILE_NOT_FOUND",
    "Provider profile was not found",
  );
}

function reconcileDefaults(
  current: ProviderConfigSnapshotBody["defaults"],
  profile: SafeProviderProfileV4,
): ProviderConfigSnapshotBody["defaults"] {
  const defaults: {
    -readonly [Key in keyof ProviderConfigSnapshotBody["defaults"]]:
      ProviderConfigSnapshotBody["defaults"][Key];
  } = { ...current };
  const capabilities = [
    "image",
    "speech",
    "text",
    "transcription",
    "video",
    "vision",
  ] as const;
  for (const capability of capabilities) {
    const selection = defaults[capability];
    if (selection?.profile_id !== profile.profile_id) continue;
    const remainsValid = profile.enabled && profile.models.some((candidate) =>
      candidate.model_id === selection.model_id &&
      candidate.provider_id === selection.provider_id &&
      isProviderModelAvailableForScope(profile, candidate.model_id, "direct") &&
      isModelCapabilityCandidate(candidate, capability)
    );
    if (!remainsValid) delete defaults[capability];
  }
  return defaults;
}

function assertGlobalModelSettingScopes(
  settings: ProviderGlobalModelSettings,
  profiles: readonly SafeProviderProfileV4[],
  templateById: (templateId: string) => ProviderTemplate,
): void {
  for (const selection of Object.values(settings.defaults)) {
    if (selection === undefined) continue;
    const profile = profiles.find(({ profile_id }) =>
      profile_id === selection.profile_id
    );
    if (
      profile === undefined ||
      !isProviderModelAvailableForScope(profile, selection.model_id, "direct") ||
      !templateById(profile.template_id).invocation_scopes.includes("direct")
    ) {
      throw new ProviderSettingsServiceError(
        "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
        "Global execution defaults require Direct provider scope",
      );
    }
  }
  const planning = settings.agent_defaults.planning;
  if (planning === undefined) return;
  const profile = profiles.find(({ profile_id }) => profile_id === planning.profile_id);
  if (
    planning.workflow_id !== undefined ||
    profile === undefined ||
    !profile.models.some(model => model.model_id === planning.model_id && isModelCapabilityCandidate(model, "text")) ||
    !templateById(profile.template_id).invocation_scopes.includes("agent-interactive")
  ) {
    throw new ProviderSettingsServiceError(
      "PROVIDER_GLOBAL_MODEL_SETTINGS_INVALID",
      "Global Agent planning defaults require Agent-interactive provider scope",
    );
  }
}

export function updateAgentDefaults(
  current: ProviderAgentDefaults,
  profile: SafeProviderProfileV4,
): ProviderAgentDefaults {
  const planning = current.planning;
  if (planning?.profile_id !== profile.profile_id) return current;
  const model = profile.enabled ? profile.models.find((model) =>
    model.model_id === planning.model_id &&
    isModelCapabilityCandidate(model, "text")
  ) : undefined;
  if (model === undefined) return current.reasoning_mode === undefined ? {} : { reasoning_mode: current.reasoning_mode };
  if (
    current.managed_tools === undefined ||
    current.managed_tools.tools.every((tool) => model.managed_tools?.includes(tool))
  ) return current;
  return { planning, ...(current.reasoning_mode === undefined ? {} : { reasoning_mode: current.reasoning_mode }) };
}

function clearAgentDefaultsForProfile(
  current: ProviderAgentDefaults,
  profileId: ProviderProfileId,
): ProviderAgentDefaults {
  return current.planning?.profile_id === profileId ? current.reasoning_mode === undefined ? {} : { reasoning_mode: current.reasoning_mode } : current;
}

function encodeSnapshotBody(snapshot: ProviderConfigSnapshot): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(snapshotBody(snapshot)));
}

function snapshotBody(
  snapshot: ProviderConfigSnapshot,
): ProviderConfigSnapshotBody {
  return {
    agent_defaults: snapshot.agent_defaults,
    defaults: snapshot.defaults,
    profiles: snapshot.profiles,
    revision: snapshot.revision,
    schema_version: 6,
  };
}


function deepFreeze<T>(value: T): T {
  if (
    value === null ||
    typeof value !== "object"
  ) {
    return value;
  }
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.isFrozen(value) ? value : Object.freeze(value);
}

function invalidSettings(): ProviderSettingsServiceError {
  return new ProviderSettingsServiceError(
    "CONFIG_INVALID",
    "Provider settings are invalid",
  );
}

function persistenceFailure(): ProviderSettingsServiceError {
  return new ProviderSettingsServiceError(
    "CONFIG_PERSISTENCE_FAILED",
    "Provider settings persistence failed",
  );
}
