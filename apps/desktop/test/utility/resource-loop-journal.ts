import {withAgentRecordLease,writeAgentRecord} from "../../../../packages/persistence/src/agent-record-file.js";
import {canonicalCreationValue} from "@onepix/application";
import {creationJournalEventSchema,reduceCreationJournal,type CreationJournalStore,type CreationJournalEventV2,type CreationJournalHeadV2,type CreationJournalPageQuery} from "@onepix/agent-contracts";
/** Unit driver only. Resource bodies, attachments, admissions and revisions use the real JSON owners.
 * The driver persists reducer output for the real evidence reader; native history revalidation is tested separately. */
export class ResourceLoopJournal implements CreationJournalStore {
 readonly events:CreationJournalEventV2[]=[];
 readonly heads=new Map<string,CreationJournalHeadV2>();
 constructor(readonly root:string,events:readonly CreationJournalEventV2[]=[]){for(const raw of events){const event=creationJournalEventSchema.parse(structuredClone(raw));this.heads.set(event.task_session_id,reduceCreationJournal(this.heads.get(event.task_session_id),event));this.events.push(event);}}
 async readHead(id:string){return structuredClone(this.heads.get(id));}
 async visit(id:string,visitor:(event:Readonly<CreationJournalEventV2>)=>void){for(const event of this.events)if(event.task_session_id===id)visitor(structuredClone(event));}
 async page(id:string,query:CreationJournalPageQuery={}){const all=this.events.filter(event=>event.task_session_id===id&&event.sequence>(query.after_sequence??-1)),items=all.slice(0,query.limit??50);return{items:structuredClone(items),...(all.length>items.length?{next_cursor:items.at(-1)!.sequence}:{})};}
 async append(raw:CreationJournalEventV2,expected:number|null){
  const event=creationJournalEventSchema.parse(raw),previous=this.events.find(row=>row.task_session_id===event.task_session_id&&row.event_id===event.event_id);
  if(previous){if(canonicalCreationValue(previous)!==canonicalCreationValue(event))throw Error("journal_id_conflict");let original:CreationJournalHeadV2|undefined;for(const row of this.events.filter(row=>row.task_session_id===event.task_session_id&&row.sequence<=previous.sequence))original=reduceCreationJournal(original,row);return{appended:false,event:structuredClone(previous),head:structuredClone(original!)};}
  const head=this.heads.get(event.task_session_id);if((head?.revision??null)!==expected)throw Error("journal_conflict");
  const next=reduceCreationJournal(head,event);
  await withAgentRecordLease(this.root,"creation-journals-v2",event.task_session_id,async()=>{
   await writeAgentRecord(this.root,"creation-journals-v2",`${event.task_session_id}:event:${event.sequence}`,event);
   await writeAgentRecord(this.root,"creation-journals-v2",`${event.task_session_id}:head`,next);
  });
  this.heads.set(event.task_session_id,next);this.events.push(event);return{appended:true,event:structuredClone(event),head:structuredClone(next)};
 }
}
