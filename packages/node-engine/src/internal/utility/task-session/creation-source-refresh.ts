import {createHash} from "node:crypto";
import {z} from "zod";
import {canonicalCreationValue,creationSourceRefreshInputSchema,creationSourceRefreshSchema,type CreationSourceRefresh} from "@onepix/application";
import {FileCreationSourceAdoptionStore} from "@onepix/persistence";
import type {AgentCommandDefinition} from "@onepix/agent-execution";
import type {CreationJournalEventV1} from "@onepix/agent-contracts";
import {verifyCreationSourceAdoption,type CreationSourceCommandOptions} from "./creation-source-adoption.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalCreationValue(v)).digest("hex");
const publicObservation=(value:CreationSourceRefresh)=>{const {action_id:_action,action_digest:_actionDigest,request_digest:_request,grant_revision:_grant,...output}=value;return {...output,snapshot:"retained-immutable",refresh_history_location:"creation-source-adoptions-v1"};};
export function createSourceRefreshCommand(options:CreationSourceCommandOptions):AgentCommandDefinition<unknown,unknown>{
 const {entry}=options,root=entry.dependencies.root,store=new FileCreationSourceAdoptionStore(root);
 const verify=async(id:string,signal:AbortSignal)=>{const saved=await store.get(id,signal);if(!saved?.receipt)throw Error("source_adoption_incomplete");await verifyCreationSourceAdoption({root,tasksRoot:entry.dependencies.sourceTasksRoot,sessions:entry.sessions.store,artifacts:options.artifacts},saved.receipt,signal);if(saved.source.task_session_id!==options.taskSessionId)throw Error("source_refresh_scope_mismatch");return saved;};
 return {id:"creation.source.refresh",version:"1.0.0",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",description:"Refresh the exact adopted source's status. Supply adoption_id and last refresh revision (initially 0). Retains original snapshots and selected shots. Changed content requires a new import/adoption and explicit work edit; missing external locations are never guessed.",inputSchema:creationSourceRefreshInputSchema,outputSchema:z.json(),
 async execute(raw,context){
  const input=creationSourceRefreshInputSchema.parse(raw),owned=await options.binding.resolve(context,"execute");await owned.revalidate();const saved=await verify(input.adoption_id,context.signal);
  if((saved.refresh_head?.revision??saved.refresh_history?.length??0)!==input.expected_revision)throw Error("source_refresh_revision_conflict");
  const request={session_id:owned.task_session_id,action_id:owned.action.event_id,adoption_id:input.adoption_id,expected_revision:input.expected_revision},observation=creationSourceRefreshSchema.parse(await options.sourceRefresh!(request,context.signal));
  if(observation.task_session_id!==owned.task_session_id||observation.action_id!==owned.action.event_id||observation.action_digest!==hash(owned.action)||observation.request_digest!==hash(input)||observation.receipt_digest!==hash(saved.receipt)||observation.work_id!==owned.original.document.id)throw Error("source_refresh_host_proof_mismatch");
  const check=async()=>{await owned.revalidate();context.signal.throwIfAborted();const next=creationSourceRefreshSchema.parse(await options.sourceRefresh!(request,context.signal));const {checked_at:_first,...before}=observation,{checked_at:_next,...after}=next;if(hash(before)!==hash(after))throw Error("source_refresh_authority_changed");};
  return publicObservation(await store.refresh(observation,input.expected_revision,check,context.signal));
 },
 async lookup(raw,context){
  const input=creationSourceRefreshInputSchema.parse(raw),started=Date.now(),original=await entry.initializations.get(options.taskSessionId);
  const duration=original?.local_tool_policy?.max_time_ms;if(!duration)throw Error("source_refresh_read_policy_missing");
  const deadline=started+duration,signal=AbortSignal.any([context.signal,AbortSignal.timeout(Math.max(1,deadline-Date.now()))]);
  signal.throwIfAborted();await verify(input.adoption_id,signal);
  const observation=await store.getRefresh(input.adoption_id,input.expected_revision+1,signal);
  signal.throwIfAborted();if(Date.now()>=deadline)throw Error("source_refresh_read_deadline");
  if(!observation)return {status:"unknown",output:{reason:"source_refresh_incomplete"}};
  let action:CreationJournalEventV1|undefined;await entry.journal.visit(options.taskSessionId,event=>{if(event.event_id===observation.action_id)action=event;});
  if(!action||action.payload.type!=="action.intent"||hash(action)!==observation.action_digest||hash(input)!==observation.request_digest||hash(context.request)!==hash({schema_version:1,command_id:`cmd_${action.event_id.replaceAll("-","")}`,task_id:`agtask_${hash(options.taskSessionId).slice(0,32)}`,command:{id:"creation.source.refresh",version:"1.0.0"},input,idempotency_key:hash({task_session_id:options.taskSessionId,operation_id:action.payload.operation_id})})||context.task.id!==context.request.task_id)throw Error("source_refresh_original_conflict");
  await verify(input.adoption_id,signal);signal.throwIfAborted();if(Date.now()>=deadline)throw Error("source_refresh_read_deadline");
  return {status:"succeeded",output:publicObservation(observation)};
 }};
}
