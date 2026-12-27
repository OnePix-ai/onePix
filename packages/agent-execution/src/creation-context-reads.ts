import {toolReferenceSchema,resourceKindSchema,resourceRevisionRefSchema,sameResourceRevision} from "@onepix/domain";
import {workspaceCommandSchema, type CreationJournalEventV2, type CreationTurnV2} from "@onepix/agent-contracts";
type Location = NonNullable<CreationTurnV2["observations"][number]["source_event"]>["workspace_read"];

/** A workspace receipt contains bytes and digest only. Recover its relative locator
 * from the actual decision and intent, never from the untrusted file body. */
export class WorkspaceReadLocations {
 readonly #pending = new Map<string, NonNullable<Location>>();
 readonly #actions = new Map<string, {operation:string; location:NonNullable<Location>}>();
 accept(event:CreationJournalEventV2) {
  const p=event.payload;
  if(p.type==="model.decision"&&p.decision.type==="command"&&p.decision.tool.id==="workspace.read"){
   const command=workspaceCommandSchema.safeParse(p.decision.input);
   if(!command.success||command.data.operation!=="read")return;
   const {root_id,path}=command.data;
   this.#pending.set(event.event_id,{root_id,path});
   if(this.#pending.size>128)this.#pending.delete(this.#pending.keys().next().value!);
  }else if(p.type==="action.intent"){
   const location=this.#pending.get(p.decision_event_id);
   if(!location)return;
   this.#pending.delete(p.decision_event_id);
   this.#actions.set(event.event_id,{operation:p.operation_id,location});
   if(this.#actions.size>128)this.#actions.delete(this.#actions.keys().next().value!);
  }
 }
 forReceipt(action:string,operation:string):Location{
  const match=this.#actions.get(action);
  return match?.operation===operation?match.location:undefined;
 }
}
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
function completeFailedProposal(output:Record<string,unknown>|undefined){
 const event=object(output?.event);if(!event||event.type!=="model.decision"||event.offset!==0||typeof event.sequence!=="number"||!Number.isSafeInteger(event.sequence)||event.sequence<0||typeof event.text!=="string"||typeof event.total_bytes!=="number"||event.total_bytes<1||event.total_bytes>32768||new TextEncoder().encode(event.text).byteLength!==event.total_bytes||typeof event.page_digest!=="string"||!/^[a-f0-9]{64}$/u.test(event.page_digest))return false;
 try{const proposal=object(JSON.parse(event.text)),tool=toolReferenceSchema.safeParse(proposal?.tool);return proposal?.kind==="failed_pipeline_proposal"&&proposal.status==="failed"&&proposal.execution_authority==="none"&&typeof event.event_id==="string"&&proposal.decision_event_id===event.event_id&&tool.success&&tool.data.id==="pipeline.execute"&&object(proposal.input)!==undefined;}catch{return false;}
}
/** Bounded original observations needed to use a just-read contract or source handle. */
export class CreationContextReads {
 readonly #recent=new Map<string,CreationTurnV2["observations"][number]>();
 clear():void{this.#recent.clear();}
 accept(observation:CreationTurnV2["observations"][number]):void{
  if(observation.status!=="succeeded")return;
  const output=object(observation.output);let key:string|undefined;
  if(observation.tool.id==="creation.tools.describe"){
   const descriptor=object(output?.descriptor),ref=toolReferenceSchema.safeParse(descriptor?.tool);
   if(ref.success&&object(descriptor?.input_schema)){
    const kind=ref.data.id==="resources.author"&&descriptor?.resource_kind!==undefined?resourceKindSchema.safeParse(descriptor.resource_kind):undefined;
    if(kind&&!kind.success)return;
    key=`schema:${ref.data.id}@${ref.data.version}${kind?.success?`:${kind.data}`:""}`;
   }
  }else if(observation.tool.id==="creation.history.read"&&completeFailedProposal(output)){
   // One bounded current repair input, not a replay grant; older pages remain in the journal.
   key="history:failed_pipeline_proposal";
  }else if(observation.tool.id==="resources.author.sources"&&Array.isArray(output?.items)){
   const first=object(output.items[0])?.handle;
   if(typeof first==="string"&&/^source_[a-f0-9]{64}$/u.test(first))key=`sources:${first}`;
  }else if(observation.tool.id==="resources.get"&&output?.status==="ok"){
   const value=object(output.value),metadata=object(value?.metadata),state=object(value?.state);
   const ref=resourceRevisionRefSchema.safeParse(metadata?.ref),stateRef=resourceRevisionRefSchema.safeParse(state?.ref);
   if(ref.success&&stateRef.success&&sameResourceRevision(ref.data,stateRef.data)&&typeof state?.state_revision==="number"&&Number.isSafeInteger(state.state_revision)&&state.state_revision>=0)key=`resource:${ref.data.kind}:${ref.data.id}:${JSON.stringify(ref.data.scope)}`;
  }
  if(key===undefined)return;
  this.#recent.delete(key);this.#recent.set(key,structuredClone(observation));
  if(this.#recent.size>8)this.#recent.delete(this.#recent.keys().next().value!);
 }
 operations():readonly string[]{return [...this.#recent.values()].map(value=>value.operation_id);}
 observations():CreationTurnV2["observations"]{return structuredClone([...this.#recent.values()]);}
}
