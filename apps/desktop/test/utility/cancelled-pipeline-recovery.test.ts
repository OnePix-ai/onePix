import {afterEach,expect,it,vi} from "vitest";
import {FileWorkspaceOwnerStore} from "@onepix/persistence";
import {cancelledUnadmittedPipeline,cancelledAdmittedPipeline,creationStageTaskId} from "../../../../packages/node-engine/src/internal/utility/task-session/cancelled-pipeline-recovery.js";
import {intentDigest} from "../../src/utility/task-session/creation-intent.js";
import {creationAdmissionIdentity,creationAdmissionAuthorization} from "@onepix/agent-contracts";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
afterEach(()=>vi.restoreAllMocks());
function fixture(defect="",project=false){
 const project_id=`project_${"p".repeat(26)}`,binding=project?{project_id}:{};
 const id=`task_session_${"a".repeat(26)}`,document=creationFixture(),scope=project?"project":"global",initialInput={operation_id:"initial",task_session_id:id,scope,...binding,document},initial={...initialInput,schema_version:2,created_at:"2026-10-26T00:00:00Z",identity_digest:intentDigest(initialInput)};
 const run={continuation_id:"original"},base={task_session_id:id,document_revision:0,stage:"brief"},events=[
  {...base,event_id:"request",sequence:0,payload:{type:"model.request",...run}},
  {...base,event_id:"decision",sequence:1,payload:{type:"model.decision",...run,request_event_id:"request",decision:{type:"command",tool:{id:"pipeline.execute",version:"1.0.0"}}}},
  {...base,event_id:"action",sequence:2,payload:{type:"action.intent",...run,decision_event_id:"decision",operation_id:"never_admitted"}},
  {...base,event_id:"cancel_notice",sequence:3,payload:{type:"control.notice",text:"The user cancelled future progression."}},
  {...base,event_id:"cancel",sequence:4,payload:{type:"continuation.cancel",...run,reason:"user_cancelled"}},
 ];
 const state={revision:2,document,session:{task_session_id:id,scope,...binding,current_stage:"brief"},operations:[],receipts:[]},head={revision:5,event_count:5,continuation:{...run,status:defect==="live"?"active":"cancelled"}},metadata={task_session_id:id,...binding,output_policy:"global",run_task_ids:[]};
 const owner={session_id:id,scope:{kind:scope,...binding},original_sha256:initial.identity_digest,source:"initialization",source_operation_id:initial.operation_id,revoked:false};
 if(defect==="foreign-owner")owner.original_sha256="0".repeat(64);
 if(defect==="scope")owner.scope.kind="project";
 if(defect==="wrong-document")events[2]!.document_revision=1;
 if(defect==="foreign-request")events[1]!.payload={type:"model.decision",...run,request_event_id:"foreign",decision:{type:"command",tool:{id:"pipeline.execute",version:"1.0.0"}}};
 if(defect==="different-tool")events[1]!.payload={type:"model.decision",...run,request_event_id:"request",decision:{type:"command",tool:{id:"media.video.generate",version:"1.0.0"}}};
 if(defect==="later-user")events.push({...base,event_id:"later",sequence:5,payload:{type:"user.message",text:"new"}});
 if(defect==="nested")Object.assign(events[2]!.payload,{conversation_id:"nested"});
 vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue(owner as never);
 let reads=0;
 const entry={dependencies:{root:"/private/tmp/onepix-unit-unadmitted",metadata:{get:async()=>metadata},workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>defect==="artifact"?[{}]:[]}},sessions:{get:async()=>state},initializations:{get:async()=>initial},admissions:{get:async()=>undefined,getForTask:async()=>defect==="task-index"?{}:undefined},journal:{readHead:async()=>defect==="changed-head"&&reads++?{...head,revision:6}:head,visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit)}};
 return{entry,id,state,head,events,owner,initial,metadata};
}
it("recognizes only the original cancelled pipeline action before durable native admission",async()=>{const f=fixture(),result=await cancelledUnadmittedPipeline(f.entry as never,f.id);expect(result?.action.event_id).toBe("action");expect(result?.task_id).toMatch(/^task_[a-f0-9]{26}$/u);});
it.each(["live","foreign-owner","scope","wrong-document","foreign-request","different-tool","later-user","nested","artifact","task-index","changed-head"])("leaves uncertain or foreign evidence blocked (%s)",async defect=>{const f=fixture(defect);expect(await cancelledUnadmittedPipeline(f.entry as never,f.id)).toBeUndefined();});

it("reconciles the original cancelled project action with global output",async()=>{const f=fixture("",true);expect((await cancelledUnadmittedPipeline(f.entry as never,f.id))?.action.event_id).toBe("action");});

