import { describe, expect, it } from "vitest";

import { ProviderOperationError } from "@onepix/model-ports";
import { WorkflowTaskBindingStore } from "@onepix/provider-adapters";

const binding = {
  adapter: { id: "workflow-test", version: "1.0.0" },
  client_id: "client_01",
  external_task_ref: "remote-1",
  snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  submitted_at: "2026-08-01T00:00:00.000Z",
  task_id: "task_01j00000000000000000000000",
  workflow_digest: "b".repeat(64),
} as const;

describe("workflow runtime primitives", () => {
  it("binds immutable external work to its owning task and removes it exactly once", () => {
    const bindings = new WorkflowTaskBindingStore();

    bindings.bind(binding);

    expect(bindings.require({
      external_task_ref: binding.external_task_ref,
      task_id: binding.task_id,
    })).toEqual(binding);
    expect(bindings.complete({
      external_task_ref: binding.external_task_ref,
      task_id: binding.task_id,
    })).toEqual(binding);
    expect(() => bindings.complete({
      external_task_ref: binding.external_task_ref,
      task_id: binding.task_id,
    })).toThrow(ProviderOperationError);
    expect(() => bindings.require({
      external_task_ref: binding.external_task_ref,
      task_id: binding.task_id,
    })).toThrow(ProviderOperationError);
  });

  it("rejects duplicate external references and cross-task reads", () => {
    const bindings = new WorkflowTaskBindingStore();
    bindings.bind(binding);

    expect(() => bindings.bind({ ...binding, task_id: "task_01j00000000000000000000001" }))
      .toThrow(ProviderOperationError);
    expect(() => bindings.require({
      external_task_ref: binding.external_task_ref,
      task_id: "task_01j00000000000000000000001",
    })).toThrow(ProviderOperationError);
  });
});
