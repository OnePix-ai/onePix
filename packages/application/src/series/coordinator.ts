import {z} from "zod";
import {productionIdSchema,resourceRefSchema,seriesRunJournalSchema,type ResourceRef,type SeriesExecutionPlanV1,type SeriesNodeCheckpointRecoveryV1,type SeriesRunJournalV1,type SeriesRunNodeV1} from "@onepix/domain";
import {canonicalCreationValue} from "../creation/canonical-value.js";
import {productionValueDigest} from "../creation/production-references.js";
import {sealSeriesExecutionPlan,seriesChildIdentity} from "./child-admission.js";
import {validateSeriesGraph} from "./execution-graph.js";
export interface SeriesRunStore {
 load(id:string):Promise<SeriesRunJournalV1|undefined>;
 compareAndSwap(expectedRevision:number|null,journal:SeriesRunJournalV1):Promise<boolean>;
 claimCheckpointRecovery?(expectedRevision:number,id:string,nodeId:string,claim:SeriesNodeCheckpointRecoveryV1):Promise<boolean>;
}
const observationSchema=z.discriminatedUnion("status",[z.object({status:z.literal("succeeded"),result:resourceRefSchema}).strict(),z.object({status:z.enum(["running","failed","cancelled","unknown","not-submitted","resumable"]),reason:z.string().max(2048).optional()}).strict(),z.object({status:z.literal("awaiting_review"),stage:z.string().min(1).max(128)}).strict()]);
export type SeriesChildObservationV1=z.infer<typeof observationSchema>;
export interface SeriesRunInputV1 {id:string;plan:ResourceRef;}
export interface SeriesCancelInputV1 {id:string;episode_id?:string;}
export interface SeriesRunOutcomeV1 {kind:"pending"|"settled";journal:SeriesRunJournalV1;}
export interface SeriesCoordinatorOptions {
 store:SeriesRunStore;readPlan(reference:ResourceRef,signal:AbortSignal):Promise<SeriesExecutionPlanV1>;
 authorize(plan:SeriesExecutionPlanV1,signal:AbortSignal,purpose:"read"|"dispatch"|"retain"|"cancel"):Promise<void>;
 /** Explicit native recovery scope. The verifier authenticates the original child failure and checkpoint. */
 authorizeCheckpointRecovery?(plan:SeriesExecutionPlanV1,journal:SeriesRunJournalV1,node:SeriesRunNodeV1,signal:AbortSignal):Promise<SeriesNodeCheckpointRecoveryV1|undefined>;
 execution:{dispatch(node:SeriesRunNodeV1,signal:AbortSignal):Promise<SeriesChildObservationV1>;lookup(node:SeriesRunNodeV1,signal:AbortSignal):Promise<SeriesChildObservationV1>;recover(node:SeriesRunNodeV1,signal:AbortSignal):Promise<SeriesChildObservationV1>;cancel(node:SeriesRunNodeV1,signal:AbortSignal):Promise<void>};
 dependencies:{check(edge:SeriesExecutionPlanV1["edges"][number],from:SeriesRunNodeV1,to:SeriesRunNodeV1,signal:AbortSignal):Promise<{status:"ready"|"blocked"|"unknown";evidence?:ResourceRef;reason?:string}>};
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),terminal=(node:SeriesRunNodeV1)=>["succeeded","failed","blocked","cancelled"].includes(node.status),pending=(journal:SeriesRunJournalV1)=>journal.nodes.some(row=>!terminal(row));
/** Persists identity and one media reservation before effects. Recovery never uses dispatch for an existing node. */
export class SeriesCoordinator {
 private readonly options:SeriesCoordinatorOptions;
 constructor(options:SeriesCoordinatorOptions){this.options=options;}
 private async nodes(plan:SeriesExecutionPlanV1,reference:ResourceRef){const nodes:SeriesRunNodeV1[]=[];for(const node of plan.nodes){const ids=await seriesChildIdentity(plan.root.identity_digest,node.id);nodes.push({...node,...ids,plan:reference,status:"planned",cancel_requested:false});}return nodes;}
 private async save(current:SeriesRunJournalV1,next:SeriesRunJournalV1,plan:SeriesExecutionPlanV1,signal:AbortSignal){await this.options.authorize(plan,signal,"retain");return this.options.store.compareAndSwap(current.revision,seriesRunJournalSchema.parse({...next,revision:current.revision+1}));}
 private async attach(id:string,reference:ResourceRef,plan:SeriesExecutionPlanV1,signal:AbortSignal){const current=await this.options.store.load(id);if(!current){const journal=seriesRunJournalSchema.parse({schema_version:1,id,revision:0,series_id:plan.series_id,project_id:plan.project_id,root:plan.root,plan:reference,plan_digest:plan.digest,plans:[{reference,digest:plan.digest}],nodes:await this.nodes(plan,reference),active_media_node:null,cancelled:false,cancelled_episode_ids:[]});await this.options.authorize(plan,signal,"retain");await this.options.store.compareAndSwap(null,journal);return;}
  if(!same(current.root,plan.root)||current.series_id!==plan.series_id||current.project_id!==plan.project_id)throw Error("series_run_original_identity");if(same(current.plan,reference)){if(current.plan_digest!==plan.digest)throw Error("series_run_original_plan");return;}if(current.cancelled||pending(current)||current.active_media_node)throw Error("series_run_plan_change_while_pending");if(current.plans.some(row=>same(row.reference,reference)))throw Error("series_run_plan_regression");const prepared=await this.nodes(plan,reference),nodes=[...current.nodes];for(const node of prepared){const prior=nodes.find(row=>row.id===node.id);if(prior){for(const key of ["task_id","operation_id","work_id","pipeline_id","episode_id","request","document","input_snapshot"] as const)if(!same(prior[key]??null,node[key]??null))throw Error("series_run_existing_node_changed");}else nodes.push(node);}await this.save(current,{...current,plan:reference,plan_digest:plan.digest,plans:[...current.plans,{reference,digest:plan.digest}],nodes},plan,signal);
 }
 private async record(id:string,nodeId:string,raw:unknown,plan:SeriesExecutionPlanV1,signal:AbortSignal){
  const observation=observationSchema.parse(raw);
  for(let retry=0;retry<8;retry++){
   const current=(await this.options.store.load(id))!,next=structuredClone(current),node=next.nodes.find(row=>row.id===nodeId);
   if(!node)throw Error("series_run_node_missing");
   const lateSuccess=node.status==="cancelled"&&node.cancel_requested&&!node.late_result&&observation.status==="succeeded";
   if(terminal(node)&&!lateSuccess)return;
   delete node.review;
   if(!lateSuccess)delete node.reason;
   if(observation.status==="succeeded"){
    if(node.cancel_requested||current.cancelled){node.status="cancelled";node.late_result=observation.result;}
    else{node.status="succeeded";node.result=observation.result;}
   }else if(observation.status==="awaiting_review"){
    node.status="running";node.review={stage:observation.stage};
   }else{
    node.status=observation.status==="not-submitted"||observation.status==="resumable"?"unknown":observation.status;
    if(observation.reason)node.reason=observation.reason;
   }
   if(terminal(node)&&next.active_media_node===node.id)next.active_media_node=null;
   if(await this.save(current,next,plan,signal))return;
  }
  throw Error("series_run_cas_conflict");
 }
 private async claimCheckpointRecovery(plan:SeriesExecutionPlanV1,current:SeriesRunJournalV1,signal:AbortSignal) {
  const {store,authorizeCheckpointRecovery}=this.options;
  if(!authorizeCheckpointRecovery||!store.claimCheckpointRecovery||plan.phase!=="production"||current.cancelled)return false;
  for(const node of current.nodes){
   if(node.pipeline_id!=="short-drama"||node.status!=="failed"||!node.episode_id||!same(node.plan,current.plan)||
      !plan.nodes.some(selected=>selected.id===node.id&&selected.episode_id===node.episode_id)||
      node.cancel_requested||current.cancelled_episode_ids.includes(node.episode_id)||node.result||node.late_result||node.review||node.checkpoint_recovery)continue;
   const claim=await authorizeCheckpointRecovery(plan,current,node,signal);
   if(!claim)continue;
   await this.options.authorize(plan,signal,"retain");
   signal.throwIfAborted();
   await store.claimCheckpointRecovery(current.revision,current.id,node.id,claim);
   // Reload after a claim or a competing update before touching the active slot.
   return true;
  }
  return false;
 }
 async run(raw:SeriesRunInputV1,signal:AbortSignal):Promise<SeriesRunOutcomeV1>{const input=z.object({id:productionIdSchema,plan:resourceRefSchema}).strict().parse(raw),plan=await sealSeriesExecutionPlan(await this.options.readPlan(input.plan,signal));validateSeriesGraph(plan);if(input.plan.task_id!==plan.root.task_id||input.plan.digest!==await productionValueDigest(plan,true))throw Error("series_run_original_plan");await this.options.authorize(plan,signal,"read");await this.attach(input.id,input.plan,plan,signal);
  for(let step=0;step<256;step++){signal.throwIfAborted();const current=(await this.options.store.load(input.id))!;if(!same(current.plan,input.plan)){await this.attach(input.id,input.plan,plan,signal);continue;}await this.options.authorize(plan,signal,"read");
   if(current.active_media_node){const node=current.nodes.find(row=>row.id===current.active_media_node)!;if(node.cancel_requested)await this.options.execution.cancel(node,signal);let observation=observationSchema.parse(await this.options.execution.lookup(node,signal));if(observation.status==="resumable"||observation.status==="not-submitted"&&!node.checkpoint_recovery)observation=observationSchema.parse(await this.options.execution.recover(node,signal));await this.record(input.id,node.id,observation,plan,signal);if(["running","unknown","awaiting_review","not-submitted"].includes(observation.status))return{kind:"pending",journal:(await this.options.store.load(input.id))!};continue;}
   if(await this.claimCheckpointRecovery(plan,current,signal))continue;
   const next=structuredClone(current);let changed=false,ready:SeriesRunNodeV1|undefined;
   for(const selected of plan.nodes){const node=next.nodes.find(row=>row.id===selected.id)!;if(terminal(node))continue;if(next.cancelled||node.episode_id&&next.cancelled_episode_ids.includes(node.episode_id)){node.status="cancelled";node.cancel_requested=true;changed=true;continue;}let wait=false,blocked=false;for(const edge of plan.edges.filter(row=>row.to===node.id)){const source=next.nodes.find(row=>row.id===edge.from)!;if(edge.kind!=="story"&&!terminal(source)){wait=true;continue;}const fact=await this.options.dependencies.check(edge,source,node,signal);if(fact.status==="blocked"){blocked=true;node.reason=fact.reason??`missing ${edge.kind} dependency`;break;}if(fact.status==="unknown")wait=true;}
    if(blocked){node.status="blocked";changed=true;continue;}if(!wait){ready=node;break;}
   }
   if(changed){if(!await this.save(current,next,plan,signal))continue;if(!ready)continue;continue;}
   if(!ready)return{kind:pending(current)?"pending":"settled",journal:current};const dispatched=structuredClone(current),node=dispatched.nodes.find(row=>row.id===ready!.id)!;node.status="dispatched";dispatched.active_media_node=node.id;if(!await this.save(current,dispatched,plan,signal))continue;await this.options.authorize(plan,signal,"dispatch");
   try{const observation=await this.options.execution.dispatch(node,signal);await this.record(input.id,node.id,observation,plan,signal);}catch{await this.record(input.id,node.id,{status:"unknown",reason:"Original native dispatch outcome is unknown; recover the same node"},plan,signal);return{kind:"pending",journal:(await this.options.store.load(input.id))!};}
  }throw Error("series_run_progress_limit");
 }
 async cancel(raw:SeriesCancelInputV1,signal:AbortSignal){const input=z.object({id:productionIdSchema,episode_id:productionIdSchema.optional()}).strict().parse(raw);for(let retry=0;retry<8;retry++){const current=await this.options.store.load(input.id);if(!current)return;const plan=await sealSeriesExecutionPlan(await this.options.readPlan(current.plan,signal));await this.options.authorize(plan,signal,"cancel");if(input.episode_id&&!plan.requested_episode_ids.includes(input.episode_id))throw Error("series_cancel_scope");const next=structuredClone(current);if(input.episode_id){if(!next.cancelled_episode_ids.includes(input.episode_id))next.cancelled_episode_ids.push(input.episode_id);}else next.cancelled=true;const active:SeriesRunNodeV1[]=[];for(const node of next.nodes)if(!terminal(node)&&(!input.episode_id||node.episode_id===input.episode_id)){node.cancel_requested=true;if(node.id===next.active_media_node)active.push(node);else node.status="cancelled";}if(!await this.save(current,next,plan,signal))continue;for(const node of active)await this.options.execution.cancel(node,signal);return;}throw Error("series_run_cas_conflict");}
}
