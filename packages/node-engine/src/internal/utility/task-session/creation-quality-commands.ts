import { requireVideoCreationDocument } from "@onepix/domain";
import {z} from "zod";
import {canonicalCreationValue,creationRepairChangeSchema} from "@onepix/application";
import {creationQualityTargetSchema} from "@onepix/domain";
import type {AgentCommandExecutionContext} from "@onepix/agent-execution";
import type {CreationResourceExecutionBinding} from "./creation-runner-factory.js";
/** The model names a concrete correction, never a human authorization identity. */
export const creationQualityRepairInputSchema=z.object({schema_version:z.literal(1),report_id:z.string().min(1).max(128),finding_id:z.string().min(1).max(128),target:creationQualityTargetSchema,mode:z.enum(["automatic","explicit"]),change:creationRepairChangeSchema}).strict();
export async function resolveCreationRepairExecution(binding:CreationResourceExecutionBinding,context:AgentCommandExecutionContext,raw:unknown){
 const input=creationQualityRepairInputSchema.parse(raw);
 if(context.request.command.id!=="creation.quality.repair"||context.request.command.version!=="1.0.0"||canonicalCreationValue(context.request.input)!==canonicalCreationValue(input))throw Error("repair_original_command_mismatch");
 const owned=await binding.resolve(context,"execute");await owned.revalidate();
 if(owned.action.payload.type!=="action.intent"||owned.decision.payload.type!=="model.decision")throw Error("repair_original_action_missing");
 if(input.mode==="explicit"&&owned.source!=="intent")throw Error("repair_explicit_intent_required");
 return {input,owned,...(input.mode==="explicit"?{explicit_authorization_id:owned.original.operation_id}:{})};
}

