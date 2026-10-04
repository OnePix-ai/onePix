import { describe, expect, it } from "vitest";

import { ProviderOperationError } from "@onepix/model-ports";
import {
  WorkflowTaskBindingStore,
  workflowTaskIdentity,
  type WorkflowTaskBinding,
  type WorkflowTaskOwnership,
} from "@onepix/provider-adapters";

const binding = {
  adapter: { id: "workflow-test", version: "1.0.0" },
  client_id: "client_01",
  external_task_ref: "remote-1",
  profile_id: "provider_profile_01j00000000000000000000000",
  snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  submitted_at: "2026-08-01T00:00:00.000Z",
  task_id: "task_01j00000000000000000000000",
  workflow_digest: "b".repeat(64),
} as const;

function ownership(value: WorkflowTaskBinding): WorkflowTaskOwnership {
  return {
    adapter: value.adapter,
    external_task_ref: value.external_task_ref,
    profile_id: value.profile_id,
    snapshot_id: value.snapshot_id,
    task_id: value.task_id,
    workflow_digest: value.workflow_digest,
  };
}

function memoryPersistence(initial?: unknown) {
  let value: unknown = initial;
  return {
    async load(): Promise<unknown> {
      return structuredClone(value);
    },
    async update(transform: (current: unknown) => unknown): Promise<void> {
      value = structuredClone(transform(structuredClone(value)));
    },
  };
}

