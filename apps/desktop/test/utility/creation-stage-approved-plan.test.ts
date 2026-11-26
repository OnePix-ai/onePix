import {afterEach,expect,it,vi} from "vitest";
import {FileCreationIntentStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {creationAdmissionSchema,creationAdmissionIdentity,creationAdmissionAuthorization,creationInitializationSchema,creationPlanningBindingSchema,reduceCreationJournal,type CreationJournalEventV2,type CreationJournalHeadV2} from "@onepix/agent-contracts";
import {catalogFixture} from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import {authenticateCreationPreparationOwner} from "../../src/utility/resources/creation-preparation-owner.js";
import {assertProductionPhaseIntent} from "../../src/utility/composition/production-phase-intent.js";
import {createStandardInput,type CreationStateV2} from "@onepix/application";
import {artifactRefSchema,templateBundleRefSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as digest} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopCreationLiveStage} from "../../src/utility/task-session/creation-live-stage.js";

afterEach(()=>vi.restoreAllMocks());
const musicSource = {id:"new_score",revision:0};
const musicArtifact: VideoCreationDocumentV2["artifacts"][number] = {
 ...musicSource,kind:"audio",digest:"b".repeat(64),dependencies:[],
 content:artifactRefSchema.parse({schema_version:1,id:`art_${"b".repeat(26)}`,task_id:"task_music",kind:"audio",digest:"b".repeat(64)}),
};
function musicTrack(id:string, artifact: {id:string;revision:number}, locked=false): VideoCreationDocumentV2["audio_tracks"][number] {
 return {id,role:"music",locked,clips:[{id:`${id}_clip`,artifact,start_frame:0,duration_frames:100,source_in_frame:0,gain:0.35}]};
}
function fixture(defect="",project=false){
 const project_id=`project_${"p".repeat(26)}`,ownership=project?{scope:"project" as const,project_id}:{scope:"global" as const};
 const id=`task_session_${"a".repeat(26)}`,now="2026-10-26T00:00:00Z",document=creationFixture(),policy={schema_version:1 as const,mode:"plan_review" as const,approved_plan_revision:4};document.revision=1;document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 const initialInput={operation_id:"initial",task_session_id:id,...ownership,kind:"agent" as const,display_title:"Approved film",output_policy:"global" as const,document:{...document,revision:0},execution_policy:{schema_version:1,mode:"plan_review",approved_plan_revision:null},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:8,max_cost_microunits:0},creation_authorization:{schema_version:1,execution_policy:{mode:"plan_review"},capabilities:["standard"],budget:{max_calls:8,cost_policy:{kind:"unknown_allowed"}}}},initial=creationInitializationSchema.parse({...initialInput,schema_version:2,created_at:now,identity_digest:digest(initialInput)});
 const requestInput=createStandardInput({schema_version:2,mode:"generate",text:"Original approved brief",title:"Approved",speech:null,visual:{mode:"none"},text_selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"text"},authoring:{schema_version:1,narration:false,visual_kind:"graphic",shots:[{id:"shot",visual_kind:"graphic",duration_frames:30}]}},{defaultTemplate:templateBundleRefSchema.parse({id:"onepix.1080x1920.approved-test",version:"1.0.0",digest:"a".repeat(64)})});
 const approved=(token:string,revision:number)=>{
  const request={schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:requestInput},bundle={schema_version:1,agent_session_id:`agt_${token.repeat(32)}`,bundle_digest:token.repeat(64),context_digest:"b".repeat(64),model_digest:"c".repeat(64),prompt_digest:"d".repeat(64),registry_digest:"e".repeat(64),skill_set_digest:"f".repeat(64),plan_id:`pln_${token.repeat(32)}`,status:"awaiting_approval",citations:[],execution_request:{kind:"standard",input:requestInput},skill:{id:"creator",version:"1.0.0"},plan:{schema_version:1,approval_points:[],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:1},capability_requirements:[],constraints:{},estimates:{approval_points:0,cost_microunits:0,time_ms:100,tool_calls:1},max_steps:1,pipeline:{id:"standard",version:"1.0.0"},steps:[{description:"Create",id:"generate",stage:"generate_content",tools:[{id:"content.generate",version:"1.0.0"}],version:"1.0.0"}],target_artifacts:[{kind:"video",path:"output.mp4"}]}},input={operation_id:`approved_${token}`,task_id:`task_approved_${token}`,task_session_id:id,...ownership,input_revision:1,document,resource_catalog_revision:0,request,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"unknown" as const}},source={kind:"approved_plan",plan_revision:4,bundle,approval_id:`approval_${token}`,approved_at:now},admission=creationAdmissionSchema.parse({...input,source,schema_version:2,intent_journal_revision:10,input_digest:digest(request),identity_digest:digest({...input,source}),admitted_at:now});
  const operation={id:admission.operation_id,status:"failed",input_digest:admission.input_digest,input_revision:admission.input_revision,document_revision:admission.document.revision,capability:"standard",resource_versions:document.resource_bindings,authorization:creationAdmissionAuthorization(admission)},operation_id=`approve_${digest(admission.operation_id)}`,receipt={operation_id,command_identity:digest({kind:"set_policy",task_session_id:id,operation_id,execution_policy:policy}),revision,document_revision:document.revision,current_stage:"brief" as const};
  return{admission,operation,receipt,binding:creationPlanningBindingSchema.parse({schema_version:2,agent_session_id:admission.source.kind==="approved_plan"?admission.source.bundle.agent_session_id:"",plan_id:`pln_${token.repeat(32)}`,bundle_digest:token.repeat(64),context_digest:"b".repeat(64),created_at:now,attempt:{schema_version:2,operation_id:`planning_${token}`,task_session_id:id,...ownership,document,input_revision:1,aggregate_revision:1,metadata_revision:1,resource_catalog_revision:0,journal_revision:9,request_digest:"a".repeat(64),created_at:now}})};
 };
 const old=approved("a",20),current=approved("b",30),records=[old.admission,current.admission],state={revision:40,document,session:{task_session_id:id,...ownership,execution_policy:policy,current_stage:"final",phase:"working"},operations:[old.operation,current.operation],receipts:[old.receipt,current.receipt]},metadata={task_session_id:id,...(project?{project_id}:{}),output_policy:"global",current_agent_session_id:current.binding.agent_session_id};
 if(defect==="duplicate"){const duplicate={...current.admission,operation_id:"duplicate"};duplicate.identity_digest=digest(creationAdmissionIdentity(duplicate));records.push(duplicate);state.operations.push({...current.operation,id:"duplicate",authorization:creationAdmissionAuthorization(duplicate)});const operation_id=`approve_${digest("duplicate")}`;state.receipts.push({...current.receipt,operation_id,command_identity:digest({kind:"set_policy",task_session_id:id,operation_id,execution_policy:policy}),revision:31});}
 if(defect==="stale-pointer")metadata.current_agent_session_id=old.binding.agent_session_id;
 if(defect==="missing-pointer")delete (metadata as Partial<typeof metadata>).current_agent_session_id;
 if(defect==="foreign-binding")current.binding.attempt.task_session_id=`task_session_${"z".repeat(26)}`;
 if(defect==="bundle")current.binding.bundle_digest="0".repeat(64);
 if(defect==="approval")state.receipts[1]!.command_identity="0".repeat(64);
 if(defect==="profile"){(current.admission.request.input as Record<string,unknown>).text_selection={provider_id:"foreign",profile_id:`provider_profile_${"z".repeat(26)}`,model_id:"foreign"};}
 const events:unknown[]=[];
 let retainedFinal:VideoCreationDocumentV2|undefined;
 if(defect==="wrong-intent"){
  const grantInput={...initialInput,operation_id:"new_intent",user_event_id:"intent_user",initial_message:"New scope",original_owner:{source:"initialization",operation_id:initial.operation_id,identity_digest:initial.identity_digest}},grant={...grantInput,schema_version:2,created_at:now,identity_digest:digest(grantInput)};
  events.push({sequence:11,event_id:"intent_user",payload:{type:"user.message",text:grant.initial_message}},{sequence:12,event_id:"activation",payload:{type:"control.notice",text:`Creation intent grant: ${grant.operation_id} ${grant.identity_digest}`}});vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue(grant as never);
 }
 if(["local-recompose","delivery-rate","audio-only","audio-without-retained-proof","audio-retained-history","audio-changed-history"].includes(defect)){
  const execution_policy={schema_version:1 as const,mode:"plan_review" as const,approved_plan_revision:null};
  const audio=defect.startsWith("audio-"),historical=defect.endsWith("-history");
  if(audio){
   document.audio_tracks.push(musicTrack("locked_score",{id:"local_video",revision:0},true));
   document.audio_tracks.push({...musicTrack("original_sound",{id:"local_video",revision:0}),role:"source"});
  }
  const before=structuredClone(document);
  document.revision++;
  if(defect==="delivery-rate")document.delivery_fps={numerator:24000,denominator:1001};
  else if(audio){
   document.artifacts.push(structuredClone(musicArtifact));
   document.audio_tracks.push(musicTrack("score",musicSource));
  }
  else document.style_selection={schema_version:1,title_typography:{size_px:72}};
  if(historical){
   retainedFinal=structuredClone(before);
   if(defect==="audio-changed-history")retainedFinal.brief.title="Tampered history";
  }
  const grantInput={...initialInput,operation_id:"new_intent",user_event_id:"intent_user",initial_message:audio?"Keep the picture and add music":"Give the opening title a larger font",document:historical?structuredClone(document):before,execution_policy,...(defect==="audio-without-retained-proof"?{}:{retained_final_composition:true as const}),...(historical?{retained_final_audio_base:{document_revision:before.revision,document_digest:digest(before)}}:{}),creation_authorization:{...initialInput.creation_authorization,capabilities:["creation.compose","standard"]},original_owner:{source:"initialization",operation_id:initial.operation_id,identity_digest:initial.identity_digest}};
  const grant={...grantInput,schema_version:2,created_at:now,identity_digest:digest(grantInput)};
  events.push({sequence:11,event_id:"intent_user",payload:{type:"user.message",text:grant.initial_message}},{sequence:12,event_id:"activation",payload:{type:"control.notice",text:`Creation intent grant: ${grant.operation_id} ${grant.identity_digest}`}});
  vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue(grant as never);
  (state as {session:{execution_policy:CreationStateV2["session"]["execution_policy"]}}).session.execution_policy=execution_policy;
 }
 vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue({original_sha256:initial.identity_digest,scope:project?{kind:"project",project_id}:{kind:"global"},task_id:"task_owner"} as never);
 const sessions={get:async(sessionId:string)=>sessionId===id?state:undefined,store:{getDocument:async(sessionId:string,revision:number)=>sessionId===id&&retainedFinal?.revision===revision?retainedFinal:undefined}};
 const entry={dependencies:{root:"/private/tmp/onepix-current-approved",metadata:{get:async()=>metadata}},initializations:{get:async()=>initial},planning:{getBinding:async(agent:string)=>agent===old.binding.agent_session_id?old.binding:current.binding},admissions:{get:async(operation:string)=>records.find(record=>record.operation_id===operation)},journal:{visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit)},sessions};
 return{stage:new DesktopCreationLiveStage(entry as never,{} as never),state:state as never,current,metadata};
}
it.each(["local-recompose","delivery-rate"])("grants only local recomposition before approval with adopted media (%s)",async defect=>{
 const h=fixture(defect),state=h.state as CreationStateV2;
 const result=await h.stage.authorization(state,"compose");
 expect(result.grant).toMatchObject({preplan_composition:true,approved_plan_revision:null,capabilities:["creation.compose"]});
 await expect(h.stage.authorization(state)).rejects.toThrow("creation_stage_plan_not_approved");
 const changed=structuredClone(state);
 if(changed.document.work_kind!=="video")throw Error("Expected video fixture");
 changed.document.timeline.clips[0]!.source_in_frame++;
 await expect(h.stage.authorization(changed,"compose")).rejects.toThrow("creation_stage_plan_not_approved");
});

