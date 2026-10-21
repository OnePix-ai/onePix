import { requireVideoCreationDocument } from "@onepix/domain";
import {createHash} from "node:crypto";
import { expect,it } from "vitest";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import type { VideoCreationDocumentV2 } from "@onepix/domain";

const now="2026-10-01T00:00:00.000Z",id=`task_session_${"a".repeat(26)}`,digest="a".repeat(64);
async function setup(mode:"interactive"|"direct"="interactive"){
 let state:app.CreationStateV2|undefined;const documents=new Map<number,VideoCreationDocumentV2>();
 const store:app.CreationSessionStore={get:async()=>state&&structuredClone(state),getDocument:async(_,revision)=>documents.get(revision),save:async(next,expected)=>{if((state?.revision??null)!==expected)return false;state=app.creationStateSchema.parse(next);documents.set(next.document.revision,requireVideoCreationDocument(structuredClone(next.document)));return true;}};
 const sessions=new app.CreationSessionService({store,clock:{now:()=>new Date(now)}});
 await sessions.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode},resource_catalog_revision:0});
 const initial=(await store.get(id))!;initial.operations.push({id:"original",capability:"standard",status:"running",outcome:{status:"running"},stage:"brief",document_revision:0,input_revision:0,input_digest:digest,provider_id:"desktop_pipeline",resource_versions:initial.document.resource_bindings,estimated_cost:{kind:"unknown"},authorization:{input_revision:0,approved_plan_revision:null,max_calls:10,max_cost_microunits:100},created_at:now,updated_at:now,dispatched_at:now});initial.revision++;await store.save(initial,0);
 const document={...creationFixture(),revision:1},phase={schema_version:1 as const,pipeline_operation_id:"original",task_id:"task_original",phase_id:"phase_original",request_digest:digest,checkpoint_digest:digest,original_document_revision:0,prepared_document_revision:1,prepared_document_digest:digest,owner_id:"owner_original",owner_digest:digest};
 return {store,sessions,document,phase,get:()=>store.get(id)};
}

it("publishes one exact nonterminal review while keeping original operation and resumes only its exact confirmation",async()=>{
 const h=await setup();let verified=0;
 const api=app as unknown as {CreationProductionPhaseReviewService:new(options:unknown)=>{publish:(input:unknown,signal:AbortSignal)=>Promise<unknown>;disposition:(input:unknown,signal:AbortSignal)=>Promise<unknown>}};
 expect(api.CreationProductionPhaseReviewService).toBeTypeOf("function");
 const service=new api.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{verified++;}},digest:()=>digest});
 const preview={schema_version:1 as const,id:`art_${"p".repeat(26)}`,task_id:"task_original",kind:"video" as const,digest};
 const request={task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:"Storyboards ready",artifacts:[h.document.shots[0]!.selected_visual!],preview};
 await service.publish(request,new AbortController().signal);
 expect(await service.disposition({task_session_id:id,phase:h.phase},new AbortController().signal)).toMatchObject({artifacts:[h.document.artifacts[0]!.content,preview]});
 const current=(await h.get())!;expect(current.session.phase).toBe("awaiting_review");expect(current.document).toEqual(h.document);expect(current.operations[0]!.status).toBe("running");
 await service.publish(request,new AbortController().signal);expect((await h.get())!.revision).toBe(current.revision);
 await expect(h.sessions.confirmReview({task_session_id:id,expected_revision:current.revision,operation_id:"wrong",stage:"rough_cut",document_revision:0})).rejects.toMatchObject({code:"REVIEW_CONFLICT"});
 await h.sessions.confirmReview({task_session_id:id,expected_revision:current.revision,operation_id:"confirm",stage:"rough_cut",document_revision:1});
 expect(await service.disposition({task_session_id:id,phase:h.phase},new AbortController().signal)).toBeUndefined();expect(verified).toBeGreaterThan(0);expect((await h.get())!.operations[0]!.id).toBe("original");
});

