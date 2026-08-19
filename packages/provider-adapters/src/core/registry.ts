import type { CapabilitySelection } from "@onepix/application";
import {
  modelDescriptorSchema,
  providerConfigSnapshotSchema,
  providerDescriptorSchema,
  providerProfileIdSchema,
  workflowDescriptorSchema,
  ProviderOperationError,
  type ImageGenerationPort,
  type ModelDescriptor,
  type ProviderCapability,
  type ConfiguredModelCatalogEntry,
  type ConfiguredWorkflowCatalogEntry,
  type ExactProviderCapabilityDefaults,
  type ProviderConfigSnapshot,
  type ProviderDescriptor,
  type ProviderRegistryLease,
  type ProviderRegistrySnapshot,
  type ProviderSnapshotId,
  type ProviderProfileId,
  type SafeProviderProfileV4,
  type SpeechSynthesisPort,
  type TextGenerationPort,
  type VideoGenerationInput,
  type VideoGenerationPort,
  type VisionAnalysisPort,
  type WorkflowExecutionPort,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import { createProviderFailure } from "./failure.js";
import { canonicalProviderJson } from "./canonical-json.js";
import { ProviderConcurrencyRegistry } from "./semaphore.js";
import {
  directMediaModelBindingKey,
  directMediaModelBindingKeyForModel,
  directMediaModelBindingMatchesModel,
  verifyDirectMediaModelBinding,
  type DirectMediaCapability,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";

export type ProviderConnectionCapability =
  | { readonly mode: "local-validation" }
  | {
      readonly mode: "remote-safe";
      probe(signal: AbortSignal): Promise<void>;
    };

export interface ProviderAdapterRegistration {
  readonly connection: ProviderConnectionCapability;
  readonly descriptor: ProviderDescriptor;
  readonly directMediaBindings?: readonly DirectMediaModelBinding[];
  readonly models: readonly ModelDescriptor[];
  readonly profile_id: ProviderProfileId;
  readonly workflows?: readonly WorkflowDescriptor[];
  createImage?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): ImageGenerationPort;
  createSpeech?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): SpeechSynthesisPort;
  createText?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): TextGenerationPort;
  createVideo?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): VideoGenerationPort;
  createVision?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): VisionAnalysisPort;
  createWorkflow?(
    model: ModelDescriptor,
    workflow: WorkflowDescriptor,
    context: ProviderAdapterContext,
  ): WorkflowExecutionPort;
  dispose(): void;
}

export interface ProviderAdapterContext {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly profile: SafeProviderProfileV4;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ImmutableProviderRegistrySnapshotOptions {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly registrations: readonly ProviderAdapterRegistration[];
  readonly snapshot: ProviderConfigSnapshot;
}

interface FrozenRegistration {
  readonly connection: ProviderConnectionCapability;
  readonly createImage: ProviderAdapterRegistration["createImage"];
  readonly createSpeech: ProviderAdapterRegistration["createSpeech"];
  readonly createText: ProviderAdapterRegistration["createText"];
  readonly createVideo: ProviderAdapterRegistration["createVideo"];
  readonly createVision: ProviderAdapterRegistration["createVision"];
  readonly createWorkflow: ProviderAdapterRegistration["createWorkflow"];
  readonly descriptor: ProviderDescriptor;
  readonly directMediaBindings: Readonly<Record<string, DirectMediaModelBinding>>;
  readonly dispose: () => void;
  readonly models: Readonly<Record<string, ModelDescriptor>>;
  readonly profile_id: ProviderProfileId;
  readonly source: ProviderAdapterRegistration;
  readonly workflows: Readonly<Record<string, WorkflowDescriptor>>;
}

interface RegistrationOwnership {
  readonly dispose: () => void;
  disposed: boolean;
  owners: number;
}

interface ResolvedModel {
  readonly model: ModelDescriptor;
  readonly profile: ProviderConfigSnapshot["profiles"][number];
  readonly registration: FrozenRegistration;
  readonly registeredModel: ModelDescriptor;
}

interface ResolvedWorkflow extends ResolvedModel {
  readonly workflow: WorkflowDescriptor;
}

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORE_CORRELATION_ID = "correlation_00000000000000000000000000";
const CAPABILITIES: readonly ProviderCapability[] = [
  "text",
  "vision",
  "image",
  "video",
  "speech",
  "workflow",
];
const registrationOwnerships = new WeakMap<ProviderAdapterRegistration, RegistrationOwnership>();

export class ImmutableProviderRegistrySnapshot implements ProviderRegistrySnapshot {
  readonly #context: Omit<ProviderAdapterContext, "profile">;
  readonly #models: Readonly<Record<string, ResolvedModel>>;
  readonly #workflows: Readonly<Record<string, ResolvedWorkflow>>;
  readonly #ownerships: readonly RegistrationOwnership[];
  #disposed = false;
  #retained = 0;
  #retired = false;

