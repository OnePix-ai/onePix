import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalCreationValue, CreationOperationService, CreationSessionService } from "@onepix/application";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationAdmissionSchema, creationJournalEventSchema, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { ExecutionPolicyV1 } from "@onepix/domain";
import { FileCreationAdmissionStore, FileCreationJournalStore, FileCreationSessionStore } from "@onepix/persistence";
import { CreationController } from "../src/creation-controller.js";
import { CreationRunner } from "../src/creation-runner.js";
import { AgentCommandRegistry } from "../src/command-registry.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
import { catalogFixture } from "../../agent-contracts/test/creation-catalog-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const id = `task_session_${"c".repeat(26)}`;
const clock = { now: () => new Date("2026-10-26T15:00:00Z") };
async function fixture(policy: ExecutionPolicyV1, purpose: "export" | "preview" = "export", pipeline = "creation.compose", preplanComposition = false) {
  const root = await mkdtemp(join(tmpdir(), "creation-stage-final-compose-")); roots.push(root);
  const store = new FileCreationSessionStore(root), sessions = new CreationSessionService({ store, clock });
  const journal = new FileCreationJournalStore(root), admissions = new FileCreationAdmissionStore(root), document = creationFixture();
  await sessions.create({ task_session_id: id, scope: "global", document, execution_policy: policy, resource_catalog_revision: 0 });
  const stage = preplanComposition ? "final" : "brief";
  if (preplanComposition) {
    const state = (await sessions.get(id))!;
    await store.save({ ...state, revision: state.revision + 1, session: { ...state.session, current_stage: stage } }, state.revision);
  }
  const append = async (payload: CreationJournalEventV2["payload"], document_revision = 0) => {
    const head = await journal.readHead(id);
    return (await journal.append(creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id, event_id: `event_${head?.event_count ?? 0}`, sequence: head?.event_count ?? 0, timestamp: clock.now().toISOString(), stage, document_revision, payload }), head?.revision ?? null)).event;
  };
  const run = { continuation_id: "original_composition" };
  await append({ type: "continuation.start", ...run, model_call_limit: 3, tool_call_limit: 3 });
  const request = await append({ type: "model.request", ...run, resource_catalog: catalogFixture(), resource_context_issues: [], applied_resources: [] });
  const decision = await append({ type: "model.decision", ...run, request_event_id: request.event_id, decision: { schema_version: 2, type: "command", tool: { id: "creation.compose", version: "1.0.0" }, input: { purpose }, assistant_message: "Publish the original composition" } });
  const action = await append({ type: "action.intent", ...run, decision_event_id: decision.event_id, operation_id: "compose_original" });
  const input = { operation_id: "compose_original", task_id: "task_original_composition", task_session_id: id, scope: "global" as const, input_revision: 0, document, resource_catalog_revision: 0, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, request: { schema_version: 1 as const, pipeline_id: pipeline, pipeline_version: "1.0.0", input: { expected_owner_digest: "a".repeat(64) } }, estimated_cost: { kind: "known" as const, microunits: 0 } };
  const source = { kind: "stage" as const, ...run, action_event_id: action.event_id, action_digest: hash(action), decision_event_id: decision.event_id, decision_digest: hash(decision), command_input_digest: hash({ purpose }), model_digest: "b".repeat(64), execution_policy: policy, authorization: { kind: "intent" as const, operation_id: "original_grant", identity_digest: "c".repeat(64), approved_plan_revision: null, ...(preplanComposition ? { preplan_composition: true as const } : {}) } };
  let admission = creationAdmissionSchema.parse({ ...input, source, schema_version: 2, identity_digest: "d".repeat(64), input_digest: hash(input.request), intent_journal_revision: (await journal.readHead(id))!.revision, admitted_at: clock.now().toISOString() });
  admission = await admissions.save({ ...admission, identity_digest: hash(creationAdmissionIdentity(admission)) });
  const output = document.artifacts.find(artifact => artifact.kind === "video")!.content;
  let unknown = false;
  const completed = { status: "succeeded" as const, provider_receipt: admission.task_id, artifacts: [output] };
  const operations = new CreationOperationService({ store, clock, authorization: { resolve: async () => ({ scope: "global", capabilities: [pipeline], ...creationAdmissionAuthorization(admission) }) }, port: { id: "desktop_pipeline", supports_idempotency_lookup: true, submit: async () => ({ status: "running", provider_receipt: admission.task_id }), lookup: async () => completed } });
  await operations.prepare({ task_session_id: id, operation_id: admission.operation_id, expected_revision: (await sessions.get(id))!.revision, stage, document_revision: 0, input_revision: 0, input_digest: admission.input_digest, command_input_digest: source.command_input_digest, admission_digest: admission.identity_digest, capability: pipeline, resource_versions: document.resource_bindings, estimated_cost: input.estimated_cost });
  await operations.execute({ task_session_id: id, operation_id: admission.operation_id, expected_revision: (await sessions.get(id))!.revision });
  const finalOutput = vi.fn(async () => purpose === "export"), resolved = vi.fn(async () => ({ ...document, revision: 1 }));
  const controller = new CreationController({ sessions, admissions, journal, clock, kernel: { id: "desktop_pipeline", submit: async () => { throw Error("must_not_submit_again"); }, lookup: async () => unknown ? { status: "unknown", provider_receipt: admission.task_id } : completed }, adoption: { resolve: resolved, isFinalOutput: finalOutput } });
  return { sessions, journal, controller, finalOutput, resolved, admission, operations, append, action, decision, completed, setUnknown: () => { unknown = true; } };
}
it.each(["preview", "export"] as const)("adopts the authorized local %s while keeping plan review unapproved for generation", async purpose => {
  const policy = { schema_version: 1, mode: "plan_review", approved_plan_revision: null } as const;
  const f = await fixture(policy, purpose, "creation.compose", true);
  const requiresContinuityAnalysis = vi.fn(async () => true);
  Object.assign(f.controller.dependencies.adoption!, { requiresContinuityAnalysis });
  await expect(f.operations.reserveProviderCall({
    task_session_id: id, operation_id: f.admission.operation_id, call_id: "unexpected-provider", provider_task_id: "task_provider",
    capability: "vision", request_digest: "e".repeat(64), provider_snapshot_digest: "f".repeat(64), estimated_cost: { kind: "known", microunits: 0 },
  })).rejects.toMatchObject({ code: "AUTHORIZATION_DENIED" });
  await f.controller.recover(id, f.admission.operation_id);
  const state = (await f.sessions.get(id))!;
  expect(state.session).toMatchObject({ phase: purpose === "export" ? "completed" : "working", current_stage: "final", execution_policy: policy });
  expect(state.session.pending_review).toBeUndefined();
  expect(state.operations[0]).toMatchObject({ authorization: { preplan_composition: true } });
  expect(state.operations[0]?.provider_calls).toBeUndefined();
  expect(requiresContinuityAnalysis).not.toHaveBeenCalled();
});

