import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileSkillEvaluationAttemptStore, FileSkillEvaluationTrialStore } from "../src/skill-evaluation-attempt-store.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const task = `task_${"s".repeat(26)}`;
const ref = (letter: string) => ({ schema_version: 1 as const, task_id: task, id: `res_${letter.repeat(26)}`, digest: letter.repeat(64) });
const time = "2026-09-09T00:00:00Z";
const admission = {
  schema_version: 1 as const, operation_id: "resource_operation_skill_evaluation",
  resource_ref: { kind: "skill" as const, id: "writing", scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) },
  bundle_digest: "b".repeat(64), examples_digest: "c".repeat(64), policy_digest: "d".repeat(64),
  task_id: task, scope: { kind: "global" as const }, authorization_digest: "e".repeat(64),
  provider_snapshot: ref("f"), model_digest: "a".repeat(64),
  selection: { profile_id: `provider_profile_${"0".repeat(26)}`, provider_id: "test", model_id: "text" },
  created_at: time, deadline_at: "2026-09-09T00:01:00Z",
  max_calls: 2, max_input_tokens: 1000, max_output_tokens: 200,
};
const call = { id: "case_1_execute", request: ref("a"), prompt_digest: "b".repeat(64), correlation_id: `correlation_${"a".repeat(26)}`, input_token_reservation: 500, max_output_tokens: 100 };
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-attempt-")); roots.push(root);
  return { root, store: new FileSkillEvaluationAttemptStore(root, () => time) };
}
it("keeps a prospective trial admission pinned through restart without replacing its owner", async () => {
  const { root } = await setup();
  const trial = { schema_version: 1 as const, cases:[], trial_id: "trial_original", admission_operation_id: "resource_operation_trial", task_session_id: `task_session_${"a".repeat(26)}`, original_owner_digest: "4".repeat(64), continuation_id: "turn-one", action_event_id: "action-one", action_operation_id: "operation-one", document_revision: 0, candidate_state_revision: 0, scope: { kind: "global" as const }, candidate_ref: admission.resource_ref, bundle_digest: admission.bundle_digest, examples_digest: admission.examples_digest, dependency_digest: "1".repeat(64), policy_digest: admission.policy_digest, model_digest: admission.model_digest, availability_digest: "2".repeat(64), page_digest: "3".repeat(64), admitted_at: time, deadline_at: "2026-09-09T00:01:00Z" };
  const first = new FileSkillEvaluationTrialStore(root);
  expect(await first.admit(trial)).toEqual(trial);
  const restored = new FileSkillEvaluationTrialStore(root);
  expect(await restored.read(trial.trial_id)).toEqual(trial);
  expect(await restored.admit(trial)).toEqual(trial);
  await expect(restored.admit({ ...trial, model_digest: "f".repeat(64) })).rejects.toThrow(/conflict/);
});

it("grants only one dispatch and never resubmits its unknown original call after restart", async () => {
  const { root, store } = await setup();
  await store.admit(admission);
  await store.reserve(admission, call);
  const other = new FileSkillEvaluationAttemptStore(root, () => time);
  const dispatched = await Promise.all([store.dispatch(admission, call), other.dispatch(admission, call)]);
  expect(dispatched.filter(value => value.dispatch)).toHaveLength(1);
  expect((await other.dispatch(admission, call)).dispatch).toBe(false);
  expect((await other.lookup(admission, call)).state).toBe("dispatched");
  await expect(other.reserve(admission, { ...call, request: ref("c") })).rejects.toThrow(/conflict/);
  const terminal = { response: ref("d"), usage: { input_tokens: 200, output_tokens: 50, total_tokens: 250 } };
  expect((await other.complete(admission, call, terminal)).terminal).toEqual(terminal);
  expect((await store.complete(admission, call, terminal)).terminal).toEqual(terminal);
  await expect(store.complete(admission, call, { ...terminal, response: ref("e") })).rejects.toThrow(/conflict/);
  expect((await store.dispatch(admission, call)).dispatch).toBe(false);
});