it("admits a music-only successor for local composition under the retained-final grant",async()=>{
 const h=fixture("audio-only");
 await expect(h.stage.authorization(h.state,"compose")).resolves.toMatchObject({
  grant:{preplan_composition:true,approved_plan_revision:null,capabilities:["creation.compose"]},
 });
 await expect(h.stage.authorization(h.state)).rejects.toThrow("creation_stage_plan_not_approved");
});

it("still requires a retained-final grant to add music without a new approval",async()=>{
 const h=fixture("audio-without-retained-proof");
 await expect(h.stage.authorization(h.state,"compose")).rejects.toThrow("creation_stage_plan_not_approved");
});

it("can lock a new music track while retaining the original locked tracks and media",async()=>{
 const h=fixture("audio-only"),state:CreationStateV2=h.state;
 if(state.document.work_kind!=="video")throw Error("Expected video fixture");
 state.document.audio_tracks[2]!.locked=true;
 await expect(h.stage.authorization(state,"compose")).resolves.toMatchObject({grant:{preplan_composition:true}});
});

it("accepts a different order for the same exact retained artifact inventory",async()=>{
 const h=fixture("audio-only"),state:CreationStateV2=h.state;
 state.document.artifacts.reverse();
 await expect(h.stage.authorization(state,"compose")).resolves.toMatchObject({grant:{preplan_composition:true}});
});

