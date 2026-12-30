import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { AgentCommandRegistry } from "@onepix/agent-execution";
import { canonicalCreationValue } from "@onepix/application";
import { FileCreationSourceAdoptionStore, FileWorkspaceOwnerStore } from "@onepix/persistence";
import { createCreatorSourceCommands } from "../src/internal/utility/task-session/creation-source-adoption.js";

const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
afterEach(() => { vi.restoreAllMocks(); });

function recovery() {
  const task_session_id = "task_session_" + "a".repeat(26);
  const work = { id: "work_original", artifacts: [] };
  const owner = { session_id: task_session_id, original_sha256: "a".repeat(64), task_id: "task_" + "b".repeat(26),
    scope: { kind: "global" }, revoked: false };
  const tool = { id: "creation.source.adopt", version: "1.0.0" as const };
  const input = { schema_version: 1, import_operation_id: digest({ task_session_id, operation_id: "import" }) };
  const id = "adoption_" + digest({ task_session_id, work_id: work.id, import_operation_id: input.import_operation_id }).slice(0, 26);
  const decision = { task_session_id, event_id: "adopt_decision", payload: { type: "model.decision", decision: { type: "command", tool, input } } };
  const action = { task_session_id, event_id: "c".repeat(32), payload: { type: "action.intent", decision_event_id: decision.event_id, operation_id: "adopt" } };
  const events = [
    { event_id: "import_decision", payload: { type: "model.decision", decision: { type: "command", tool: { id: "workspace.import", version: "1.0.0" } } } },
    { event_id: "import_action", payload: { type: "action.intent", operation_id: "import", decision_event_id: "import_decision" } },
    decision, action,
  ];
  const get = vi.spyOn(FileCreationSourceAdoptionStore.prototype, "get").mockResolvedValue(undefined);
  const reserve = vi.spyOn(FileCreationSourceAdoptionStore.prototype, "reserve").mockRejectedValue(Error("unexpected reservation"));
  vi.spyOn(FileWorkspaceOwnerStore.prototype, "get").mockResolvedValue(owner as never);
  const list = vi.fn(async (): Promise<{path:string}[]> => []);
  const put = vi.fn(), sourceAdmission = vi.fn(), revalidate = vi.fn(async () => {});
  const context = {
    signal: new AbortController().signal,
    task: { id: "agtask_" + digest(task_session_id).slice(0, 32), allocated_write_paths: [], allowed_commands: [tool],
      depends_on: [], goal: "adopt", max_retries: 0, max_turns: 1, required_artifact_kinds: [],
      skill: { id: "script-to-video", version: "1.0.0" as const }, worker_role: "script-to-video-worker" },
    autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 },
    approval: { approval_id: "original", bundle_digest: "a".repeat(64), approved_commands: [tool],
      budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 8 } },
  };
  const request = { schema_version: 1 as const, command_id: "cmd_" + action.event_id, task_id: context.task.id,
    command: tool, input, idempotency_key: digest({ task_session_id, operation_id: action.payload.operation_id }) };
  const owned = { task_session_id, action, decision, request, revalidate, phase: "lookup", access: { task_scope: owner.scope },
    original: { task_session_id, document: work, identity_digest: owner.original_sha256 } };
  const resolve = vi.fn(async () => owned);
  const commands = createCreatorSourceCommands({
    taskSessionId: task_session_id, artifacts: { list, put }, resources: {}, sourceAdmission, binding: { resolve },
    entry: { dependencies: { root: "/unused" }, sessions: { get: async () => ({ document: work }) },
      journal: { visit: async (_id: string, visit: (event: unknown) => void) => events.forEach(visit) } },
  } as never);
  const registry = new AgentCommandRegistry(commands);
  return { registry, command: commands[0]!, request, context, owned, owner, get, reserve, list, put, sourceAdmission, id, revalidate, resolve };
}

it("settles an interrupted pre-reservation adoption as unapplied through lookup and recovery", async () => {
  const f = recovery();
  const expected = { status: "failed", output: { reason: "source_adoption_not_started", phase: "preflight", applied: false, retryable: true } };
  expect(await f.registry.lookupCreation(f.request, f.context)).toMatchObject(expected);
  expect(await f.registry.executeCreation(f.request, f.context, true)).toMatchObject(expected);
  expect(f.list).toHaveBeenCalledWith(f.owner.task_id);
  expect(f.revalidate).toHaveBeenCalled();
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.put).not.toHaveBeenCalled();
  expect(f.sourceAdmission).not.toHaveBeenCalled();
});

it("settles a rejected first dispatch without requesting authorization or adopting twice", async () => {
  const f = recovery();
  f.sourceAdmission.mockRejectedValueOnce(Error("source_adoption_not_authorized"));
  expect(await f.registry.executeCreation(f.request, f.context, false)).toMatchObject({
    status: "failed", output: { reason: "source_adoption_not_started", applied: false, retryable: true },
  });
  expect(f.sourceAdmission).toHaveBeenCalledTimes(1);
  expect(f.resolve).toHaveBeenLastCalledWith(expect.objectContaining({ request: f.request }), "lookup");
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.put).not.toHaveBeenCalled();
});

it("preserves the initial dispatch and rejects an unrelated recovery request", async () => {
  const f = recovery();
  await expect(f.command.preflight!(f.request.input, { ...f.context, request: f.request }, false)).resolves.toBeUndefined();
  await expect(f.registry.lookupCreation({ ...f.request, idempotency_key: "d".repeat(64) }, f.context))
    .rejects.toThrow("source_adoption_original_conflict");
  expect(f.list).not.toHaveBeenCalled();
  f.resolve.mockRejectedValueOnce(Error("authority_changed"));
  await expect(f.registry.executeCreation(f.request, f.context, true)).rejects.toThrow("authority_changed");
  expect(f.reserve).not.toHaveBeenCalled();
});

it("retains uncertainty for published bytes, revoked ownership, and inaccessible evidence", async () => {
  const f = recovery();
  f.list.mockResolvedValueOnce([{ path: "adopted/" + f.id + ".png" }]);
  expect(await f.registry.lookupCreation(f.request, f.context)).toMatchObject({ status: "unknown" });
  f.owner.revoked = true;
  expect(await f.registry.lookupCreation(f.request, f.context)).toMatchObject({ status: "unknown" });
  f.get.mockRejectedValueOnce(Error("evidence_unreadable"));
  await expect(f.registry.lookupCreation(f.request, f.context)).rejects.toThrow("evidence_unreadable");
  expect(f.put).not.toHaveBeenCalled();
});

it("does not report applied:false if a reservation arrives during verification", async () => {
  const f = recovery();
  f.revalidate.mockImplementationOnce(async () => {
    f.get.mockResolvedValue({ source: {
      task_session_id: f.owned.task_session_id, action_id: f.owned.action.event_id,
      action_digest: digest(f.owned.action), request_digest: digest(f.request.input),
    } } as never);
  });
  expect(await f.registry.lookupCreation(f.request, f.context)).toEqual({
    status: "unknown", output: { reason: "source_adoption_incomplete" },
  });
  expect(f.revalidate).toHaveBeenCalled();
  expect(f.reserve).not.toHaveBeenCalled();
});
