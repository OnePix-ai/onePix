import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { canonicalAgentJson, recordFileName } from "../../../packages/persistence/src/agent-record-file.ts";
import { creationInterruptions, pipelineInterruptions, paidDuplicates, videoPublication, rescueAttribution, summarize } from "./journey.mjs";

const at = s => new Date(s * 1000).toISOString();
const event = (second, payload) => ({ sequence: second, event_id: String(second), timestamp: at(second), payload });
test("counts one uncertain action, attributes only explicit rescue, and excludes voluntary feedback and approval", () => {
  const action = { type:"action.observation", operation_id:"research", action_event_id:"intent", status:"unknown" };
  const result = creationInterruptions([
    event(0, {type:"user.message"}), event(1, action), event(2, action),
    event(4, {type:"control.notice",restart_recovery:true,text:"Continue creation: {}"}),
    event(6, {...action,status:"failed"}), event(8, {type:"application.receipt"}),
    event(9, {type:"user.message",invalidated_review_id:"review"}), event(10,{type:"phase.feedback.request"}),
    event(11,{type:"continuation.yield",reason:"awaiting_review"}),
    event(12,{type:"continuation.yield",reason:"model_request_failed"}), event(13,{type:"continuation.cancel",reason:"user_cancelled"}),
  ]);
  assert.equal(result.incidents.length,2);
  assert.deepEqual(result.incidents.map(i=>[i.reason,i.elapsed_ms,i.rescue_requests,i.outcome]),[
    ["original_action_unknown",7000,1,"progressed"],["model_request_failed",null,0,"cancelled"],
  ]);
  assert.equal(result.review_edits,2);
  assert.equal(result.user_cancellations,1);
});
test("a repeated trace or resume request alone cannot close a failed pipeline", () => {
  const rows = ["pipeline.failed","pipeline.failed","pipeline.resumed","pipeline.completed"].map((type, i) => ({
    kind: i === 1 ? "trace" : "pipeline", journal_sequence:i, event:{type,timestamp:at(i)},
  }));
  assert.equal(pipelineInterruptions(rows.slice(0,3))[0].elapsed_ms,null);
  assert.equal(pipelineInterruptions(rows)[0].elapsed_ms,3000);
});
test("a rejected resource receipt cannot end an interruption or hide a later explicit rescue", () => {
  const refusal = {saved:false,applied:false,rejection:{code:"scope_denied"}};
  const outcome = (time,output) => event(time,{type:"action.observation",operation_id:"write",status:"succeeded",output});
  const result = creationInterruptions([
    event(1,{type:"continuation.yield",reason:"recovery_not_allowed"}),
    outcome(2,refusal),outcome(3,{status:"ok",value:refusal}),
    event(4,{type:"control.notice",restart_recovery:true,text:"Continue creation: {}"}),
    outcome(7,{status:"ok",value:{saved:true,applied:false,settlement:"settled",receipt:{resource_ref:{revision:1}}}}),
  ]);
  assert.deepEqual(result.incidents.map(i=>[i.elapsed_ms,i.outcome,i.rescue_requests]),[[6000,"progressed",1]]);
});
test("only two independent positive settlements for the same scoped logical call prove duplicate spend", () => {
  const call={id:"a",capability:"image",provider_task_id:"task_a",provider_snapshot_digest:"snapshot",request_digest:"same",production_revision:{attempt_id:"attempt",node_id:"shot"},result_ref:{id:"res_a",task_id:"task_a",digest:"digest1"},status:"succeeded",actual_cost_microunits:30};
  const other={...call,id:"b",result_ref:{...call.result_ref,id:"res_b",digest:"digest2"}};
  const of = (...calls) => paidDuplicates([{id:"operation",provider_calls:calls}]);
  assert.equal(of(call,other).confirmed_duplicate_submissions,1);
  assert.equal(of(call,{...other,actual_cost_microunits:undefined}).confirmed_duplicate_submissions,0);
  assert.equal(of(call,{...other,actual_cost_microunits:undefined}).unassessable_calls,1);
  assert.equal(of(call,{...other,production_revision:{...other.production_revision,attempt_id:"approved-redo"}}).confirmed_duplicate_submissions,0);
  assert.equal(of(call,{...other,result_ref:call.result_ref}).confirmed_duplicate_submissions,0);
  assert.equal(of(call,{...other,id:call.id}).confirmed_duplicate_submissions,0);
});
test("CLI respects the committed head and explicit cohort and leaves every source byte untouched", async context => {
  const root = await mkdtemp(join(tmpdir(),"onepix-journey-")), id = "task_session_" + "a".repeat(26);
  context.after(()=>rm(root,{recursive:true,force:true}));
  const cohort = join(root,"cohort.txt"); await writeFile(cohort,id+"\n"+id+"\n");
  async function save(namespace, key, row) {
    const dir = join(root,"agent",namespace); await mkdir(dir,{recursive:true});
    await writeFile(join(dir,recordFileName(key)),JSON.stringify({schema_version:1,digest:createHash("sha256").update(canonicalAgentJson(row)).digest("hex"),record:row}));
  }
  await save("task-sessions",id,{task_session_id:id,run_task_ids:[],agent_session_ids:[]});
  await save("creation-journals-v2",id+":head",{task_session_id:id,event_count:1});
  await save("creation-journals-v2",id+":event:0",{task_session_id:id,...event(0,{type:"user.message"})});
  await save("creation-journals-v2",id+":event:1",{task_session_id:id,...event(1,{type:"continuation.yield",reason:"context_limit"})});
  async function snapshot() {
    const paths = (await readdir(root,{recursive:true,withFileTypes:true})).filter(e=>e.isFile()).map(e=>join(e.parentPath,e.name)).sort();
    return Promise.all(paths.map(async path=>[path,await readFile(path,"utf8")]));
  }
  const original = await snapshot();
  const {stdout} = await promisify(execFile)(process.execPath,["--import","./scripts/register-typescript-relative-loader.mjs","scripts/quality/agent-creation/journey.mjs","--root",root,"--cohort",cohort]);
  const result=JSON.parse(stdout);
  assert.equal(result.summary.selected_tasks,1);
  assert.equal(result.summary.unexpected_interruptions.creation.count,0);
  assert.equal(result.summary.single_video_delivery.unknown_work_kind,1);
  assert.deepEqual(await snapshot(),original);
});
test("final publication requires an owned completed video and the exact current report and operation output", () => {
  const ref={kind:"video",task_id:"run",id:"final",digest:"bytes"}, publication={report_id:"report",report_digest:"proof",document_revision:2,output:ref};
  const state={session:{task_session_id:"task",phase:"completed",current_stage:"final"},document:{id:"work",revision:2,work_kind:"video",artifacts:[{kind:"video",content:ref}]},current_quality:publication,operations:[{id:"op",status:"succeeded",capability:"creation.compose",outcome:{status:"succeeded",artifacts:[ref]}}]};
  const proof={digest:"proof",record:{task_session_id:"task",id:"report",subject:"video",stage:"final",work:{id:"work",revision:2},artifacts:[ref],origin:{operation_id:"op"}}};
  assert.deepEqual(videoPublication(state,proof),ref);
  for(const wrong of [{...state,document:{...state.document,work_kind:"asset_preparation"}},{...state,session:{...state.session,phase:"working"}},{...state,operations:[]}])assert.equal(videoPublication(wrong,proof),undefined);
  assert.equal(videoPublication(state,{...proof,record:{...proof.record,stage:"rough_cut"}}),undefined);
});
test("unattributed resumes, extra free text, missing journals and imported material never qualify as unassisted delivery", () => {
  const delivery = {verified:true,complete_journals:true,original_request_to_completion:true,policy:"direct",extra_messages:0,continue_requests:0,unattributed_resumes:0,
    other_interventions:false,explicit_rescue:false,external_inputs:false,native_source_chain:true};
  assert.equal(rescueAttribution(delivery),"observed_unassisted");
  for (const change of [{complete_journals:false},{original_request_to_completion:false},{extra_messages:1},{unattributed_resumes:1},{external_inputs:true},{native_source_chain:false},{other_interventions:true}]) {
    assert.equal(rescueAttribution({...delivery,...change}),"unattributed");
  }
  assert.equal(rescueAttribution({...delivery,explicit_rescue:true}),"observed_rescue");
  const row={kind:"video",delivery:"verified_final_video",rescue_attribution:"observed_unassisted",journal_observed:true,creation:{incidents:[],review_edits:0,user_cancellations:0,other_user_messages:1},pipeline:[],paid:paidDuplicates([]),linked_plans:0,observed_plans:0,approved_plans:0,linked_runs:1,observed_runs:1,stage_confirmations:0};
  assert.deepEqual(summarize([row,{...row,rescue_attribution:"unattributed"},{...row,delivery:"not_completed",rescue_attribution:"not_verified_final"}],3).delivery_without_extra_rescue,
    {observed_unassisted:1,all_single_video_tasks:3,unknown_or_unreadable_work_kind:0,conservative_observed_rate:1/3,verified_final_with_observed_rescue:0,verified_final_unattributed:1});
  assert.equal(summarize([row,{unavailable:"missing_data"}],2).delivery_without_extra_rescue.conservative_observed_rate,0.5);
});