it("direct execution publishes the same exact draft without adding mandatory review and still refuses unrelated live operations",async()=>{
 const h=await setup("direct");
 const api=app as unknown as {CreationProductionPhaseReviewService:new(options:unknown)=>{publish:(input:unknown,signal:AbortSignal)=>Promise<unknown>}};
 expect(api.CreationProductionPhaseReviewService).toBeTypeOf("function");
 const service=new api.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{}},digest:()=>digest});
 await service.publish({task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:"Ready",artifacts:[]},new AbortController().signal);
 expect((await h.get())!.session.phase).toBe("working");
 await expect(h.sessions.edit({task_session_id:id,expected_revision:2,operation_id:"unrelated",edit:{type:"set_caption",shot_id:"shot_3",caption:"Other",expected_revision:1}})).rejects.toMatchObject({code:"ACTIVE_OPERATION"});
});

it("retains one exact effective projection before provider effects and rejects a different plan on resume",async()=>{
 const h=await setup("direct"),policy=app.defaultProductionPhasePolicy();
 const service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{},verifyPlan:async()=>{}},digest:()=>digest} as ConstructorParameters<typeof app.CreationProductionPhaseReviewService>[0]);
 await service.publish({task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:"Ready",artifacts:[]} as Parameters<typeof service.publish>[0],new AbortController().signal);
 const canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:h.document.brief.title,objective:h.document.brief.objective,output:h.document.brief.output,narration_requested:false,shots:h.document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 const plan=app.buildProductionPlan({phase_id:h.phase.phase_id,request_digest:digest,checkpoint_digest:digest,canonical,prepared:h.document,current:h.document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:digest,policy_digest:digest,draft_digest:digest,targets:app.productionPhaseTargets(h.document)},parent_allowance_digest:digest,feedback_event_ids:[]},()=>digest);
 const api=service as unknown as {sealProduction:(input:unknown,signal:AbortSignal)=>Promise<unknown>};expect(api.sealProduction).toBeTypeOf("function");
 const input={task_session_id:id,expected_revision:2,plan};
 expect(await api.sealProduction(input,new AbortController().signal)).toEqual(plan);
 expect((await h.get())!.production_phase).toHaveProperty("production",plan);
 expect(await api.sealProduction(input,new AbortController().signal)).toEqual(plan);
 await expect(api.sealProduction({...input,plan:{...plan,feedback_event_ids:["different"]}},new AbortController().signal)).rejects.toThrow(/conflict/u);
 const changed=(await h.get())!;const previous=changed.revision;changed.revision++;changed.document.revision++;requireVideoCreationDocument(changed.document).shots[0]!.intent="Unconfirmed changed work";await h.store.save(changed,previous);
 await expect(api.sealProduction(input,new AbortController().signal)).rejects.toThrow(/current_work/u);
});


it("publishes two authenticated local feedback derivations and confirms the latest work under the same original phase",async()=>{
 const h=await setup();let checks=0;
 const service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{},verifyDerivation:async()=>{checks++;}},digest:()=>digest} as ConstructorParameters<typeof app.CreationProductionPhaseReviewService>[0]);
 await service.publish({task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:"Original",artifacts:[]} as Parameters<typeof service.publish>[0],new AbortController().signal);
 const api=service as unknown as {derive:(input:unknown,signal:AbortSignal)=>Promise<unknown>};expect(api.derive).toBeTypeOf("function");
 for(let round=1;round<=2;round++){
  const before=(await h.get())!,document=structuredClone(before.document);document.revision++;requireVideoCreationDocument(document).shots[2]!.intent=`User correction ${round}`;
  const request={task_session_id:id,expected_revision:before.revision,phase:h.phase,document,summary:`Round ${round}`,artifacts:[],derivation:{schema_version:1,operation_id:`feedback_${round}`,feedback_event_id:`user_${round}`,binding_digest:digest,from:{revision:before.document.revision,digest},to:{revision:document.revision,digest},owner:{id:`variant_${round}`,digest}}};
  await api.derive(request,new AbortController().signal);const after=(await h.get())!;
  expect(after.operations[0]!.status).toBe("running");expect(after.session.pending_review!.document_revision).toBe(document.revision);
  expect(await service.disposition({task_session_id:id,phase:h.phase as app.CreationProductionPhaseProof},new AbortController().signal)).toMatchObject({work:{revision:document.revision}});
  await api.derive(request,new AbortController().signal);expect((await h.get())!.revision).toBe(after.revision);
 }
 const current=(await h.get())!;await h.sessions.confirmReview({task_session_id:id,expected_revision:current.revision,operation_id:"confirmed_latest",stage:"rough_cut",document_revision:current.document.revision});
 expect(await service.disposition({task_session_id:id,phase:h.phase as app.CreationProductionPhaseProof},new AbortController().signal)).toBeUndefined();expect(checks).toBeGreaterThanOrEqual(4);
});

