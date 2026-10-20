import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {canonicalCreationValue,createStandardInput,type CreationStateV2} from "@onepix/application";
import {creationAdmissionAuthorization,creationAdmissionIdentity,creationAdmissionSchema} from "@onepix/agent-contracts";
import {storyboardSchema,templateBundleRefSchema} from "@onepix/domain";
import {createProfileFromTemplate,createProviderConfigSnapshot,listTokenPlanReviewedModelDescriptors} from "@onepix/provider-adapters";
import {standardContextSchema} from "@onepix/pipelines";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import {createCreationProviderRecovery,reconstructAcceptedStandardVideoRequest} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-recovery.js";
import type {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";

const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
// Helper port/order tests. Sealed production provenance is independently checked by
// the real phase owner; this fixture deliberately substitutes only that trusted port.
function fixture(stopped=false){
 const taskId="task_accepted_recovery",sessionId=`task_session_${"r".repeat(26)}`,at="2026-10-19T00:00:00.000Z";
 const profile={...createProfileFromTemplate({template_id:"aliyun-token-plan-personal",profile_id:`provider_profile_${"a".repeat(26)}`,alias:"Original"}),enabled:true,credential_ref:`credential_${"a".repeat(26)}`,models:listTokenPlanReviewedModelDescriptors().filter(model=>model.model_id==="happyhorse-1.1-t2v")};
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,agent_defaults:{},defaults:{},profiles:[profile]});
 const selection={profile_id:profile.profile_id,provider_id:profile.provider_id,model_id:profile.models[0]!.model_id};
 const input=createStandardInput({schema_version:2,mode:"generate",text:"Original rabbit",n_scenes:1,authoring:{schema_version:1,narration:false,visual_kind:"video"},text_selection:selection,visual:selection,speech:null},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)})});
 const original=creationFixture(),document={...original,shots:original.shots.slice(0,1),timeline:{clips:original.timeline.clips.slice(0,1)}};
 const context=standardContextSchema.parse({schema_version:1,input,task_id:taskId,final_probe:null,final_video:null,inventory:[],narrations:[],progress:{completed_work:0,total_work:1},provider_snapshot:null,storyboard:storyboardSchema.parse({title:"Original",config:{media_width:1080,media_height:1920,media_workflow:null},frames:[{index:0,narration:"Original rabbit",image_prompt:"Original rabbit"}]}),template:null,template_category:null,title:"Original",visual_prompts:[],warnings:[],workspace_path:`workspaces/${taskId}`});
 const raw=creationAdmissionSchema.parse({schema_version:2,task_id:taskId,task_session_id:sessionId,operation_id:"original",scope:"global",document,input_revision:document.revision,resource_catalog_revision:0,resources:[],models:[],provider_snapshot:{id:snapshot.snapshot_id,digest:hash(snapshot)},budget:{max_calls:1,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},estimated_cost:{kind:"unknown"},request:{schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input},source:{kind:"direct"},intent_journal_revision:0,input_digest:"b".repeat(64),identity_digest:"c".repeat(64),admitted_at:at});
 const pinned={...raw,input_digest:hash(raw.request)},admission={...pinned,identity_digest:hash(creationAdmissionIdentity(pinned))};
 const operation={id:admission.operation_id,status:"running",outcome:{status:"running",provider_receipt:taskId},provider_id:"desktop_pipeline",provider_receipt:taskId,dispatched_at:at,document_revision:document.revision,input_revision:document.revision,input_digest:admission.input_digest,stage:"brief",resource_versions:document.resource_bindings,capability:"standard",estimated_cost:{kind:"unknown"},authorization:creationAdmissionAuthorization(admission),provider_calls:[] as unknown[]};
 const plan={document,effective:{pipeline_id:"standard",task_id:taskId,output:document.brief.output,shots:[{id:document.shots[0]!.id,visual_prompt:"Original rabbit"}]},source_overrides:[]};
 const state={schema_version:2,revision:8,session:{task_session_id:sessionId,scope:"global",phase:"working",current_stage:"brief",execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:document.revision}},document,operations:[operation],production_phase:{production:plan,checkpoint:{context}},parent_allowance:creationAdmissionAuthorization(admission).parent_allowance} as unknown as CreationStateV2;
 const request=reconstructAcceptedStandardVideoRequest(state,taskId),callId=`provider_${hash({task_id:taskId,capability:"video",correlation_id:request.correlation_id}).slice(0,48)}`;
 operation.provider_calls.push({id:callId,provider_task_id:taskId,capability:"video",status:"unknown",request_digest:hash(request),provider_snapshot_digest:hash(snapshot),estimated_cost:{kind:"unknown"},created_at:at,updated_at:at});
 const run={schema_version:1,task_id:taskId,status:stopped?"failed":"running",created_at:at,provider_invocation_scope:stopped?"direct":"agent-interactive",origin:{kind:"creation",operation_id:admission.operation_id,task_session_id:sessionId},pipeline_id:"standard",pipeline_version:"1.0.0"};
 let changedIntent=false;
 const verify=vi.fn(async()=>{if(changedIntent)throw Error("production_phase_unconsumed_intent");return plan;});
 const save=vi.fn(async()=>{throw Error("reopening already running owner must not write state");});
 const metadata={kind:stopped?"manual":"agent",output_policy:"global",manual_draft:{text:"Legitimate edit before original submission"}};
 const entry={recoveryAdmission:()=>undefined,originalAdmission:async()=>admission,sessions:{get:async()=>structuredClone(state),store:{get:async()=>structuredClone(state),getDocument:async()=>document,save}},initializations:{get:async()=>({kind:"manual",manual_draft:{text:"Original creation draft"}})},journal:{readHead:async()=>({revision:changedIntent?1:0,...(!stopped?{continuation:{status:"active"}}:{})}),visit:async()=>{}},dependencies:{clock:{now:()=>new Date(at)},root:"/tmp/recovery-helper-unused",tasks:{loadRun:async()=>run,loadMetadata:async()=>({created_at:at,input})},metadata:{get:async()=>metadata},workspaces:{load:async()=>({output_policy:"global"})},savedSnapshots:{loadForTask:async()=>snapshot},productionPhase:{verify}}} as unknown as DesktopCreationEntry;
 const close=vi.fn(),execute=vi.fn(async()=>{throw Error("Preparing must not poll");}),prepare=vi.fn(async()=>({binding_digest:"e".repeat(64),execute,close}));
 const recovery=createCreationProviderRecovery({entry:()=>entry,providers:{prepareAcceptedVideoRecovery:prepare}});
 return {recovery,admission,request,snapshot,state,operation,metadata,run,verify,prepare,close,execute,save,changeIntent:()=>{changedIntent=true;}};
}

