import { requireVideoCreationDocument } from "@onepix/domain";
import {CreationController} from "../src/creation-controller.js";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {creationJournalEventSchema,reduceCreationJournal,type CreationJournalEventV2,type CreationJournalHeadV2,type CreationJournalStore,type CreationTurnV2} from "@onepix/agent-contracts";
import {canonicalCreationValue,CreationSessionService,type CreationSessionStore,type CreationStateV2} from "@onepix/application";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {catalogFixture} from "../../agent-contracts/test/creation-catalog-fixture.js";
import * as module from "../src/creation-phase-feedback.js";
const id=`task_session_${"a".repeat(26)}`,now="2026-10-01T00:00:00Z",hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function setup(timed=false){
 let state:CreationStateV2|undefined,head:CreationJournalHeadV2|undefined;const events:CreationJournalEventV2[]=[];
 const store:CreationSessionStore={get:async()=>structuredClone(state),getDocument:async()=>state?.document,save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=structuredClone(next);return true;}};
 const sessions=new CreationSessionService({store,clock:{now:()=>new Date(now)}});await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const journal:CreationJournalStore={readHead:async()=>structuredClone(head),page:async()=>({items:structuredClone(events)}),append:async(event,expected)=>{if((head?.revision??null)!==expected)throw Error("CAS_conflict");head=reduceCreationJournal(head,event);events.push(event);return {event,head,appended:true};}};
 const append=async(payload:unknown,revision=state!.document.revision,stage="rough_cut")=>journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`e${events.length}`,sequence:events.length,timestamp:now,document_revision:revision,stage,payload}),head?.revision??null);
 await append({type:"continuation.start",continuation_id:"run",model_call_limit:5,tool_call_limit:3,...(timed?{active_time_policy:{schema_version:1,max_active_ms:100000,max_dispatch_ms:60000}}:{})});await append({type:"model.request",continuation_id:"run",resource_catalog:catalogFixture(0),applied_resources:[]});await append({type:"model.decision",continuation_id:"run",request_event_id:"e1",decision:{schema_version:2,type:"command",assistant_message:"Produce",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{}}});await append({type:"action.intent",continuation_id:"run",decision_event_id:"e2",operation_id:"original"});
 state!.session.current_stage="rough_cut";state!.session.phase="awaiting_review";
 const review={id:"phase_review",stage:"rough_cut" as const,document_revision:0,artifacts:[],summary:"Ready"};state!.session.pending_review=review;
 let calls=0,applications=0,unknown=false,crashAfterCommit=false;const receipts=new Map<string,{receipt_revision:number;document_revision:number;previews:[]}>();
 const port:module.CreationPhaseFeedbackPort={
  prepare:async({feedback,action})=>({binding:{action_event_id:action.event_id,operation_id:"original",phase_id:"phase_original",phase_proof_digest:hash("phase"),work:{id:state!.document.id,revision:state!.document.revision,digest:hash(state!.document)},review_id:state!.session.pending_review!.id,feedback:{event_id:feedback.event_id,sequence:feedback.sequence,digest:hash(feedback)},model_digest:hash("model"),request_digest:hash("request"),resources_digest:hash([]),intent_digest:hash(feedback)},applied_resources:[],turn:{schema_version:2,task_session_id:id,scope:"global",current_stage:"rough_cut",phase:"awaiting_review",execution_policy:state!.session.execution_policy,document:state!.document,messages:[{role:"user",text:"Revise",previews:[]}],review_state:{pending_review:{id:review.id,stage:"rough_cut",document_revision:state!.document.revision,artifacts:[]},confirmations:[]},observations:[],tools:[],resource_catalog:catalogFixture(0),resource_context_issues:[],remaining_model_calls:3,remaining_tool_calls:2}}),
  verify:async(binding)=>{if(hash(state!.document)!==binding.work.digest)throw Error("stale_work");},
  apply:async({operation_id,decision})=>{applications++;if(decision.type!=="revise_document")throw Error("wrong_decision");state!.document=decision.document;state!.revision++;state!.session.pending_review={...review,document_revision:state!.document.revision};const receipt={receipt_revision:state!.revision,document_revision:state!.document.revision,previews:[] as []};receipts.set(operation_id,receipt);if(crashAfterCommit)throw Error("publication_interrupted");return receipt;},
  lookup:async({operation_id})=>receipts.get(operation_id),
 };
 const options:ConstructorParameters<typeof module.CreationPhaseFeedbackRunner>[0]={journal,sessions,clock:{now:()=>new Date(now)},port,context:{fits:()=>true},decisions:{capabilities:{structured_json:true,native_tool_calls:false,vision:false},decide:async(turn:CreationTurnV2)=>{calls++;expect(turn.tools).toEqual([]);expect(head!.continuation!.model_calls).toBe(calls+1);if(unknown)throw Error("transport_lost");return {schema_version:2,type:"revise_document",assistant_message:"Updated current storyboard",document:{...turn.document,revision:turn.document.revision+1,shots:requireVideoCreationDocument(turn.document).shots.map((shot,i)=>i?shot:{...shot,intent:`Feedback ${calls}`})}};}},artifacts:{verify:async(_,ref)=>ref}};
 const run=()=>new module.CreationPhaseFeedbackRunner(options).run({task_session_id:id,continuation_id:"run",signal:new AbortController().signal});
 return {sessions,journal,run,append,events,get:()=>state!,head:()=>head!,counts:()=>({calls,applications}),unknown:()=>{unknown=true;},crash:()=>{crashAfterCommit=true;},options};
}
it("[agent-perf] uses the matching phase snapshot instead of reopening the journal to find pending feedback",async()=>{
 const h=await setup();
 let snapshots=0;
 h.journal.snapshot=async()=>{snapshots++;return{head:structuredClone(h.head()),events:structuredClone(h.events)};};
 h.journal.page=async()=>{throw Error("Unexpected independent journal scan");};
 await h.append({type:"user.message",text:"First correction"});
 expect((await h.run())?.status).toBe("awaiting_review");
 expect(snapshots).toBe(1);
 expect(h.counts()).toEqual({calls:1,applications:1});
});
it("applies two genuine feedback events using current work and the same original action and counters",async()=>{
 const h=await setup();const action=h.head().continuation!.active_action;
 await h.append({type:"user.message",text:"First correction"});expect((await h.run())?.status).toBe("awaiting_review");
 await h.append({type:"user.message",text:"Second correction"});expect((await h.run())?.status).toBe("awaiting_review");
 expect(requireVideoCreationDocument(h.get().document).shots[0]!.intent).toBe("Feedback 2");expect(h.counts()).toEqual({calls:2,applications:2});expect(h.head().continuation).toMatchObject({active_action:action,model_calls:3,tool_calls:3});expect(h.events.filter(e=>e.payload.type==="phase.feedback.response")).toHaveLength(2);expect(await h.run()).toBeUndefined();
});
it("never resends an unknown original model request, even after a later user event",async()=>{const h=await setup();h.unknown();await h.append({type:"user.message",text:"Correction"});expect((await h.run())?.status).toBe("unknown");await h.append({type:"user.message",text:"Later correction"});expect((await h.run())?.status).toBe("unknown");expect(h.counts()).toEqual({calls:1,applications:0});});
it.each(["command","wrong_stage"])("consumes a known restricted %s rejection while allowing the next actual feedback",async(kind)=>{
 const h=await setup(),original=h.options.decisions.decide,action=h.head().continuation!.active_action;let calls=0;
 h.options.decisions.decide=async()=>{calls++;return kind==="command"?{schema_version:2,type:"command",assistant_message:"Disallowed",tool:{id:"pipeline.standard.run",version:"1.0.0"},input:{}}:{schema_version:2,type:"submit_review",assistant_message:"Disallowed",stage:"final",document_revision:0,artifacts:[],summary:"Wrong phase"};};
 await h.append({type:"user.message",text:"First correction"});expect(await h.run()).toEqual({status:"blocked",reason:"phase_feedback_decision_rejected"});
 expect(h.head().continuation).toMatchObject({active_action:action,model_calls:2,tool_calls:1});expect(h.head().continuation!.phase_feedback).toBeUndefined();
 expect(h.events.at(-1)!.payload.type).toBe("phase.feedback.failure");expect(await h.run()).toBeUndefined();expect(calls).toBe(1);
 h.options.decisions.decide=async()=>{calls++;return {schema_version:2,type:"reply",assistant_message:"Current preview retained",rolling_summary:"Review pending"};};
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

it.each([false,true])("runs nested maintenance then the requested rough-cut revision without replacing the original pipeline action (transfer crash=%s)",async(crash)=>{
 const h=await setup(),original=h.head().continuation!.active_action;
 const {CreationRunner}=await import("../src/creation-runner.js"),{AgentCommandRegistry}=await import("../src/command-registry.js"),{CreationOperationService}=await import("@onepix/application"),{z}=await import("zod");
 const tool={id:"resources.read",version:"1.0.0"};let reads=0,modelCalls=0;
 const decisions={...h.options.decisions,decide:async(turn:CreationTurnV2)=>{modelCalls++;if(modelCalls===1)return {schema_version:2 as const,type:"command" as const,assistant_message:"Read the style",tool,input:{}};expect(turn.observations).toContainEqual(expect.objectContaining({output:{content:"Complete style instruction"}}));return {schema_version:2 as const,type:"revise_document" as const,assistant_message:"Apply requested change",document:{...turn.document,revision:turn.document.revision+1,shots:requireVideoCreationDocument(turn.document).shots.map((shot,i)=>i?shot:{...shot,intent:"User-directed rough cut"})}};}};
 const runner=new CreationRunner({sessions:h.sessions,journal:h.journal,clock:h.options.clock,conversationModelDigest:hash("model"),phaseFeedback:h.options.port,decisions,context:{fits:()=>true},artifacts:h.options.artifacts,resources:{resolve:async()=>({catalog:catalogFixture(0),applied_resources:[]})},registry:new AgentCommandRegistry([{...tool,description:"Read requested full style",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({}),outputSchema:z.object({content:z.string()}),execute:async()=>{reads++;return{content:"Complete style instruction"};}}]),authorization:{resolve:async()=>({task:{id:`agtask_${"a".repeat(32)}`,goal:"Maintain resources",skill:{id:"script-to-video",version:"1.0.0"},allowed_commands:[tool],allocated_write_paths:[],depends_on:[],max_retries:0,max_turns:5,required_artifact_kinds:[],worker_role:"text"},signal:new AbortController().signal,approval:{approval_id:"grant",approved_commands:[tool],bundle_digest:"a".repeat(64),budget:{max_cost_microunits:100,max_tool_calls:3,max_time_ms:10000,max_approval_points:0}},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:false,max_parallel_workers:1}})},operations:new CreationOperationService({store:h.sessions.store,clock:h.options.clock,authorization:{resolve:async()=>({scope:"global",capabilities:[],input_revision:0,approved_plan_revision:null,max_calls:5,max_tool_calls:3,max_cost_microunits:100,cost_policy:{kind:"unknown_allowed"}})},port:{id:"kernel",supports_idempotency_lookup:true,submit:async()=>{throw Error("No new generation");},lookup:async()=>{throw Error("No pipeline recovery during maintenance");}}}),generation:{prepare:async()=>{throw Error("No new generation");}}});
 await h.append({type:"user.message",text:"Read the style in full and update the first scene accordingly."});
 const append=h.journal.append;let interrupted=false;
 if(crash)h.journal.append=async(event,expected)=>{if(!interrupted&&event.payload.type==="phase.feedback.decision"){interrupted=true;throw Error("transfer publication interrupted");}return append(event,expected);};
 const run=()=>runner.run({task_session_id:id,continuation_id:"run",model_call_limit:5,tool_call_limit:3,signal:new AbortController().signal});
 if(crash)expect((await run()).status).toBe("blocked");
 const result=await run();expect(result,JSON.stringify(result)).toMatchObject({status:"awaiting_review"});
 expect(reads).toBe(1);expect(modelCalls).toBe(2);expect(requireVideoCreationDocument(h.get().document).shots[0]!.intent).toBe("User-directed rough cut");expect(h.get().tool_calls).toHaveLength(1);expect(h.get().parent_allowance?.max_tool_calls).toBe(3);
 expect(h.head().continuation).toMatchObject({active_action:original,model_calls:3,tool_calls:3});
});


it("charges direct rough-cut feedback locally and retains an UNKNOWN application reservation during lookup",async()=>{
 const h=await setup(true);let elapsed=0;
 h.options.activeTimeClock={now:()=>elapsed};
 const decide=h.options.decisions.decide,apply=h.options.port.apply;
 h.options.decisions.decide=async(...args)=>{elapsed+=20000;return decide(...args);};
 h.options.port.apply=async(...args)=>{elapsed+=5000;return apply(...args);};
 h.crash();await h.append({type:"user.message",text:"Change first scene"});
 expect((await h.run())?.status).toBe("unknown");
 expect(h.head().continuation!.execution_time).toMatchObject({charged_ms:80000,reservations:[{kind:"model",elapsed_ms:20000},{kind:"tool",reserved_ms:60000,retained:true}]});
 expect((await h.run())?.status).toBe("awaiting_review");
 expect(h.counts()).toEqual({calls:1,applications:1});
 expect(h.head().continuation!.execution_time!.charged_ms).toBe(80000);
});

it.each(["production_plan_candidate_pins_changed","production_plan_target_expansion_denied"] as const)("rejects pure feedback before an application and responds before the next correction: %s",async reason=>{
 const h=await setup(),before=structuredClone(h.get().document),action=h.head().continuation!.active_action;
 h.options.port.validateCandidate=async()=>{throw new module.CreationPhaseFeedbackRejection(reason);};
 await h.append({type:"user.message",text:"Keep blue and final native motion"});
 expect(await h.run()).toMatchObject({status:"awaiting_review",reason:"phase_feedback_candidate_rejected"});
 expect(h.get().document).toEqual(before);expect(h.counts()).toEqual({calls:1,applications:0});
 expect(h.head().continuation).toMatchObject({active_action:action,model_calls:2,tool_calls:1});
 expect(h.head().continuation!.phase_feedback).toBeUndefined();expect(h.events.some(event=>event.payload.type==="phase.feedback.application")).toBe(false);
 expect(h.events.at(-1)!.payload).toMatchObject({type:"phase.feedback.response",verified_previews:[]});
 h.options.port.validateCandidate=async()=>{};await h.append({type:"user.message",text:"Preserve original preview pins while keeping final motion required"});
 expect((await h.run())?.status).toBe("awaiting_review");expect(h.counts()).toEqual({calls:2,applications:1});
});
it.each([false,true])("records only an authenticated typed local rejection as failed, lookup=%s",async lookup=>{
 const h=await setup(true),before=structuredClone(h.get().document),action=h.head().continuation!.active_action;
 const reject=async()=>{throw new module.CreationPhaseFeedbackRejection("production_plan_candidate_pins_changed");};
 if(lookup){h.options.port.apply=async()=>{throw Error("unknown original renderer");};await h.append({type:"user.message",text:"Change motion"});expect((await h.run())?.status).toBe("unknown");h.options.port.lookup=reject;}
 else{h.options.port.apply=reject;await h.append({type:"user.message",text:"Change motion"});}
 expect(await h.run()).toMatchObject({status:"awaiting_review",reason:"phase_feedback_candidate_rejected"});
 expect(h.get().document).toEqual(before);expect(h.head().continuation!.active_action).toEqual(action);expect(h.head().continuation!.phase_feedback).toBeUndefined();
 expect(h.events.filter(event=>event.payload.type==="phase.feedback.observation")).toMatchObject([{payload:{status:"failed"}}]);
 const response=h.events.at(-1)!.payload;expect(response).toMatchObject({type:"phase.feedback.response",verified_previews:[]});expect('text' in response&&response.text).toContain("not applied");
 expect(h.head().continuation!.model_calls).toBe(2);expect(h.head().continuation!.tool_calls).toBe(2);
 if(lookup)expect(h.head().continuation!.execution_time!.reservations.at(-1)!.retained).toBe(true);
});
