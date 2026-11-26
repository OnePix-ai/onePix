import {parseCreationTurn, type CreationDecisionOptions, type CreationJournalEventV2, type CreationTurnV2} from "@onepix/agent-contracts";
import type {CreationStateV2} from "@onepix/application";
import {currentTaskComposition, sameResourceScope, taskOwnershipScope, toolReferenceSchema, type TaskSessionV1} from "@onepix/domain";
import {MAX_TEXT_GENERATION_IMAGES, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES} from "@onepix/model-ports";
import type {AgentRuntimeFactory} from "../agent/runtime-factory.js";
import type {DesktopCreationEntry} from "./creation-entry.js";
import {cancelledLocalComposition} from "./cancelled-pipeline-recovery.js";
import {resolveCreationFileContexts} from "./creation-file-references.js";
import {currentCreationIntent, intentDigest} from "./creation-intent.js";
import {readCreationNativeOutcome} from "./creation-native-outcome.js";

function boundedText(text: string, maximum: number): string {
  if (Buffer.byteLength(text) <= maximum) return text;
  const bytes = Buffer.from(text);
  let end = maximum - Buffer.byteLength("…");
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + "…";
}

function recoveryObservations(state: CreationStateV2, stopped?: Awaited<ReturnType<typeof cancelledLocalComposition>>): CreationTurnV2["observations"] {
  return state.operations.slice(-16).flatMap(operation => {
    const tool = toolReferenceSchema.safeParse({id:operation.capability,version:"1.0.0"});
    if (!tool.success) return [];
    const outcome = operation.late_outcome ?? operation.outcome;
    const nativeError = stopped?.admission.operation_id === operation.id ? stopped.run.error : undefined;
    const status = nativeError ? "failed" : outcome?.status === "succeeded" || outcome?.status === "failed" || outcome?.status === "running"
      ? outcome.status : operation.status === "failed" ? "failed" : "unknown";
    return [{
      operation_id: operation.id,
      tool: tool.data,
      status,
      output: {
        operation_status: operation.status,
        document_revision: operation.document_revision,
        ...(outcome ? {outcome_status:outcome.status} : {}),
        ...(outcome?.status==="failed" && outcome.error ? {error:{code:outcome.error.code,retryable:outcome.error.retryable}} : {}),
        ...(nativeError ? {historical_native_failure:{code:nativeError.code,retryable:nativeError.retryable}} : {}),
        has_unresolved_provider_call: operation.provider_calls?.some(call=>call.status==="dispatched"||call.status==="unknown") ?? false,
      },
    }];
  });
}

async function recoveryImages(
  entry: DesktopCreationEntry,
  state: CreationStateV2,
  message: CreationJournalEventV2,
  signal: AbortSignal,
): Promise<NonNullable<CreationDecisionOptions["message_images"]>> {
  if (message.payload.type !== "recovery.chat.message" || !message.payload.images?.length) return [];
  const id = state.session.task_session_id;
  const grant = (await currentCreationIntent(entry,id))?.grant ?? await entry.initializations.get(id);
  const analysis = grant?.analysis_scope;
  if (!analysis || !analysis.modes.includes("vision") || analysis.task_session_id !== id || analysis.work_id !== state.document.id ||
      !sameResourceScope(analysis.scope,state.session.project_id ? {kind:"project",project_id:state.session.project_id} : {kind:"global"})) return [];
  const limit = Math.min(analysis.limits.max_source_bytes, MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES);
  const images: Array<NonNullable<CreationDecisionOptions["message_images"]>[number]> = [];
  let total = 0;
  for (const image of message.payload.images) {
    if (images.length >= MAX_TEXT_GENERATION_IMAGES) break;
    const [context] = await resolveCreationFileContexts(entry,id,[image.reference],signal).catch(() => {
      signal.throwIfAborted();
      return [];
    });
    if (!context || context.media?.artifact.kind !== "image" || context.media_type !== image.media_type ||
        context.byte_count === 0 || total + context.byte_count > limit ||
        images[0] && images[0].resource.task_id !== context.resource.task_id) continue;
    images.push({reference_id:image.reference.id,resource:context.resource});
    total += context.byte_count;
  }
  return images;
}

