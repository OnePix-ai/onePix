import { creationModelNotDispatchedMessage } from "@onepix/agent-contracts";
import {creationOperationOutcome} from "./creation-operation-outcome.js";
import {creationProcessSummarySchema,type CreationProcessSummary} from "@onepix/domain";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
type Event=Readonly<CreationJournalEventV2>;
type Fact=CreationProcessSummary["facts"][number];
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const numeric=(kind:Extract<Fact,{value:number}>["kind"],value:unknown):Fact[]=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?[{kind,value}]:[];

function original(id:string, current:Event, events:ReadonlyMap<string,Event>){
 const prior=events.get(id),p=prior?.payload,c=current.payload;
 return prior&&prior.task_session_id===current.task_session_id&&prior.sequence<current.sequence&&prior.stage===current.stage&&prior.document_revision===current.document_revision&&
  "continuation_id"in c&&p&&"continuation_id"in p&&c.continuation_id===p.continuation_id&&
  ("conversation_id"in c?c.conversation_id:undefined)===("conversation_id"in p?p.conversation_id:undefined)?prior:undefined;
}
export function originalProcessAction(event:Event,events:ReadonlyMap<string,Event>){
 const p=event.payload;
 if(p.type!=="action.intent"&&p.type!=="action.observation"&&p.type!=="action.reconciliation")return;
 const action=p.type==="action.intent"?event:original(p.action_event_id,event,events);
 if(action?.payload.type!=="action.intent"||p.operation_id!==action.payload.operation_id||
    p.type==="action.reconciliation"&&p.decision_event_id!==action.payload.decision_event_id)return;
 const decision=original(action.payload.decision_event_id,action,events)?.payload;
 if(decision?.type!=="model.decision")return;
 return {action,decision};
}

/** Reduce original evidence to three typed facts; never serialize or truncate arbitrary text. */
export function summarizeCreationProcess(event:Event,events:ReadonlyMap<string,Event>,completed:boolean,linked:ReturnType<typeof originalProcessAction>):CreationProcessSummary|undefined{
 const payload=event.payload;
 const elapsed=(prior:Event|undefined)=>prior?numeric("elapsed_ms",Date.parse(event.timestamp)-Date.parse(prior.timestamp)):[];
 if(linked){
  const {action,decision}=linked;
  if(decision.decision.type!=="command"&&decision.decision.type!=="revise_document")return;
  const selected=decision.decision,tool=selected.type==="command"&&/^[a-z][a-z0-9_.-]{0,95}$/iu.test(selected.tool.id)?selected.tool.id:undefined;
  const facts:Fact[]=[];
  let disposition:CreationProcessSummary["disposition"];
  if(payload.type==="action.observation"||payload.type==="action.reconciliation"){
   disposition=creationOperationOutcome(payload.status,payload.output,tool??"").disposition;
   const output=object(payload.output),value=output?.status==="ok"?object(output.value):output;
   const code=object(output?.error)?.code??object(output?.rejection)?.code??object(output?.failure)?.code;
   const error=creationProcessSummarySchema.shape.facts.element.safeParse({kind:"error",value:code});
   if(error.success)facts.push(error.data);
   if(completed){
    if(value?.saved===true)facts.push({kind:"outcome",value:"saved"});
    else if(value?.applied===true)facts.push({kind:"outcome",value:"applied"});
    else if(selected.type==="revise_document"&&numeric("revision",value?.receipt_revision).length)facts.push({kind:"outcome",value:"updated"});
    const receipt=object(value?.receipt),ref=object(receipt?.resource_ref)??object(receipt?.version)??object(value?.version);
    facts.push(...numeric("revision",ref?.revision));
    const items=value?.items??value?.results;
    if(Array.isArray(items))facts.push({kind:"items",value:items.length});
    facts.push(...numeric("bytes",value?.byte_count));
   }else if(value?.settlement==="pending")facts.push({kind:"outcome",value:"pending"});
   facts.push(...elapsed(action));
  }
  return {operation:selected.type,...(tool?{tool}:{}),...(disposition?{disposition}:{}),facts:facts.slice(0,3)};
 }
 if(payload.type==="context.compaction.request")return {operation:"compaction",facts:numeric("items",payload.source_count)};
 if(payload.type==="context.compaction.completed"||payload.type==="context.compaction.failure"){
  const prior=original(payload.request_event_id,event,events);
  return {operation:"compaction",facts:prior?.payload.type==="context.compaction.request"?elapsed(prior):[]};
 }
 if(payload.type==="model.decision"){
  const prior=original(payload.request_event_id,event,events);
  const facts=prior?.payload.type==="model.request"?elapsed(prior):[];
  return payload.decision.type==="submit_review"
    ? {operation:"submit_review",facts:[{kind:"items",value:payload.decision.artifacts.length},...facts]}
    : {operation:"model",facts};
 }
 if(payload.type==="model.request"||payload.type==="model.failure"||payload.type==="model.unknown"||payload.type==="model.retry"||payload.type.startsWith("phase.feedback.")){
  const prior="request_event_id"in payload?original(payload.request_event_id,event,events):undefined;
  const request=payload.type==="model.request"||payload.type==="phase.feedback.request"?payload:prior?.payload.type==="model.request"||prior?.payload.type==="phase.feedback.request"?prior.payload:undefined;
  const measurement=request?.type==="model.request"?request.context_measurement:undefined;
  const contextBudget=request?.type==="model.request"?request.context_budget:undefined;
  const facts:Fact[]=request?[{kind:"resources",value:new Set(request.applied_resources.map(page=>JSON.stringify(page.ref))).size},...numeric("input_tokens",measurement?.input_tokens_estimate)]:[];
  facts.push(...elapsed(prior));
  const notSent=payload.type==="model.failure"&&payload.message===creationModelNotDispatchedMessage;
  return facts.length||notSent?{operation:"model",...(notSent?{disposition:"not_sent"}:{}),facts:facts.slice(0,3),...(contextBudget?{context_budget:contextBudget}:{})}:undefined;
 }
 if(payload.type==="continuation.start"){
  const facts=[...numeric("model_limit",payload.model_call_limit),...numeric("tool_limit",payload.tool_call_limit)];
  return facts.length?{operation:"continuation",facts}:undefined;
 }
 return undefined;
}