it("uses the verified earlier final when retrying a saved soundtrack edit",async()=>{
 const h=fixture("audio-retained-history");
 await expect(h.stage.authorization(h.state,"compose")).resolves.toMatchObject({grant:{preplan_composition:true}});
});

it.each(["audio-retained-history","audio-changed-history"])("does not use soundtrack recovery authority for a later title edit (%s)",async defect=>{
 const h=fixture(defect),state:CreationStateV2=h.state;
 if(state.document.work_kind!=="video")throw Error("Expected video fixture");
 state.document.revision++;
 state.document.style_selection={schema_version:1,title_typography:{size_px:72}};
 await expect(h.stage.authorization(state,"compose")).rejects.toThrow("creation_stage_plan_not_approved");
});

it("refuses to compose against a changed historical reference",async()=>{
 const h=fixture("audio-changed-history");
 await expect(h.stage.authorization(h.state,"compose")).rejects.toThrow("creation_stage_plan_not_approved");
});

const invalidAudioSuccessors: [string, (document: VideoCreationDocumentV2) => void][] = [
 ["changes the opening title", document => { document.brief.title="Another film"; }],
 ["trims the existing visual", document => { document.timeline.clips[0]!.source_in_frame++; }],
 ["changes locked music", document => { document.audio_tracks[0]!.clips[0]!.gain=0.5; }],
 ["changes the source audio", document => { document.audio_tracks[1]!.clips[0]!.gain=0.5; }],
 ["replaces a retained artifact", document => { document.artifacts[0]!.dependencies=[musicSource]; }],
 ["adds an unused artifact", document => { document.artifacts.push({...musicArtifact,id:"unreferenced_score"}); }],
 ["adds a non-audio source", document => {
  const video=document.artifacts.find(artifact=>artifact.kind==="video")!;
  document.artifacts.push({...video,id:"new_video"});
  document.audio_tracks[2]!.clips[0]!.artifact={id:"new_video",revision:0};
  document.artifacts.splice(document.artifacts.findIndex(artifact=>artifact.id===musicSource.id),1);
 }],
];