it.each(["direct", "interactive"] as const)("adopts a verified stage export through the existing %s final policy", async mode => {
  const f = await fixture(mode === "direct" ? { schema_version: 1, mode, submitted_input_revision: 0 } : { schema_version: 1, mode });
  await f.controller.recover(id, f.admission.operation_id);
  const state = (await f.sessions.get(id))!;
  expect(state.session).toMatchObject({ phase: mode === "direct" ? "completed" : "awaiting_review", current_stage: "final" });
  expect(state.session.pending_review?.stage).toBe(mode === "direct" ? undefined : "final");
  expect(state.document.revision).toBe(1); expect(f.finalOutput).toHaveBeenCalledExactlyOnceWith(f.admission, expect.objectContaining({ status: "succeeded" }));
  const before = structuredClone(state); await f.controller.recover(id, f.admission.operation_id);
  expect(await f.sessions.get(id)).toEqual(before); expect(f.finalOutput).toHaveBeenCalledTimes(1);
});
it.each(["direct","interactive"] as const)("keeps an exact final %s export working when its original native owner requests bounded continuity analysis",async mode=>{
 const f=await fixture(mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode}),requires=vi.fn(async(admission:unknown,document:unknown)=>{expect(admission).toEqual(f.admission);expect(document).toMatchObject({revision:1});return true;});
 Object.assign(f.controller.dependencies.adoption!,{requiresContinuityAnalysis:requires});await f.controller.recover(id,f.admission.operation_id);
 const state=(await f.sessions.get(id))!;expect(state.session).toMatchObject({phase:"working",current_stage:"final"});expect(state.session.pending_review).toBeUndefined();expect(state.pending_continuity_analysis).toEqual({pipeline_operation_id:f.admission.operation_id,document_revision:1,adoption_journal_revision:4});expect(state.document.revision).toBe(1);
 await f.controller.recover(id,f.admission.operation_id);expect(requires).toHaveBeenCalledTimes(1);expect(await f.sessions.get(id)).toEqual(state);
});
it.each(["preview", "intermediate", "unknown"] as const)("does not finish the stage for %s output", async kind => {
  const f = await fixture({ schema_version: 1, mode: "direct", submitted_input_revision: 0 }, kind === "preview" ? "preview" : "export", kind === "intermediate" ? "standard" : "creation.compose");
  if (kind === "unknown") f.setUnknown();
  await f.controller.recover(id, f.admission.operation_id);
  expect((await f.sessions.get(id))!.session.phase).toBe("working");
  expect((await f.sessions.get(id))!.session.pending_review).toBeUndefined();
  expect(f.finalOutput).toHaveBeenCalledTimes(kind === "preview" ? 1 : 0);
  if (kind === "unknown") expect(f.resolved).not.toHaveBeenCalled();
});


