import { provenEvaluationProfile } from "./evaluation-model-capability-fixture.js";
import { createHash } from "node:crypto";
import { canonicalCreationValue, CreationSessionService } from "@onepix/application";
import { CreationAuxiliaryModelCalls } from "@onepix/agent-execution";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { FileCreationSessionStore, FileCreationJournalStore } from "@onepix/persistence";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FsTaskStore, FsTaskWorkspaceStore, TaskResourceStore, FileSkillEvaluationAttemptStore, type SkillEvaluationAdmission } from "@onepix/persistence";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { type ProviderRegistryLease, type ProviderConfigSnapshot, type TextGenerationResult } from "@onepix/model-ports";
import { createAgentRuntimeFactory } from "../../src/utility/agent/runtime-factory.js";
import { DesktopSkillEvaluationCalls, type SkillEvaluationDemand, type SkillEvaluationCallAllowance } from "../../src/utility/resources/skill-evaluation-calls.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const task = `task_${"e".repeat(26)}`;
const selection = { profile_id: `provider_profile_${"e".repeat(26)}`, provider_id: "openai-compatible", model_id: "model" };
const result: Extract<TextGenerationResult, { response_format: "json" }> = { response_format: "json", response: { observed: ["actual", 7], nested: { kept: true } }, adapter: { id: "openai-compatible", version: "1.0.0" }, diagnostics: [{ code: "UNAVAILABLE", detail: "Controlled diagnostic", retryable: false }], usage: { input_tokens: 80, output_tokens: 20, total_tokens: 100 } };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-calls-")); roots.push(root);
  const tasksRoot = join(root, "tasks"), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), resources = new TaskResourceStore(tasksRoot);
  const state = { now: Date.now(), restored: 0, retained: 0, releases: 0, generated: 0, puts: 0, transport: "ok", revokeAfterRestore: false, completeLost: false, responseLost: false, reserveLost: false };
  const clock = { now: () => new Date(state.now) }, timestamp = clock.now().toISOString();
  await workspaces.create({ schema_version: 1, task_id: task, display_title: "Original evaluation owner", output_policy: "global", created_at: timestamp, updated_at: timestamp });
  await tasks.saveRun({ schema_version: 1, task_id: task, pipeline_id: "standard", pipeline_version: "1.0.0", status: "running", provider_invocation_scope: "agent-interactive", created_at: timestamp, updated_at: timestamp });
  await tasks.saveMetadata(task, { task_id: task, status: "running", created_at: timestamp, input: { operation_id: "resource_operation_owned_evaluation" } });
  const adapter = { id: "openai-compatible", version: "1.0.0" };
  const providerSnapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: { planning: selection }, profiles: [provenEvaluationProfile({ adapter, alias: "Owned", config: {}, credential_kind: "bearer", credential_ref: `credential_${"e".repeat(26)}`, display_name: "Owned", enabled: true, endpoint: { kind: "https", origin: "https://api.example", proxy: null }, limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 }, models: [{ adapter, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"], model_id: selection.model_id, provider_id: selection.provider_id, verified: true, version: "1.0.0", parameter_schema: {} }], profile_id: selection.profile_id, provider_id: selection.provider_id, result_origins: ["https://api.example"], template_id: "openai-compatible", template_version: 1 })] });
  const publication = new AbortController(), caller = new AbortController();
  const unused = (): never => { throw Error("Unrelated capability"); };
  function lease(snapshot: ProviderConfigSnapshot): ProviderRegistryLease {
    return { snapshot, snapshot_id: snapshot.snapshot_id, defaults: snapshot.defaults, catalog: snapshot.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model }))), workflow_catalog: [], retain: unused, release: () => { state.releases++; },
      resolveText: () => ({ generate: async (_request, signal) => {
        state.generated++;
        if (state.transport === "unknown") throw Error("Transport disconnected after accepted request");
        if (state.transport === "late") { await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); return { ...result, usage: { input_tokens: 1001, output_tokens: 80, total_tokens: 1081 } }; }
        if (state.transport === "host-stop") publication.abort();
        if (state.transport === "oversize") return { ...result, response: { huge: "x".repeat(1_000_001) } };
        return structuredClone(result);
      } }), resolveTranscription: unused, resolveVision: unused, resolveImage: unused, videoInputRoles: unused, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused };
  }
  const runtime = createAgentRuntimeFactory({ executionMode: "packaged", providerHost: { retainAgentCurrent: () => { state.retained++; return lease(providerSnapshot); }, restore: async (original, originalTask, scope) => {
    expect(original).toEqual(providerSnapshot); expect(originalTask).toBe(task); expect(scope).toBe("agent-interactive"); state.restored++;
    if (state.revokeAfterRestore) await tasks.saveRun({ ...(await tasks.loadRun(task))!, status: "cancelled" });
    return lease(original);
  } } });
  const model = (await runtime.beginSkillEvaluation(task))!; model.release();
  const demand: SkillEvaluationDemand = { binding: { schema_version: 1, operation_id: "resource_operation_owned_evaluation", resource_ref: { kind: "skill", id: "writing", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) }, task_id: task, scope: { kind: "global" }, authorization_digest: "b".repeat(64), bundle_digest: "c".repeat(64), examples_digest: "d".repeat(64), policy_digest: "e".repeat(64) }, identity: model.identity,
    budget: { created_at: timestamp, deadline_at: new Date(state.now + 10000).toISOString(), max_calls: 3, max_input_tokens: 1000, max_output_tokens: 200 } };
  const store = () => new FileSkillEvaluationAttemptStore(root, () => clock.now().toISOString());
  const authorize = async (candidate: SkillEvaluationDemand, signal: AbortSignal) => {
    signal.throwIfAborted(); expect(candidate).toEqual(demand);
    const run = await tasks.loadRun(candidate.binding.task_id), workspace = await workspaces.load(candidate.binding.task_id), metadata = await tasks.loadMetadata(candidate.binding.task_id);
    if (run?.status !== "running" || workspace?.project_id || metadata?.input.operation_id !== candidate.binding.operation_id) throw Error("Original task authority revoked");
  };
  const create = (call_allowance: SkillEvaluationCallAllowance = {kind:"standalone"}) => {
    const journal = store(), originalComplete = journal.complete.bind(journal);
    const originalReserve=journal.reserve.bind(journal);
    journal.reserve=async(...args)=>{if(state.reserveLost){state.reserveLost=false;throw Error("Local attempt reservation interrupted");}return originalReserve(...args);};
    journal.complete = async (...args) => {
      const captured = await resources.resolve((args[2] as { response: import("@onepix/domain").ResourceRef }).response);
      expect(JSON.parse(new TextDecoder().decode(captured.bytes)).result).toBeDefined();
      const completed = await originalComplete(...args); if (state.completeLost) { state.completeLost = false; throw Error("Terminal acknowledgement lost"); } return completed;
    };
    return new DesktopSkillEvaluationCalls({ call_allowance, store: journal, runtime, authorize, clock, publicationSignal: publication.signal,
      resources: { resolve: resources.resolve.bind(resources), putJson: async (taskId, value, signal) => { state.puts++; const ref = await resources.putJson(taskId, value, signal); if (state.responseLost && (value as { kind?: string }).kind === "skill-evaluation-response") { state.responseLost = false; throw Error("Response acknowledgement lost"); } return ref; } } });
  };
  const request = { task_id: task, selection, correlation_id: `correlation_${"e".repeat(26)}`, prompt: "Evaluate this original sample.", response_format: "json" as const, max_output_tokens: 64, temperature: 0 };
  return { root, tasksRoot, tasks, workspaces, resources, state, clock, runtime, model, demand, store, create, request, publication, caller };
}