it.each(invalidAudioSuccessors)("refuses pre-approval composition when a soundtrack edit also %s",async(_label,alter)=>{
 const h=fixture("audio-only"),state:CreationStateV2=h.state;
 if(state.document.work_kind!=="video")throw Error("Expected video fixture");
 alter(state.document);
 await expect(h.stage.authorization(state,"compose")).rejects.toThrow("creation_stage_plan_not_approved");
});

it("selects the current immutable approved bundle when historical roots reuse the same numeric revision",async()=>{
 const h=fixture(),result=await h.stage.authorization(h.state);expect(result.original?.operation_id).toBe(h.current.admission.operation_id);expect(result.original?.request).toEqual(h.current.admission.request);const view=await h.stage.approvedExecutionRequest(h.state);expect(view?.request).toEqual({kind:"standard",input:h.current.admission.request.input});expect(view).not.toHaveProperty("approval_id");
});
it.each(["duplicate","stale-pointer","missing-pointer","foreign-binding","bundle","approval","profile","wrong-intent"])("refuses an ambiguous or changed approved anchor (%s)",async defect=>{const h=fixture(defect);await expect(h.stage.authorization(h.state)).rejects.toThrow(defect==="duplicate"?"creation_stage_plan_ambiguous":"creation_stage_plan_binding_mismatch");});
it("keeps the exact approved-request comparison after resolving the current bundle",async()=>{
 const h=fixture();await expect(h.stage.prepare({schema_version:2,type:"command",tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"standard",input:{...h.current.admission.request.input,title:"Changed"}},assistant_message:"Execute"},h.state,{operation_id:"new_stage",action:{timestamp:"2026-10-26T00:00:00Z"}} as never)).rejects.toThrow("creation_stage_approved_scope_mismatch");
});

