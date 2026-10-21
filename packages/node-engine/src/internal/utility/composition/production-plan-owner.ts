import {canonicalCreationValue,pipelineRunCompositionIdentitySchema,productionPlanSchema,productionPhaseResultSchema,type CreationSessionStore,type TaskStore} from "@onepix/application";
import {FilePipelineRunCompositionStore} from "@onepix/persistence";
import {compositionDigest} from "../media/creation-composition-authority.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export interface SealedProductionReadOptions {root:string;tasks:Pick<TaskStore,"loadRun">;sessions?:CreationSessionStore;}
/** Read the retained original proof after the live checkpoint has advanced or been removed. */
export async function readSealedProductionPlan(options:SealedProductionReadOptions,taskId:string,signal:AbortSignal){
 signal.throwIfAborted();const run=await options.tasks.loadRun(taskId);
 if(!run?.origin||run.task_id!==taskId||!["standard","asset-based","short-drama"].includes(run.pipeline_id))throw Error("production_plan_original_run_missing");
 const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),store=new FilePipelineRunCompositionStore(options.root),owner=await store.get(`pipeline_${compositionDigest(identity)}_storyboard`);
 if(!owner||owner.phase.kind!=="storyboard"||!same(owner.run,identity))throw Error("production_plan_original_owner_missing");
 if(run.origin.kind!=="creation"){
  const saved=await store.getProduction(owner.id);if(!saved)throw Error("production_plan_original_seal_missing");
  signal.throwIfAborted();return {run,owner,plan:saved.plan,checkpoint:saved.checkpoint,creation:undefined};
 }
 const state=await options.sessions?.get(run.origin.task_session_id),saved=await store.getProduction(owner.id);
 if(saved?.creation_seal&&(!state?.production_phase||state.production_phase.proof.owner_id!==owner.id)){
  if(run.status!=="completed")throw Error("production_plan_historical_effect_denied");
  const document=await options.sessions?.getDocument(run.origin.task_session_id,saved.plan.work.revision);
  if(!document||!same(document,saved.plan.document))throw Error("production_plan_retained_work_missing");
  signal.throwIfAborted();return{run,owner,plan:saved.plan,checkpoint:saved.checkpoint,creation:undefined};
 }
 const phase=state?.production_phase,checkpoint=phase?.checkpoint;
 if(!state||!phase?.production||!checkpoint||phase.proof.pipeline_operation_id!==run.origin.operation_id||phase.proof.task_id!==run.task_id||phase.proof.phase_id!==owner.phase.phase_id||phase.proof.owner_id!==owner.id||phase.proof.owner_digest!==compositionDigest(owner)||phase.proof.request_digest!==owner.request_digest||phase.proof.checkpoint_digest!==compositionDigest(checkpoint)||checkpoint.completed_stage!=="prepare_production"||checkpoint.next_stage!=="produce_assets"||!same(checkpoint.original_request,owner.request)||checkpoint.request_sha256!==owner.request_digest)throw Error("production_plan_original_creation_seal_missing");
 const prepared=productionPhaseResultSchema.parse(checkpoint.context.production_preparation),plan=productionPlanSchema.parse(phase.production);
 if(prepared.phase_id!==owner.phase.phase_id||!same(prepared.draft,owner.document)||plan.request_digest!==owner.request_digest||plan.phase_id!==owner.phase.phase_id||plan.checkpoint_digest!==phase.proof.checkpoint_digest||plan.prepared_document_digest!==owner.document_digest||!same(plan.effective.context,owner.checkpoint.context)||plan.work.digest!==compositionDigest(plan.document)||plan.work.id!==state.document.id||plan.work.revision!==plan.document.revision||!same(plan.feedback_event_ids,(phase.derivations??[]).map(row=>row.proof.feedback_event_id))||phase.review.document_revision!==plan.work.revision)throw Error("production_plan_exact_projection_mismatch");
 const document=await options.sessions!.getDocument(state.session.task_session_id,plan.work.revision);
 if(!document||!same(document,plan.document))throw Error("production_plan_retained_work_missing");
 if(!saved?.creation_seal||!same(saved.plan,plan)||!same(saved.checkpoint,checkpoint))throw Error("production_plan_original_creation_seal_missing");
 signal.throwIfAborted();return {run,owner,plan,checkpoint,creation:{state,phase}};
}

/** Retained exact input proof; checkpoint cleanup never substitutes a latest/default snapshot. */
export async function readSealedDramaProduction(options:{resources:Pick<import("@onepix/persistence").TaskResourceStore,"resolve">;verifyOriginal(reference:import("@onepix/domain").ResourceRef,snapshot:import("@onepix/domain").ProductionSnapshotV1,signal:AbortSignal):Promise<void>},raw:import("@onepix/domain").ResourceRef,signal:AbortSignal){
 const {resourceRefSchema,productionSnapshotSchema}=await import("@onepix/domain"),{createHash}=await import("node:crypto"),reference=resourceRefSchema.parse(raw);signal.throwIfAborted();const value=await options.resources.resolve(reference,signal);
 if(value.mediaType!=="application/json"||value.bytes.byteLength>1_000_000||createHash("sha256").update(value.bytes).digest("hex")!==reference.digest)throw Error("drama_snapshot_digest");const snapshot=productionSnapshotSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes))),refs=[snapshot.screenplay,snapshot.style,snapshot.capability_plan,snapshot.clock,...(snapshot.shot_styles??[]).map(row=>row.reference),...snapshot.packages,...snapshot.references.map(row=>row.projection),...snapshot.storyboards.flatMap(row=>[row.media,row.generation_receipt]),...snapshot.dialogue.flatMap(row=>[row.canonical_audio,row.generation_receipt])];if(refs.some(ref=>ref.task_id!==reference.task_id))throw Error("drama_snapshot_scope");await options.verifyOriginal(reference,snapshot,signal);signal.throwIfAborted();return snapshot;
}