it.each(["direct", "interactive"] as const)("stops the original %s runner after a final export without another model call", async mode => {
  const f = await fixture(mode === "direct" ? { schema_version: 1, mode, submitted_input_revision: 0 } : { schema_version: 1, mode });
  await f.controller.recover(id, f.admission.operation_id);
  await f.append({ type: "action.observation", continuation_id: "original_composition", action_event_id: f.action.event_id, operation_id: f.admission.operation_id, status: "succeeded", output: f.completed });
  const forbidden = vi.fn(async (): Promise<never> => { throw Error("unexpected_new_work"); });
  const runner = new CreationRunner({ sessions: f.sessions, operations: f.operations, journal: f.journal, registry: new AgentCommandRegistry([]), clock,
    decisions: { capabilities: { structured_json: true, native_tool_calls: false, vision: false }, decide: forbidden },
    authorization: { resolve: forbidden }, resources: { resolve: forbidden }, context: { fits: () => true },
    artifacts: { verify: async (_id, artifact) => artifact }, generation: { prepare: forbidden } });
  expect(await runner.run({ task_session_id: id, continuation_id: "original_composition", model_call_limit: 3, tool_call_limit: 3, signal: new AbortController().signal })).toMatchObject({ status: mode === "direct" ? "completed" : "awaiting_review" });
  expect(forbidden).not.toHaveBeenCalled();
  const head = (await f.journal.readHead(id))!;
  expect(head.continuation?.status).toBe(mode === "direct" ? "finished" : "yielded");
  expect(head.continuation?.model_calls).toBe(1);
  expect(head.continuation?.active_request).toBeUndefined();
});

it("preserves an already adopted working composition and its genuine later model unknown", async () => {
  const f = await fixture({ schema_version: 1, mode: "direct", submitted_input_revision: 0 });
  await f.operations.recover({ task_session_id: id, operation_id: f.admission.operation_id, expected_revision: (await f.sessions.get(id))!.revision });
  await f.sessions.reviseDocument({ task_session_id: id, operation_id: `adopt_${hash(f.admission.operation_id)}`, expected_revision: (await f.sessions.get(id))!.revision, document: { ...creationFixture(), revision: 1 } });
  await f.append({ type: "action.observation", continuation_id: "original_composition", action_event_id: f.action.event_id, operation_id: f.admission.operation_id, status: "succeeded", output: f.completed });
  await f.append({ type: "assistant.response", continuation_id: "original_composition", decision_event_id: f.decision.event_id, text: "Original composition published", verified_previews: f.completed.artifacts });
  const request = await f.append({ type: "model.request", continuation_id: "original_composition", resource_catalog: catalogFixture(), resource_context_issues: [], applied_resources: [] }, 1);
  await f.append({ type: "model.unknown", continuation_id: "original_composition", request_event_id: request.event_id, message: "The original model result is unknown" }, 1);
  const before = await f.sessions.get(id), head = await f.journal.readHead(id);
  await f.controller.recover(id, f.admission.operation_id);
  expect(await f.sessions.get(id)).toEqual(before); expect(await f.journal.readHead(id)).toEqual(head);
  expect((await f.journal.readHead(id))?.continuation?.active_request?.status).toBe("unknown");
  expect(f.finalOutput).not.toHaveBeenCalled();
});