describe("workflow runtime primitives", () => {
  it("binds immutable external work to its owning task and removes it exactly once", async () => {
    const bindings = new WorkflowTaskBindingStore();

    await bindings.bind(binding);

    await expect(bindings.require(ownership(binding))).resolves.toEqual(binding);
    await expect(bindings.complete(ownership(binding))).resolves.toEqual(binding);
    await expect(bindings.complete(ownership(binding))).rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(ownership(binding))).rejects.toBeInstanceOf(ProviderOperationError);
  });

  it("allows ComfyUI and RunningHub to own the same raw reference independently", async () => {
    const bindings = new WorkflowTaskBindingStore();
    const runningHub = {
      ...binding,
      adapter: { id: "runninghub", version: "1.0.0" },
      task_id: "task_01j00000000000000000000001",
    } as const;
    const comfyUi = {
      ...binding,
      adapter: { id: "comfyui", version: "1.0.0" },
    } as const;

    await bindings.bind(comfyUi);
    await bindings.bind(runningHub);

    await expect(bindings.require(ownership(comfyUi))).resolves.toEqual(comfyUi);
    await expect(bindings.require(ownership(runningHub))).resolves.toEqual(runningHub);
    await expect(bindings.complete(ownership(comfyUi))).resolves.toEqual(comfyUi);
    await expect(bindings.require(ownership(runningHub))).resolves.toEqual(runningHub);
    await expect(bindings.complete(ownership(runningHub))).resolves.toEqual(runningHub);
  });

  it("allows snapshot and workflow revisions to share a raw ref but rejects one exact identity", async () => {
    const bindings = new WorkflowTaskBindingStore();
    const newerSnapshot = {
      ...binding,
      snapshot_id: `provider_snapshot_${"c".repeat(64)}`,
      task_id: "task_01j00000000000000000000001",
    } as const;
    const differentWorkflow = {
      ...binding,
      task_id: "task_01j00000000000000000000002",
      workflow_digest: "d".repeat(64),
    } as const;
    await bindings.bind(binding);
    await bindings.bind(newerSnapshot);
    await bindings.bind(differentWorkflow);

    await expect(bindings.bind({
      ...binding,
      task_id: "task_01j00000000000000000000003",
    })).rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(ownership(newerSnapshot))).resolves.toEqual(newerSnapshot);
    await expect(bindings.require(ownership(differentWorkflow))).resolves.toEqual(differentWorkflow);
  });

  it("reloads a durable binding in a fresh store and durably removes only that identity", async () => {
    const persistence = memoryPersistence();
    await new WorkflowTaskBindingStore(persistence).bind(binding);

    await expect(new WorkflowTaskBindingStore(persistence).require(ownership(binding)))
      .resolves.toEqual(binding);
    await new WorkflowTaskBindingStore(persistence).complete(ownership(binding));
    await expect(new WorkflowTaskBindingStore(persistence).require(ownership(binding)))
      .rejects.toBeInstanceOf(ProviderOperationError);
  });

  it("rejects cross-task ownership assertions for an exact identity", async () => {
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind(binding);

    await expect(bindings.require({
      ...ownership(binding),
      task_id: "task_01j00000000000000000000001",
    })).rejects.toBeInstanceOf(ProviderOperationError);
  });

  it("completes every exact identity owned by one terminal task and keeps concurrent owners", async () => {
    const bindings = new WorkflowTaskBindingStore();
    const sameTaskOtherWorkflow = {
      ...binding,
      external_task_ref: "remote-2",
      workflow_digest: "c".repeat(64),
    } as const;
    const concurrent = {
      ...binding,
      adapter: { id: "runninghub", version: "1.0.0" },
      task_id: "task_01j00000000000000000000001",
    } as const;
    await bindings.bind(binding);
    await bindings.bind(sameTaskOtherWorkflow);
    await bindings.bind(concurrent);

    await bindings.completeTask(binding.task_id);

    await expect(bindings.require(ownership(binding)))
      .rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(ownership(sameTaskOtherWorkflow)))
      .rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.require(ownership(concurrent))).resolves.toEqual(concurrent);
  });

  it("reuses bounded binding capacity across repeated terminal tasks", async () => {
    const bindings = new WorkflowTaskBindingStore();
    for (let index = 0; index < 4_097; index += 1) {
      const terminal = {
        ...binding,
        external_task_ref: `remote-${index}`,
        task_id: `task_${index.toString(36).padStart(26, "0")}`,
      } as const;
      await bindings.bind(terminal);
      await bindings.completeTask(terminal.task_id);
    }

    await expect(bindings.bind(binding)).resolves.toBeUndefined();
  });

  it("fails closed for invalid terminal IDs, malformed documents, and stale identities", async () => {
    const bindings = new WorkflowTaskBindingStore();
    await expect(bindings.completeTask("")).rejects.toBeInstanceOf(
      ProviderOperationError,
    );
    await expect(bindings.runningHubMappingsForTask(
      "",
      binding.snapshot_id,
    )).rejects.toBeInstanceOf(ProviderOperationError);
    await expect(bindings.bind({} as never)).rejects.toBeInstanceOf(
      ProviderOperationError,
    );
    await expect(bindings.require({ ...ownership(binding), task_id: "" as never }))
      .rejects.toBeInstanceOf(ProviderOperationError);
    expect(() => workflowTaskIdentity({
      ...ownership(binding),
      workflow_digest: "not-a-digest",
    })).toThrow();

    const runningHubWithoutRecovery = {
      ...binding,
      adapter: { id: "runninghub", version: "1.0.0" },
    } as const;
    await bindings.bind(runningHubWithoutRecovery);
    await expect(bindings.runningHubMappingsForTask(
      runningHubWithoutRecovery.task_id,
      runningHubWithoutRecovery.snapshot_id,
    )).rejects.toBeInstanceOf(ProviderOperationError);

    await expect(new WorkflowTaskBindingStore(memoryPersistence(null)).require(
      ownership(binding),
    )).rejects.toBeInstanceOf(ProviderOperationError);
    await expect(new WorkflowTaskBindingStore(memoryPersistence({
      bindings: [{
        binding,
        identity_key: "stale-identity",
        record_version: 2,
      }],
      schema_version: 3,
    })).require(ownership(binding))).rejects.toBeInstanceOf(ProviderOperationError);

    const { profile_id: _profileId, ...legacy } = binding;
    const legacyIdentity = JSON.stringify({
      adapter_id: legacy.adapter.id,
      adapter_version: legacy.adapter.version,
      external_task_ref: legacy.external_task_ref,
      provider_snapshot_id: legacy.snapshot_id,
      workflow_digest: legacy.workflow_digest,
    });
    await expect(new WorkflowTaskBindingStore(memoryPersistence({
      bindings: [{
        binding: legacy,
        identity_key: legacyIdentity,
        record_version: 1,
      }],
      schema_version: 3,
    })).require(ownership(binding))).rejects.toBeInstanceOf(ProviderOperationError);
  });

  it("rejects completion when persistence does not apply the atomic transform", async () => {
    const store = new WorkflowTaskBindingStore({
      async load() { return undefined; },
      async update() {},
    });

    await expect(store.complete(ownership(binding))).rejects.toBeInstanceOf(
      ProviderOperationError,
    );
  });
});
