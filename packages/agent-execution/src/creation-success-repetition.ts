import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
type Event=CreationJournalEventV2;
export type MatchedCommand={decisionId:string;sequence:number;requestId:string;tool:string;input:unknown};
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function productiveKey(tool:string,input:unknown,output:Record<string,unknown>|undefined):string|undefined{
 if(!output)return;
 if(tool==="assets.adopt"&&output.version&&Array.isArray(output.entries))return hash(["adopted",output.version,object(output.target_work)?.id??null,output.target_scope??null]);
 const value=output.status==="ok"?object(output.value):output;
 const publication=object(object(value?.publication)?.version),ref=object(object(value?.receipt)?.resource_ref);
 if(tool.startsWith("assets.")&&publication)return hash(["published",publication]);
 if(tool.startsWith("resources.")&&ref&&["settled","not_required"].includes(String(value?.settlement)))return hash(["resource",ref]);
 const media=object(object(object(value?.imported)?.media??value?.media)?.artifact)??object(value?.artifact);
 if(media&&typeof media.digest==="string"&&/^[a-f0-9]{64}$/u.test(media.digest)&&typeof media.task_id==="string")return hash(["media",media.task_id,media.digest]);
 if(/^workspace\.(write|patch|mkdir|copy|move|trash|restore|import|export)$/u.test(tool)&&output.status==="committed")return hash([tool,input,output.sha256??null]);
}
const sameLane=(a:Event,b:Event)=>a.task_session_id===b.task_session_id&&a.stage===b.stage&&a.document_revision===b.document_revision&&a.sequence<b.sequence&&
 ("continuation_id"in a.payload?a.payload.continuation_id:undefined)===("continuation_id"in b.payload?b.payload.continuation_id:undefined)&&
 ("conversation_id"in a.payload?a.payload.conversation_id:undefined)===("conversation_id"in b.payload?b.payload.conversation_id:undefined);

/** Rebuilt from the original journal, so compaction and restart do not erase a successful loop. */
export class CreationSuccessRepetition {
 #epoch="";#repeats=0;#sequence=-1;
 readonly #seen=new Set<string>();readonly #effects=new Set<string>();readonly #decisions=new Map<string,Event>();readonly #actions=new Map<string,{event:Event;decision:Event}>();
 accept(event:Event):MatchedCommand|undefined{
  const epoch=hash([event.stage,event.document_revision]),p=event.payload;
  if(epoch!==this.#epoch||p.type==="user.message"||p.type==="control.notice"&&p.restart_recovery===true){this.#epoch=epoch;this.#repeats=0;this.#sequence=-1;this.#seen.clear();this.#effects.clear();this.#decisions.clear();this.#actions.clear();}
  if(p.type==="model.decision"&&p.decision.type==="command")this.#decisions.set(event.event_id,event);
  if(p.type==="action.intent"){
   const decision=this.#decisions.get(p.decision_event_id);
   if(decision&&sameLane(decision,event))this.#actions.set(event.event_id,{event,decision});
  }
  for(const index of [this.#decisions,this.#actions])if(index.size>128)index.delete(index.keys().next().value!);
  if(p.type!=="action.observation"&&p.type!=="action.reconciliation")return;
  const original=this.#actions.get(p.action_event_id);
  if(!original||original.event.payload.type!=="action.intent"||original.decision.payload.type!=="model.decision"||original.decision.payload.decision.type!=="command"||!sameLane(original.event,event)||original.event.payload.operation_id!==p.operation_id)return;
  if(p.status!=="succeeded"&&p.status!=="failed")return;
  this.#actions.delete(original.event.event_id);this.#decisions.delete(original.decision.event_id);
  const command=original.decision.payload.decision;if(command.input===undefined)return;
  // Share the journal linkage check with recovery; an operation ID alone does not prove authorship.
  const match={decisionId:original.decision.event_id,sequence:original.decision.sequence,requestId:original.decision.payload.request_event_id,tool:command.tool.id,input:command.input};
  if(p.status==="failed")return match;
  const value=object(p.output);let result:unknown=p.output;
  // New receipts or freshly allocated copied-resource IDs for the same version are not new work.
  if(command.tool.id==="assets.adopt"&&value?.version&&Array.isArray(value.entries))result={version:value.version,target_scope:value.target_scope??null,target_work:value.target_work??null,entries:value.entries.map(raw=>{const entry=object(raw);return {entry_id:entry?.entry_id??null,source_digest:entry?.source_digest??null,transform:entry?.transform??null};})};
  if(command.tool.id==="assets.query"&&Array.isArray(value?.items))result={items:value.items};
  const key=hash({tool:command.tool,input:command.input,result});
  if(this.#seen.has(key)){this.#repeats++;this.#sequence=event.sequence;}else{this.#seen.add(key);if(this.#seen.size>128)this.#seen.delete(this.#seen.values().next().value!);}
  // A new owned asset/media/result is real progress; another query or schema response is not.
  const effect=productiveKey(command.tool.id,command.input,value);
  if(effect&&!this.#effects.has(effect)){this.#effects.add(effect);this.#repeats=0;this.#sequence=-1;if(this.#effects.size>128)this.#effects.delete(this.#effects.values().next().value!);}
  return match;
 }
 snapshot(stage:string,revision:number,allowance:number){
  const blocked=this.#epoch===hash([stage,revision])&&this.#repeats>=Math.max(1,allowance);
  return {blocked,sequence:this.#sequence,attempts:this.#repeats};
 }
}
