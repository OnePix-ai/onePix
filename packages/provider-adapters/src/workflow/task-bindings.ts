import { createHash } from "node:crypto";

import {
  adapterIdentitySchema,
  generationTaskIdSchema,
  opaqueExternalTaskRefSchema,
  providerProfileIdSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
  workflowDescriptorSchema,
  type ProviderConfigSnapshot,
  type WorkflowDescriptor,
} from "@onepix/model-ports";
import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import { runningHubMappingDigest } from "../runninghub/mapping.js";
import {
  runningHubWorkflowBundleSchema,
  type RunningHubWorkflowBundle,
} from "../runninghub/schemas.js";
import type { WorkflowTaskBinding } from "./contracts.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const MAX_BINDINGS = 4_096;
const LEGACY_SCHEMA_VERSION = 1 as const;
const PREVIOUS_SCHEMA_VERSION = 2 as const;
const SCHEMA_VERSION = 3 as const;

export interface WorkflowTaskIdentity {
  readonly adapter: WorkflowTaskBinding["adapter"];
  readonly external_task_ref: string;
  readonly profile_id: WorkflowTaskBinding["profile_id"];
  readonly snapshot_id: WorkflowTaskBinding["snapshot_id"];
  readonly workflow_digest: string;
}

export interface WorkflowTaskOwnership extends WorkflowTaskIdentity {
  readonly task_id: WorkflowTaskBinding["task_id"];
}

export interface WorkflowTaskBindingPersistence {
  load(): Promise<unknown | undefined>;
  update(transform: (current: unknown | undefined) => unknown): Promise<void>;
}

export interface RunningHubTaskRecovery {
  readonly kind: "runninghub";
  readonly mapping: RunningHubWorkflowBundle;
}

interface BindingDocument {
  readonly bindings: readonly BindingRecord[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

interface CurrentBindingRecord {
  readonly binding: WorkflowTaskBinding;
  readonly identity_key: string;
  readonly record_version: 2;
  readonly recovery?: RunningHubTaskRecovery;
}

type LegacyWorkflowTaskBinding = Omit<WorkflowTaskBinding, "profile_id">;

interface LegacyBindingRecord {
  readonly binding: LegacyWorkflowTaskBinding;
  readonly identity_key: string;
  readonly record_version: 1;
  readonly recovery?: RunningHubTaskRecovery;
}

type BindingRecord = CurrentBindingRecord | LegacyBindingRecord;

const legacyWorkflowTaskBindingSchema = z.object({
  adapter: adapterIdentitySchema,
  client_id: z.string().min(1).max(256).optional(),
  external_task_ref: opaqueExternalTaskRefSchema,
  snapshot_id: providerSnapshotIdSchema,
  submitted_at: z.iso.datetime({ local: true, offset: true }),
  task_id: generationTaskIdSchema,
  workflow_digest: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

const workflowTaskBindingSchema = legacyWorkflowTaskBindingSchema.extend({
  profile_id: providerProfileIdSchema,
}).strict();

const legacyBindingRecordSchema = z.object({
  binding: legacyWorkflowTaskBindingSchema,
  identity_key: z.string().min(1).max(1_024),
}).strict();

const runningHubTaskRecoverySchema = z.object({
  kind: z.literal("runninghub"),
  mapping: runningHubWorkflowBundleSchema,
}).strict();

const previousBindingRecordSchema = legacyBindingRecordSchema.extend({
  recovery: runningHubTaskRecoverySchema.optional(),
}).strict();

const retainedLegacyBindingRecordSchema = previousBindingRecordSchema.extend({
  record_version: z.literal(1),
}).strict();

const currentBindingRecordSchema = z.object({
  binding: workflowTaskBindingSchema,
  identity_key: z.string().min(1).max(1_024),
  record_version: z.literal(2),
  recovery: runningHubTaskRecoverySchema.optional(),
}).strict();

const legacyBindingDocumentSchema = z.object({
  bindings: z.array(legacyBindingRecordSchema).max(MAX_BINDINGS),
  schema_version: z.literal(LEGACY_SCHEMA_VERSION),
}).strict();

const bindingDocumentSchema = z.object({
  bindings: z.array(z.discriminatedUnion("record_version", [
    retainedLegacyBindingRecordSchema,
    currentBindingRecordSchema,
  ])).max(MAX_BINDINGS),
  schema_version: z.literal(SCHEMA_VERSION),
}).strict();

const previousBindingDocumentSchema = z.object({
  bindings: z.array(previousBindingRecordSchema).max(MAX_BINDINGS),
  schema_version: z.literal(PREVIOUS_SCHEMA_VERSION),
}).strict();

export class WorkflowTaskBindingStore {
  readonly #persistence: WorkflowTaskBindingPersistence;

  constructor(persistence: WorkflowTaskBindingPersistence = new MemoryBindingPersistence()) {
    this.#persistence = persistence;
  }

  async bind(
    binding: WorkflowTaskBinding,
    recovery?: RunningHubTaskRecovery,
  ): Promise<void> {
    const snapshot = snapshotBinding(binding);
    const recoverySnapshot = snapshotRecovery(snapshot, recovery);
    const identityKey = workflowTaskIdentityKey(snapshot);
    await this.#persistence.update((current) => {
      const document = parseDocument(current);
      if (document.bindings.some((record) =>
        record.identity_key === identityKey ||
        record.record_version === 1 &&
        record.identity_key === legacyWorkflowTaskIdentityKey(snapshot)
      )) {
        throw invalidBinding();
      }
      return snapshotDocument([
        ...document.bindings,
        {
          binding: snapshot,
          identity_key: identityKey,
          record_version: 2,
          ...(recoverySnapshot === undefined ? {} : { recovery: recoverySnapshot }),
        },
      ]);
    });
  }

  async require(input: WorkflowTaskOwnership): Promise<WorkflowTaskBinding> {
    return this.#owned(input, await this.#persistence.load());
  }

  async complete(input: WorkflowTaskOwnership): Promise<WorkflowTaskBinding> {
    let completed: WorkflowTaskBinding | undefined;
    await this.#persistence.update((current) => {
      const document = parseDocument(current);
      completed = this.#owned(input, document);
      const identityKey = workflowTaskIdentityKey(input);
      return snapshotDocument(
        document.bindings.filter(({ identity_key }) => identity_key !== identityKey),
      );
    });
    if (completed === undefined) throw invalidBinding();
    return completed;
  }