  readonly catalog: readonly ConfiguredModelCatalogEntry[];
  readonly defaults: ExactProviderCapabilityDefaults;
  readonly snapshot: ProviderConfigSnapshot;
  readonly snapshot_id: ProviderSnapshotId;
  readonly workflow_catalog: readonly ConfiguredWorkflowCatalogEntry[];

  constructor(options: ImmutableProviderRegistrySnapshotOptions) {
    this.snapshot = freezeValue(providerConfigSnapshotSchema.parse(options.snapshot)) as ProviderConfigSnapshot;
    this.snapshot_id = this.snapshot.snapshot_id;
    this.defaults = this.snapshot.defaults;
    this.#context = Object.freeze({
      concurrency: options.concurrency,
      http: options.http,
      snapshot_id: this.snapshot_id,
    });

    const registrations = createRegistrations(options.registrations);
    const models = createModels(this.snapshot, registrations);
    const workflows = createWorkflows(models);
    validateWorkflowReadiness(models, workflows);
    validateDefaults(this.defaults, models, workflows);
    const ownerships = acquireRegistrationOwnerships(registrations);

    this.#models = models;
    this.#workflows = workflows;
    this.#ownerships = ownerships;
    this.catalog = Object.freeze(Object.values(models)
      .map(({ model, profile }) => Object.freeze({
        alias: profile.alias,
        model,
        profile_id: profile.profile_id,
      }))
      .sort(compareConfiguredModels));
    this.workflow_catalog = Object.freeze(Object.values(workflows)
      .map(({ profile, workflow }) => Object.freeze({
        alias: profile.alias,
        profile_id: profile.profile_id,
        workflow,
      }))
      .sort(compareConfiguredWorkflows));
  }

  resolveText(selection: CapabilitySelection): TextGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createText;
    if (!canResolveCapability(resolved, "text", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveVision(selection: CapabilitySelection): VisionAnalysisPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createVision;
    if (!canResolveCapability(resolved, "vision", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveImage(selection: CapabilitySelection): ImageGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createImage;
    if (!canResolveCapability(resolved, "image", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveVideo(selection: CapabilitySelection): VideoGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createVideo;
    if (!canResolveCapability(resolved, "video", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  videoInputRoles(
    selection: CapabilitySelection,
  ): readonly VideoGenerationInput["kind"][] {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createVideo;
    if (
      selection.workflow_id !== undefined ||
      !canResolveCapability(resolved, "video", factory)
    ) {
      throw unavailable(selection, resolved);
    }
    const binding = resolved.registration.directMediaBindings[
      directMediaModelBindingKeyForModel(
        resolved.profile.profile_id,
        resolved.model,
        "video",
      )
    ];
    if (binding === undefined) throw unavailable(selection, resolved);
    return Object.freeze([...binding.protocol.input_roles]);
  }

  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const factory = resolved?.registration.createSpeech;
    if (!canResolveCapability(resolved, "speech", factory)) throw unavailable(selection, resolved);
    return factory!(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveWorkflow(selection: CapabilitySelection, workflowId: string): WorkflowExecutionPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const workflow = selection.workflow_id === workflowId && selection.workflow_id !== undefined
      ? this.#workflows[workflowKey(selection.profile_id, selection.model_id, workflowId)]
      : undefined;
    if (!canResolveWorkflow(workflow)) throw unavailable(selection, resolved);
    return workflow.registration.createWorkflow(workflow.model, workflow.workflow, Object.freeze({
      ...this.#context,
      profile: workflow.profile,
    }));
  }

  retain(): ProviderRegistryLease {
    this.#assertUsable();
    this.#retained += 1;
    let released = false;
    const assertLeaseUsable = () => {
      if (released) throw unavailableState();
    };
    return Object.freeze({
      catalog: this.catalog,
      defaults: this.defaults,
      snapshot: this.snapshot,
      snapshot_id: this.snapshot_id,
      workflow_catalog: this.workflow_catalog,
      resolveText: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.resolveText(selection);
      },
      resolveVision: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.resolveVision(selection);
      },
      resolveImage: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.resolveImage(selection);
      },
      resolveVideo: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.resolveVideo(selection);
      },
      videoInputRoles: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.videoInputRoles(selection);
      },
      resolveSpeech: (selection: CapabilitySelection) => {
        assertLeaseUsable();
        return this.resolveSpeech(selection);
      },
      resolveWorkflow: (selection: CapabilitySelection, workflowId: string) => {
        assertLeaseUsable();
        return this.resolveWorkflow(selection, workflowId);
      },
      retain: () => {
        assertLeaseUsable();
        return this.retain();
      },
      release: () => {
        if (released) return;
        released = true;
        this.#release();
      },
    });
  }

  retire(): void {
    this.#retired = true;
    this.#disposeIfUnused();
  }

  restore(): void {
    this.#assertUsable();
    this.#retired = false;
  }

  #resolve(selection: CapabilitySelection): ResolvedModel | undefined {
    const resolved = this.#models[selectionKey(selection.profile_id, selection.model_id)];
    return resolved?.profile.provider_id === selection.provider_id
      ? resolved
      : undefined;
  }

  #release(): void {
    this.#retained -= 1;
    this.#disposeIfUnused();
  }

  #disposeIfUnused(): void {
    if (!this.#retired || this.#retained !== 0 || this.#disposed) return;
    this.#disposed = true;

    let failure: unknown;
    for (const ownership of this.#ownerships) {
      try {
        releaseRegistrationOwnership(ownership);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  #assertUsable(): void {
    if (this.#disposed) throw unavailableState();
  }
}

export class ProviderRegistryManager {
  #current: ImmutableProviderRegistrySnapshot;

  constructor(initial: ImmutableProviderRegistrySnapshot) {
    initial.restore();
    this.#current = initial;
  }

  activate(candidate: ImmutableProviderRegistrySnapshot): void {
    if (candidate === this.#current) return;
    candidate.restore();
    const previous = this.#current;
    this.#current = candidate;
    try {
      previous.retire();
    } catch {
      // The candidate owns the current slot once swapped; old cleanup cannot roll it back.
    }
  }

  retainCurrent(): ProviderRegistryLease {
    return this.#current.retain();
  }

  restore(candidate: ImmutableProviderRegistrySnapshot): ProviderRegistryLease {
    if (candidate === this.#current) return this.retainCurrent();
    const lease = candidate.retain();
    candidate.retire();
    return lease;
  }
}

function createRegistrations(
  input: readonly ProviderAdapterRegistration[],
): Readonly<Record<string, FrozenRegistration>> {
  const registrations = Object.create(null) as Record<string, FrozenRegistration>;
  for (const registration of input) {
    if (
      typeof registration.dispose !== "function" ||
      (registration.createImage !== undefined && typeof registration.createImage !== "function") ||
      (registration.createSpeech !== undefined && typeof registration.createSpeech !== "function") ||
      (registration.createText !== undefined && typeof registration.createText !== "function") ||
      (registration.createVideo !== undefined && typeof registration.createVideo !== "function") ||
      (registration.createVision !== undefined && typeof registration.createVision !== "function") ||
      (registration.createWorkflow !== undefined && typeof registration.createWorkflow !== "function")
    ) {
      throw invalidConfiguration();
    }
    const connection = freezeConnectionCapability(registration.connection);
    const descriptor = freezeValue(providerDescriptorSchema.parse(registration.descriptor)) as ProviderDescriptor;
    const profileId = providerProfileIdSchema.parse(registration.profile_id);
    if (registrations[profileId] !== undefined) throw invalidConfiguration();
    if ((registration.workflows?.length ?? 0) !== 0 && registration.createWorkflow === undefined) {
      throw invalidConfiguration();
    }

    const models = Object.create(null) as Record<string, ModelDescriptor>;
    for (const rawModel of registration.models) {
      const model = freezeValue(modelDescriptorSchema.parse(rawModel)) as ModelDescriptor;
      if (
        model.provider_id !== descriptor.provider_id ||
        !sameAdapter(model.adapter, descriptor.adapter) ||
        models[model.model_id] !== undefined ||
        !model.capabilities.every((capability) => descriptor.capabilities.includes(capability))
      ) {
        throw invalidConfiguration();
      }
      models[model.model_id] = model;
    }

    const workflows = Object.create(null) as Record<string, WorkflowDescriptor>;
    for (const rawWorkflow of registration.workflows ?? []) {
      const workflow = freezeValue(workflowDescriptorSchema.parse(rawWorkflow)) as WorkflowDescriptor;
      const registeredModel = models[workflow.model_id];
      if (
        workflow.provider_id !== descriptor.provider_id ||
        !sameAdapter(workflow.adapter, descriptor.adapter) ||
        registeredModel === undefined ||
        !sameAdapter(workflow.adapter, registeredModel.adapter) ||
        !registeredModel.capabilities.includes("workflow") ||
        !descriptor.capabilities.includes("workflow") ||
        workflows[workflowKey(workflow.provider_id, workflow.model_id, workflow.workflow_id)] !== undefined
      ) {
        throw invalidConfiguration();
      }
      workflows[workflowKey(workflow.provider_id, workflow.model_id, workflow.workflow_id)] = workflow;
    }

    const directMediaBindings = Object.create(null) as Record<string, DirectMediaModelBinding>;
    for (const rawBinding of registration.directMediaBindings ?? []) {
      const binding = verifyDirectMediaModelBinding(rawBinding);
      const registeredModel = models[binding.protocol.model_id];
      const key = directMediaModelBindingKey(binding);
      if (
        registeredModel === undefined ||
        directMediaBindings[key] !== undefined ||
        binding.protocol.provider_id !== descriptor.provider_id ||
        !sameAdapter(binding.protocol.adapter, descriptor.adapter) ||
        !descriptor.capabilities.includes(binding.protocol.capability) ||
        binding.profile_id !== profileId ||
        !directMediaModelBindingMatchesModel(binding, profileId, registeredModel)
      ) {
        throw invalidConfiguration();
      }
      directMediaBindings[key] = binding;
    }
    validateDirectMediaReadiness(
      descriptor,
      models,
      directMediaBindings,
      registration,
    );

    registrations[profileId] = Object.freeze({
      connection,
      createImage: registration.createImage,
      createSpeech: registration.createSpeech,
      createText: registration.createText,
      createVideo: registration.createVideo,
      createVision: registration.createVision,
      createWorkflow: registration.createWorkflow,
      descriptor,
      directMediaBindings: Object.freeze(directMediaBindings),
      dispose: registration.dispose,
      models: Object.freeze(models),
      profile_id: profileId,
      source: registration,
      workflows: Object.freeze(workflows),
    });
  }
  return Object.freeze(registrations);
}

function createModels(
  snapshot: ProviderConfigSnapshot,
  registrations: Readonly<Record<string, FrozenRegistration>>,
): Readonly<Record<string, ResolvedModel>> {
  const models = Object.create(null) as Record<string, ResolvedModel>;
  for (const profile of snapshot.profiles) {
    const registration = registrations[profile.profile_id];
    if (
      registration === undefined ||
      !registrationMatchesProfile(registration, profile)
    ) {
      throw invalidConfiguration();
    }
    for (const model of profile.models) {
      const registeredModel = registration.models[model.model_id];
      const key = selectionKey(profile.profile_id, model.model_id);
      if (
        models[key] !== undefined ||
        registeredModel === undefined ||
        !sameModelAuthority(model, registeredModel)
      ) {
        throw invalidConfiguration();
      }
      models[key] = Object.freeze({ model, profile, registration, registeredModel });
    }
  }
  if (Object.keys(registrations).length !== snapshot.profiles.length) {
    throw invalidConfiguration();
  }
  return Object.freeze(models);
}

function createWorkflows(
  models: Readonly<Record<string, ResolvedModel>>,
): Readonly<Record<string, ResolvedWorkflow>> {
  const workflows = Object.create(null) as Record<string, ResolvedWorkflow>;
  for (const model of Object.values(models)) {
    for (const workflow of Object.values(model.registration.workflows)) {
      if (workflow.model_id !== model.model.model_id) continue;
      const key = workflowKey(
        model.profile.profile_id,
        workflow.model_id,
        workflow.workflow_id,
      );
      if (workflows[key] !== undefined) throw invalidConfiguration();
      const resolved = Object.freeze({ ...model, workflow });
      if (canResolveWorkflow(resolved)) workflows[key] = resolved;
    }
  }
  return Object.freeze(workflows);
}

function validateWorkflowReadiness(
  models: Readonly<Record<string, ResolvedModel>>,
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
): void {
  for (const model of Object.values(models)) {
    if (
      !model.profile.enabled ||
      !model.model.verified ||
      !model.model.capabilities.includes("workflow")
    ) continue;
    const hasReadyWorkflow = Object.values(workflows).some((workflow) =>
      workflow.profile.profile_id === model.profile.profile_id &&
      workflow.model.model_id === model.model.model_id
    );
    if (!hasReadyWorkflow) throw invalidConfiguration();
  }
}

function validateDefaults(
  defaults: ExactProviderCapabilityDefaults,
  models: Readonly<Record<string, ResolvedModel>>,
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
): void {
  for (const capability of CAPABILITIES) {
    const selection = defaults[capability];
    if (selection === undefined) continue;
    const resolved = models[selectionKey(selection.profile_id, selection.model_id)];
    if (resolved?.profile.provider_id !== selection.provider_id) {
      throw invalidConfiguration();
    }
    if (capability === "workflow") {
      const workflow = selection.workflow_id === undefined
        ? undefined
        : workflows[workflowKey(selection.profile_id, selection.model_id, selection.workflow_id)];
      if (!canResolveWorkflow(workflow)) throw invalidConfiguration();
      continue;
    }
    if (
      !canResolveCapability(
        resolved,
        capability,
        capabilityFactory(resolved?.registration, capability),
      )
    ) {
      throw invalidConfiguration();
    }
  }
}

function canResolveWorkflow(workflow: ResolvedWorkflow | undefined): workflow is ResolvedWorkflow & {
  readonly registration: FrozenRegistration & { readonly createWorkflow: NonNullable<ProviderAdapterRegistration["createWorkflow"]> };
} {
  return (
    workflow !== undefined &&
    workflow.profile.enabled &&
    workflow.model.verified &&
    workflow.model.capabilities.includes("workflow") &&
    workflow.registeredModel.capabilities.includes("workflow") &&
    workflow.registration.descriptor.capabilities.includes("workflow") &&
    sameAdapter(workflow.profile.adapter, workflow.registration.descriptor.adapter) &&
    workflow.workflow.provider_id === workflow.model.provider_id &&
    workflow.workflow.model_id === workflow.model.model_id &&
    sameAdapter(workflow.workflow.adapter, workflow.registration.descriptor.adapter) &&
    sameAdapter(workflow.workflow.adapter, workflow.model.adapter) &&
    workflow.registration.createWorkflow !== undefined
  );
}

type CapabilityFactory =
  | ProviderAdapterRegistration["createImage"]
  | ProviderAdapterRegistration["createSpeech"]
  | ProviderAdapterRegistration["createText"]
  | ProviderAdapterRegistration["createVideo"]
  | ProviderAdapterRegistration["createVision"];

function canResolveCapability(
  resolved: ResolvedModel | undefined,
  capability: Exclude<ProviderCapability, "workflow">,
  factory: CapabilityFactory,
): resolved is ResolvedModel {
  return (
    resolved !== undefined &&
    resolved.profile.enabled &&
    resolved.model.verified &&
    resolved.model.capabilities.includes(capability) &&
    resolved.registeredModel.capabilities.includes(capability) &&
    resolved.registration.descriptor.capabilities.includes(capability) &&
    sameAdapter(resolved.profile.adapter, resolved.registration.descriptor.adapter) &&
    factory !== undefined &&
    (!isDirectMediaCapability(capability) || hasExactDirectMediaBinding(resolved, capability))
  );
}

function capabilityFactory(
  registration: FrozenRegistration | undefined,
  capability: Exclude<ProviderCapability, "workflow">,
): CapabilityFactory {
  if (registration === undefined) return undefined;
  switch (capability) {
    case "image": return registration.createImage;
    case "speech": return registration.createSpeech;
    case "text": return registration.createText;
    case "video": return registration.createVideo;
    case "vision": return registration.createVision;
  }
}

function hasExactDirectMediaBinding(
  resolved: ResolvedModel,
  capability: DirectMediaCapability,
): boolean {
  const binding = resolved.registration.directMediaBindings[
    directMediaModelBindingKeyForModel(
      resolved.profile.profile_id,
      resolved.model,
      capability,
    )
  ];
  return binding !== undefined &&
    directMediaModelBindingMatchesModel(
      binding,
      resolved.profile.profile_id,
      resolved.model,
    ) &&
    directMediaModelBindingMatchesModel(
      binding,
      resolved.profile.profile_id,
      resolved.registeredModel,
    );
}

function validateDirectMediaReadiness(
  descriptor: ProviderDescriptor,
  models: Readonly<Record<string, ModelDescriptor>>,
  bindings: Readonly<Record<string, DirectMediaModelBinding>>,
  registration: ProviderAdapterRegistration,
): void {
  for (const capability of ["vision", "image", "video"] as const) {
    const factory = capabilityFactoryFromRegistration(registration, capability);
    const declared = descriptor.capabilities.includes(capability);
    const capableModels = Object.values(models).filter((model) =>
      model.capabilities.includes(capability)
    );
    if ((factory !== undefined) !== declared || (capableModels.length > 0) !== declared) {
      throw invalidConfiguration();
    }
    for (const model of capableModels) {
      const binding = bindings[directMediaModelBindingKeyForModel(
        registration.profile_id,
        model,
        capability,
      )];
      if (
        binding === undefined ||
        !directMediaModelBindingMatchesModel(
          binding,
          registration.profile_id,
          model,
        )
      ) {
        throw invalidConfiguration();
      }
    }
  }
  for (const capability of ["text", "speech"] as const) {
    const declared = descriptor.capabilities.includes(capability);
    const capableModels = Object.values(models).some((model) =>
      model.capabilities.includes(capability)
    );
    const factory = capability === "text"
      ? registration.createText
      : registration.createSpeech;
    if ((factory !== undefined) !== declared || capableModels !== declared) {
      throw invalidConfiguration();
    }
  }
}

function capabilityFactoryFromRegistration(
  registration: ProviderAdapterRegistration,
  capability: DirectMediaCapability,
): ProviderAdapterRegistration["createImage"] |
  ProviderAdapterRegistration["createVideo"] |
  ProviderAdapterRegistration["createVision"] {
  switch (capability) {
    case "image": return registration.createImage;
    case "video": return registration.createVideo;
    case "vision": return registration.createVision;
  }
}

function isDirectMediaCapability(
  capability: ProviderCapability,
): capability is DirectMediaCapability {
  return capability === "vision" || capability === "image" || capability === "video";
}

function freezeConnectionCapability(value: unknown): ProviderConnectionCapability {
  if (value === null || typeof value !== "object") throw invalidConfiguration();
  const mode = (value as { readonly mode?: unknown }).mode;
  if (mode === "local-validation" && hasExactOwnKeys(value, ["mode"])) {
    return Object.freeze({ mode });
  }
  const probe = (value as { readonly probe?: unknown }).probe;
  if (
    mode === "remote-safe" &&
    typeof probe === "function" &&
    hasExactOwnKeys(value, ["mode", "probe"])
  ) {
    return Object.freeze({
      mode,
      probe: probe as (signal: AbortSignal) => Promise<void>,
    });
  }
  throw invalidConfiguration();
}

function hasExactOwnKeys(value: object, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

function acquireRegistrationOwnerships(
  registrations: Readonly<Record<string, FrozenRegistration>>,
): readonly RegistrationOwnership[] {
  const acquired: RegistrationOwnership[] = [];
  try {
    for (const registration of Object.values(registrations)) {
      let ownership = registrationOwnerships.get(registration.source);
      if (ownership === undefined) {
        ownership = { dispose: registration.dispose, disposed: false, owners: 0 };
        registrationOwnerships.set(registration.source, ownership);
      }
      if (ownership.disposed) throw invalidConfiguration();
      ownership.owners += 1;
      acquired.push(ownership);
    }
    return Object.freeze(acquired);
  } catch (error) {
    for (const ownership of acquired) ownership.owners -= 1;
    throw error;
  }
}

function releaseRegistrationOwnership(ownership: RegistrationOwnership): void {
  ownership.owners -= 1;
  if (ownership.owners !== 0 || ownership.disposed) return;
  ownership.disposed = true;
  ownership.dispose();
}

function unavailable(
  selection: CapabilitySelection,
  resolved: ResolvedModel | undefined,
): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: resolved?.model.adapter ?? CORE_ADAPTER,
    code: "CAPABILITY_UNAVAILABLE",
    correlation_id: CORE_CORRELATION_ID,
    detail: "Provider capability is unavailable",
    model_id: selection.model_id,
    phase: "configure",
    provider_id: selection.provider_id,
    retryable: false,
  }));
}

function invalidConfiguration(): TypeError {
  return new TypeError("Provider registry configuration is invalid");
}

function unavailableState(): TypeError {
  return new TypeError("Provider registry is unavailable");
}

function selectionKey(profileId: string, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}

function workflowKey(profileId: string, modelId: string, workflowId: string): string {
  return JSON.stringify([profileId, modelId, workflowId]);
}

function sameAdapter(
  left: { readonly id: string; readonly version: string },
  right: { readonly id: string; readonly version: string },
): boolean {
  return left.id === right.id && left.version === right.version;
}

function sameModelAuthority(left: ModelDescriptor, right: ModelDescriptor): boolean {
  return canonicalProviderJson(left) === canonicalProviderJson(right);
}

function compareConfiguredModels(
  left: ConfiguredModelCatalogEntry,
  right: ConfiguredModelCatalogEntry,
): number {
  return (
    left.profile_id.localeCompare(right.profile_id) ||
    left.model.provider_id.localeCompare(right.model.provider_id) ||
    left.model.model_id.localeCompare(right.model.model_id) ||
    left.model.version.localeCompare(right.model.version)
  );
}

function compareConfiguredWorkflows(
  left: ConfiguredWorkflowCatalogEntry,
  right: ConfiguredWorkflowCatalogEntry,
): number {
  return (
    left.profile_id.localeCompare(right.profile_id) ||
    left.workflow.provider_id.localeCompare(right.workflow.provider_id) ||
    left.workflow.model_id.localeCompare(right.workflow.model_id) ||
    left.workflow.workflow_id.localeCompare(right.workflow.workflow_id)
  );
}

function registrationMatchesProfile(
  registration: FrozenRegistration,
  profile: SafeProviderProfileV4,
): boolean {
  const capabilities = [...new Set(profile.models.flatMap(({ capabilities: values }) => values))]
    .sort();
  return registration.profile_id === profile.profile_id &&
    registration.descriptor.provider_id === profile.provider_id &&
    registration.descriptor.display_name === profile.display_name &&
    sameAdapter(registration.descriptor.adapter, profile.adapter) &&
    canonicalProviderJson([...registration.descriptor.capabilities].sort()) ===
      canonicalProviderJson(capabilities) &&
    Object.keys(registration.models).length === profile.models.length;
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, freezeValue(entry)]),
    ));
  }
  return value;
}