it("executes the original approved project plan with a global output destination",async()=>{
 const h=fixture("",true),result=await h.stage.authorization(h.state);
 expect(result.original?.scope).toBe("project");
 expect(result.original?.project_id).toBe(`project_${"p".repeat(26)}`);
 expect((await h.stage.approvedExecutionRequest(h.state))?.request).toEqual({kind:"standard",input:h.current.admission.request.input});
});

function approvedHandoffFixture(blockedContinue = false) {
 const {current,state,metadata}=fixture("",true);
 const admission={...current.admission,intent_journal_revision:blockedContinue?2:5};
 const continuation_id="original_creator",events:CreationJournalEventV2[]=[];
 let head:CreationJournalHeadV2|undefined;
 function append(event_id:string,payload:CreationJournalEventV2["payload"]) {
  const event:CreationJournalEventV2={schema_version:2,task_session_id:admission.task_session_id,document_revision:admission.document.revision,
   stage:"brief",timestamp:admission.admitted_at,sequence:events.length,event_id,payload};
  head=reduceCreationJournal(head,event);events.push(event);return event;
 }
 append("start",{type:"continuation.start",continuation_id,model_call_limit:2,tool_call_limit:2,active_time_policy:{schema_version:1,max_active_ms:10000,max_dispatch_ms:5000}});
 if(blockedContinue){
  append("reply",{type:"continuation.yield",continuation_id,reason:"reply"});
  const operation_id=`task_session_operation_${"a".repeat(26)}`;
  const request={document_revision:admission.document.revision,expected_revision:current.receipt.revision,operation_id,schema_version:1,task_session_id:admission.task_session_id};
  append(`control_${digest(operation_id)}`,{type:"control.notice",text:`Continue creation: ${JSON.stringify(request)}`,restart_recovery:true});
  append("resume",{type:"continuation.resume",continuation_id,reason:"authorized_work_progression"});
  append(`control_${digest(`${operation_id}:blocked:creation_stage_plan_original_missing`)}`,{type:"control.notice",text:"Creation capability unavailable: creation_stage_plan_original_missing"});
 }else{
  append("request",{type:"model.request",continuation_id,resource_catalog:catalogFixture(),resource_context_issues:[],applied_resources:[]});
  append("reserve",{type:"execution.time.reserve",continuation_id,call_event_id:"request",kind:"model",reserved_ms:5000});
  append("settle",{type:"execution.time.settle",continuation_id,call_event_id:"request",elapsed_ms:0});
  append("failure",{type:"model.failure",continuation_id,request_event_id:"request",message:"Model request was not sent: execution ownership lost"});
 }
 const handoff=()=>append(`${blockedContinue?"approval_continue_recovery":"approval_handoff"}_${admission.identity_digest}`,{type:"continuation.yield",continuation_id,reason:blockedContinue?"approved_plan_after_blocked_continue":"approved_plan_after_unsent_model"});
 const entry={
  sessions:{get:async()=>state,store:{getDocument:async()=>admission.document}},admissions:{get:async()=>admission},
  journal:{readHead:async()=>head,visit:async(_id:string,visit:(event:CreationJournalEventV2)=>void)=>events.forEach(visit),
   page:async(_id:string,query?:{after_sequence?:number;limit?:number})=>({items:events.filter(event=>event.sequence>(query?.after_sequence??-1)).slice(0,query?.limit??events.length)})},
 };
 return {handoff,append,events,
  prepare:()=>authenticateCreationPreparationOwner(entry as never,{get:async()=>metadata as never},metadata as never,new AbortController().signal,admission.operation_id),
  verify:(rows:CreationJournalEventV2[]=events)=>assertProductionPhaseIntent(admission,state,rows,head)};
}

