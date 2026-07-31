import type { CapabilitySelection } from "@onepix/application";
import {
  modelDescriptorSchema,
  providerConfigSnapshotSchema,
  providerDescriptorSchema,
  workflowDescriptorSchema,
  ProviderOperationError,
  type ImageGenerationPort,
  type ModelDescriptor,
  type ProviderCapability,
  type ProviderCapabilityDefaults,
  type ProviderConfigSnapshot,
  type ProviderDescriptor,
  type ProviderRegistryLease,
  type ProviderRegistrySnapshot,
  type ProviderSnapshotId,
  type SafeProviderProfile,
  type SpeechSynthesisPort,
  type TextGenerationPort,
  type VideoGenerationPort,
  type VisionAnalysisPort,
  type WorkflowExecutionPort,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import { createProviderFailure } from "./failure.js";
import { ProviderConcurrencyRegistry } from "./semaphore.js";
import type { ProviderHttpTransport } from "../node/http-transport.js";

export interface ProviderAdapterRegistration {
  readonly descriptor: ProviderDescriptor;
  readonly models: readonly ModelDescriptor[];
  readonly workflows?: readonly WorkflowDescriptor[];
  createText?(
    model: ModelDescriptor,
    context: ProviderAdapterContext,
  ): TextGenerationPort;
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
  readonly profile: SafeProviderProfile;
  readonly snapshot_id: ProviderSnapshotId;
}

export interface ImmutableProviderRegistrySnapshotOptions {
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly http: ProviderHttpTransport;
  readonly registrations: readonly ProviderAdapterRegistration[];
  readonly snapshot: ProviderConfigSnapshot;
}

interface FrozenRegistration {
  readonly createText: ProviderAdapterRegistration["createText"];
  readonly createWorkflow: ProviderAdapterRegistration["createWorkflow"];
  readonly descriptor: ProviderDescriptor;
  readonly dispose: () => void;
  readonly models: Readonly<Record<string, ModelDescriptor>>;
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

  readonly catalog: readonly ModelDescriptor[];
  readonly defaults: ProviderCapabilityDefaults;
  readonly snapshot: ProviderConfigSnapshot;
  readonly snapshot_id: ProviderSnapshotId;
  readonly workflow_catalog: readonly WorkflowDescriptor[];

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
      .map((entry) => entry.model)
      .sort(compareModels));
    this.workflow_catalog = Object.freeze(Object.values(workflows)
      .map((entry) => entry.workflow)
      .sort(compareWorkflows));
  }

  resolveText(selection: CapabilitySelection): TextGenerationPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    if (!canResolveText(resolved)) throw unavailable(selection, resolved);
    return resolved.registration.createText(resolved.model, Object.freeze({
      ...this.#context,
      profile: resolved.profile,
    }));
  }

  resolveVision(selection: CapabilitySelection): VisionAnalysisPort {
    this.#assertUsable();
    throw unavailable(selection, this.#resolve(selection));
  }

  resolveImage(selection: CapabilitySelection): ImageGenerationPort {
    this.#assertUsable();
    throw unavailable(selection, this.#resolve(selection));
  }

  resolveVideo(selection: CapabilitySelection): VideoGenerationPort {
    this.#assertUsable();
    throw unavailable(selection, this.#resolve(selection));
  }

  resolveSpeech(selection: CapabilitySelection): SpeechSynthesisPort {
    this.#assertUsable();
    throw unavailable(selection, this.#resolve(selection));
  }

  resolveWorkflow(selection: CapabilitySelection, workflowId: string): WorkflowExecutionPort {
    this.#assertUsable();
    const resolved = this.#resolve(selection);
    const workflow = selection.workflow_id === workflowId && selection.workflow_id !== undefined
      ? this.#workflows[workflowKey(selection.provider_id, selection.model_id, workflowId)]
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
    return this.#models[selectionKey(selection.provider_id, selection.model_id)];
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
      (registration.createText !== undefined && typeof registration.createText !== "function") ||
      (registration.createWorkflow !== undefined && typeof registration.createWorkflow !== "function")
    ) {
      throw invalidConfiguration();
    }
    const descriptor = freezeValue(providerDescriptorSchema.parse(registration.descriptor)) as ProviderDescriptor;
    if (registrations[descriptor.provider_id] !== undefined) throw invalidConfiguration();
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

    registrations[descriptor.provider_id] = Object.freeze({
      createText: registration.createText,
      createWorkflow: registration.createWorkflow,
      descriptor,
      dispose: registration.dispose,
      models: Object.freeze(models),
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
    const registration = registrations[profile.provider_id];
    if (registration === undefined || !sameAdapter(profile.adapter, registration.descriptor.adapter)) {
      throw invalidConfiguration();
    }
    for (const model of profile.models) {
      const registeredModel = registration.models[model.model_id];
      const key = selectionKey(model.provider_id, model.model_id);
      if (
        models[key] !== undefined ||
        registeredModel === undefined ||
        !sameModelIdentity(model, registeredModel)
      ) {
        throw invalidConfiguration();
      }
      models[key] = Object.freeze({ model, profile, registration, registeredModel });
    }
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
      const key = workflowKey(workflow.provider_id, workflow.model_id, workflow.workflow_id);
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
      workflow.model.provider_id === model.model.provider_id &&
      workflow.model.model_id === model.model.model_id
    );
    if (!hasReadyWorkflow) throw invalidConfiguration();
  }
}

function validateDefaults(
  defaults: ProviderCapabilityDefaults,
  models: Readonly<Record<string, ResolvedModel>>,
  workflows: Readonly<Record<string, ResolvedWorkflow>>,
): void {
  for (const capability of CAPABILITIES) {
    const selection = defaults[capability];
    if (selection === undefined) continue;
    const resolved = models[selectionKey(selection.provider_id, selection.model_id)];
    if (capability === "workflow") {
      const workflow = selection.workflow_id === undefined
        ? undefined
        : workflows[workflowKey(selection.provider_id, selection.model_id, selection.workflow_id)];
      if (!canResolveWorkflow(workflow)) throw invalidConfiguration();
      continue;
    }
    if (
      resolved === undefined ||
      !resolved.profile.enabled ||
      !resolved.model.verified ||
      !resolved.model.capabilities.includes(capability) ||
      (capability === "text" && !canResolveText(resolved))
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

function canResolveText(resolved: ResolvedModel | undefined): resolved is ResolvedModel & {
  readonly registration: FrozenRegistration & { readonly createText: NonNullable<ProviderAdapterRegistration["createText"]> };
} {
  return (
    resolved !== undefined &&
    resolved.profile.enabled &&
    resolved.model.verified &&
    resolved.model.capabilities.includes("text") &&
    resolved.registeredModel.capabilities.includes("text") &&
    resolved.registration.descriptor.capabilities.includes("text") &&
    sameAdapter(resolved.profile.adapter, resolved.registration.descriptor.adapter) &&
    resolved.registration.createText !== undefined
  );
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

function selectionKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

function workflowKey(providerId: string, modelId: string, workflowId: string): string {
  return `${providerId}\u0000${modelId}\u0000${workflowId}`;
}

function sameAdapter(
  left: { readonly id: string; readonly version: string },
  right: { readonly id: string; readonly version: string },
): boolean {
  return left.id === right.id && left.version === right.version;
}

function sameModelIdentity(left: ModelDescriptor, right: ModelDescriptor): boolean {
  return (
    left.provider_id === right.provider_id &&
    left.model_id === right.model_id &&
    left.version === right.version &&
    sameAdapter(left.adapter, right.adapter)
  );
}

function compareModels(left: ModelDescriptor, right: ModelDescriptor): number {
  return (
    left.provider_id.localeCompare(right.provider_id) ||
    left.model_id.localeCompare(right.model_id) ||
    left.version.localeCompare(right.version) ||
    left.adapter.id.localeCompare(right.adapter.id) ||
    left.adapter.version.localeCompare(right.adapter.version)
  );
}

function compareWorkflows(left: WorkflowDescriptor, right: WorkflowDescriptor): number {
  return (
    left.provider_id.localeCompare(right.provider_id) ||
    left.model_id.localeCompare(right.model_id) ||
    left.workflow_id.localeCompare(right.workflow_id)
  );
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