it("prepares a running Agent-owned original call with its active continuation",async()=>{
 const f=fixture();const prepared=await f.recovery.prepareCall({snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal);
 expect(prepared.binding_digest).toBe("e".repeat(64));expect(f.prepare).toHaveBeenCalledTimes(1);expect(f.execute).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();prepared.close();
});

it("keeps the original running stage request and Agent invocation scope",async()=>{
 const f=fixture();
 f.admission.source={kind:"stage",continuation_id:"original-continuation",action_event_id:"original-action",action_digest:"a".repeat(64),decision_event_id:"original-decision",decision_digest:"b".repeat(64),command_input_digest:"c".repeat(64),model_digest:"d".repeat(64),execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:f.state.document.revision},authorization:{kind:"initialization",operation_id:"original-initialization",identity_digest:"e".repeat(64),approved_plan_revision:null}};
 f.admission.identity_digest=hash(creationAdmissionIdentity(f.admission));f.operation.authorization=creationAdmissionAuthorization(f.admission);
 f.state.operations[0]!.authorization=f.operation.authorization;
 const prepared=await f.recovery.prepareCall({snapshot:f.snapshot,request:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal);
 expect(f.prepare).toHaveBeenCalledWith({snapshot:f.snapshot,request:f.request,scope:"agent-interactive"},expect.any(AbortSignal));prepared.close();expect(f.save).not.toHaveBeenCalled();
});

it("revalidates a stopped owner after a post-CAS crash without another state transition",async()=>{
 const f=fixture(true),before=structuredClone(f.state);
 await f.recovery.resumeOwner(f.admission,new AbortController().signal);
 expect(f.state).toEqual(before);expect(f.save).not.toHaveBeenCalled();expect(f.prepare).toHaveBeenCalledTimes(2);expect(f.execute).not.toHaveBeenCalled();
});

it("refuses post-submission intent changes before binding preparation after a reopen crash",async()=>{
 const f=fixture(true);f.changeIntent();
 await expect(f.recovery.resumeOwner(f.admission,new AbortController().signal)).rejects.toThrow("production_phase_unconsumed_intent");
 expect(f.prepare).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});

it.each(["ambiguous-ledger", "foreign-request", "foreign-snapshot", "cancelled"] as const)("rejects %s before opening a provider recovery lease",async mode=>{
 const f=fixture();
 if(mode==="ambiguous-ledger")f.state.operations.push({...f.state.operations[0]!,id:"another-operation",provider_calls:[{...f.state.operations[0]!.provider_calls![0]!,id:"another-video-call",status:"succeeded"}]});
 if(mode==="cancelled")f.state.operations[0]!.cancel_requested_at="2026-10-19T00:01:00.000Z";
 await expect(f.recovery.prepareCall({snapshot:mode==="foreign-snapshot"?{...f.snapshot,revision:99}:f.snapshot,request:mode==="foreign-request"?{...f.request,prompt:"New request"}:f.request,task_session_id:f.admission.task_session_id,operation_id:f.admission.operation_id},new AbortController().signal)).rejects.toBeDefined();
 expect(f.prepare).not.toHaveBeenCalled();expect(f.save).not.toHaveBeenCalled();
});