it("retains exact original preparation checkpoint bytes with the phase publication for later production proof",async()=>{
 const h=await setup(),service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{}},digest:()=>digest});
 const checkpoint={schema_version:1,task_id:"task_original",pipeline_id:"standard",pipeline_version:"1.0.0",request_sha256:digest,completed_stage:"prepare_production",next_stage:"produce_assets",context:{task_id:"task_original",input:{text:"Original"}},external_task_refs:{},updated_at:now};
 await service.publish({task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:"Ready",artifacts:[],checkpoint} as Parameters<typeof service.publish>[0],new AbortController().signal);
 expect((await h.get())!.production_phase).toHaveProperty("checkpoint",checkpoint);
});

for(const mode of ["direct","interactive"] as const)it(`adopts only the authenticated sealed phase with original operation revision and ${mode} final policy`,async()=>{
 const h=await setup(mode),hash=(value:unknown)=>createHash("sha256").update(app.canonicalCreationValue(value)).digest("hex");
 const service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{},verifyPlan:async()=>{}},digest:hash});
 const phase={...h.phase,prepared_document_digest:hash(h.document)} as app.CreationProductionPhaseProof;
 await service.publish({task_session_id:id,expected_revision:1,phase,document:h.document,summary:"Ready",artifacts:[]},new AbortController().signal);
 if(mode==="interactive")await h.sessions.confirmReview({task_session_id:id,expected_revision:(await h.get())!.revision,operation_id:"rough_confirm",stage:"rough_cut",document_revision:1});
 const policy=app.defaultProductionPhasePolicy(),canonical={schema_version:1 as const,task_id:"task_original",pipeline_id:"standard" as const,context:{},title:h.document.brief.title,objective:h.document.brief.objective,output:h.document.brief.output,narration_requested:false,shots:h.document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames}))};
 const plan=app.buildProductionPlan({phase_id:phase.phase_id,request_digest:digest,checkpoint_digest:digest,canonical,prepared:h.document,current:h.document,policy,target_seal:{schema_version:1,selector:policy.automatic_repair.target_selector,request_digest:digest,policy_digest:hash(policy),draft_digest:hash(h.document),targets:app.productionPhaseTargets(h.document)},parent_allowance_digest:hash((await h.get())!.operations[0]!.authorization),feedback_event_ids:[]},hash);
 await service.sealProduction({task_session_id:id,expected_revision:(await h.get())!.revision,plan},new AbortController().signal);
 const state=(await h.get())!,previous=state.revision;state.operations[0]!.status="succeeded";state.operations[0]!.outcome={status:"succeeded",artifacts:[state.document.artifacts[0]!.content as import("@onepix/domain").ArtifactRef]};state.revision++;await h.store.save(state,previous);
 const request={task_session_id:id,expected_revision:state.revision,operation_id:"final_adoption",pipeline_operation_id:"original",document:{...state.document,revision:2}};
 const adopt=h.sessions.adoptCompletedDocument.bind(h.sessions) as (input:typeof request,beforeCommit?:()=>Promise<void>,verifyPhase?:(state:app.CreationStateV2,operation:app.CreationOperationV1)=>Promise<app.ProductionPlan>)=>Promise<unknown>;
 await expect(adopt(request)).rejects.toMatchObject({code:"INVALID_STATE"});
 await expect(adopt(request,undefined,async()=>({...plan,work:{...plan.work,digest:"f".repeat(64)}}))).rejects.toMatchObject({code:"INVALID_STATE"});
 let verified=0;await adopt(request,undefined,async(current,operation)=>{verified++;expect(current.document).toEqual(plan.document);expect(operation.document_revision).toBe(0);return plan;});
 const result=(await h.get())!;expect(result.document.revision).toBe(2);expect(result.operations[0]!.document_revision).toBe(0);expect(result.session.current_stage).toBe("final");expect(result.session.phase).toBe(mode==="direct"?"completed":"awaiting_review");
 if(mode==="interactive")expect(result.session.pending_review).toMatchObject({stage:"final",document_revision:2});
 await adopt(request,undefined,async()=>{throw Error("receipt recovery must not reauthorize");});expect(verified).toBe(1);
 if(mode==="interactive"){
  await h.sessions.confirmReview({task_session_id:id,expected_revision:result.revision,operation_id:"final_confirm",stage:"final",document_revision:2});
  const confirmed=(await h.get())!;expect(confirmed.session.phase).toBe("completed");expect(confirmed.production_phase).toEqual(result.production_phase);expect(confirmed.operations).toEqual(result.operations);
 }
});

