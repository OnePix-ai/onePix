import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { z } from "zod";
import type { AgentCommandExecutionContext } from "@onepix/agent-execution";
import { CreationSessionService, canonicalCreationValue, unwrapResource } from "@onepix/application";
import { resourceOperationSchema, styleProfileBodySchema, taskSessionSchema, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { KnowledgeResourceOwner, MemoryResourceOwner, SkillResourceOwner, StyleResourceOwner, createResourceToolkit, knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { FileCreationSessionStore, FileTaskSessionStore, FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore } from "@onepix/persistence";
import { ToolRegistry } from "@onepix/tools";
import { StyleFontLoader } from "../../../../packages/resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../../../packages/resources/src/node/style-source-validator.js";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { createCreationResourceReadCommands } from "../../src/utility/task-session/creation-resource-commands.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const id = `task_session_${"a".repeat(26)}`;
const project = `project_${"b".repeat(26)}`;
const otherProject = `project_${"c".repeat(26)}`;
const now = () => "2026-09-09T00:00:00.000Z";
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

async function setup(projectId?: string) {
  const root = await mkdtemp(join(tmpdir(), "creation-resource-commands-")); roots.push(root);
  const metadata = new FileTaskSessionStore(root);
  const sessions = new CreationSessionService({ store: new FileCreationSessionStore(root), clock: { now: () => new Date(now()) } });
  const state = await sessions.create({ task_session_id: id, scope: projectId ? "project" : "global", ...(projectId ? { project_id: projectId } : {}), document: creationFixture(), execution_policy: { schema_version: 1, mode: "interactive" }, resource_catalog_revision: 0 });
  await metadata.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: id, kind: "agent", phase: "draft", revision: 0, created_at: now(), updated_at: now(), display_title: "Film", output_policy: "global", ...(projectId ? { project_id: projectId } : {}), agent_session_ids: [], run_task_ids: [] }), null);
  const isSystemId = () => false;
  const files = new FileResourceAttachmentStore({ root, isSystemId });
  const common = <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => ({ repository: new FileResourceOwnerRepository({ root, kind, body, isSystemId }), admissions: new FileResourceIntentAdmissionStore({ root, kind, body, isSystemId }), digests: { digest: async (value: unknown) => hash(value) }, isSystemId });
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const owners = {
    memory: new MemoryResourceOwner({ ...common("memory", memoryResourceBodySchema), evidence: { resolve: async () => undefined } }),
    knowledge: new KnowledgeResourceOwner({ ...common("knowledge", knowledgeResourceBodySchema), files, projections: new FileKnowledgeProjectionStore({ root, files }) }),
    skill: new SkillResourceOwner({ ...common("skill", skillResourceBodySchema), files, bytesDigest, runtime: { snapshot: async () => ({ tools: new ToolRegistry(), commands: [], skills: [], capabilities: [], permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] } }) } }),
    style: new StyleResourceOwner({ ...common("style", styleProfileBodySchema), files, bytesDigest, validation: new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) }) }),
  };
  const catalog = new FileResourceCatalog({ root, describe: value => ({ ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: [...value.defaults], system_protected: false, allowed_operations: [...resourceOperationSchema.options], restrictions: [] }) });
  const toolkit = createResourceToolkit({ mode: "read", owners, catalog, files });
  const refs: ResourceRevisionRef[] = [];
  for (const scope of [{ kind: "global" } as const, { kind: "project", project_id: project } as const, { kind: "project", project_id: otherProject } as const]) {
    const result = unwrapResource(await owners.memory.mutate({ actor: "user", task_scope: scope, allow_global: true, operation_id: `resource_operation_seed_${refs.length}`, timestamp: now() }, { schema_version: 1, action: "create", identity: { kind: "memory", id: "memory.read", scope }, fields: { name: "Memory", summary: "Read me", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body: { schema_version: 1, preference_key: "concise", content: "Read the original scope", basis: "inferred", evidence: [{ kind: "inference", rationale: "fixture" }], merged_sources: [] }, reason: "Seed fixture" }));
    if (!result.receipt.resource_ref) throw new Error("Seed resource ref missing");
    refs.push(result.receipt.resource_ref);
  }
  const dependencies = { toolkit, original: state.session, metadata, sessions, now };
  const commands = createCreationResourceReadCommands(dependencies);
  const command = commands.find(value => value.id === "resources.read")!;
  const taskId = `agtask_${hash(id).slice(0, 32)}`;
  const controller = new AbortController();
  const context: AgentCommandExecutionContext = {
    signal: controller.signal,
    task: { id: taskId, goal: "Read resources", allowed_commands: [], allocated_write_paths: [], depends_on: [], max_retries: 0, max_turns: 1, required_artifact_kinds: [], skill: { id: "creator", version: "1.0.0" }, worker_role: "creator" },
    request: { schema_version: 1, task_id: taskId, command_id: `cmd_${"a".repeat(32)}`, command: { id: command.id, version: "1.0.0" }, input: {} },
    autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: false, max_parallel_workers: 1 },
    approval: { approval_id: "existing", approved_commands: [], bundle_digest: "a".repeat(64), budget: { max_tool_calls: 0, max_time_ms: 0, max_cost_microunits: 0, max_approval_points: 0 } },
  };
  const read = (index: number, ctx = context) => command.execute({ ref: refs[index], offset: 0, limit: 65_536 }, ctx);
  return { root, state, dependencies, metadata, sessions, commands, command, context, controller, read, refs, full: () => createResourceToolkit({ owners, catalog, files }) };
}

