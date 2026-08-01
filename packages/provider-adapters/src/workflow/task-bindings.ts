import {
  adapterIdentitySchema,
  generationTaskIdSchema,
  opaqueExternalTaskRefSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
} from "@onepix/model-ports";
import { z } from "zod";

import { createProviderFailure } from "../core/failure.js";
import type { WorkflowTaskBinding } from "./contracts.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const MAX_BINDINGS = 4_096;
const SCHEMA_VERSION = 1 as const;

export interface WorkflowTaskIdentity {
  readonly adapter: WorkflowTaskBinding["adapter"];
  readonly external_task_ref: string;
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

interface BindingDocument {
  readonly bindings: readonly BindingRecord[];
  readonly schema_version: typeof SCHEMA_VERSION;
}

interface BindingRecord {
  readonly binding: WorkflowTaskBinding;
  readonly identity_key: string;
}

const workflowTaskBindingSchema = z.object({
  adapter: adapterIdentitySchema,
  client_id: z.string().min(1).max(256).optional(),
  external_task_ref: opaqueExternalTaskRefSchema,
  snapshot_id: providerSnapshotIdSchema,
  submitted_at: z.iso.datetime({ local: true, offset: true }),
  task_id: generationTaskIdSchema,
  workflow_digest: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

const bindingRecordSchema = z.object({
  binding: workflowTaskBindingSchema,
  identity_key: z.string().min(1).max(1_024),
}).strict();

const bindingDocumentSchema = z.object({
  bindings: z.array(bindingRecordSchema).max(MAX_BINDINGS),
  schema_version: z.literal(SCHEMA_VERSION),
}).strict();

export class WorkflowTaskBindingStore {
  readonly #persistence: WorkflowTaskBindingPersistence;

  constructor(persistence: WorkflowTaskBindingPersistence = new MemoryBindingPersistence()) {
    this.#persistence = persistence;
  }

  async bind(binding: WorkflowTaskBinding): Promise<void> {
    const snapshot = snapshotBinding(binding);
    const identityKey = workflowTaskIdentityKey(snapshot);
    await this.#persistence.update((current) => {
      const document = parseDocument(current);
      if (document.bindings.some(({ identity_key }) => identity_key === identityKey)) {
        throw invalidBinding();
      }
      return snapshotDocument([
        ...document.bindings,
        { binding: snapshot, identity_key: identityKey },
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

  #owned(
    input: WorkflowTaskOwnership,
    current: unknown | BindingDocument | undefined,
  ): WorkflowTaskBinding {
    const taskId = generationTaskIdSchema.safeParse(input.task_id);
    if (!taskId.success) throw invalidBinding();
    const identityKey = workflowTaskIdentityKey(input);
    const binding = parseDocument(current).bindings.find(
      ({ identity_key }) => identity_key === identityKey,
    )?.binding;
    if (binding === undefined || binding.task_id !== taskId.data) throw invalidBinding();
    return binding;
  }
}

export function workflowTaskIdentity(
  input: WorkflowTaskIdentity,
): WorkflowTaskIdentity {
  const adapter = adapterIdentitySchema.safeParse(input.adapter);
  const externalTaskRef = opaqueExternalTaskRefSchema.safeParse(input.external_task_ref);
  const snapshotId = providerSnapshotIdSchema.safeParse(input.snapshot_id);
  if (
    !adapter.success ||
    !externalTaskRef.success ||
    !snapshotId.success ||
    !/^[a-f0-9]{64}$/u.test(input.workflow_digest)
  ) {
    throw invalidBinding();
  }
  return Object.freeze({
    adapter: Object.freeze({ ...adapter.data }),
    external_task_ref: externalTaskRef.data,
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
    snapshot_id: parsed.data.snapshot_id,
    submitted_at: parsed.data.submitted_at,
    task_id: parsed.data.task_id,
    workflow_digest: parsed.data.workflow_digest,
  });
}

function parseDocument(value: unknown | undefined): BindingDocument {
  if (value === undefined) return snapshotDocument([]);
  const parsed = bindingDocumentSchema.safeParse(value);
  if (!parsed.success) throw invalidBinding();
  const records: BindingRecord[] = [];
  const keys = new Set<string>();
  for (const record of parsed.data.bindings) {
    const binding = snapshotBinding(record.binding);
    const identityKey = workflowTaskIdentityKey(binding);
    if (record.identity_key !== identityKey || keys.has(identityKey)) {
      throw invalidBinding();
    }
    keys.add(identityKey);
    records.push(Object.freeze({ binding, identity_key: identityKey }));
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