import {creationRepairAttemptSchema,CreationRepairService,deriveCreationRepairDocument,type CreationRepairAuthority,type CreationRepairAttempt,type CreationStateV2} from "@onepix/application";
import type {AgentCommandDefinition} from "@onepix/agent-execution";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import type {CreationResourceExecution} from "./creation-runner-factory.js";
import type {DesktopCreationEntry} from "./creation-entry.js";
import type {DesktopCreationQuality} from "../composition/creation-quality.js";
import {compositionDigest as digest} from "../media/creation-composition-authority.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export interface CreatorQualityCommandsOptions {
 entry:DesktopCreationEntry;binding:CreationResourceExecutionBinding;taskSessionId:string;quality:Pick<DesktopCreationQuality,"current">;
 /** Exact original phase target/policy and same remaining parent authority, read on every admission. */
 scope(owned:CreationResourceExecution,state:CreationStateV2,signal:AbortSignal):Promise<Omit<Awaited<ReturnType<CreationRepairAuthority["verify"]>>,"report">>;
}
export function createCreatorQualityCommands(options:CreatorQualityCommandsOptions):readonly AgentCommandDefinition<unknown,unknown>[] {
 const {entry,binding,taskSessionId}=options;
 const mutationId=(attempt:CreationRepairAttempt)=>`quality_repair_${digest([taskSessionId,attempt.request.operation_id])}`;
 const original=async(raw:unknown,context:AgentCommandExecutionContext)=>{
  const input=creationQualityRepairInputSchema.parse(raw),owned=await binding.resolve(context,"lookup");
  if(owned.task_session_id!==taskSessionId||owned.action.payload.type!=="action.intent")throw Error("repair_original_action_missing");
  let action:CreationJournalEventV2|undefined,decision:CreationJournalEventV2|undefined;
  await entry.journal.visit(taskSessionId,event=>{if(event.event_id===owned.action.event_id)action=event;});
  if(action?.payload.type!=="action.intent")throw Error("repair_original_action_missing");
  const decisionId=action.payload.decision_event_id;
  await entry.journal.visit(taskSessionId,event=>{if(event.event_id===decisionId)decision=event;});
  if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!same(decision.payload.decision.tool,{id:"creation.quality.repair",version:"1.0.0"})||!same(decision.payload.decision.input,input)||!same(context.request.input,input))throw Error("repair_original_command_mismatch");
  const operationId=owned.action.payload.operation_id;
  const state=await entry.sessions.get(taskSessionId),attempt=state?.repair_attempts?.find(row=>row.request.operation_id===operationId);
  if(attempt&&(attempt.request.action_id!==action.event_id||attempt.request.report_id!==input.report_id||attempt.request.finding_id!==input.finding_id||attempt.request.mode!==input.mode||attempt.request.remedy!==input.change.kind||!same(attempt.request.target,input.target)||input.mode==="explicit"&&(owned.source!=="intent"||attempt.request.explicit_authorization_id!==owned.original.operation_id)))throw Error("repair_original_identity_conflict");
  return {input,owned,state,attempt};
 };
 const service=(owned:CreationResourceExecution,input:z.infer<typeof creationQualityRepairInputSchema>)=>new CreationRepairService({sessions:entry.sessions.store,digest,clock:entry.dependencies.clock,authority:{
  verify:async(request,state,signal)=>{
   await owned.revalidate();
   if(owned.task_session_id!==state.session.task_session_id||owned.action.payload.type!=="action.intent"||request.operation_id!==owned.action.payload.operation_id||request.action_id!==owned.action.event_id||request.mode!==input.mode||request.remedy!==input.change.kind||!same(request.target,input.target)||request.mode==="explicit"&&(owned.source!=="intent"||request.explicit_authorization_id!==owned.original.operation_id))throw Error("repair_original_identity_conflict");
   const current=await options.quality.current(state.session.task_session_id,signal);
   if(!current||current.status!=="current"||current.report.id!==input.report_id)throw Error("repair_current_report_required");
   // Apply no mutation here. This checks all real target/candidate/lock rules before reservation.
   deriveCreationRepairDocument(requireVideoCreationDocument(state.document),input.target,input.change);
   return {...await options.scope(owned,state,signal),report:current.report};
  },
  outcome:async(attempt,signal)=>{
   signal.throwIfAborted();const state=await entry.sessions.get(taskSessionId),receipt=state?.receipts.find(row=>row.operation_id===mutationId(attempt));
   if(!receipt)return {status:"unknown"};
   const from=await entry.sessions.store.getDocument(taskSessionId,attempt.document_revision);if(!from)throw Error("repair_original_work_missing");
   const document=deriveCreationRepairDocument(requireVideoCreationDocument(from),input.target,input.change),identity=digest({kind:"revise_document",task_session_id:taskSessionId,operation_id:mutationId(attempt),document});
   const actual=await entry.sessions.store.getDocument(taskSessionId,receipt.document_revision);
   if(receipt.command_identity!==identity||receipt.document_revision!==document.revision||!same(actual,document))throw Error("repair_original_receipt_mismatch");
   return {status:"succeeded",receipt_revision:receipt.revision};
  }
 }});
 const lookup:NonNullable<AgentCommandDefinition<unknown,unknown>["lookup"]>=async(raw,context)=>{
  const {input,owned,attempt}=await original(raw,context);if(!attempt)return undefined;
  const settled=await service(owned,input).reconcile(taskSessionId,attempt.id,context.signal);
  return {status:settled.status==="reserved"?"unknown":settled.status==="cancelled"?"failed":settled.status,output:{attempt_id:settled.id,status:settled.status,...(settled.receipt_revision===undefined?{}:{receipt_revision:settled.receipt_revision})}};
 };
 return [{id:"creation.quality.review",version:"1.0.0",description:"Read the current exact artifact quality report, findings and truthful analysis coverage. Stale reports cannot authorize repair; provider analysis uses the admitted creation.asset.analyze operation.",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:z.object({schema_version:z.literal(1)}).strict(),outputSchema:z.json(),execute:async(_input,context)=>{const owned=await binding.resolve(context,"execute");await owned.revalidate();return await options.quality.current(owned.task_session_id,context.signal)??{status:"unavailable",reason:"No authenticated composition report"};}},
 {id:"creation.quality.repair",version:"1.0.0",description:"Apply one bounded local correction for an exact current report finding. Preserve unrelated work and locks. Explicit mode requires a genuine user intent grant. Re-encode via creation.compose after this edit; no media regeneration happens here.",sideEffect:"local-write",approval:"conditional",idempotency:"keyed",inputSchema:creationQualityRepairInputSchema,outputSchema:z.json(),outcomeStatus:output=>{const status=creationRepairAttemptSchema.shape.status.parse((output as {status?:unknown}).status);return status==="reserved"?"unknown":status==="cancelled"?"failed":status;},lookup,reconcile:async(raw,context)=>await lookup(raw,context)??{status:"unknown",output:{reason:"repair_original_missing"}},execute:async(raw,context)=>{
  const {input,owned,explicit_authorization_id}=await resolveCreationRepairExecution(binding,context,raw);
  if(owned.task_session_id!==taskSessionId||owned.action.payload.type!=="action.intent")throw Error("repair_original_action_missing");
  const state=await entry.sessions.get(taskSessionId);if(!state)throw Error("repair_session_missing");
  const controller=service(owned,input),reserved=await controller.reserve({task_session_id:taskSessionId,expected_revision:state.revision,operation_id:owned.action.payload.operation_id,action_id:owned.action.event_id,report_id:input.report_id,finding_id:input.finding_id,target:input.target,remedy:input.change.kind,mode:input.mode,...(explicit_authorization_id?{explicit_authorization_id}:{})},context.signal);
  if(!reserved.created)throw Error("repair_original_pending_use_lookup");
  const next=await entry.sessions.get(taskSessionId);if(!next||!same(next.document,state.document))throw Error("repair_original_work_changed");
  const document=deriveCreationRepairDocument(requireVideoCreationDocument(state.document),input.target,input.change);
  await entry.sessions.reviseDocument({task_session_id:taskSessionId,expected_revision:next.revision,operation_id:mutationId(reserved.attempt),document},async()=>{
   await owned.revalidate();const current=await entry.sessions.get(taskSessionId);if(!current||!same(current.document,state.document))throw Error("repair_original_work_changed");
   const currentReport=await options.quality.current(taskSessionId,context.signal);if(currentReport?.status!=="current"||currentReport.report.id!==input.report_id)throw Error("repair_current_report_required");
   const scope=await controller.options.authority.verify(reserved.attempt.request,current,context.signal);
   if(scope.policy_digest!==reserved.attempt.policy_digest||scope.parent_allowance_id!==reserved.attempt.parent_allowance_id||digest(scope.report)!==reserved.attempt.report_digest||!scope.targets.some(target=>same(target,input.target))||!scope.remedies.includes(input.change.kind)||input.mode==="automatic"&&scope.max_automatic_attempts!==1)throw Error("repair_authority_changed");
   context.signal.throwIfAborted();
  });
  const settled=await controller.reconcile(taskSessionId,reserved.attempt.id,context.signal);
  return {attempt_id:settled.id,status:settled.status,receipt_revision:settled.receipt_revision!,document_revision:document.revision,assessment:"stale",next:"Re-encode this exact work with creation.compose and review its new report"};
 }}];
}