it("still refuses rough-cut confirmation after its original operation settles",async()=>{
 const h=await setup(),service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{}},digest:()=>digest});
 await service.publish({task_session_id:id,expected_revision:1,phase:h.phase as app.CreationProductionPhaseProof,document:h.document,summary:"Ready",artifacts:[]},new AbortController().signal);
 const state=(await h.get())!,previous=state.revision;state.operations[0]!.status="failed";state.operations[0]!.outcome={status:"failed"};state.revision++;await h.store.save(state,previous);
 await expect(h.sessions.confirmReview({task_session_id:id,expected_revision:state.revision,operation_id:"late_rough_confirm",stage:"rough_cut",document_revision:1})).rejects.toMatchObject({code:"REVIEW_CONFLICT"});
});
it.each([undefined,"storyboard"] as const)("reviews short-drama preparation as the actual storyboard stage with automatic interval %s",async automatic=>{
 const h=await setup(),state=(await h.get())!;state.operations[0]!.capability="short-drama";state.session.execution_policy={schema_version:1,mode:"interactive",...(automatic?{auto_advance_through:automatic}:{})};state.revision++;await h.store.save(state,1);
 const service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{}},digest:()=>digest}),result=await service.publish({task_session_id:id,expected_revision:2,phase:h.phase,document:h.document,stage:"storyboard",summary:"Real formal storyboards",artifacts:[]},new AbortController().signal);
 expect((await h.get())!.session.current_stage).toBe("storyboard");if(automatic){expect(result).toBeUndefined();expect((await h.get())!.session.pending_review).toBeUndefined();}else{expect(result?.stage).toBe("storyboard");const waiting=(await h.get())!;await h.sessions.confirmReview({task_session_id:id,expected_revision:waiting.revision,operation_id:"storyboard_user_confirm",stage:"storyboard",document_revision:1});expect(await service.disposition({task_session_id:id,phase:h.phase},new AbortController().signal)).toBeUndefined();}
});
it('detaches a completed producer phase for a distinct new operation after local edits while preserving original media and operation',async()=>{
 const h=await setup('direct'),service=new app.CreationProductionPhaseReviewService({sessions:h.store,clock:{now:()=>new Date(now)},authority:{verify:async()=>{}},digest:()=>digest});await service.publish({task_session_id:id,expected_revision:1,phase:h.phase,document:h.document,summary:'Ready',artifacts:[]},new AbortController().signal);const finished=(await h.get())!;finished.operations[0]!.status='succeeded';finished.operations[0]!.outcome={status:'succeeded',provider_receipt:'task_original',artifacts:[]};finished.session.phase='working';finished.revision++;await h.store.save(finished,finished.revision-1);const before=(await h.get())!;await h.sessions.beginExecution({task_session_id:id,expected_revision:before.revision,operation_id:'start_new_operation',pipeline_operation_id:'new_authorized_pipeline',document_revision:before.document.revision});const after=(await h.get())!;expect(after.production_phase).toBeUndefined();expect(after.operations).toEqual(before.operations);expect(after.document).toEqual(before.document);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(await h.store.getDocument(id,1)).toEqual(before.document);
});
