import {createHash} from "node:crypto";
import {productionIdSchema,seriesNodeCheckpointRecoverySchema,seriesRunJournalSchema,type SeriesNodeCheckpointRecoveryV1,type SeriesRunJournalV1} from "@onepix/domain";
import type {SeriesRunStore} from "@onepix/application";
import {canonicalAgentJson,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
import {readCreationContextEvidence} from "./creation-context-evidence-file.js";
const namespace="series-runs-v1",same=(a:unknown,b:unknown)=>canonicalAgentJson(a)===canonicalAgentJson(b),terminal=(status:string)=>["succeeded","failed","blocked","cancelled"].includes(status);
/** Native guarded JSON, revision CAS and immutable node identities; no replacement execution queue. */
export class FileSeriesRunStore implements SeriesRunStore {
 private readonly root:string;
 private readonly admit:(()=>Promise<void>)|undefined;
 constructor(root:string,admit?:()=>Promise<void>){this.root=root;this.admit=admit;}
 load(id:string){productionIdSchema.parse(id);return readCreationContextEvidence(this.root,namespace,id,value=>seriesRunJournalSchema.parse(value),value=>value.id);}

 private async write(value:SeriesRunJournalV1,createOnly:boolean) {
  await this.admit?.();
  await writeAgentRecord(this.root,namespace,value.id,value,
   this.admit?{check:this.admit,assertActive:()=>undefined}:undefined,{createOnly});
  return true;
 }

 async compareAndSwap(expected:number|null,raw:SeriesRunJournalV1) {
  const value=seriesRunJournalSchema.parse(raw);
  if(expected!==null&&(!Number.isSafeInteger(expected)||expected<0))throw Error("series_run_revision");
  return withAgentRecordLease(this.root,namespace,value.id,async()=>{
   const current=await this.load(value.id);
   if((current?.revision??null)!==expected)return false;
   if(value.revision!==(expected===null?0:expected+1))throw Error("series_run_revision");
   for(const node of value.nodes){
    const key=createHash("sha256").update(canonicalAgentJson(["series-child-v1",value.root.identity_digest,node.id])).digest("hex");
    if(node.task_id!==`task_${key.slice(0,26)}`||node.task_session_id!==`task_session_${key.slice(0,26)}`||
       node.operation_id!==`series_child_${key.slice(0,40)}`||node.work_id!==`series_work_${key.slice(0,40)}`||
       [node.plan,node.request,node.document,...(node.input_snapshot?[node.input_snapshot]:[])].some(ref=>ref.task_id!==value.root.task_id))throw Error("series_run_original_identity");
    const previous=current?.nodes.find(row=>row.id===node.id);
    if(!same(previous?.checkpoint_recovery??null,node.checkpoint_recovery??null))throw Error("series_run_checkpoint_recovery_changed");
   }
   if(current){
    if(!same(current.root,value.root)||current.series_id!==value.series_id||current.project_id!==value.project_id||
       current.cancelled&&!value.cancelled||current.cancelled_episode_ids.some(id=>!value.cancelled_episode_ids.includes(id))||
       current.plans.some((row,index)=>!same(row,value.plans[index])))throw Error("series_run_original_identity");
    for(const original of current.nodes){
     const node=value.nodes.find(row=>row.id===original.id);
     if(!node)throw Error("series_run_original_identity");
     for(const key of ["task_id","task_session_id","operation_id","work_id","pipeline_id","episode_id","plan","request","document","input_snapshot"] as const){
      if(!same(original[key]??null,node[key]??null))throw Error("series_run_original_identity");
     }
     if(original.result&&!same(original.result,node.result)||original.late_result&&!same(original.late_result,node.late_result)||
        original.cancel_requested&&!node.cancel_requested||terminal(original.status)&&original.status!==node.status)throw Error("series_run_terminal_changed");
    }
   }
   const last=value.plans.at(-1)!;
   if(!same(last.reference,value.plan)||last.digest!==value.plan_digest)throw Error("series_run_plan_regression");
   return this.write(value,expected===null);
  });
 }

 /** Claims only the existing failed episode. This does not grant a native effect. */
 async claimCheckpointRecovery(expectedRevision:number,rawId:string,rawNodeId:string,rawClaim:SeriesNodeCheckpointRecoveryV1) {
  const id=productionIdSchema.parse(rawId),nodeId=productionIdSchema.parse(rawNodeId);
  const claim=seriesNodeCheckpointRecoverySchema.parse(rawClaim);
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw Error("series_run_revision");
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const current=await this.load(id);
   if(!current||current.revision!==expectedRevision||current.active_media_node||current.cancelled)return false;
   const node=current.nodes.find(row=>row.id===nodeId);
   if(!node||node.pipeline_id!=="short-drama"||node.status!=="failed"||!node.episode_id||!same(node.plan,current.plan)||
      node.cancel_requested||current.cancelled_episode_ids.includes(node.episode_id)||node.result||node.late_result||
      node.review||node.checkpoint_recovery)return false;
   const next=seriesRunJournalSchema.parse({
    ...current, revision:current.revision+1, active_media_node:node.id,
    nodes:current.nodes.map(row=>row.id===node.id?{...node,status:"unknown",checkpoint_recovery:claim}:row),
   });
   return this.write(next,false);
  });
 }
}
