import { expect, it, vi } from "vitest";
import { resolveWorkspacePublicationOwner } from "../../src/utility/task-session/workspace-publication-owner.js";
import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationAdmissionSchema } from "@onepix/agent-contracts";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";

it("resolves the exact failed series child only for retained reconciliation", async () => {
  const timestamp = "2026-11-12T09:00:00.000Z";
  const task_id = `task_${"e".repeat(26)}`, parentTask = `task_${"r".repeat(26)}`;
  const task_session_id = `task_session_${"s".repeat(26)}`, project_id = `project_${"p".repeat(26)}`;
  const operation_id = "episode_original", document = creationFixture();
  const request = { schema_version: 1, pipeline_id: "short-drama", pipeline_version: "1.0.0", input: {} };
  const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  const admission = creationAdmissionSchema.parse({ schema_version: 2, operation_id, task_id, task_session_id, scope: "project", project_id,
    document, request, input_revision: 0, resource_catalog_revision: 0, resources: [], models: [],
    budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known", microunits: 0 },
    provider_snapshot: { id: "retained_snapshot", digest: "a".repeat(64) }, input_digest: hash(request), identity_digest: "b".repeat(64),
    admitted_at: timestamp, intent_journal_revision: null, source: { kind: "series_child", execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 } },
    series_parent: { task_id: parentTask, operation_id: "series_original", identity_digest: "c".repeat(64), node_id: "episode_2",
      plan: { schema_version: 1, task_id: parentTask, id: `res_${"d".repeat(26)}`, digest: "d".repeat(64) } },
  });
  admission.identity_digest = hash(creationAdmissionIdentity(admission));
  const error = { code: "WORKFLOW_FAILED", message: "Task execution failed", retryable: false };
  const run = { schema_version: 1, task_id, created_at: timestamp, updated_at: timestamp, pipeline_id: request.pipeline_id, pipeline_version: request.pipeline_version,
    provider_invocation_scope: "direct", status: "failed", error };
  let origin: { kind: "creation"; task_session_id: string; operation_id: string } | { kind: "standalone" } = { kind: "creation", task_session_id, operation_id };
  const workspace = { schema_version: 1, task_id, project_id, output_policy: "project", created_at: timestamp, updated_at: timestamp, display_title: "Episode" };
  const operation = { id: operation_id, dispatched_at: timestamp, provider_id: "desktop_pipeline", provider_receipt: task_id, status: "failed",
    capability: request.pipeline_id, input_digest: admission.input_digest,
    document_revision: document.revision, input_revision: admission.input_revision, resource_versions: document.resource_bindings, authorization: creationAdmissionAuthorization(admission) };
  const expected = { output_owner_task_id: task_id, workspace, expected_root_revision: 3 };
  const series = vi.fn(async (): Promise<typeof expected | undefined> => expected);
  const assets = vi.fn(async () => undefined);
  const dependencies = { tasks: { loadRun: async () => ({ ...run, origin }) }, workspaces: { load: async () => workspace },
    admissions: { get: async () => admission }, metadata: { get: async () => ({ task_session_id, project_id, output_policy: "project" }) },
    sessions: { get: async () => ({ session: { scope: "project", project_id }, operations: [operation] }), getDocument: async () => document },
    series: { resolve: series }, assets: { resolve: assets }, journal: { visit: async () => {} },
  } as never;
  const reconcile = () => resolveWorkspacePublicationOwner(task_id, dependencies, "reconcile");
  await expect(reconcile()).resolves.toEqual(expected);
  expect(series).toHaveBeenCalledWith(admission, workspace);
  expect(assets).not.toHaveBeenCalled();
  await expect(resolveWorkspacePublicationOwner(task_id, dependencies)).rejects.toThrow("workspace_publication_run_invalid");
  operation.provider_receipt = parentTask;
  await expect(reconcile()).rejects.toThrow("workspace_publication_operation_invalid");
  operation.provider_receipt = task_id;
  error.retryable = true;
  await expect(reconcile()).rejects.toThrow("workspace_publication_run_invalid");
  error.retryable = false;
  series.mockResolvedValueOnce(undefined);
  await expect(reconcile()).rejects.toThrow("workspace_publication_owner_invalid");
  run.status = "completed";
  await expect(reconcile()).rejects.toThrow("workspace_publication_operation_invalid");
  operation.status = "succeeded";
  await expect(reconcile()).resolves.toEqual(expected);
  origin = { kind: "standalone" };
  await expect(reconcile()).rejects.toThrow("workspace_publication_admission_invalid");
});