  async completeTask(taskIdValue: string): Promise<void> {
    const taskId = generationTaskIdSchema.safeParse(taskIdValue);
    if (!taskId.success) throw invalidBinding();
    await this.#persistence.update((current) => {
      const document = parseDocument(current);
      return snapshotDocument(
        document.bindings.filter(({ binding }) => binding.task_id !== taskId.data),
      );
    });
  }

  async migrateLegacyBindings(
    snapshotValue: ProviderConfigSnapshot,
    descriptorValues: readonly WorkflowDescriptor[],
    taskIdValue: string,
  ): Promise<void> {
    const snapshot = verifyProviderConfigSnapshot(snapshotValue);
    const taskId = generationTaskIdSchema.parse(taskIdValue);
    const descriptors = descriptorValues.map((descriptor) =>
      workflowDescriptorSchema.parse(descriptor) as WorkflowDescriptor
    );
    await this.#persistence.update((current) => {
      const document = parseDocument(current);
      return snapshotDocument(document.bindings.map((record) =>
        record.record_version === 2 || record.binding.task_id !== taskId
          ? record
          : migrateLegacyRecord(record, snapshot, descriptors)
      ));
    });
  }

  async runningHubMappingsForTask(
    taskIdValue: string,
    snapshotIdValue: string,
  ): Promise<readonly RunningHubWorkflowBundle[]> {
    const taskId = generationTaskIdSchema.safeParse(taskIdValue);
    const snapshotId = providerSnapshotIdSchema.safeParse(snapshotIdValue);
    if (!taskId.success || !snapshotId.success) throw invalidBinding();
    const taskRecords = parseDocument(await this.#persistence.load()).bindings.filter(
      ({ binding }) =>
        binding.task_id === taskId.data && binding.adapter.id === "runninghub",
    );
    if (taskRecords.some(({ binding, recovery }) =>
      binding.snapshot_id !== snapshotId.data || recovery === undefined
    )) {
      throw invalidBinding();
    }
    const mappings = new Map<string, RunningHubWorkflowBundle>();
    for (const record of taskRecords) {
      const recovery = record.recovery;
      if (recovery === undefined) throw invalidBinding();
      const mappingIdentity = JSON.stringify([
        recovery.mapping.provider_digest,
        recovery.mapping.descriptor.workflow_id,
      ]);
      const existing = mappings.get(mappingIdentity);
      if (
        existing !== undefined &&
        existing.descriptor.digest !== recovery.mapping.descriptor.digest
      ) {
        throw invalidBinding();
      }
      mappings.set(mappingIdentity, recovery.mapping);
    }
    return Object.freeze([...mappings.values()].sort((left, right) =>
      JSON.stringify([left.provider_digest, left.descriptor.workflow_id]).localeCompare(
        JSON.stringify([right.provider_digest, right.descriptor.workflow_id]),
      )
    ));
  }

  #owned(
    input: WorkflowTaskOwnership,
    current: unknown | BindingDocument | undefined,
  ): WorkflowTaskBinding {
    const taskId = generationTaskIdSchema.safeParse(input.task_id);
    if (!taskId.success) throw invalidBinding();
    const identityKey = workflowTaskIdentityKey(input);
    const record = parseDocument(current).bindings.find(
      (record) => record.record_version === 2 && record.identity_key === identityKey,
    );
    if (
      record === undefined ||
      record.record_version !== 2 ||
      record.binding.task_id !== taskId.data
    ) throw invalidBinding();
    return record.binding;
  }
}

