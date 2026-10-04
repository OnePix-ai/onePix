import {CreationController} from "../src/creation-controller.js";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {creationJournalEventSchema,reduceCreationJournal,type CreationJournalEventV1,type CreationJournalHeadV1,type CreationJournalStore,type CreationTurnV1} from "@onepix/agent-contracts";
import {canonicalCreationValue,CreationSessionService,type CreationSessionStore,type CreationStateV1} from "@onepix/application";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {catalogFixture} from "../../agent-contracts/test/creation-catalog-fixture.js";
import * as module from "../src/creation-phase-feedback.js";
const id=`task_session_${"a".repeat(26)}`,now="2026-10-01T00:00:00Z",hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function setup(){
 let state:CreationStateV1|undefined,head:CreationJournalHeadV1|undefined;const events:CreationJournalEventV1[]=[];
 const store:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async()=>state?.document,save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true;}};
 const sessions=new CreationSessionService({store,clock:{now:()=>new Date(now)}});await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const journal:CreationJournalStore={readHead:async()=>structuredClone(head),page:async()=>({items:structuredClone(events)}),append:async(event,expected)=>{if((head?.revision??null)!==expected)throw Error("CAS_conflict");head=reduceCreationJournal(head,event);events.push(event);return {event,head,appended:true};}};
 const append=async(payload:unknown,revision=state!.document.revision,stage="rough_cut")=>journal.append(creationJournalEventSchema.parse({schema_version:1,task_session_id:id,event_id:`e${events.length}`,sequence:events.length,timestamp:now,document_revision:revision,stage,payload}),head?.revision??null);
 await append({type:"continuation.start",continuation_id:"run",model_call_limit:5,tool_call_limit:3});await append({type:"model.request",continuation_id:"run",resource_catalog:catalogFixture(0),applied_resources:[]});await append({type:"model.decision",continuation_id:"run",request_event_id:"e1",decision:{schema_version:1,type:"command",assistant_message:"Produce",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{}}});await append({type:"action.intent",continuation_id:"run",decision_event_id:"e2",operation_id:"original"});
 state!.session.current_stage="rough_cut";state!.session.phase="awaiting_review";
 const review={id:"phase_review",stage:"rough_cut" as const,document_revision:0,artifacts:[],summary:"Ready"};state!.session.pending_review=review;
 let calls=0,applications=0,unknown=false,crashAfterCommit=false;const receipts=new Map<string,{receipt_revision:number;document_revision:number;previews:[]}>();
 const port:module.CreationPhaseFeedbackPort={
  prepare:async({feedback,action})=>({binding:{action_event_id:action.event_id,operation_id:"original",phase_id:"phase_original",phase_proof_digest:hash("phase"),work:{id:state!.document.id,revision:state!.document.revision,digest:hash(state!.document)},review_id:state!.session.pending_review!.id,feedback:{event_id:feedback.event_id,sequence:feedback.sequence,digest:hash(feedback)},model_digest:hash("model"),request_digest:hash("request"),resources_digest:hash([]),intent_digest:hash(feedback)},applied_resources:[],turn:{schema_version:1,task_session_id:id,scope:"global",current_stage:"rough_cut",phase:"awaiting_review",execution_policy:state!.session.execution_policy,document:state!.document,messages:[{role:"user",text:"Revise",previews:[]}],review_state:{pending_review:{id:review.id,stage:"rough_cut",document_revision:state!.document.revision,artifacts:[]},confirmations:[]},observations:[],tools:[],resource_catalog:catalogFixture(0),resource_context_issues:[],remaining_model_calls:3,remaining_tool_calls:2}}),
  verify:async(binding)=>{if(hash(state!.document)!==binding.work.digest)throw Error("stale_work");},
  apply:async({operation_id,decision})=>{applications++;if(decision.type!=="revise_document")throw Error("wrong_decision");state!.document=decision.document;state!.revision++;state!.session.pending_review={...review,document_revision:state!.document.revision};const receipt={receipt_revision:state!.revision,document_revision:state!.document.revision,previews:[] as []};receipts.set(operation_id,receipt);if(crashAfterCommit)throw Error("publication_interrupted");return receipt;},
  lookup:async({operation_id})=>receipts.get(operation_id),
 };
 const options:ConstructorParameters<typeof module.CreationPhaseFeedbackRunner>[0]={journal,sessions,clock:{now:()=>new Date(now)},port,context:{fits:()=>true},decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async(turn:CreationTurnV1)=>{calls++;expect(turn.tools).toEqual([]);expect(head!.continuation!.model_calls).toBe(calls+1);if(unknown)throw Error("transport_lost");return {schema_version:1,type:"revise_document",assistant_message:"Updated current storyboard",document:{...turn.document,revision:turn.document.revision+1,shots:turn.document.shots.map((shot,i)=>i?shot:{...shot,intent:`Feedback ${calls}`})}};}},artifacts:{verify:async(_,ref)=>ref}};
 const run=()=>new module.CreationPhaseFeedbackRunner(options).run({task_session_id:id,continuation_id:"run",signal:new AbortController().signal});
 return {sessions,journal,run,append,events,get:()=>state!,head:()=>head!,counts:()=>({calls,applications}),unknown:()=>{unknown=true;},crash:()=>{crashAfterCommit=true;},options};
}
it("applies two genuine feedback events using current work and the same original action and counters",async()=>{
 const h=await setup();const action=h.head().continuation!.active_action;
 await h.append({type:"user.message",text:"First correction"});expect((await h.run())?.status).toBe("awaiting_review");
 await h.append({type:"user.message",text:"Second correction"});expect((await h.run())?.status).toBe("awaiting_review");
 expect(h.get().document.shots[0]!.intent).toBe("Feedback 2");expect(h.counts()).toEqual({calls:2,applications:2});expect(h.head().continuation).toMatchObject({active_action:action,model_calls:3,tool_calls:3});expect(h.events.filter(e=>e.payload.type==="phase.feedback.response")).toHaveLength(2);expect(await h.run()).toBeUndefined();
});
it("never resends an unknown original model request, even after a later user event",async()=>{const h=await setup();h.unknown();await h.append({type:"user.message",text:"Correction"});expect((await h.run())?.status).toBe("unknown");await h.append({type:"user.message",text:"Later correction"});expect((await h.run())?.status).toBe("unknown");expect(h.counts()).toEqual({calls:1,applications:0});});
it.each(["command","wrong_stage"])("consumes a known restricted %s rejection while allowing the next actual feedback",async(kind)=>{
 const h=await setup(),original=h.options.decisions.decide,action=h.head().continuation!.active_action;let calls=0;
 h.options.decisions.decide=async()=>{calls++;return kind==="command"?{schema_version:1,type:"command",assistant_message:"Disallowed",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{}}:{schema_version:1,type:"submit_review",assistant_message:"Disallowed",stage:"final",document_revision:0,artifacts:[],summary:"Wrong phase"};};
 await h.append({type:"user.message",text:"First correction"});expect(await h.run()).toEqual({status:"blocked",reason:"phase_feedback_decision_rejected"});
 expect(h.head().continuation).toMatchObject({active_action:action,model_calls:2,tool_calls:1});expect(h.head().continuation!.phase_feedback).toBeUndefined();
 expect(h.events.at(-1)!.payload.type).toBe("phase.feedback.failure");expect(await h.run()).toBeUndefined();expect(calls).toBe(1);
 h.options.decisions.decide=async()=>{calls++;return {schema_version:1,type:"reply",assistant_message:"Current preview retained",rolling_summary:"Review pending"};};
 await h.append({type:"user.message",text:"Next correction"});expect((await h.run())?.status).toBe("awaiting_review");expect(calls).toBe(2);
 expect(h.head().continuation).toMatchObject({active_action:action,model_calls:3,tool_calls:1});expect(h.counts().applications).toBe(0);h.options.decisions.decide=original;
});
it("recovers a committed local receipt and response without applying or charging twice",async()=>{const h=await setup();h.crash();await h.append({type:"user.message",text:"Correction"});expect((await h.run())?.status).toBe("unknown");expect((await h.run())?.status).toBe("awaiting_review");expect(h.counts()).toEqual({calls:1,applications:1});expect(h.head().continuation).toMatchObject({model_calls:2,tool_calls:2});expect(h.head().continuation!.phase_feedback).toBeUndefined();});
it("concurrent reservation permits only one model dispatch",async()=>{const h=await setup();await h.append({type:"user.message",text:"Correction"});await Promise.allSettled([h.run(),h.run()]);expect(h.counts().calls).toBe(1);});