/** A fresh reply does not acquire the previous turn's model pin or execution grant. */
export function createCreationRecoveryChat(entry: DesktopCreationEntry, runtime: Pick<AgentRuntimeFactory,"beginCreation">) {
  return async (
    state: CreationStateV2,
    metadata: TaskSessionV1,
    events: readonly CreationJournalEventV2[],
    message: CreationJournalEventV2,
    signal: AbortSignal,
  ): Promise<string> => {
    const {session,document} = state;
    const id = session.task_session_id;
    if (message.payload.type !== "recovery.chat.message" || message.task_session_id !== id || metadata.task_session_id !== id ||
        message.document_revision !== document.revision || message.stage !== session.current_stage ||
        session.scope !== taskOwnershipScope(metadata).kind || session.project_id !== metadata.project_id) throw Error("creation_recovery_chat_owner_mismatch");
    signal.throwIfAborted();
    const model = await runtime.beginCreation(currentTaskComposition(metadata.agent_composition)?.model_overrides);
    if (!model) throw Error("creation_recovery_chat_model_unavailable");
    try {
      signal.throwIfAborted();
      const history = events.slice(-96).filter(event=>event.task_session_id===id && event.sequence < message.sequence).flatMap<CreationTurnV2["messages"][number]>(event => {
        const payload = event.payload;
        if (payload.type === "user.message" || payload.type === "recovery.chat.message") return [{role:"user" as const,text:boundedText(payload.text,4096),previews:[]}];
        if (payload.type === "assistant.response" || payload.type === "phase.feedback.response" || payload.type === "recovery.chat.reply")
          return [{role:"assistant" as const,text:boundedText(payload.text,4096),previews:[]}];
        return [];
      }).slice(-12);
      const text = boundedText(message.payload.text,32_768);
      const unresolvedComposition = state.operations.some(operation=>operation.capability==="creation.compose" && operation.status==="cancelled" &&
        (operation.late_outcome ?? operation.outcome)?.status !== "failed");
      const [nativeOutcome, inline, stopped] = await Promise.all([
        readCreationNativeOutcome(entry,state,metadata,signal),
        model.decisions.capabilities.vision ? recoveryImages(entry,state,message,signal).catch(() => {
          signal.throwIfAborted();
          return [];
        }) : [],
        unresolvedComposition ? cancelledLocalComposition(entry,id).catch(() => {
          signal.throwIfAborted();
          return undefined;
        }) : undefined,
      ]);
      const catalogRevision = session.resource_catalog_revision;
      const turn = parseCreationTurn({
        schema_version:2,recovery_chat:true,task_session_id:id,scope:session.scope,
        ...(session.project_id ? {project_id:session.project_id} : {}),
        current_stage:session.current_stage,phase:session.phase,execution_policy:session.execution_policy,document,
        current_work_ref:{id:document.id,revision:document.revision,digest:intentDigest(document)},
        review_state:{
          ...(session.pending_review ? {pending_review:(({summary:_summary,...ref})=>ref)(session.pending_review)} : {}),
          confirmations:session.confirmations.slice(-64).map(({summary:_summary,...ref})=>ref),
        },
        ...(nativeOutcome ? {native_outcome:nativeOutcome} : {}),
        current_user_request:{event_id:message.event_id,sequence:message.sequence,text},
        messages:[...history,{role:"user",text,previews:[],...(message.payload.images?.length ? {images:message.payload.images} : {})}],
        observations:recoveryObservations(state,stopped),
        resource_catalog:{schema_version:1,scope:taskOwnershipScope(metadata),system_inventory_digest:intentDigest([]),after_revision:catalogRevision,
          through_revision:catalogRevision,catalog_revision:catalogRevision,items:[]},
        tools:[],remaining_model_calls:1,remaining_tool_calls:0,
      });
      const decision = await model.decisions.decide(turn,{signal,...(inline.length ? {message_images:inline} : {})});
      signal.throwIfAborted();
      if (decision.type !== "reply" || decision.planning_intent === "ready" || !decision.assistant_message.trim())
        throw Error("creation_recovery_chat_reply_invalid");
      return decision.assistant_message;
    } finally {
      model.release();
    }
  };
}
