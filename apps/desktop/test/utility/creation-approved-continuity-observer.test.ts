import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { AgentCommandRegistry, CreationRunner } from "@onepix/agent-execution";
import { CreationOperationService, canonicalCreationValue } from "@onepix/application";
import { agentPlanBundleSchema, creationJournalEventSchema, defaultCreationLocalToolPolicy, type CreationJournalEventV2, type CreationTurnV2 } from "@onepix/agent-contracts";
import { artifactRefSchema, resourceRefSchema, taskSessionSchema, taskSessionIdSchema } from "@onepix/domain";
import { FileTaskSessionStore } from "@onepix/persistence";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { createHash } from "node:crypto";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { DesktopCreationEntry, type DesktopCreationEntryDependencies } from "../../src/utility/task-session/creation-entry.js";
import { CreationTaskSessionService, type CreationTaskSessionPlannerPort } from "../../src/utility/task-session/creation-service.js";

const roots: string[] = [], now = "2026-11-02T00:00:00.000Z", clock = { now: () => new Date(now) }, id = taskSessionIdSchema.parse(`task_session_${"o".repeat(26)}`), taskId = "task_approved_film";
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const tool = { id: "creation.asset.analyze", version: "1.0.0" };
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-approved-continuity-")); roots.push(root);
  const metadata = new FileTaskSessionStore(root), document = creationFixture(); document.resource_bindings = [];
  document.continuity = { schema_version: 1, visual_pins: [], voice_pins: [], requirements: [{ id: "look", kind: "style", shot_ids: ["shot_1", "shot_2"], invariants: "Keep the same watercolor treatment.", visual_inputs: [] }] };
  const sourceVideo = document.artifacts.find(row => row.kind === "video")!.content; if (typeof sourceVideo === "string") throw Error("video fixture required");
  const output=artifactRefSchema.parse({...sourceVideo,task_id:taskId,id:`art_${"o".repeat(26)}`});
  const budget = { max_calls: 20, max_cost_microunits: 0, cost_policy: { kind: "unknown_allowed" as const } };
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, profiles: [], defaults: {}, agent_defaults: {} });
  let completed = false, analysisCalls = 0, producerCalls = 0;
  const runs = new Map<string, import("@onepix/domain").TaskRunV1>();
  const dependencies: DesktopCreationEntryDependencies = { root, metadata, clock,
    workspaces: { load: async task_id => ({ schema_version: 1, task_id, display_title: "Approved film", output_policy: "global", created_at: now, updated_at: now }) },
    tasks: { loadRun: async task => runs.get(task), loadMetadata: async () => undefined }, artifacts: { list: async () => [], get: async () => undefined },
    snapshots: { retainForTasks: async () => ({ snapshot, activate: async () => {}, release: async () => {} }) },
    kernel: { cancel: async () => {}, startWithAcceptance: () => { throw Error("unexpected new producer"); } },
    approved: { submit: async admission => { producerCalls++; runs.set(taskId, { schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", status: "running", created_at: now, updated_at: now, provider_invocation_scope: "agent-interactive", origin: { kind: "creation", operation_id: admission.operation_id, task_session_id: id } }); return { status: "running", provider_receipt: taskId }; }, lookup: async () => completed ? { status: "succeeded", provider_receipt: taskId, artifacts: [output] } : { status: "running", provider_receipt: taskId }, cancel: async () => {} },
  };
  const entry = new DesktopCreationEntry(dependencies);
  await entry.controller.create({ operation_id: "initialize", task_session_id: id, scope: "global", kind: "agent", display_title: "Approved film", output_policy: "global", document, execution_policy: { schema_version: 1, mode: "plan_review", approved_plan_revision: null }, resource_catalog_revision: 0, resources: [], models: [], budget, local_tool_policy: defaultCreationLocalToolPolicy });
  await metadata.save(taskSessionSchema.parse({ schema_version: 1, task_session_id: id, kind: "agent", phase: "conversing", revision: 0, display_title: "Approved film", output_policy: "global", agent_session_ids: [], run_task_ids: [], created_at: now, updated_at: now }), null);
  const turns: CreationTurnV2[] = [];
  const registry = new AgentCommandRegistry([{ ...tool, description: "Analyze the original adopted video", sideEffect: "external-cost", approval: "always", idempotency: "keyed", inputSchema: z.object({ schema_version: z.literal(2), mode: z.literal("video") }).strict(), outputSchema: z.json(), execute: async () => { throw Error("analysis must use the media kernel"); } }]);
  const operations = new CreationOperationService({ store: entry.sessions.store, clock, authorization: { resolve: async () => { const state = (await entry.sessions.get(id))!; return { scope: "global", capabilities: ["asset.analysis"], input_revision: state.document.revision, approved_plan_revision: state.session.execution_policy.mode === "plan_review" ? state.session.execution_policy.approved_plan_revision : null, parent_allowance: state.parent_allowance, ...budget }; } }, port: { id: "desktop_pipeline", supports_idempotency_lookup: true, submit: async () => { analysisCalls++; return { status: "succeeded", artifacts: [], results: [resourceRefSchema.parse({ schema_version: 1, task_id: "task_original_analysis", id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) })] }; }, lookup: async () => ({ status: "unknown" }) } });
  const runner = new CreationRunner({ sessions: entry.sessions, operations, journal: entry.journal, registry, clock, executionTimePolicy: { schema_version: 1, max_active_ms: 100000, max_dispatch_ms: 10000 },
    authorization: { resolve: async () => ({ signal: new AbortController().signal, task: { id: `agtask_${"a".repeat(32)}`, skill: { id: "original_creator", version: "1.0.0" }, goal: "Finish original film and continuity check", allowed_commands: [tool], allocated_write_paths: [], depends_on: [], max_retries: 0, max_turns: 10, required_artifact_kinds: [], worker_role: "creator" }, approval: { approval_id: "original", approved_commands: [tool], bundle_digest: "a".repeat(64), budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 100000, max_tool_calls: 8 } }, autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: true, max_parallel_workers: 1 } }) },
    resources: { resolve: async () => ({ catalog: catalogFixture(0), applied_resources: [] }) }, context: { fits: () => true }, artifacts: { verify: async (_task, ref) => ref },
    generation: { prepare: async (command, state) => ({ capability: "asset.analysis", input_revision: state.document.revision, input_digest: hash(command.input), estimated_cost: { kind: "known", microunits: 0 } }) },
    decisions: { capabilities: { structured_json: true, native_tool_calls: false, vision: false }, decide: async turn => { turns.push(turn); return turns.length === 2 ? { schema_version: 2, type: "command", tool, input: { schema_version: 2, mode: "video" }, assistant_message: "Check the current original video." } : { schema_version: 2, type: "reply", planning_intent: turns.length === 1 ? "ready" : "none", assistant_message: "Original work is ready.", rolling_summary: "Keep original scope and quota." }; } },
  });
  entry.controller.dependencies.runners = { open: async () => ({ runner, release: () => {} }) };
  await entry.controller.send({ task_session_id: id, event_id: "original_user", text: "Create and check the approved film." });
  await entry.controller.continue({ task_session_id: id, continuation_id: "original_cursor", model_call_limit: 8, tool_call_limit: 8, signal: new AbortController().signal });
  const request = { schema_version: 1 as const, pipeline_id: "standard", pipeline_version: "1.0.0" as const, input: {} };
  const input = await entry.prepareApproved({ task_id: taskId, operation_id: "approved_producer", task_session_id: id, request, budget, estimated_cost: { kind: "known", microunits: 0 } });
  const bundle = agentPlanBundleSchema.parse({ schema_version: 1, agent_session_id: `agt_${"a".repeat(32)}`, plan_id: `pln_${"b".repeat(32)}`, bundle_digest: "c".repeat(64), context_digest: "d".repeat(64), model_digest: "e".repeat(64), prompt_digest: "f".repeat(64), registry_digest: "1".repeat(64), skill_set_digest: "2".repeat(64), skill: { id: "script-to-video", version: "1.0.0" }, citations: [], status: "awaiting_approval", execution_request: { kind: "standard", input: {} }, plan: { schema_version: 1, pipeline: { id: "standard", version: "1.0.0" }, budget: { max_approval_points: 1, max_cost_microunits: 0, max_time_ms: 100000, max_tool_calls: 20 }, capability_requirements: [], constraints: {}, approval_points: [], max_steps: 1, estimates: { approval_points: 0, cost_microunits: 0, time_ms: 1, tool_calls: 1 }, steps: [{ id: "produce", description: "Produce original video", version: "1.0.0", stage: "generate_content", tools: [{ id: "content.generate", version: "1.0.0" }] }], target_artifacts: [{ kind: "video", path: "agent/original.mp4" }] } });
  entry.controller.dependencies.plans = { resolve: async () => ({ plan_revision: 1, input, bundle }) };
  entry.controller.dependencies.adoption = { resolve: async admission => ({ ...admission.document, revision: admission.document.revision + 1,artifacts:[...admission.document.artifacts,{id:"approved_final",revision:0,kind:"video",content:output,digest:output.digest,dependencies:[]}] }), requiresContinuityAnalysis: async () => true };
  await entry.controller.approvePlan({ task_session_id: id, operation_id: input.operation_id, expected_revision: (await entry.sessions.get(id))!.revision, plan_id: bundle.plan_id, plan_revision: 1, approval_id: "original_approval" });
  const workspace = await dependencies.workspaces.load(taskId);
  if (!workspace) throw Error("Missing approved run workspace");
  await entry.bind(taskId, workspace, id);
  const planner = { recoverGenerate: async () => { throw Error("unexpected planning"); }, plan: async () => { throw Error("unexpected planning"); }, get: async () => undefined, approve: async () => { throw Error("unexpected approval"); }, reject: async () => { throw Error("unexpected rejection"); }, cancel: async () => {} } as unknown as CreationTaskSessionPlannerPort;
  const service = () => new CreationTaskSessionService({ entry, metadata, clock, planner });
  const append = async (payload: CreationJournalEventV2["payload"]) => { const state = (await entry.sessions.get(id))!, head = await entry.journal.readHead(id); return entry.journal.append(creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id, event_id: `later_${head!.event_count}`, sequence: head!.event_count, timestamp: now, stage: state.session.current_stage, document_revision: state.document.revision, payload }), head!.revision); };
  const complete = async (adoptFirst = false) => { completed = true; runs.set(taskId, { ...runs.get(taskId)!, status: "completed" }); if (adoptFirst) await entry.controller.recover(id, input.operation_id); };
  const events = async () => { const rows: CreationJournalEventV2[] = []; await entry.journal.visit(id, row => rows.push(row)); return rows; };
  return { entry, service, metadata, complete, events, append, turns, counts: () => ({ producerCalls, analysisCalls }) };
}