it("requires explicit original run provenance and never guesses missing creator admission as standalone", async () => {
  const run = { task_id: "task_original", schema_version: 1, pipeline_id: "test", pipeline_version: "1.0.0", provider_invocation_scope: "direct", created_at: "2026-09-12T09:00:00.000Z", updated_at: "2026-09-12T09:00:00.000Z", status: "running" };
  const workspace = { schema_version: 1, task_id: run.task_id, created_at: run.created_at, updated_at: run.updated_at, display_title: "Original", output_policy: "global" };
  let origin: unknown; const reads: string[] = [];
  const deps = { tasks: { loadRun: async () => ({ ...run, ...(origin ? { origin } : {}) }) }, workspaces: { load: async () => workspace }, admissions: { get: async (id: string) => { reads.push(id); return undefined; } } } as never;
  await expect(resolveWorkspacePublicationOwner(run.task_id, deps)).rejects.toThrow("workspace_publication_origin_missing");
  origin = { kind: "creation", operation_id: "exact_original_operation", task_session_id: "task_session_original" };
  await expect(resolveWorkspacePublicationOwner(run.task_id, deps)).rejects.toThrow("workspace_publication_admission_missing");
  expect(reads).toEqual(["exact_original_operation"]);
  origin = { kind: "standalone" };
  expect(await resolveWorkspacePublicationOwner(run.task_id, deps)).toEqual({ output_owner_task_id: run.task_id, workspace });
});