it("publishes full raw response before terminal and replays original bytes after restart without writes or a second call", async () => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal);
  const completed = await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal);
  expect(completed.status).toBe("completed"); if (completed.status !== "completed") throw Error("Missing raw response");
  expect(completed.result).toEqual(result);
  const stored = JSON.parse(new TextDecoder().decode((await f.resources.resolve(completed.response_ref)).bytes));
  expect(stored).toMatchObject({ kind: "skill-evaluation-response", result });
  const before = { ...f.state };
  expect(await f.create().read(f.demand.binding, f.caller.signal)).toEqual(admitted);
  expect(await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).toEqual(completed);
  expect(f.state).toEqual(before); expect(f.state).toMatchObject({ generated: 1, retained: 1, restored: 1, releases: 2 });
  await expect(f.create().run(admitted, "example_1", { ...f.request, prompt: "Changed" }, 100, f.caller.signal)).rejects.toThrow();
});
it.each(["foreign-task", "selection", "reservation", "budget", "revoked", "restore-revoked"])("rejects %s before model dispatch", async fault => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal); let request = f.request, reservation = 100;
  if (fault === "foreign-task") request = { ...request, task_id: `task_${"z".repeat(26)}` };
  if (fault === "selection") request = { ...request, selection: { ...selection, model_id: "another" } };
  if (fault === "reservation") reservation = 1;
  if (fault === "budget") reservation = 1001;
  if (fault === "revoked") await f.tasks.saveRun({ ...(await f.tasks.loadRun(task))!, status: "cancelled" });
  if (fault === "restore-revoked") f.state.revokeAfterRestore = true;
  await expect(f.create().run(admitted, "example_1", request, reservation, f.caller.signal)).rejects.toThrow();
  expect(f.state.generated).toBe(0); expect(f.state.releases).toBe(1 + f.state.restored);
});
it.each(["unknown", "response-lost", "complete-lost", "oversize", "host-stop"])("preserves %s without dispatching again", async fault => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal);
  f.state.transport = fault; f.state.responseLost = fault === "response-lost"; f.state.completeLost = fault === "complete-lost";
  expect((await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).status).toBe("pending");
  if (fault !== "host-stop") {
    const before = f.state.puts;
    expect((await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).status).toBe(fault === "complete-lost" ? "completed" : "pending");
    expect(f.state.puts).toBe(before);
  }
  expect(f.state).toMatchObject({ generated: 1, restored: 1, releases: 2 });
});
it("persists a late successful overrun with the separate host publication signal", async () => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal); f.state.now = Date.parse(admitted.deadline_at) - 500; f.state.transport = "late";
  const completed = await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal);
  expect(completed.status).toBe("completed");
  if (completed.status !== "completed") throw Error("Late evidence missing");
  expect(completed.result.usage?.input_tokens).toBe(1001);
  expect((await f.store().findCall(admitted, "example_1"))?.terminal?.usage).toEqual(completed.result.usage);
  f.state.transport = "ok";
  await expect(f.create().run(admitted, "example_2", { ...f.request, correlation_id: `correlation_${"f".repeat(26)}` }, 100, f.caller.signal)).rejects.toThrow(/budget/);
  expect(f.state.generated).toBe(1);
}, 10000);
it.each(["identity", "request", "response"])("rejects missing or tampered original %s JSON without repair", async evidence => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal), completed = await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal);
  if (completed.status !== "completed") throw Error("Missing original response");
  const originalCall = (await f.store().findCall(admitted, "example_1"))!;
  const ref = evidence === "identity" ? admitted.provider_snapshot : evidence === "request" ? originalCall.call.request : completed.response_ref;
  const path = join(f.tasksRoot, task, "resources", `j${ref.digest.slice(0, 58)}.json`), bytes = await readFile(path), before = f.state.puts;
  await writeFile(path, "{\"forged\":true}");
  await expect(f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).rejects.toThrow();
  await writeFile(path, bytes); await rm(path);
  await expect(f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).rejects.toThrow();
  expect(f.state.puts).toBe(before); expect(f.state.generated).toBe(1);
});
it("authorizes admission before publishing and denies a changed immutable budget", async () => {
  const f = await fixture(); await f.tasks.saveRun({ ...(await f.tasks.loadRun(task))!, status: "cancelled" });
  await expect(f.create().admit(f.demand, f.caller.signal)).rejects.toThrow(); expect(f.state.puts).toBe(0);
  await f.tasks.saveRun({ ...(await f.tasks.loadRun(task))!, status: "running" });
  const admitted = await f.create().admit(f.demand, f.caller.signal), before = f.state.puts;
  const changed: SkillEvaluationAdmission = { ...admitted, max_calls: 9 };
  await expect(f.create().run(changed, "example_1", f.request, 100, f.caller.signal)).rejects.toThrow();
  expect(f.state.puts).toBe(before); expect(await f.create().read(f.demand.binding, f.caller.signal)).toEqual(admitted);
});