export function workflowTaskIdentity(
  input: WorkflowTaskIdentity,
): WorkflowTaskIdentity {
  const adapter = adapterIdentitySchema.safeParse(input.adapter);
  const externalTaskRef = opaqueExternalTaskRefSchema.safeParse(input.external_task_ref);
  const profileId = providerProfileIdSchema.safeParse(input.profile_id);
  const snapshotId = providerSnapshotIdSchema.safeParse(input.snapshot_id);
  if (
    !adapter.success ||
    !externalTaskRef.success ||
    !profileId.success ||
    !snapshotId.success ||
    !/^[a-f0-9]{64}$/u.test(input.workflow_digest)
  ) {
    throw invalidBinding();
  }
  return Object.freeze({
    adapter: Object.freeze({ ...adapter.data }),
    external_task_ref: externalTaskRef.data,
    profile_id: profileId.data,
    snapshot_id: snapshotId.data,
    workflow_digest: input.workflow_digest,
  });
}

export function workflowTaskIdentityKey(input: WorkflowTaskIdentity): string {
  const identity = workflowTaskIdentity(input);
  return JSON.stringify({
    adapter_id: identity.adapter.id,
    adapter_version: identity.adapter.version,
    external_task_ref: identity.external_task_ref,
    profile_id: identity.profile_id,
    provider_snapshot_id: identity.snapshot_id,
    workflow_digest: identity.workflow_digest,
  });
}

function snapshotBinding(binding: unknown): WorkflowTaskBinding {
  const parsed = workflowTaskBindingSchema.safeParse(binding);
  if (!parsed.success) throw invalidBinding();
  return Object.freeze({
    adapter: Object.freeze({ ...parsed.data.adapter }),
    ...(parsed.data.client_id === undefined
      ? {}
      : { client_id: parsed.data.client_id }),
    external_task_ref: parsed.data.external_task_ref,
    profile_id: parsed.data.profile_id,
    snapshot_id: parsed.data.snapshot_id,
    submitted_at: parsed.data.submitted_at,
    task_id: parsed.data.task_id,
    workflow_digest: parsed.data.workflow_digest,
  });
}

function snapshotLegacyBinding(binding: unknown): LegacyWorkflowTaskBinding {
  const parsed = legacyWorkflowTaskBindingSchema.safeParse(binding);
  if (!parsed.success) throw invalidBinding();
  return Object.freeze({
    adapter: Object.freeze({ ...parsed.data.adapter }),
    ...(parsed.data.client_id === undefined
      ? {}
      : { client_id: parsed.data.client_id }),
    external_task_ref: parsed.data.external_task_ref,
    snapshot_id: parsed.data.snapshot_id,
    submitted_at: parsed.data.submitted_at,
    task_id: parsed.data.task_id,
    workflow_digest: parsed.data.workflow_digest,
  });
}

