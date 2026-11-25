import {feedbackStoryboardProofFixture} from "../../../../packages/application/test/phase-feedback-storyboard-fixture.js";
import {expect,it} from "vitest";
import {DesktopPhaseFeedbackAuthority,assertFeedbackJournalApplication} from "../../src/utility/composition/phase-feedback-authority.js";
import {compositionDigest as digest} from "../../src/utility/media/creation-composition-authority.js";
import {resourceRefSchema,type StyleSelection,type TaskFontPin} from "@onepix/domain";
const hash="a".repeat(64);
function fixture(){
 const feedback={event_id:"user",sequence:4,payload:{type:"user.message",text:"Change the candidate"}};
 const binding={action_event_id:"action",operation_id:"pipeline",phase_id:"phase",phase_proof_digest:hash,work:{id:"work",revision:1,digest:hash},review_id:"review",feedback:{event_id:"user",sequence:4,digest:digest(feedback)},model_digest:hash,request_digest:hash,resources_digest:hash,intent_digest:hash};
 const decision={event_id:"decision",sequence:6,payload:{type:"phase.feedback.decision",continuation_id:"continuation",request_event_id:"request",decision:{schema_version:2,type:"submit_review",stage:"rough_cut",document_revision:1,artifacts:[],summary:"Preview",assistant_message:"Ready"}}};
 const application={event_id:"application",sequence:7,payload:{type:"phase.feedback.application",continuation_id:"continuation",request_event_id:"request",decision_event_id:"decision",operation_id:"local"}};
 const events=[{event_id:"original_decision",sequence:2,payload:{type:"model.decision",continuation_id:"continuation",decision:{type:"command",tool:{id:"pipeline.execute",version:"1.0.0"}}}},{event_id:"action",sequence:3,payload:{type:"action.intent",continuation_id:"continuation",decision_event_id:"original_decision",operation_id:"pipeline"}},feedback,{event_id:"request",sequence:5,payload:{type:"phase.feedback.request",continuation_id:"continuation",binding}},decision,application];
 const proof={binding,continuation_id:"continuation",original_decision_event_id:"original_decision",request_event_id:"request",decision:{event_id:"decision",digest:digest(decision)},application:{event_id:"application",operation_id:"local"}};
 const head={continuation:{status:"active",continuation_id:"continuation",active_action:{event_id:"action",operation_id:"pipeline"},active_decision:{event_id:"original_decision"},phase_feedback:{request_event_id:"request",binding,status:"applying",decision:{event_id:"decision",type:"submit_review"},application:{event_id:"application",operation_id:"local"}}}};
 return {proof,events,head};
}
it("accepts only the exact CAS-owned application and rejects unknown fresh effects",()=>{
 const h=fixture();const call=(mode:string)=>assertFeedbackJournalApplication(h.proof as never,h.head as never,h.events as never,mode as never,false);
 expect(call("fresh_effect")).toMatchObject({type:"submit_review"});
 h.head.continuation.phase_feedback.status="unknown";
 expect(()=>call("fresh_effect")).toThrow("fresh_application_required");
 expect(call("reconciliation")).toMatchObject({type:"submit_review"});
 h.head.continuation.phase_feedback.application.operation_id="other";
 expect(()=>call("reconciliation")).toThrow("application_mismatch");
});
it("historical publication read cannot revive from-work effects or accept altered events",()=>{
 const h=fixture();delete (h.head.continuation as {phase_feedback?:unknown}).phase_feedback;
 expect(assertFeedbackJournalApplication(h.proof as never,h.head as never,h.events as never,"read",true)).toMatchObject({type:"submit_review"});
 expect(()=>assertFeedbackJournalApplication(h.proof as never,h.head as never,h.events as never,"fresh_effect",true)).toThrow("fresh_application_required");
 h.events.find(e=>e.event_id==="user")!.sequence=9;
 expect(()=>assertFeedbackJournalApplication(h.proof as never,h.head as never,h.events as never,"read",true)).toThrow("feedback_event_mismatch");
});

it("requires the retained original storyboard before any feedback authority can be used",async()=>{
 expect(DesktopPhaseFeedbackAuthority).toBeTypeOf("function");
 const authority=new DesktopPhaseFeedbackAuthority({owners:{get:async()=>undefined}} as never);
 await expect(authority.verify(feedbackStoryboardProofFixture() as never,"fresh_effect",new AbortController().signal)).rejects.toThrow("original_storyboard_missing");
});