it("rejects an actual response from another original call even when the protected terminal ref is swapped", async () => {
  const f = await fixture(), admitted = await f.create().admit(f.demand, f.caller.signal);
  const first = await f.create().run(admitted, "example_1", f.request, 100, f.caller.signal);
  const second = await f.create().run(admitted, "example_2", { ...f.request, correlation_id: `correlation_${"f".repeat(26)}` }, 100, f.caller.signal);
  if (first.status !== "completed" || second.status !== "completed") throw Error("Original responses missing");
  const { recordFileName, writeAgentRecord } = await import("../../../../packages/persistence/src/agent-record-file.js");
  const path = join(f.root, "skill-evaluation-attempts-v1", recordFileName(admitted.operation_id));
  const journal = JSON.parse(await readFile(path, "utf8")).record;
  journal.attempts[0].terminal.response = second.response_ref;
  await writeAgentRecord(f.root, "skill-evaluation-attempts-v1", admitted.operation_id, journal);
  const before = f.state.puts;
  await expect(f.create().run(admitted, "example_1", f.request, 100, f.caller.signal)).rejects.toThrow(/response binding/);
  expect(f.state.puts).toBe(before); expect(f.state.generated).toBe(2);
});

const originalCallDigest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function creatorAllowance(f:Awaited<ReturnType<typeof fixture>>,limit=2) {
  const id=`task_session_${"c".repeat(26)}`;
  const sessions=new CreationSessionService({store:new FileCreationSessionStore(f.root),clock:f.clock});
  const state=await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
  const journal=new FileCreationJournalStore(f.root);
  const payloads=[{type:"continuation.start",continuation_id:"original",model_call_limit:limit,tool_call_limit:1},{type:"model.request",continuation_id:"original",resource_catalog:catalogFixture(),applied_resources:[]},{type:"model.decision",continuation_id:"original",request_event_id:"event:1",decision:{schema_version:2,type:"command",assistant_message:"Evaluate skill",tool:{id:"resources.skill.mutate",version:"1.0.0"},input:{}}},{type:"action.intent",continuation_id:"original",decision_event_id:"event:2",operation_id:"original-action"}];
  for(const [sequence,payload] of payloads.entries()) await journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`event:${sequence}`,sequence,timestamp:f.clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload}),sequence===0?null:sequence);
  const phases:string[]=[];
  const ledger=new CreationAuxiliaryModelCalls({journal,sessions,clock:f.clock,digests:{digest:async(value)=>originalCallDigest(value)},authorize:async(request,signal)=>{
    signal.throwIfAborted();const current=await sessions.get(id);
    if(!current || current.session.task_session_id!==request.task_session_id || request.call.authorization_digest!==f.demand.binding.authorization_digest || request.call.model_digest!==f.demand.identity.model_digest || request.call.auxiliary_task_id!==f.demand.binding.task_id) throw Error("Original creator model authority differs");
  }});
  const allowance:SkillEvaluationCallAllowance={kind:"creator",claim:async(demand,call,phase,signal)=>{
    expect(demand).toEqual(f.demand);phases.push(phase);
    const request={schema_version:1 as const,task_session_id:id,continuation_id:"original",action_event_id:"event:3",operation_id:"original-action",document_revision:state.document.revision,stage:state.session.current_stage,call:{auxiliary_task_id:demand.binding.task_id,evaluation_operation_id:demand.binding.operation_id,call_id:call.id,authorization_digest:demand.binding.authorization_digest,model_digest:demand.identity.model_digest,request_digest:originalCallDigest({demand,call})}};
    const receipt=phase==="new"?await ledger.reserve(request,signal):await ledger.lookup(request,signal);
    if(!receipt)throw Error("Original creator call receipt missing");
  }};
  return{allowance,journal,id,phases};
}
it("debits the actual creator continuation before generation and refuses another call at shared exhaustion",async()=>{
  const f=await fixture(),shared=await creatorAllowance(f),calls=f.create(shared.allowance);
  const admission=await calls.admit(f.demand,f.caller.signal);
  expect((await calls.run(admission,"example_1",f.request,100,f.caller.signal)).status).toBe("completed");
  expect((await shared.journal.readHead(shared.id))!.continuation!.model_calls).toBe(2);
  await expect(calls.run(admission,"example_2",{...f.request,correlation_id:`correlation_${"f".repeat(26)}`},100,f.caller.signal)).rejects.toThrow(/budget/);
  expect(f.state.generated).toBe(1);
});
it("uses the original creator receipt for an unknown dispatched evaluation without another debit or generation",async()=>{
  const f=await fixture(),shared=await creatorAllowance(f);f.state.transport="unknown";
  const admission=await f.create(shared.allowance).admit(f.demand,f.caller.signal);
  expect((await f.create(shared.allowance).run(admission,"example_1",f.request,100,f.caller.signal)).status).toBe("pending");
  expect((await f.create(shared.allowance).run(admission,"example_1",f.request,100,f.caller.signal)).status).toBe("pending");
  expect(shared.phases).toEqual(["new","existing"]);
  expect((await shared.journal.readHead(shared.id))!.continuation!.model_calls).toBe(2);
  expect(f.state.generated).toBe(1);
});
it("reuses the original shared debit after interruption before the local attempt reservation",async()=>{
  const f=await fixture(),shared=await creatorAllowance(f),calls=f.create(shared.allowance);
  const admission=await calls.admit(f.demand,f.caller.signal);f.state.reserveLost=true;
  await expect(calls.run(admission,"example_1",f.request,100,f.caller.signal)).rejects.toThrow("Local attempt reservation interrupted");
  expect((await shared.journal.readHead(shared.id))!.continuation!.model_calls).toBe(2);
  expect(await f.store().findCall(admission,"example_1")).toBeUndefined();
  expect((await f.create(shared.allowance).run(admission,"example_1",f.request,100,f.caller.signal)).status).toBe("completed");
  expect((await shared.journal.readHead(shared.id))!.continuation!.model_calls).toBe(2);
  expect(f.state.generated).toBe(1);
});
it("does not backfill creator authority for an existing evaluation attempt missing its original shared receipt",async()=>{
  const f=await fixture(),admission=await f.create().admit(f.demand,f.caller.signal);
  await f.create().run(admission,"example_1",f.request,100,f.caller.signal);
  const shared=await creatorAllowance(f),before={...f.state};
  await expect(f.create(shared.allowance).run(admission,"example_1",f.request,100,f.caller.signal)).rejects.toThrow("Original creator call receipt missing");
  expect((await shared.journal.readHead(shared.id))!.continuation!.model_calls).toBe(1);
  expect(f.state).toEqual(before);
});

it.each(["ok","unknown"])("reads original %s semantic attempts without dispatch, reservation or current-frame authority",async transport=>{
 const f=await fixture(),shared=await creatorAllowance(f),calls=f.create(shared.allowance);f.state.transport=transport;
 const admitted=await calls.admit(f.demand,f.caller.signal);
 const original=await calls.run(admitted,"example_1",f.request,100,f.caller.signal),before={...f.state},head=await shared.journal.readHead(shared.id),phases=[...shared.phases];
 const retained=await calls.readOriginalCompleted(admitted,"example_1",f.request,100,async(demand,call,signal)=>{expect(demand).toEqual(f.demand);if(shared.allowance.kind!=="creator")throw Error("Expected creator allowance");await shared.allowance.claim(demand,call,"existing",signal);},f.caller.signal);
 expect(retained).toEqual(original);expect(f.state).toEqual(before);expect(await shared.journal.readHead(shared.id)).toEqual(head);expect(shared.phases).toEqual([...phases,"existing","existing"]);
});
