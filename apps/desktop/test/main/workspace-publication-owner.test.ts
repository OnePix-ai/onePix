import { expect, it, vi } from "vitest";
import { resolveWorkspacePublicationOwner } from "../../src/utility/task-session/workspace-publication-owner.js";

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