it("records waiting-phase user intent without the generic active-operation edit and blocks premature confirmation",async()=>{
 const h=await setup(),state=h.get(),digest=hash("proof");
 state.production_phase={proof:{schema_version:1,pipeline_operation_id:"original",task_id:"task_original",phase_id:"phase_original",request_digest:digest,checkpoint_digest:digest,original_document_revision:0,prepared_document_revision:0,prepared_document_digest:hash(state.document),owner_id:"owner_original",owner_digest:digest},publication_digest:digest,review:{...state.session.pending_review!,stage:"rough_cut"}};
 state.operations.push({id:"original",capability:"standard",status:"running",outcome:{status:"running"},stage:"brief",document_revision:0,input_revision:0,input_digest:digest,provider_id:"desktop_pipeline",resource_versions:state.document.resource_bindings,estimated_cost:{kind:"unknown"},authorization:{input_revision:0,approved_plan_revision:null,max_calls:10,max_cost_microunits:100},created_at:now,updated_at:now,dispatched_at:now});
 const controller=new CreationController({sessions:h.sessions,journal:h.journal,clock:{now:()=>new Date(now)},admissions:{get:async()=>undefined,save:async()=>{throw Error("unused");}},kernel:{id:"test",submit:async()=>{throw Error("unused");},lookup:async()=>{throw Error("unused");}}});
 await controller.send({task_session_id:id,event_id:"actual_feedback",text:"Please revise the first shot"});expect(h.get().document.revision).toBe(0);expect(h.events.at(-1)?.payload.type).toBe("user.message");
 await expect(controller.confirm({task_session_id:id,operation_id:"early_confirm",expected_revision:state.revision,review_id:state.session.pending_review!.id,stage:"rough_cut",document_revision:0})).rejects.toThrow("review_conflict");
});

it("retains the actual feedback source-page proofs in the same reserved request",async()=>{
 const h=await setup();await h.append({type:"user.message",text:"Keep source pages exact"});await h.run();
 expect(h.events.find(event=>event.payload.type==="phase.feedback.request")!.payload).toHaveProperty("applied_resources",[]);
});