function admittedReviewFixture(defect=""){
 const f=fixture(),task=creationStageTaskId(f.id,"never_admitted"),operationId="never_admitted";
 const decision=f.events[1]!,action=f.events[2]!;if(!("decision"in decision.payload))throw Error("fixture_decision_missing");Object.assign(decision.payload.decision,{input:{}});
 Object.assign(f.owner,{task_id:"task_original_workspace"});
 const request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:{}};
 const admission:any={schema_version:2,task_session_id:f.id,task_id:task,operation_id:operationId,scope:"global",document:f.state.document,input_revision:0,request,budget:{max_calls:null,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},workspace_output_owner:{task_session_id:f.id,task_id:(f.owner as any).task_id,original_sha256:f.owner.original_sha256},source:{kind:"stage",continuation_id:"original",action_event_id:action.event_id,action_digest:intentDigest(action),decision_event_id:decision.event_id,decision_digest:intentDigest(decision),command_input_digest:intentDigest({}),execution_policy:{schema_version:1,mode:"interactive"},authorization:{kind:"initialization",approved_plan_revision:null}}};
 admission.input_digest=intentDigest(request);admission.identity_digest=intentDigest(creationAdmissionIdentity(admission));
 const operation={id:operationId,status:"cancelled",dispatched_at:"2026-10-26T00:00:00Z",cancel_requested_at:"2026-10-26T00:01:00Z",provider_id:"desktop_pipeline",provider_receipt:task,input_digest:admission.input_digest,admission_digest:admission.identity_digest,document_revision:0,input_revision:0,capability:"short-drama",resource_versions:f.state.document.resource_bindings,authorization:creationAdmissionAuthorization(admission),late_outcome:{status:"cancelled",provider_receipt:task},provider_calls:[{status:"succeeded"}]};
 const proof={pipeline_id:"short-drama",operation_id:operationId,task_id:task,phase_id:"original_stage",stage:"storyboard",request_digest:admission.input_digest,work:{id:f.state.document.id,revision:0,digest:intentDigest(f.state.document)}};
 Object.assign(f.state,{operations:[operation],pipeline_stage_review:proof});Object.assign(f.state.session,{phase:"awaiting_review",current_stage:"storyboard",pending_review:{id:proof.phase_id,stage:proof.stage,document_revision:0}});(f.metadata.run_task_ids as string[]).push(task);
 const run={task_id:task,status:"cancelled",origin:{kind:"creation",task_session_id:f.id,operation_id:operationId},pipeline_id:"short-drama",pipeline_version:"1.0.0"};
 Object.assign(f.entry.admissions,{get:async()=>admission,getForTask:async()=>admission});Object.assign(f.entry.dependencies.tasks,{loadRun:async()=>run});Object.assign(f.entry.dependencies.workspaces,{load:async()=>({task_id:task,output_policy:"global"})});const lookup=vi.fn(async()=>({status:"cancelled",provider_receipt:task}));Object.assign(f.entry,{lookup});
 if(defect==="missing-proof")delete (f.state as any).pipeline_stage_review;
 if(defect==="foreign-review")(f.state.session as any).pending_review.id="foreign";
 if(defect==="proof-task")proof.task_id="task_foreign";
 if(defect==="proof-operation")proof.operation_id="foreign";
 if(defect==="proof-stage")proof.stage="brief";
 if(defect==="proof-work")proof.work.digest="f".repeat(64);
 if(defect==="proof-request")proof.request_digest="f".repeat(64);
 if(defect==="unknown-call")operation.provider_calls[0]!.status="unknown";
 if(defect==="running-owner")operation.status="running";
 if(defect==="live-run")run.status="awaiting_review";
 return{...f,lookup};
}
it("recognizes the exact terminal cancelled producer behind its retained stage review without changing the preview",async()=>{
 const f=admittedReviewFixture(),before=structuredClone(f.state),head=structuredClone(f.head);
 expect((await cancelledAdmittedPipeline(f.entry as never,f.id))?.reason).toBe("creation_production_pipeline_cancelled");expect(f.lookup).toHaveBeenCalledOnce();expect(f.state).toEqual(before);expect(f.head).toEqual(head);
});
it.each(["missing-proof","foreign-review","proof-task","proof-operation","proof-stage","proof-work","proof-request","unknown-call","running-owner","live-run"])("keeps a cancelled stage review with %s blocked",async defect=>{const f=admittedReviewFixture(defect);expect(await cancelledAdmittedPipeline(f.entry as never,f.id)).toBeUndefined();expect(f.lookup).not.toHaveBeenCalled();});
