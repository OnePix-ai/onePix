import {beforeEach,expect,it,vi} from "vitest";
import {pipelineRunCompositionRecordSchema,type CompositionExecutionBinding} from "@onepix/application";
import {pipelineRunCompositionFixture} from "../../../../packages/application/test/pipeline-run-composition-fixture.js";
import {compositionDigest as digest} from "../../src/utility/media/creation-composition-authority.js";
import type {CompositionExecutionAuthority} from "../../src/utility/media/composition-execution-service.js";
const state=vi.hoisted(()=>({owner:undefined as unknown,run:undefined as unknown,binding:undefined as unknown,mutate:undefined as (()=>void)|undefined,admissions:0,styleCalls:0,sourceReads:0,sealed:undefined as unknown}));
vi.mock("node:fs/promises",async original=>({...await original<typeof import("node:fs/promises")>(),realpath:async(path:string)=>path,lstat:async()=>({dev:1,ino:2,isDirectory:()=>true,isSymbolicLink:()=>false})}));
vi.mock("@onepix/persistence",async original=>({...await original<typeof import("@onepix/persistence")>(),FilePipelineRunCompositionStore:class{get(){return Promise.resolve(state.owner);}getPublication(){return Promise.resolve(undefined);}admit(){state.admissions++;throw Error("unexpected_new_owner");}},FileCompositionExecutionStore:class{},FileLocalCompositionRepairStore:class{get(){return Promise.resolve(undefined);}claim(){throw Error("unexpected_local_repair");}}}));
vi.mock("../../../../packages/node-engine/src/internal/utility/media/composition-execution-service.js",()=>({CompositionExecutionService:class{
 constructor(readonly options:{authority:CompositionExecutionAuthority}){}
 async reconcile(){state.mutate?.();if(!this.options.authority.verifyDerivative)throw Error("missing_derivative_hook");await this.options.authority.verifyDerivative(state.binding as CompositionExecutionBinding,new AbortController().signal);throw Error("verified_derivative_only");}
}}));
vi.mock("../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js",()=>({readSealedProductionPlan:async()=>{if(!state.sealed)throw Error("production_plan_original_seal_missing");return state.sealed;}}));
vi.mock("../../../../packages/node-engine/src/internal/utility/composition/phase-feedback-storyboard.js",()=>({verifyFeedbackStoryboardSources:async()=>{state.sourceReads++;}}));
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {feedbackStoryboardOwnerId} from "../../src/utility/composition/phase-feedback-authority.js";
import {DesktopPipelineRunCompositionPort} from "../../src/utility/composition/full-pipeline-port.js";
function setup(extra:Record<string,unknown>={}){
 const owner=pipelineRunCompositionRecordSchema.parse(pipelineRunCompositionFixture());owner.id=`pipeline_${digest(owner.run)}`;owner.document_digest=digest(owner.document);owner.workspace_root_digest=digest({path:`/tasks/${owner.run.task_id}`,dev:1,ino:2});
 const run={...owner.run,schema_version:1,status:"running",updated_at:owner.run.created_at};state.owner=owner;state.run=run;
 const intent={execution_id:owner.execution_id,owner:{kind:"pipeline-run",admission_id:owner.id,task_id:owner.run.task_id,run_created_at:owner.run.created_at,request_digest:owner.request_digest}};
 const binding={intent,owner_digest:digest(owner),task_id:owner.run.task_id,scope:owner.scope,document:owner.document,document_digest:owner.document_digest,variant:owner.variant,budget:owner.budget,styles:owner.styles,sources:owner.sources.map(source=>({original:source.original,artifact:source.artifact,evidence:source.evidence}))};state.binding=structuredClone(binding);
 const port=new DesktopPipelineRunCompositionPort({root:"/owners",tasksRoot:"/tasks",tasks:{loadRun:async()=>state.run},workspaces:{load:async()=>owner.workspace},...extra,styleScenes:{prepare:async()=>{state.styleCalls++;throw Error("unexpected_source_style_preparation");}}} as never);
 const request={task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,document:owner.document,context:owner.checkpoint.context};
 return {owner,run,binding,port,request};
}
beforeEach(()=>{state.mutate=undefined;state.admissions=0;state.styleCalls=0;state.sourceReads=0;state.sealed=undefined;});
it("registers the current original-owner derivative check without preparing sources or styles again",async()=>{
 const h=setup();await expect(h.port.compose(h.request,new AbortController().signal)).rejects.toThrow("verified_derivative_only");expect(state.styleCalls).toBe(0);expect(state.admissions).toBe(0);
});
it.each(["intent","owner_digest","task_id","scope","document","document_digest","variant","budget","styles","sources"])("refuses a changed derivative binding %s",async key=>{
 const h=setup();state.mutate=()=>{state.binding={...h.binding,[key]:key.endsWith("digest")?"f".repeat(64):key==="task_id"?"task_foreign":{foreign:true}};};
 await expect(h.port.compose(h.request,new AbortController().signal)).rejects.toThrow(/derivative.*mismatch/);expect(state.admissions).toBe(0);
});
it.each(["missing","cancelled","owner-change"])("refuses %s original authority before a derivative",async mode=>{
 const h=setup();state.mutate=()=>{if(mode==="missing")state.owner=undefined;else if(mode==="cancelled")state.run={...h.run,status:"cancelled"};else state.owner={...h.owner,budget:{...h.owner.budget,id:"changed_budget"}};};
 await expect(h.port.compose(h.request,new AbortController().signal)).rejects.toThrow(mode==="missing"?"pipeline_composition_original_owner_missing":"pipeline_composition_derivative_authority_mismatch");expect(state.admissions).toBe(0);expect(state.styleCalls).toBe(0);
});

