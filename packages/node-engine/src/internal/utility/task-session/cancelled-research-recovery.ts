import { creatorResearchRequestSchema, creatorResearchResultSchema, type CreatorResearchRequestV1, type CreatorResearchResultV1 } from "@onepix/contracts";
import type { CreationJournalEventV2 } from "@onepix/agent-contracts";
import { projectResearchEvidence } from "./creation-research-observation.js";

export type CancelledResearchLookup = (request:CreatorResearchRequestV1,signal:AbortSignal)=>Promise<CreatorResearchResultV1>;
/** Main authenticates the original action, model pin, scope and receipt. This port has no dispatch path. */
export async function lookupCancelledResearchAction(lookup:CancelledResearchLookup|undefined,action:CreationJournalEventV2,decision:CreationJournalEventV2,signal:AbortSignal) {
  if(!lookup||action.payload.type!=="action.intent"||decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||action.payload.conversation_id!==decision.payload.conversation_id||
      action.task_session_id!==decision.task_session_id||action.payload.decision_event_id!==decision.event_id||action.payload.continuation_id!==decision.payload.continuation_id||
      decision.sequence>=action.sequence||action.document_revision!==decision.document_revision||action.stage!==decision.stage)return;
  const request=creatorResearchRequestSchema.safeParse({schema_version:1,task_session_id:action.task_session_id,action_event_id:action.event_id,command:decision.payload.decision.tool,input:decision.payload.decision.input});
  if(!request.success)return;
  signal.throwIfAborted();
  const result=creatorResearchResultSchema.parse(await lookup(request.data,signal));
  signal.throwIfAborted();
  if(!result||result.status==="unknown")return;
  return {status:result.status,output:projectResearchEvidence(result.output)};
}
