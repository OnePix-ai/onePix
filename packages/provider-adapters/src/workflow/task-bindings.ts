import {
  adapterIdentitySchema,
  generationTaskIdSchema,
  opaqueExternalTaskRefSchema,
  providerSnapshotIdSchema,
  ProviderOperationError,
} from "@onepix/model-ports";

import { createProviderFailure } from "../core/failure.js";
import type { WorkflowTaskBinding } from "./contracts.js";

const CORE_ADAPTER = { id: "provider-core", version: "1.0.0" } as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000";

export class WorkflowTaskBindingStore {
  readonly #bindings = new Map<string, WorkflowTaskBinding>();

  bind(binding: WorkflowTaskBinding): void {
    const snapshot = snapshotBinding(binding);
    if (this.#bindings.has(snapshot.external_task_ref)) throw invalidBinding();
    this.#bindings.set(snapshot.external_task_ref, snapshot);
  }

  require(input: { readonly external_task_ref: string; readonly task_id: string }): WorkflowTaskBinding {
    return this.#owned(input);
  }

  complete(input: { readonly external_task_ref: string; readonly task_id: string }): WorkflowTaskBinding {
    const binding = this.#owned(input);
    this.#bindings.delete(binding.external_task_ref);
    return binding;
  }

  #owned(input: { readonly external_task_ref: string; readonly task_id: string }): WorkflowTaskBinding {
    const externalTaskRef = opaqueExternalTaskRefSchema.safeParse(input.external_task_ref);
    const taskId = generationTaskIdSchema.safeParse(input.task_id);
    if (!externalTaskRef.success || !taskId.success) throw invalidBinding();
    const binding = this.#bindings.get(externalTaskRef.data);
    if (binding === undefined || binding.task_id !== taskId.data) throw invalidBinding();
    return binding;
  }
}

function snapshotBinding(binding: WorkflowTaskBinding): WorkflowTaskBinding {
  const adapter = adapterIdentitySchema.safeParse(binding.adapter);
  const externalTaskRef = opaqueExternalTaskRefSchema.safeParse(binding.external_task_ref);
  const taskId = generationTaskIdSchema.safeParse(binding.task_id);
  const snapshotId = providerSnapshotIdSchema.safeParse(binding.snapshot_id);
  if (
    !adapter.success ||
    !externalTaskRef.success ||
    !taskId.success ||
    !snapshotId.success ||
    (binding.client_id !== undefined && (typeof binding.client_id !== "string" || binding.client_id.length === 0 || binding.client_id.length > 256)) ||
    !/^[a-f0-9]{64}$/u.test(binding.workflow_digest) ||
    Number.isNaN(Date.parse(binding.submitted_at))
  ) {
    throw invalidBinding();
  }
  return Object.freeze({
    adapter: Object.freeze({ ...adapter.data }),
    ...(binding.client_id === undefined ? {} : { client_id: binding.client_id }),
    external_task_ref: externalTaskRef.data,
    snapshot_id: snapshotId.data,
    submitted_at: binding.submitted_at,
    task_id: taskId.data,
    workflow_digest: binding.workflow_digest,
  });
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