function snapshotRecovery(
  binding: WorkflowTaskBinding | LegacyWorkflowTaskBinding,
  recovery: unknown,
): RunningHubTaskRecovery | undefined {
  if (recovery === undefined) return undefined;
  const parsed = runningHubTaskRecoverySchema.safeParse(recovery);
  if (
    !parsed.success ||
    binding.adapter.id !== "runninghub" ||
    binding.adapter.version !== "1.0.0" ||
    parsed.data.mapping.descriptor.adapter.id !== binding.adapter.id ||
    parsed.data.mapping.descriptor.adapter.version !== binding.adapter.version ||
    parsed.data.mapping.descriptor.digest !== binding.workflow_digest ||
    runningHubMappingDigest(parsed.data.mapping) !== binding.workflow_digest
  ) {
    throw invalidBinding();
  }
  return freezeValue(parsed.data) as RunningHubTaskRecovery;
}

function parseDocument(value: unknown | undefined): BindingDocument {
  if (value === undefined) return snapshotDocument([]);
  const current = bindingDocumentSchema.safeParse(value);
  const records: BindingRecord[] = [];
  const keys = new Set<string>();
  const appendCurrent = (record: z.infer<typeof currentBindingRecordSchema>) => {
    const binding = snapshotBinding(record.binding);
    const identityKey = workflowTaskIdentityKey(binding);
    if (record.identity_key !== identityKey || keys.has(identityKey)) {
      throw invalidBinding();
    }
    keys.add(identityKey);
    const recovery = snapshotRecovery(binding, record.recovery);
    records.push(Object.freeze({
      binding,
      identity_key: identityKey,
      record_version: 2,
      ...(recovery === undefined ? {} : { recovery }),
    }));
  };
  const appendLegacy = (record: z.infer<typeof previousBindingRecordSchema>) => {
    const binding = snapshotLegacyBinding(record.binding);
    const identityKey = legacyWorkflowTaskIdentityKey(binding);
    if (record.identity_key !== identityKey || keys.has(identityKey)) {
      throw invalidBinding();
    }
    keys.add(identityKey);
    const recovery = snapshotRecovery(binding, record.recovery);
    records.push(Object.freeze({
      binding,
      identity_key: identityKey,
      record_version: 1,
      ...(recovery === undefined ? {} : { recovery }),
    }));
  };
  if (current.success) {
    for (const record of current.data.bindings) {
      if (record.record_version === 2) appendCurrent(record);
      else appendLegacy(record);
    }
  } else {
    const previous = previousBindingDocumentSchema.safeParse(value);
    if (previous.success) {
      for (const record of previous.data.bindings) appendLegacy(record);
    } else {
      const legacy = legacyBindingDocumentSchema.safeParse(value);
      if (!legacy.success) throw invalidBinding();
      for (const record of legacy.data.bindings) appendLegacy(record);
    }
  }
  return snapshotDocument(records);
}

function snapshotDocument(bindings: readonly BindingRecord[]): BindingDocument {
  return Object.freeze({
    bindings: Object.freeze([...bindings].sort((left, right) =>
      left.identity_key < right.identity_key ? -1 : left.identity_key > right.identity_key ? 1 : 0
    )),
    schema_version: SCHEMA_VERSION,
  });
}

function legacyWorkflowTaskIdentityKey(
  input: LegacyWorkflowTaskBinding,
): string {
  return JSON.stringify({
    adapter_id: input.adapter.id,
    adapter_version: input.adapter.version,
    external_task_ref: input.external_task_ref,
    provider_snapshot_id: input.snapshot_id,
    workflow_digest: input.workflow_digest,
  });
}