it("does not admit or render an awaiting storyboard when its feedback effect is unknown",async()=>{
 const {DesktopPipelineRunCompositionPort}=await import("../../src/utility/composition/full-pipeline-port.js");
 let checked=0;
 const proof=feedbackStoryboardProofFixture();
 const port=new DesktopPipelineRunCompositionPort({root:"/dev/null",tasks:{loadRun:async()=>({task_id:proof.original.checkpoint.task_id,pipeline_id:"standard",pipeline_version:"1.0.0",created_at:"2026-10-01T00:00:00Z",provider_invocation_scope:"agent-interactive",status:"awaiting_review",origin:{kind:"creation",operation_id:proof.parent_operation_id,task_session_id:`task_session_${"a".repeat(26)}`}})},feedbackAuthority:{verify:async()=>{checked++;throw Error("phase_feedback_fresh_application_required");}}} as never);
 await expect(port.compose({task_id:proof.original.checkpoint.task_id,pipeline_id:"standard",phase:"storyboard",feedback_derivation:proof,document:{},context:{}} as never,new AbortController().signal)).rejects.toThrow("fresh_application_required");expect(checked).toBe(1);
});

it("authenticates a candidate preview before confirmation and retains original admitted action bytes",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),h=phaseFeedbackFixture(),signal=new AbortController().signal;
 const verified=await h.authority.verify(h.proof as never,"fresh_effect",signal);
 expect(verified.document).toEqual(h.proposed);expect(verified.projection.source_overrides).toEqual([{shot_id:"shot_1",artifact:{id:"image_b",revision:0}}]);expect(h.state.production_phase).not.toHaveProperty("production");
 if(h.originalDecision.payload.type!=="model.decision")throw Error("fixture");h.originalDecision.payload.decision.assistant_message="Changed original admitted decision bytes";
 await expect(h.authority.verify(h.proof as never,"fresh_effect",signal)).rejects.toThrow("original_action_bytes_changed");
});

it("keeps admitted font pins during phase feedback while allowing typography changes",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js");
 const pin=(id:string):TaskFontPin=>({kind:"system",name:"Songti SC",resource:resourceRefSchema.parse({schema_version:1,id:`res_${id.repeat(26)}`,task_id:`task_${id.repeat(26)}`,digest:id.repeat(64)})});
 const admitted=pin("a"),unadmitted=pin("b"),styleSelection:StyleSelection={schema_version:1,title_font_pin:admitted};
 const title_typography={color:"#123456",size_px:62,weight:700,italic:true};
 const subtitle_typography={color:"#FEDCBA",size_px:44};
 const signal=new AbortController().signal;
 const valid=phaseFeedbackFixture({styleSelection,revise:document=>{document.style_selection={...styleSelection,title_typography,subtitle_typography};}});
 const verified=await valid.authority.verify(valid.proof as never,"fresh_effect",signal);
 expect(verified.document.style_selection).toEqual({...styleSelection,title_typography,subtitle_typography});
 for(const hostile of [
  {...styleSelection,subtitle_font_pin:unadmitted},
  {...styleSelection,title_font_pin:unadmitted},
  {schema_version:1 as const,subtitle_font_pin:admitted},
 ]){
  const forged=phaseFeedbackFixture({styleSelection,revise:document=>{document.style_selection=hostile;}});
  await expect(forged.authority.verify(forged.proof as never,"fresh_effect",signal)).rejects.toMatchObject({reason:"production_plan_resource_pins_changed"});
 }
});

it("keeps a real unknown slot read-only and refuses later intent or from-work drift",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),h=phaseFeedbackFixture(),signal=new AbortController().signal;
 h.append({type:"phase.feedback.unknown",continuation_id:"continuation",request_event_id:h.proof.request_event_id,message:"Original local result unknown"});
 await expect(h.authority.verify(h.proof as never,"fresh_effect",signal)).rejects.toThrow("fresh_application_required");
 expect((await h.authority.verify(h.proof as never,"read",signal)).document).toEqual(h.proposed);
 h.state.document={...h.state.document,revision:2};await expect(h.authority.verify(h.proof as never,"read",signal)).rejects.toThrow("current_work_changed");
 h.state.document={...h.state.document,revision:1};h.append({type:"user.message",text:"A later conflicting request"});
 await expect(h.authority.verify(h.proof as never,"read",signal)).rejects.toThrow("current_work_changed");
});

it("rejects phase feedback that claims a conversational decision without its original model request",async()=>{
 const {phaseFeedbackFixture}=await import("./phase-feedback-fixture.js"),{phaseFeedbackStoryboardProofSchema}=await import("@onepix/application"),h=phaseFeedbackFixture();
 const request=h.events.find(event=>event.event_id===h.proof.request_event_id)!;
 if(request.payload.type!=="phase.feedback.request")throw Error("fixture request missing");
 request.payload.adopted_conversation_id="missing_conversation";request.payload.adopted_decision_event_id="missing_decision";
 await expect(h.authority.verify(phaseFeedbackStoryboardProofSchema.parse(h.proof),"fresh_effect",new AbortController().signal)).rejects.toThrow("phase_feedback_adopted_context_mismatch");
});