it("rechecks an approved preparation owner through its own unsent-model handoff until a new intent arrives",async()=>{
 const f=approvedHandoffFixture(),owner=await f.prepare();
 f.handoff();
 await owner.check();
 await expect(f.prepare()).resolves.toMatchObject({owner:owner.owner});
 f.append("new_brief",{type:"user.message",text:"Change the boat"});
 await expect(owner.check()).rejects.toThrow("creation_resource_preparation_intent_changed");
});

it("admits only the original approval handoff at the production intent boundary",()=>{
 const f=approvedHandoffFixture(),handoff=f.handoff();
 expect(()=>f.verify()).not.toThrow();
 const previous=f.events.slice(0,-1);
 expect(()=>f.verify([...previous,{...handoff,event_id:"other_approval"}])).toThrow("production_phase_unconsumed_intent");
 expect(()=>f.verify([...previous,{...handoff,document_revision:handoff.document_revision+1}])).toThrow("production_phase_unconsumed_intent");
 f.append("new_brief",{type:"user.message",text:"Change the boat"});
 expect(()=>f.verify()).toThrow("production_phase_unconsumed_intent");
 expect(()=>f.verify([...previous,handoff,{...handoff,sequence:handoff.sequence+1}])).toThrow("production_phase_unconsumed_intent");
});

it("retains the exact approved blocked-Continue handoff through preparation and production",async()=>{
 const f=approvedHandoffFixture(true);
 f.handoff();
 const owner=await f.prepare();
 expect(()=>f.verify()).not.toThrow();
 const changed=f.events.map(event=>event.sequence===4?{...event,event_id:"unrelated_failure"}:event);
 expect(()=>f.verify(changed)).toThrow("production_phase_unconsumed_intent");
 f.append("new_brief",{type:"user.message",text:"Change the film"});
 await expect(owner.check()).rejects.toThrow("creation_resource_preparation_intent_changed");
 expect(()=>f.verify()).toThrow("production_phase_unconsumed_intent");
});

it.each([false,true])("preserves the approved production boundary throughout diagnostic chat (blocked Continue: %s)",async blockedContinue=>{
 const f=approvedHandoffFixture(blockedContinue);
 f.append("chat_question",{type:"recovery.chat.message",text:"What happened?"});
 f.append("chat_answer",{type:"recovery.chat.reply",message_event_id:"chat_question",text:"The approval is retained."});
 f.handoff();
 f.append("follow_up",{type:"recovery.chat.message",text:"What happens now?"});
 expect(()=>f.verify()).not.toThrow();
 await expect(f.prepare()).resolves.toBeDefined();
 f.append("new_brief",{type:"user.message",text:"Change the film"});
 expect(()=>f.verify()).toThrow("production_phase_unconsumed_intent");
 await expect(f.prepare()).rejects.toThrow("creation_resource_preparation_intent_changed");
});
