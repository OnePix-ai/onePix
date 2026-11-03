import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {creationIntentGrantSchema,creationJournalHeadSchema,creationJournalEventSchema,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {canonicalAgentJson,recordFileName} from "../../packages/persistence/src/agent-record-file.js";
import {taskSessionCreationNewIntentRequestSchema} from "@onepix/contracts";

export function liveStageIntentRequest(row:unknown){
 if(!row||typeof row!=="object"||!("request"in row))throw Error("live_stage_intent_request_missing");
 return taskSessionCreationNewIntentRequestSchema.parse(row.request);
}

async function record(root:string,namespace:string,id:string):Promise<unknown>{
 const envelope:unknown=JSON.parse(await readFile(join(root,namespace,recordFileName(id)),"utf8"));
 if(!envelope||typeof envelope!=="object"||!("record"in envelope)||!("digest"in envelope)||!("schema_version"in envelope)||envelope.schema_version!==1||
  createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex")!==envelope.digest)throw Error("live_stage_proof_envelope_invalid");
 return envelope.record;
}
/** Raw immutable reads only: no journal lease, quarantine, repair or writer. */
export async function readLiveStageJournal(root:string,id:string){
 const head=creationJournalHeadSchema.parse(await record(root,"creation-journals-v2",`${id}:head`));
 if(head.task_session_id!==id||head.event_count>512)throw Error("live_stage_proof_head_invalid");
 return Promise.all(Array.from({length:head.event_count},async(_,sequence)=>{
  const event=creationJournalEventSchema.parse(await record(root,"creation-journals-v2",`${id}:event:${sequence}`));
  if(event.task_session_id!==id||event.sequence!==sequence)throw Error("live_stage_proof_event_invalid");return event;
 }));
}
export async function liveStageIntentDispatch(root:string,id:string,operationId:string){
 const grant=creationIntentGrantSchema.parse(await record(root,"creation-intents-v2",operationId));
 const policy=grant.local_tool_policy;
 if(grant.task_session_id!==id||grant.operation_id!==operationId||!policy||policy.schema_version!==2)throw Error("live_stage_intent_policy_invalid");
 return{userEventId:grant.user_event_id,dispatchMs:policy.active_time.max_dispatch_ms};
}
export interface LiveStageTurn {userEventId:string;message:string;reply:string;}
export function settledLiveStageTurn(events:readonly CreationJournalEventV2[],target:LiveStageTurn,kind:"reply"|"review"):boolean{
 const user=events.find(event=>event.event_id===target.userEventId&&event.payload.type==="user.message"&&event.payload.text===target.message);
 if(!user)return false;
 const start=events.find(event=>event.task_session_id===user.task_session_id&&event.sequence>user.sequence&&(kind==="reply"
  ?event.payload.type==="conversation.start"&&event.document_revision===user.document_revision&&event.stage===user.stage&&event.payload.binding.message_event_id===user.event_id&&event.payload.binding.message_sequence===user.sequence
  :event.payload.type==="continuation.start"&&!events.some(row=>row.payload.type==="user.message"&&row.sequence>user.sequence&&row.sequence<event.sequence)));
 if(!start||!("continuation_id"in start.payload))return false;
 const continuation=start.payload.continuation_id,conversation=start.payload.type==="conversation.start"?start.payload.conversation_id:undefined;
 const belongs=(event:CreationJournalEventV2)=>event.task_session_id===user.task_session_id&&event.sequence>start.sequence&&
  (kind!=="reply"||event.document_revision===user.document_revision&&event.stage===user.stage)&&"continuation_id"in event.payload&&event.payload.continuation_id===continuation&&("conversation_id"in event.payload?event.payload.conversation_id:undefined)===conversation;
 const request=events.find(event=>belongs(event)&&event.payload.type==="model.request");
 if(!request)return false;
 const decision=events.find(event=>belongs(event)&&event.sequence>request.sequence&&event.payload.type==="model.decision"&&event.payload.request_event_id===request.event_id&&event.payload.decision.type===(kind==="reply"?"reply":"submit_review")&&event.payload.decision.assistant_message===target.reply);
 if(!decision)return false;
 const response=events.find(event=>belongs(event)&&event.sequence>decision.sequence&&event.payload.type==="assistant.response"&&event.payload.decision_event_id===decision.event_id&&event.payload.text===target.reply);
 if(!response)return false;
 if(kind==="review"){
  const intent=events.find(event=>belongs(event)&&event.sequence>decision.sequence&&event.sequence<response.sequence&&event.payload.type==="action.intent"&&event.payload.decision_event_id===decision.event_id);
  if(!intent||intent.payload.type!=="action.intent")return false;const operationId=intent.payload.operation_id;
  if(!events.some(event=>belongs(event)&&event.sequence>intent.sequence&&event.sequence<response.sequence&&event.payload.type==="action.observation"&&event.payload.action_event_id===intent.event_id&&event.payload.operation_id===operationId&&event.payload.status==="succeeded"))return false;
 }
 return events.some(event=>event.sequence>response.sequence&&event.task_session_id===user.task_session_id&&(kind==="reply"
  ?event.payload.type==="conversation.finish"&&event.payload.continuation_id===continuation&&event.payload.conversation_id===conversation&&event.payload.reason==="reply"&&!event.payload.superseded_by
  :event.payload.type==="continuation.yield"&&event.payload.continuation_id===continuation));
}