function feedbackSetup(){
 const f=phaseFeedbackFixture(),parent={...f.parent,identity_digest:digest("parent")};
 const owner=pipelineRunCompositionRecordSchema.parse({...f.owner,id:feedbackStoryboardOwnerId(f.proof as never),document:f.proposed,document_digest:digest(f.proposed),workspace_root_digest:digest({path:`/tasks/${f.parent.task_id}`,dev:1,ino:2}),budget:{...f.owner.budget,parent:{...f.owner.budget.parent,id:feedbackStoryboardOwnerId(f.proof as never)}},phase:{...f.owner.phase,feedback_derivation:f.proof,source_map:f.proposed.shots.map(shot=>({shot_id:shot.id,source:shot.selected_visual,treatment:"selected-source"}))},snapshots:{...f.owner.snapshots,creation:{...f.owner.snapshots.creation,admission_digest:digest(parent)}}});
 const run={...owner.run,schema_version:1,status:"awaiting_review",updated_at:owner.run.created_at};state.owner=owner;state.run=run;
 const intent={execution_id:owner.execution_id,owner:{kind:"pipeline-run",admission_id:owner.id,task_id:owner.run.task_id,run_created_at:owner.run.created_at,request_digest:owner.request_digest}};
 state.binding={intent,owner_digest:digest(owner),task_id:owner.run.task_id,scope:owner.scope,document:owner.document,document_digest:owner.document_digest,variant:owner.variant,budget:owner.budget,styles:owner.styles,sources:[]};
 const port=new DesktopPipelineRunCompositionPort({root:"/owners",tasksRoot:"/tasks",tasks:{loadRun:async()=>state.run},workspaces:{load:async()=>owner.workspace},feedbackAuthority:f.authority,creationAuthority:{resolveProducerOwner:async()=>({parent,run})}} as never);
 const request={phase:"storyboard",feedback_derivation:f.proof,task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,document:owner.document,context:owner.checkpoint.context};
 return {f,port,request};
}
it("checks fresh applying feedback at the derivative boundary without repeating original-source IO",async()=>{
 const h=feedbackSetup();await expect(h.port.compose(h.request as never,new AbortController().signal)).rejects.toThrow("verified_derivative_only");expect(state.sourceReads).toBe(1);
});
it("refuses a real feedback application that becomes unknown before the derivative",async()=>{
 const h=feedbackSetup();state.mutate=()=>h.f.append({type:"phase.feedback.unknown",continuation_id:"continuation",request_event_id:h.f.proof.request_event_id,message:"Original result unknown"});
 await expect(h.port.compose(h.request as never,new AbortController().signal)).rejects.toThrow("fresh_application_required");expect(state.sourceReads).toBe(1);expect(state.admissions).toBe(0);
});

it.each(["missing","changed-plan","changed-work","pending-review"])("refuses final derivative with %s sealed authority",async mode=>{
 const h=setup(),plan={document:h.owner.document};h.owner.checkpoint.context.production_plan=plan as never;state.binding={...h.binding,owner_digest:digest(h.owner)};
 state.sealed=mode==="missing"?undefined:{plan:mode==="changed-plan"?{...plan,foreign:true}:plan,creation:{state:{document:mode==="changed-work"?{...h.owner.document,revision:99}:h.owner.document,session:mode==="pending-review"?{pending_review:{id:"new"}}:{}}}};
 await expect(h.port.compose(h.request,new AbortController().signal)).rejects.toThrow(/production_plan_original_seal_missing|pipeline_composition_sealed_plan_mismatch/);
});

it("delegates fresh sealed creation derivatives to actual current phase intent authority",async()=>{
 const parent={operation_id:"original_operation",task_session_id:"task_session_original",identity_digest:digest("identity"),input_digest:digest("input"),source:{kind:"stage"}};
 let checked=0;
 const h=setup({creationAuthority:{resolveProducerOwner:async()=>({parent}),verifyProducerPhaseIntent:async()=>{checked++;throw Error("production_phase_unconsumed_intent");}}});
 h.owner.run.origin={kind:"creation",operation_id:parent.operation_id,task_session_id:parent.task_session_id};h.run.origin=h.owner.run.origin;
 h.owner.snapshots.creation={operation_id:parent.operation_id,task_session_id:parent.task_session_id,admission_digest:digest(parent),identity_digest:parent.identity_digest,input_digest:parent.input_digest,source_kind:"stage"};
 const plan={document:h.owner.document};h.owner.checkpoint.context.production_plan=plan as never;state.binding={...h.binding,owner_digest:digest(h.owner)};state.sealed={plan,creation:{state:{document:h.owner.document,session:{}}}};
 await expect(h.port.compose(h.request,new AbortController().signal)).rejects.toThrow("production_phase_unconsumed_intent");expect(checked).toBe(1);
});