function migrateLegacyRecord(
  record: LegacyBindingRecord,
  snapshot: ProviderConfigSnapshot,
  descriptors: readonly WorkflowDescriptor[],
): CurrentBindingRecord {
  const legacySnapshotId = projectedLegacySnapshotId(snapshot);
  if (
    record.binding.snapshot_id !== snapshot.snapshot_id &&
    record.binding.snapshot_id !== legacySnapshotId
  ) {
    throw invalidBinding();
  }
  const matchingDescriptors = record.recovery === undefined
    ? descriptors.filter((descriptor) =>
      descriptor.digest === record.binding.workflow_digest &&
      descriptor.adapter.id === record.binding.adapter.id &&
      descriptor.adapter.version === record.binding.adapter.version
    )
    : [record.recovery.mapping.descriptor];
  if (matchingDescriptors.length !== 1) throw invalidBinding();
  const descriptor = matchingDescriptors[0]!;
  const profiles = snapshot.profiles.filter((profile) =>
    profile.enabled &&
    profile.adapter.id === record.binding.adapter.id &&
    profile.adapter.version === record.binding.adapter.version &&
    profile.provider_id === descriptor.provider_id &&
    profile.models.some((model) =>
      model.verified &&
      model.model_id === descriptor.model_id &&
      model.capabilities.includes("workflow")
    ) &&
    (record.recovery === undefined ||
      record.recovery.mapping.provider_digest === currentRunningHubDigest(profile) ||
      record.recovery.mapping.provider_digest === legacyRunningHubDigest(profile))
  );
  if (profiles.length !== 1) throw invalidBinding();
  const profile = profiles[0]!;
  let recovery = record.recovery;
  let workflowDigest = record.binding.workflow_digest;
  if (
    recovery !== undefined &&
    recovery.mapping.provider_digest !== currentRunningHubDigest(profile)
  ) {
    if (recovery.mapping.provider_digest !== legacyRunningHubDigest(profile)) {
      throw invalidBinding();
    }
    const provisional: RunningHubWorkflowBundle = {
      ...recovery.mapping,
      provider_digest: currentRunningHubDigest(profile),
    };
    const mapping = runningHubWorkflowBundleSchema.parse({
      ...provisional,
      descriptor: {
        ...provisional.descriptor,
        digest: runningHubMappingDigest(provisional),
      },
    }) as RunningHubWorkflowBundle;
    recovery = Object.freeze({
      kind: "runninghub",
      mapping: freezeValue(mapping),
    }) as RunningHubTaskRecovery;
    workflowDigest = mapping.descriptor.digest;
  }
  const binding = snapshotBinding({
    ...record.binding,
    profile_id: profile.profile_id,
    snapshot_id: snapshot.snapshot_id,
    workflow_digest: workflowDigest,
  });
  const recoverySnapshot = snapshotRecovery(binding, recovery);
  return Object.freeze({
    binding,
    identity_key: workflowTaskIdentityKey(binding),
    record_version: 2,
    ...(recoverySnapshot === undefined ? {} : { recovery: recoverySnapshot }),
  });
}

function projectedLegacySnapshotId(snapshot: ProviderConfigSnapshot): string {
  const profiles = snapshot.profiles.map(projectLegacyProfile);
  const defaults = Object.fromEntries(Object.entries(snapshot.defaults).map(
    ([capability, selection]) => {
      if (selection === undefined) return [capability, selection];
      const { profile_id: _profileId, ...legacy } = selection;
      return [capability, legacy];
    },
  ));
  const digest = createHash("sha256").update(canonicalProviderJson({
    defaults,
    profiles,
    revision: snapshot.revision,
    schema_version: 3,
  }), "utf8").digest("hex");
  return `provider_snapshot_${digest}`;
}

function projectLegacyProfile(profile: ProviderConfigSnapshot["profiles"][number]) {
  const {
    alias: _alias,
    config: _config,
    template_id: _templateId,
    template_version: _templateVersion,
    ...legacy
  } = profile;
  return legacy;
}

function currentRunningHubDigest(
  profile: ProviderConfigSnapshot["profiles"][number],
): string {
  const { enabled: _enabled, ...mappingProfile } = profile;
  return createHash("sha256").update(
    `onepix-runninghub-provider-v2\0${canonicalProviderJson(mappingProfile)}`,
    "utf8",
  ).digest("hex");
}

function legacyRunningHubDigest(
  profile: ProviderConfigSnapshot["profiles"][number],
): string {
  const { enabled: _enabled, ...mappingProfile } = projectLegacyProfile(profile);
  return createHash("sha256").update(
    `onepix-runninghub-provider-v2\0${canonicalProviderJson(mappingProfile)}`,
    "utf8",
  ).digest("hex");
}

class MemoryBindingPersistence implements WorkflowTaskBindingPersistence {
  #document: unknown;
  #queue: Promise<void> = Promise.resolve();

  async load(): Promise<unknown | undefined> {
    await this.#queue;
    return structuredClone(this.#document);
  }

  update(transform: (current: unknown | undefined) => unknown): Promise<void> {
    const update = this.#queue.then(() => {
      this.#document = structuredClone(transform(structuredClone(this.#document)));
    });
    this.#queue = update.catch(() => undefined);
    return update;
  }
}

function invalidBinding(): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: CORE_ADAPTER,
    code: "CONFIG_INVALID",
    correlation_id: CORRELATION_ID,
    detail: "Workflow task binding is invalid",
    phase: "configure",
    provider_id: "provider-core",
    retryable: false,
  }));
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)]),
    ));
  }
  return value;
}