it("retains missing-usage reservations and enforces aggregate budgets across concurrent owners", async () => {
  const { root, store } = await setup();
  const budget = { ...admission, max_calls: 3, max_input_tokens: 750, max_output_tokens: 1000 };
  await store.admit(budget); await store.reserve(budget, call); await store.dispatch(budget, call);
  await store.complete(budget, call, { response: ref("d") });
  const second = { ...call, id: "second", request: ref("b"), correlation_id: `correlation_${"b".repeat(26)}`, input_token_reservation: 250 };
  const third = { ...second, id: "third", request: ref("c"), correlation_id: `correlation_${"c".repeat(26)}` };
  const results = await Promise.allSettled([store.reserve(budget, second), new FileSkillEvaluationAttemptStore(root, () => time).reserve(budget, third)]);
  expect(results.filter(value => value.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(value => value.status === "rejected")).toHaveLength(1);
  expect((await store.lookup(budget, call)).terminal).toEqual({ response: ref("d") });
  await expect(store.admit({ ...budget, max_input_tokens: 2000 })).rejects.toThrow(/conflict/);
});

it.each([{ max_calls: 1, max_output_tokens: 1000 }, { max_calls: 3, max_output_tokens: 150 }])("enforces call and output limits independently: %j", async limits => {
  const { store } = await setup();
  const budget = { ...admission, ...limits, max_input_tokens: 5000 };
  await store.admit(budget); await store.reserve(budget, call);
  await expect(store.reserve(budget, { ...call, id: "second", request: ref("b"), correlation_id: `correlation_${"b".repeat(26)}` })).rejects.toThrow(/budget/);
  expect((await store.lookup(budget, call)).state).toBe("reserved");
});

it("preserves a late over-budget response and prevents subsequent dispatch", async () => {
  const { root, store } = await setup();
  const second = { ...call, id: "second", request: ref("b"), correlation_id: `correlation_${"b".repeat(26)}` };
  await store.admit(admission); await store.reserve(admission, call); await store.reserve(admission, second);
  await expect(store.complete(admission, call, { response: ref("d") })).rejects.toThrow(/dispatched/);
  await store.dispatch(admission, call);
  const late = new FileSkillEvaluationAttemptStore(root, () => "2026-09-09T00:02:00Z");
  const terminal = { response: ref("d"), usage: { input_tokens: 501, output_tokens: 70, total_tokens: 571 } };
  expect((await late.complete(admission, call, terminal)).terminal).toEqual(terminal);
  await expect(late.dispatch(admission, second)).rejects.toThrow(/deadline/);
  await expect(store.dispatch(admission, second)).rejects.toThrow(/budget/);
  expect((await late.dispatch(admission, call)).dispatch).toBe(false);
});

it("rejects foreign task, changed authority, missing admission and reused correlations", async () => {
  const { store } = await setup();
  await expect(store.reserve(admission, call)).rejects.toThrow(/admission/);
  await store.admit(admission);
  await expect(store.admit({ ...admission, authorization_digest: "f".repeat(64) })).rejects.toThrow(/conflict/);
  await expect(store.reserve(admission, { ...call, request: { ...call.request, task_id: `task_${"z".repeat(26)}` } })).rejects.toThrow(/task/);
  await store.reserve(admission, call);
  await expect(store.reserve(admission, { ...call, id: "second" })).rejects.toThrow(/conflict/);
  await store.dispatch(admission, call);
  await expect(store.complete(admission, call, { response: { ...ref("d"), task_id: `task_${"z".repeat(26)}` } })).rejects.toThrow(/task/);
  expect((await store.lookup(admission, call)).state).toBe("dispatched");
});

it("does not recreate or quarantine a corrupt original journal during recovery", async () => {
  const { root, store } = await setup();
  await store.admit(admission); await store.reserve(admission, call); await store.dispatch(admission, call);
  const directory = join(root, "skill-evaluation-attempts-v1");
  const name = (await readdir(directory)).find(value => value.endsWith(".json"))!;
  await writeFile(join(directory, name), "{broken");
  await expect(store.admit(admission)).rejects.toThrow();
  await expect(new FileSkillEvaluationAttemptStore(root, () => time).admit(admission)).rejects.toThrow();
  expect(await readFile(join(directory,name),"utf8")).toBe("{broken");expect((await readdir(directory)).some(file=>file.endsWith(".bad"))).toBe(false);
});

it("recovers the original model admission without resolving current defaults", async () => {
  const { root, store } = await setup();
  const { provider_snapshot: _snapshot, selection: _selection, model_digest: _model, created_at: _created, deadline_at: _deadline, max_calls: _calls, max_input_tokens: _input, max_output_tokens: _output, ...binding } = admission;
  expect(await store.read(binding)).toBeUndefined();
  await store.admit(admission);
  expect(await new FileSkillEvaluationAttemptStore(root, () => time).read(binding)).toEqual(admission);
  await expect(store.read({ ...binding, authorization_digest: "f".repeat(64) })).rejects.toThrow(/conflict/);
});

it("finds the original call by logical identity without recreating its request resource", async () => {
  const { root, store } = await setup();
  await expect(store.findCall(admission, call.id)).rejects.toThrow(/admission/);
  await store.admit(admission);
  expect(await store.findCall(admission, call.id)).toBeUndefined();
  await store.reserve(admission, call); await store.dispatch(admission, call);
  const found = await new FileSkillEvaluationAttemptStore(root, () => time).findCall(admission, call.id);
  expect(found).toEqual({ call, state: "dispatched" });
  await expect(store.findCall({ ...admission, model_digest: "f".repeat(64) }, call.id)).rejects.toThrow(/conflict/);
  await expect(store.findCall(admission, "../foreign")).rejects.toThrow();
  expect(await store.findCall(admission, "another_call")).toBeUndefined();
});

it("finds original admission by strict operation without creating a task or call", async () => {
  const { root, store } = await setup();
  expect(await store.findAdmission(admission.operation_id)).toBeUndefined();
  await expect(store.findAdmission("../foreign")).rejects.toThrow();
  await expect(readdir(join(root,"tasks"))).rejects.toMatchObject({code:"ENOENT"});
  await store.admit(admission);
  const directory=join(root,"skill-evaluation-attempts-v1");
  const name=(await readdir(directory)).find(value=>value.endsWith(".json"))!;
  const originalBytes=await readFile(join(directory,name));
  expect(await new FileSkillEvaluationAttemptStore(root,()=>time).findAdmission(admission.operation_id)).toEqual(admission);
  expect(await store.findAdmission("resource_operation_other")).toBeUndefined();
  expect(await store.findCall(admission,call.id)).toBeUndefined();
  expect(await readFile(join(directory,name))).toEqual(originalBytes);
  await writeFile(join(directory,name),"{broken");
  await expect(store.findAdmission(admission.operation_id)).rejects.toThrow();
  await expect(new FileSkillEvaluationAttemptStore(root,()=>time).findAdmission(admission.operation_id)).rejects.toThrow();
});

it("reads only exact candidate trials for the original task scope alongside model attempts",async()=>{
 const {root,store}=await setup();
  const trial = { schema_version: 1 as const, cases:[], trial_id: "trial_original", admission_operation_id: "resource_operation_trial", task_session_id: `task_session_${"a".repeat(26)}`, original_owner_digest: "4".repeat(64), continuation_id: "turn-one", action_event_id: "action-one", action_operation_id: "operation-one", document_revision: 0, candidate_state_revision: 0, scope: { kind: "global" as const }, candidate_ref: admission.resource_ref, bundle_digest: admission.bundle_digest, examples_digest: admission.examples_digest, dependency_digest: "1".repeat(64), policy_digest: admission.policy_digest, model_digest: admission.model_digest, availability_digest: "2".repeat(64), page_digest: "3".repeat(64), admitted_at: time, deadline_at: "2026-09-09T00:01:00Z" };
 const trials=new FileSkillEvaluationTrialStore(root);
 await trials.admit(trial);
 await trials.admit({...trial,trial_id:"trial_project",scope:{kind:"project",project_id:`project_${"a".repeat(26)}`}});
 await trials.admit({...trial,trial_id:"trial_new_revision",candidate_ref:{...trial.candidate_ref,revision:1}});
 await store.admit(admission);
 const directory=join(root,"skill-evaluation-attempts-v1"),names=(await readdir(directory)).filter(name=>name.endsWith(".json"));
 const before=await Promise.all(names.map(name=>readFile(join(directory,name))));
 expect(await new FileSkillEvaluationTrialStore(root).listForCandidate(trial.candidate_ref,trial.scope)).toEqual([trial]);
 expect((await trials.listForCandidate(trial.candidate_ref,{kind:"project",project_id:`project_${"a".repeat(26)}`})).map(value=>value.trial_id)).toEqual(["trial_project"]);
 expect(await trials.listForCandidate(trial.candidate_ref,{kind:"project",project_id:`project_${"b".repeat(26)}`})).toEqual([]);
 expect((await trials.listForCandidate({...trial.candidate_ref,revision:1},trial.scope)).map(value=>value.trial_id)).toEqual(["trial_new_revision"]);
 expect(await trials.listForCandidate({...trial.candidate_ref,digest:"f".repeat(64)},trial.scope)).toEqual([]);
 expect(await Promise.all(names.map(name=>readFile(join(directory,name))))).toEqual(before);
 expect((await readdir(directory)).filter(name=>name.endsWith(".json"))).toEqual(names);
});

it("retains the immutable semantic owner reference without presenting it as another trial",async()=>{
 const {root}=await setup(),store=new FileSkillEvaluationTrialStore(root);
 const trial={schema_version:1 as const,cases:[],trial_id:"trial_semantic",admission_operation_id:"resource_operation_trial_semantic",task_session_id:`task_session_${"a".repeat(26)}`,original_owner_digest:"4".repeat(64),continuation_id:"original",action_event_id:"admission-action",action_operation_id:"admission-operation",document_revision:0,candidate_state_revision:0,scope:{kind:"global" as const},candidate_ref:admission.resource_ref,bundle_digest:admission.bundle_digest,examples_digest:admission.examples_digest,dependency_digest:"1".repeat(64),policy_digest:admission.policy_digest,model_digest:admission.model_digest,availability_digest:"2".repeat(64),page_digest:"3".repeat(64),admitted_at:time,deadline_at:"2026-09-09T00:01:00Z"};
 await store.admit(trial);
 const reference={schema_version:1 as const,record_kind:"skill-semantic-reference" as const,record_id:`semantic_${trial.trial_id}`,original_trial_id:trial.trial_id,evaluation_operation_id:admission.operation_id,admission_digest:"a".repeat(64),validation_action_event_id:"validation-action",validation_action_operation_id:"validation-operation",source_pin_digest:"b".repeat(64),input_digest:"c".repeat(64),deterministic_digest:"d".repeat(64),outputs_digest:"e".repeat(64),prompts_digest:"f".repeat(64),model_digest:admission.model_digest,policy_digest:admission.policy_digest};
 expect(await store.bindSemanticReference(reference)).toEqual(reference);
 const restored=new FileSkillEvaluationTrialStore(root);expect(await restored.readSemanticReference(trial.trial_id)).toEqual(reference);expect(await restored.bindSemanticReference(reference)).toEqual(reference);
 await expect(restored.bindSemanticReference({...reference,outputs_digest:"0".repeat(64)})).rejects.toThrow("Skill original semantic reference conflict");
 expect(await restored.listForCandidate(trial.candidate_ref,trial.scope)).toEqual([trial]);expect(await restored.read(trial.trial_id)).toEqual(trial);
 expect(await restored.readSemanticReference("trial_absent")).toBeUndefined();
 await expect(restored.bindSemanticReference({...reference,record_id:"semantic_trial_absent",original_trial_id:"trial_absent"})).rejects.toThrow("Skill original semantic trial missing");
});
