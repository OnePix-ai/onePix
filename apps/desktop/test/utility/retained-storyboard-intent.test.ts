import {afterEach,expect,it,vi} from "vitest";
import {FileCreationIntentStore} from "@onepix/persistence";
import {creationAdmissionAuthorization,creationAdmissionSchema} from "@onepix/agent-contracts";
import {DesktopCreationCompositionAuthority,compositionDigest as digest} from "../../src/utility/media/creation-composition-authority.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";

afterEach(()=>vi.restoreAllMocks());
// The intent store is the trusted parsed-record boundary; this fixture isolates
// exact activation/original-owner checks from filesystem publication verification.
function fixture(defect:string){
 const h=phaseFeedbackFixture(),document=h.owner.document,base={operation_id:"original",task_id:h.owner.run.task_id,task_session_id:h.parent.task_session_id,scope:"global",input_revision:document.revision,document,resource_catalog_revision:0,request:h.owner.request,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},estimated_cost:{kind:"known",microunits:0}};
 const parent=creationAdmissionSchema.parse({...base,schema_version:2,source:{kind:"direct"},intent_journal_revision:null,admitted_at:"2026-10-01T00:00:00Z",input_digest:digest(base.request),identity_digest:digest({kind:"direct",...base})});
 if("kind" in parent.request)throw Error("Expected original pipeline request");
 const run={...h.owner.run,origin:{kind:"creation",operation_id:parent.operation_id,task_session_id:parent.task_session_id},status:"failed",error:{code:"WORKFLOW_FAILED",message:"Original failed",retryable:false}};
 const operation={id:parent.operation_id,dispatched_at:"2026-10-01T00:00:00Z",status:defect==="unknown-source"?"unknown":"failed",input_digest:parent.input_digest,document_revision:document.revision,input_revision:parent.input_revision,capability:parent.request.pipeline_id,resource_versions:document.resource_bindings,authorization:creationAdmissionAuthorization(parent),outcome:{status:"failed",provider_receipt:run.task_id,error:{code:"WORKFLOW_FAILED",retryable:false}},provider_calls:[{status:defect==="unknown-provider"?"unknown":"succeeded"}]};
 const state={revision:3,session:{task_session_id:parent.task_session_id,scope:defect==="foreign-scope"?"project":"global"},document:defect==="foreign-work"?{...document,id:"foreign-work"}:document,operations:[operation]};
 const input={operation_id:"new_intent",task_session_id:parent.task_session_id,scope:"global",document,initial_message:"Continue with the retained preview",user_event_id:"fresh_user",original_owner:{source:"admission",operation_id:parent.operation_id,identity_digest:defect==="foreign-owner"?"f".repeat(64):parent.identity_digest}},grant={...input,schema_version:2,created_at:"2026-10-02T00:00:00Z",identity_digest:digest(input)};
 if(defect==="invalid-grant")grant.identity_digest="0".repeat(64);
 const events=[{sequence:0,event_id:"cancel",document_revision:document.revision,payload:{type:"control.notice",text:"The user cancelled future progression."}},{sequence:1,event_id:"fresh_user",document_revision:document.revision,payload:{type:"user.message",text:input.initial_message}},{sequence:2,event_id:"activation",document_revision:document.revision,payload:{type:"control.notice",text:`Creation intent grant: ${grant.operation_id} ${defect==="forged-activation"?"f".repeat(64):grant.identity_digest}`}}];
 if(defect==="late-cancel")events.push({...events[0]!,sequence:3,event_id:"late_cancel"});
 let reads=0,heads=0;const journal={visit:async(_id:string,visit:(event:unknown)=>void)=>events.forEach(visit),readHead:async()=>({revision:events.length+(defect==="head-race"&&++heads>1?1:0)})},sessions={get:async()=>({...state,revision:state.revision+(defect==="state-race"&&++reads>1?1:0)}),getDocument:async()=>document};
 vi.spyOn(FileCreationIntentStore.prototype,"get").mockResolvedValue(defect==="missing-grant"?undefined:grant as never);
 const authority=new DesktopCreationCompositionAuthority({admissions:{get:async()=>parent},sessions,journal,tasks:{loadRun:async()=>run},workspaces:{load:async()=>h.owner.workspace},retainedIntent:{root:"/private/tmp/onepix-retained-intent",initializations:{get:async()=>undefined}}} as never);
 return{authority,parent};
}
it("requires fresh exact intent for a failed storyboard read while generic producer authority stays cancelled",async()=>{
 const {authority,parent}=fixture("valid");
 await expect(authority.resolveRetainedStoryboardOwner(parent.operation_id,new AbortController().signal)).resolves.toMatchObject({parent:{identity_digest:parent.identity_digest}});
 await expect(authority.resolveProducerOwner(parent.operation_id,new AbortController().signal,true)).rejects.toThrow("creation_original_cancelled");
 await expect(authority.resolveProducerOwner(parent.operation_id,new AbortController().signal)).rejects.toThrow("creation_original_cancelled");
});
it.each(["missing-grant","invalid-grant","forged-activation","foreign-owner","foreign-scope","foreign-work","late-cancel","unknown-source","unknown-provider","head-race","state-race"])("does not authenticate failed retained media with %s",async defect=>{
 const {authority,parent}=fixture(defect);
 await expect(authority.resolveRetainedStoryboardOwner(parent.operation_id,new AbortController().signal)).rejects.toThrow();
});
