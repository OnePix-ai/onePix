import {creationProcessSummarySchema,type CreationProcessSummary} from "@onepix/domain";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
type Event=Readonly<CreationJournalEventV2>;
type Fact=CreationProcessSummary["facts"][number];
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const numeric=(kind:Extract<Fact,{value:number}>["kind"],value:unknown):Fact[]=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?[{kind,value}]:[];

/** Reduce original evidence to three typed facts; never serialize or truncate arbitrary text. */
export function summarizeCreationProcess(event:Event,events:ReadonlyMap<string,Event>,completed:boolean):CreationProcessSummary|undefined{
 const payload=event.payload;
 const original=(id:string,current:Event=event)=>{
  const prior=events.get(id),p=prior?.payload,c=current.payload;
  return prior&&prior.task_session_id===current.task_session_id&&prior.sequence<current.sequence&&prior.stage===current.stage&&prior.document_revision===current.document_revision&&
   "continuation_id"in c&&p&&"continuation_id"in p&&c.continuation_id===p.continuation_id&&
   ("conversation_id"in c?c.conversation_id:undefined)===("conversation_id"in p?p.conversation_id:undefined)?prior:undefined;
 };
 const elapsed=(prior:Event|undefined)=>prior?numeric("elapsed_ms",Date.parse(event.timestamp)-Date.parse(prior.timestamp)):[];
 const action=payload.type==="action.intent"?event:payload.type==="action.observation"?original(payload.action_event_id):undefined;
 if(action?.payload.type==="action.intent"){
  if(payload.type==="action.observation"&&payload.operation_id!==action.payload.operation_id)return undefined;
  const decision=original(action.payload.decision_event_id,action)?.payload;
  if(decision?.type!=="model.decision"||decision.decision.type!=="command"&&decision.decision.type!=="revise_document")return undefined;
  const selected=decision.decision,tool=selected.type==="command"&&/^[a-z][a-z0-9_.-]{0,95}$/iu.test(selected.tool.id)?selected.tool.id:undefined;
  const facts:Fact[]=[];
  if(payload.type==="action.observation"){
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
  return {operation:selected.type,...(tool?{tool}:{}),facts:facts.slice(0,3)};
 }
 if(payload.type==="model.request"||payload.type==="model.failure"||payload.type==="model.unknown"||payload.type==="model.retry"||payload.type.startsWith("phase.feedback.")){
  const prior="request_event_id"in payload?original(payload.request_event_id):undefined;
  const request=payload.type==="model.request"||payload.type==="phase.feedback.request"?payload:prior?.payload.type==="model.request"||prior?.payload.type==="phase.feedback.request"?prior.payload:undefined;
  const measurement=request?.type==="model.request"?request.context_measurement:undefined;
  const contextBudget=request?.type==="model.request"?request.context_budget:undefined;
  const facts:Fact[]=request?[{kind:"resources",value:new Set(request.applied_resources.map(page=>JSON.stringify(page.ref))).size},...numeric("input_tokens",measurement?.input_tokens_estimate)]:[];
  facts.push(...elapsed(prior));
  return facts.length?{operation:"model",facts:facts.slice(0,3),...(contextBudget?{context_budget:contextBudget}:{})}:undefined;
 }
 if(payload.type==="continuation.start"){
  const facts=[...numeric("model_limit",payload.model_call_limit),...numeric("tool_limit",payload.tool_call_limit)];
  return facts.length?{operation:"continuation",facts}:undefined;
 }
 if(payload.type==="model.decision"&&payload.decision.type==="submit_review")return {operation:"submit_review",facts:[{kind:"items",value:payload.decision.artifacts.length}]};
 return undefined;
}
