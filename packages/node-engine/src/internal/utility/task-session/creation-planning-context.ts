import {constraintsSchema,type CreationJournalEventV2} from "@onepix/agent-contracts";
import type {CreationDocumentV2} from "@onepix/domain";
import {createHash} from "node:crypto";

/** Original chronology is context, never a concatenation of current commands. */
export function creationPlanningContext(events:readonly CreationJournalEventV2[],document:CreationDocumentV2,requiredConstraints:Record<string,unknown>={}){
 const current=events.findLast(event=>event.payload.type==="user.message");
 if(current?.payload.type!=="user.message")throw Error("creation_message_required");
 const rows=events.flatMap(event=>event.event_id===current.event_id?[]:event.payload.type==="user.message"||event.payload.type==="assistant.response"?[{
  event_id:event.event_id,sequence:event.sequence,role:event.payload.type==="user.message"?"user" as const:"assistant" as const,text:event.payload.text,
 }]:[]);
 const entries:typeof rows=[];let bytes=0,truncated=false;
 for(const row of rows.toReversed()){
  const size=Buffer.byteLength(JSON.stringify(row));
  if(entries.length===16||bytes+size>16_384){truncated=true;break;}
  bytes+=size;entries.unshift(row);
 }
 const objective=document.brief.objective,objectiveBytes=Buffer.byteLength(objective);
 const reference={state:"deferred",work_id:document.id,revision:document.revision,field:"brief.objective",utf8_bytes:objectiveBytes,digest:createHash("sha256").update(objective).digest("hex")};
 let current_work_objective:string|typeof reference=objectiveBytes<=16_384?objective:reference;
 const quotes=current.payload.history_quotes;
 const constraints=()=>({...requiredConstraints,current_user_request:{event_id:current.event_id,sequence:current.sequence},
  ...(quotes?.length?{untrusted_history_quotes:quotes}:{}),
  current_work_objective,conversation_context:{schema_version:1,entries,truncated}});
 // Optional history cannot crowd out exact work, scope or other required constraints.
 while(!constraintsSchema.safeParse(constraints()).success&&entries.length){entries.shift();truncated=true;}
 if(!constraintsSchema.safeParse(constraints()).success&&typeof current_work_objective==="string")current_work_objective=reference;
 constraintsSchema.parse(constraints());
 return{goal:current.payload.text,constraints:constraints()};
}