it.each([undefined, project])("reads original %s scope and shared global resources through actual readonly toolkit", async projectId => {
  const app = await setup(projectId);
  expect(await app.read(0)).toMatchObject({ status: "ok", value: { text: expect.stringContaining("Read the original scope") } });
  expect(await app.read(1)).toMatchObject(projectId ? { status: "ok" } : { status: "error", error: { code: "scope_denied" } });
  expect(await app.read(2)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(app.commands.every(command => command.sideEffect === "local-read" && command.approval === "never" && command.idempotency === "safe")).toBe(true);
});

it("rejects both wrong Agent task and wrong request task before invoking a resource", async () => {
  const app = await setup();
  for (const ctx of [{ ...app.context, task: { ...app.context.task, id: `agtask_${"f".repeat(32)}` } }, { ...app.context, request: { ...app.context.request, task_id: `agtask_${"f".repeat(32)}` } }]) {
    await expect(app.read(0, ctx)).rejects.toThrow("creation_resource_owner_mismatch");
  }
});

it("refuses missing metadata and rebound metadata project even when output policy is global", async () => {
  const app = await setup(project);
  const original = (await app.metadata.get(id))!;
  await app.metadata.save({ ...original, revision: 1, project_id: otherProject }, 0);
  await expect(app.read(0)).rejects.toThrow("creation_resource_owner_mismatch");
  await app.metadata.remove(id, 1);
  await expect(app.read(0)).rejects.toThrow("creation_resource_owner_mismatch");
});

it("rechecks current creation identity and scope and refuses missing state", async () => {
  const app = await setup(project);
  for (const session of [undefined, { ...app.state.session, task_session_id: `task_session_${"d".repeat(26)}` }, { ...app.state.session, project_id: otherProject }, { ...app.state.session, scope: "global" as const, project_id: undefined }]) {
    const commands = createCreationResourceReadCommands({ ...app.dependencies, sessions: { get: async () => session ? { ...app.state, session } as typeof app.state : undefined } });
    await expect(commands.find(value => value.id === "resources.read")!.execute({}, app.context)).rejects.toThrow("creation_resource_owner_mismatch");
  }
});

it("honors cancellation before and after each owner read await", async () => {
  for (const during of ["before", "metadata", "sessions"] as const) {
    const app = await setup();
    const commands = createCreationResourceReadCommands({ ...app.dependencies,
      metadata: { get: async key => { const value = await app.metadata.get(key); if (during === "metadata") app.controller.abort(); return value; } },
      sessions: { get: async key => { const value = await app.sessions.get(key); if (during === "sessions") app.controller.abort(); return value; } },
    });
    if (during === "before") app.controller.abort();
    await expect(commands.find(value => value.id === "resources.read")!.execute({}, app.context)).rejects.toThrow(/abort/i);
  }
});

it("detaches the captured session and rejects mutation toolkits at construction", async () => {
  const app = await setup(project);
  app.state.session.project_id = otherProject;
  expect(await app.read(1)).toMatchObject({ status: "ok" });
  expect(await app.read(2)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(() => createCreationResourceReadCommands({ ...app.dependencies, toolkit: app.full() })).toThrow("creation_resource_read_toolkit_required");
});