it("continues the original approved-plan cursor through its real analysis command after terminal adoption", async () => {
  const f = await fixture(), before = (await f.entry.journal.readHead(id))!.continuation!; await f.complete();
  await f.service().observeRunOutcome(taskId, "completed");
  expect(f.counts()).toEqual({ producerCalls: 1, analysisCalls: 1 });
  const after = (await f.entry.journal.readHead(id))!.continuation!;
  expect(after.continuation_id).toBe(before.continuation_id); expect(after.model_call_limit).toBe(before.model_call_limit); expect(after.tool_call_limit).toBe(before.tool_call_limit);
  expect(after.model_calls).toBe(before.model_calls + 2); expect(after.tool_calls).toBe(before.tool_calls + 1);
  expect(after.execution_time!.reservations.slice(0, before.execution_time!.reservations.length)).toEqual(before.execution_time!.reservations);
  expect((await f.events()).filter(row => row.payload.type === "continuation.start")).toHaveLength(1);
  expect((await f.events()).filter(row => row.payload.type === "continuation.resume")).toHaveLength(1);
  await f.service().observeRunOutcome(taskId, "completed"); expect(f.counts().analysisCalls).toBe(1);
});

it.each(["user", "cancel", "unknown"] as const)("keeps a newer %s boundary from automatically spending on continuity review", async mode => {
  const f = await fixture(); await f.complete(true);
  if (mode === "user") await f.entry.controller.send({ task_session_id: id, event_id: "new_user", text: "Change the ending." });
  if (mode === "cancel") await f.entry.controller.cancel({ task_session_id: id, operation_id: "cancel_original" });
  if (mode === "unknown") { await f.append({ type: "continuation.resume", continuation_id: "original_cursor", reason: "explicit_retry" }); await f.append({ type: "model.request", continuation_id: "original_cursor", resource_catalog: catalogFixture(0), applied_resources: [], resource_context_issues: [] }); }
  await f.service().observeRunOutcome(taskId, "completed"); expect(f.counts().analysisCalls).toBe(0); expect(f.turns).toHaveLength(1);
});

it.each(["notice", "resume"] as const)("recovers interruption after the deterministic %s without a second notice or quota reset", async boundary => {
  const f = await fixture(); await f.complete();
  const original = f.entry.journal.append.bind(f.entry.journal); let interrupted = false;
  const spy = vi.spyOn(f.entry.journal, "append").mockImplementation(async (event, revision) => { if (!interrupted && event.payload.type === "continuation.resume") { interrupted = true; if (boundary === "resume") await original(event, revision); throw Error("observer_interrupted"); } return original(event, revision); });
  await expect(f.service().observeRunOutcome(taskId, "completed")).rejects.toThrow("observer_interrupted"); spy.mockRestore();
  expect(f.counts().analysisCalls).toBe(0);
  await f.service().observeRunOutcome(taskId, "completed"); await f.service().observeRunOutcome(taskId, "completed");
  expect(f.counts()).toEqual({ producerCalls: 1, analysisCalls: 1 });
  expect((await f.events()).filter(row => row.payload.type === "control.notice")).toHaveLength(1);
  expect((await f.events()).filter(row => row.payload.type === "continuation.resume")).toHaveLength(1);
}, 60_000);