it.each([false,true])("publishes to the selected destination independently of project source ownership (%s)", async project => {
  const project_id=`project_${"p".repeat(26)}`,scope=project?{kind:"project" as const,project_id}:{kind:"global" as const},binding=project?{project_id}:{};
  const { mkdtemp, realpath } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path"); const { createHash } = await import("node:crypto");
  const { canonicalCreationValue, creationStateSchema } = await import("@onepix/application");
  const { creationAdmissionSchema, creationAdmissionAuthorization, creationJournalEventSchema } = await import("@onepix/agent-contracts");
  const { creationFixture } = await import("../../../../packages/domain/test/creation-fixture.js");
  const { FileCreationAdmissionStore, FileCreationSessionStore, FileCreationJournalStore, FileWorkspaceOwnerStore, FileTaskSessionStore, FsTaskStore, FsTaskWorkspaceStore } = await import("@onepix/persistence");
  const { WorkspacePublicationOwnerResolver } = await import("../../src/utility/task-session/workspace-publication-owner.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-publication-owner-"))), tasksRoot = join(root, "tasks");
  const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
  try {
    const time = "2026-09-12T09:00:00.000Z", task_id = "task_kernel_original", ownerId = "task_output_original", sessionId = `task_session_${"a".repeat(26)}`, operation_id = "direct_actual_original";
    const document = creationFixture(), request = { schema_version: 1, pipeline_id: "test", pipeline_version: "1.0.0", input: {} };
    const owner = await new FileWorkspaceOwnerStore(root).create({ schema_version: 2, session_id: sessionId, original_sha256: "a".repeat(64), source: "initialization", source_operation_id: "initialize_original", task_id: ownerId, root_id: project?"root_project":"root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0, scope, created_at: time, writable_prefixes: [], revision: 0, revoked: false });
    const input = { operation_id, task_id, task_session_id: sessionId, scope:scope.kind,...binding, input_revision: 0, document, resource_catalog_revision: 0, request, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known", microunits: 0 }, workspace_output_owner: { schema_version: 1, task_session_id: sessionId, task_id: ownerId, original_sha256: owner.original_sha256 } };
    const admission = creationAdmissionSchema.parse({ ...input, schema_version: 2, source: { kind: "direct" }, identity_digest: hash({ kind: "direct", ...input }), input_digest: hash(request), admitted_at: time, intent_journal_revision: null });
    await new FileCreationAdmissionStore(root).save(admission);
    const sessions = new FileCreationSessionStore(root);
    await sessions.save(creationStateSchema.parse({ schema_version: 2, revision: 0, document, undo_stack: [], redo_stack: [], receipts: [], session: { task_session_id: sessionId, scope:scope.kind,...binding, execution_policy: { schema_version: 1, mode: "direct", submitted_input_revision: 0 }, current_stage: "brief", phase: "working", confirmations: [], resource_catalog_revision: 0, created_at: time, updated_at: time }, operations: [{ id: operation_id, stage: "brief", document_revision: 0, input_revision: 0, input_digest: admission.input_digest, capability: "test", resource_versions: document.resource_bindings, estimated_cost: input.estimated_cost, provider_id: "desktop_pipeline", authorization: creationAdmissionAuthorization(admission), status: "running", outcome: { status: "running" }, created_at: time, updated_at: time, dispatched_at: time }] }), null);
    const workspaces = new FsTaskWorkspaceStore(tasksRoot);
    for (const id of [task_id, ownerId]) await workspaces.create({ schema_version: 1, task_id: id, created_at: time, updated_at: time, display_title: "Original", output_policy: id===ownerId&&project?"project":"global",...binding });
    await new FileTaskSessionStore(root).save({schema_version:1,task_session_id:sessionId,kind:"agent",phase:"draft",revision:0,created_at:time,updated_at:time,display_title:"Selected global destination",output_policy:"global",...binding,agent_session_ids:[],run_task_ids:[task_id]},null);
    await new FsTaskStore(tasksRoot).saveRun({ schema_version: 1, task_id, created_at: time, updated_at: time, pipeline_id: "test", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "running", origin: { kind: "creation", operation_id, task_session_id: sessionId } });
    const resolver = new WorkspacePublicationOwnerResolver({ root, tasksRoot });
    const resolved=await resolver.resolve(task_id);
    expect(resolved).toMatchObject({output_owner_task_id:ownerId,workspace:{task_id:ownerId,output_policy:"global",...binding}});
    if(project){
      expect(resolved).not.toHaveProperty("expected_root_identity");
      expect(resolved).not.toHaveProperty("expected_root_revision");
      const original=workspaces.load.bind(workspaces);
      for(const changed of [{output_policy:"project" as const},{project_id:`project_${"z".repeat(26)}`}]){
        const spy=vi.spyOn(FsTaskWorkspaceStore.prototype,"load").mockImplementation(async id=>{const value=await original(id);return id===task_id&&value?{...value,...changed}:value;});
        try{await expect(resolver.resolve(task_id)).rejects.toThrow(/workspace_publication_(admission|destination)_invalid/u);}finally{spy.mockRestore();}
      }
      const source=vi.spyOn(FsTaskWorkspaceStore.prototype,"load").mockImplementation(async id=>{const value=await original(id);return id===ownerId&&value?{...value,output_policy:"global"}:value;});
      try{await expect(resolver.resolve(task_id)).rejects.toThrow("workspace_publication_owner_invalid");}finally{source.mockRestore();}
    }else expect(resolved).toMatchObject({expected_root_identity:owner.root_identity,expected_root_revision:0});
    const journal = new FileCreationJournalStore(root);
    await journal.append(creationJournalEventSchema.parse({ schema_version: 2, task_session_id: sessionId, event_id: `control_${hash(`cancel_${hash(task_id).slice(0, 40)}`)}`, sequence: 0, timestamp: time, stage: "brief", document_revision: 0, payload: { type: "control.notice", text: "The user cancelled future progression." } }), null);
    expect((await sessions.get(sessionId))?.operations[0]?.status).toBe("running");
    expect((await sessions.get(sessionId))?.operations[0]?.cancel_requested_at).toBeUndefined();
    await expect(resolver.resolve(task_id)).rejects.toThrow("workspace_publication_cancelled");
  } finally { /* Original fixtures remain in the trial output. */ }
});
