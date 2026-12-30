import { nextSourceStep } from "./creation-source-batch.js";
import { recentCreationEvidence, optionalCreationReplies, requiredCreationMessages } from "./creation-context-history.js";
import { assertFocusedFeedbackRevision, feedbackFocusForState, projectProductionContinuation } from "./creation-feedback-scope.js";
import {creationOperationOutcome} from "./creation-operation-outcome.js";
import {CreationExecutionInputFailure} from "@onepix/agent-planning";
import { isCollaborationAddress } from "@onepix/domain";
import {CreationRecoveryTracker} from "./creation-recovery.js";
import {modelRateLimit, type CreationRateLimitPolicy} from "./creation-rate-limit.js";
import {CreationContextReads, WorkspaceReadLocations} from "./creation-context-reads.js";
import { creationContextCompactionInputSchema, creationContextCheckpointSchema, creationContextSummarySchema, type CreationContextCheckpointV1, type CreationJournalHeadV2 } from "@onepix/agent-contracts";
import {CreationPhaseFeedbackRunner,type CreationPhaseFeedbackPort} from "./creation-phase-feedback.js";
import { ProviderOperationError, providerLocalConfigurationIssueSchema } from "@onepix/model-ports";
import { CreationDecisionOutputFailure } from "@onepix/agent-contracts/creation-output-failure";
import { creationAppliedResourceProof, type CreationResourceContextIssue } from "@onepix/agent-contracts";
import {
  creationModelNotDispatchedMessage, settledUnsentCreationRequest, type CreationOutputRepair,
  preflightSafeJsonValue, parseCreationAppliedResources, parseCreationDecision, parseCreationTurn,
  CreationJournalError, creationJournalEventSchema, type CreationJournalEventV2, type CreationJournalStore,
  type CreationDecisionPort, type CreationDecisionV2, type CreationTurnV2,
  type CreationAppliedResourceV1,
} from "@onepix/agent-contracts";
import {
  canonicalCreationValue,CreationSessionError,
  CreationModelNotDispatchedError,
  type CreationSessionService, type CreationOperationService, type CreationStateV2,
  type PrepareCreationOperationInput,
} from "@onepix/application";
import {browserObservationSchema} from "@onepix/research";
import { creationDirection, resourceChangesPageSchema, sameResourceScope, isCreationResourceMaintenance, type ResourceChangesPage, artifactRefSchema, type ArtifactRef, type TaskSessionId } from "@onepix/domain";
import type { AgentCommandRequestV1 } from "./contracts.js";
import { type AgentCommandRegistry, type AgentCommandRunContext, type AgentCommandReconciliation } from "./command-registry.js";

type Event = CreationJournalEventV2;
type Command = Extract<CreationDecisionV2, { type: "command" }>;
class CreationActionAdmissionError extends Error {
  constructor(reason: "stale_candidate" | "action_not_owned") { super(reason); }
}
export interface CreationResourceContextPort {
  validateDocument?(state:CreationStateV2,proposed:CreationStateV2["document"],signal:AbortSignal):Promise<void>;
  /** Return one bounded real catalog page after the last model-acknowledged scanned revision. */
  resolve(state: CreationStateV2, afterCatalogRevision: number): Promise<{
    catalog: ResourceChangesPage;
    applied_resources: readonly CreationAppliedResourceV1[];
    diagnostics?: readonly CreationResourceContextIssue[];
    source_links?:CreationTurnV2["source_links"];
    asset_references?:CreationTurnV2["asset_references"];
    file_references?:CreationTurnV2["file_references"];
    /** Compact original-owner receipts survive optional browser history and model summaries. */
    durable_observations?:{items:CreationTurnV2["observations"];truncated:boolean};
    execution_inputs?:CreationTurnV2["execution_inputs"];
    native_outcome?:CreationTurnV2["native_outcome"];
    series_episode_baselines?: CreationTurnV2["series_episode_baselines"];
    /** Host-verified activation for the current runner's original intent. */
    activated_intent_context?:{user_event_id:string;activation_sequence:number;work_id:string};
  }>;
}
export interface CreationContextBudgetPort {
  /** Fallback for adapters that do not return full prompt measurements. */
  fits(turn: CreationTurnV2, resources: readonly CreationAppliedResourceV1[]): boolean;
  source?: "declared" | "fallback";
  /** Pure measurement of the actual adapter prompt, including envelope/instructions overhead and fit. */
  measure?(turn: CreationTurnV2, resources: readonly CreationAppliedResourceV1[]): import("@onepix/agent-contracts").ContextMeasurementV1;
}
/** A dispatch is exposed only after journal reservation and context validation. */
export interface CreationModelStep {
  id: string;
  signal?: AbortSignal;
  prompt: string;
  tools: ReadonlyArray<Pick<CreationTurnV2["tools"][number], "tool" | "description">>;
  observations?: CreationTurnV2["observations"];
  decide(onProposal?: (callId: string) => void): Promise<CreationDecisionV2>;
}
export type CreationStepFlow = AsyncGenerator<CreationModelStep, CreationRunResult, CreationDecisionV2>;

/** The proposal was received but the host refused it before tool admission. */
export class CreationToolReviewError extends Error {
  constructor(readonly outcome: "denied" | "failed" | "disabled") {
    super("tool_review_" + outcome);
    this.name = "CreationToolReviewError";
  }
}

export interface CreationRunnerDependencies {
  drive?: (flow: CreationStepFlow) => Promise<CreationRunResult>;
  /** Set only from the immutable original creation or intent grant. */
  executionSelection?: { readonly inputRevision: number };
  /** Trusted observational port; failures cannot alter the original run outcome. */
  recordFailure?(error:unknown,stage?:"model"|"compaction",signals?:{readonly caller_aborted:boolean;readonly dispatch_aborted:boolean}):void;
  lookupCancelledAction?(action:CreationJournalEventV2,decision:CreationJournalEventV2,signal:AbortSignal):Promise<AgentCommandReconciliation|undefined>;
  phaseFeedback?:CreationPhaseFeedbackPort;
  executionTimePolicy?:import("@onepix/agent-contracts").CreationExecutionTimePolicy;
  activeTimeClock?:{now():number};
  /** Actual pinned model identity supplied by the host; required for conversation authority. */
  conversationModelDigest?: string;
  /** A host proof of lost execution ownership, distinct from explicit cancellation. */
  executionInterruption?(reason: unknown): import("@onepix/domain").CreationExecutionInterruption | undefined;
  sessions: CreationSessionService; operations: CreationOperationService; journal: CreationJournalStore;
  registry: AgentCommandRegistry; decisions: CreationDecisionPort;
  authorization: { resolve(state: CreationStateV2, signal: AbortSignal,
    purpose: { kind: "context" } | { kind: "command"; phase: "lookup" | "dispatch"; operation_id: string; tool: Command["tool"] }
  ): Promise<AgentCommandRunContext> };
  resources: CreationResourceContextPort; context: CreationContextBudgetPort;
  artifacts: { verify(taskSessionId: TaskSessionId, reference: ArtifactRef): Promise<unknown> };
  generation: { settled?(operationId:string,signal:AbortSignal):Promise<unknown>; reviewCheck?(state:CreationStateV2,stage:Extract<CreationDecisionV2,{type:"submit_review"}>["stage"],signal:AbortSignal):Promise<{artifact:ArtifactRef;comparisons?:{artifact:ArtifactRef;role:"reference";purpose:"identity"|"appearance"|"scene"}[]}|undefined>; project?(operationId:string):Promise<unknown>; prepare(command: Command, state: CreationStateV2, binding: { operation_id: string; continuation_id: string; action: Event; decision: Event }): Promise<Pick<PrepareCreationOperationInput, "capability" | "input_revision" | "estimated_cost" | "input_digest" | "command_input_digest" | "admission_digest">> };
  clock: { now(): Date };
  reserveToolCall?(input:{task_session_id:TaskSessionId;call_id:string;request_digest:string}):Promise<void>;
  maxNoProgressRetries?:number;
  rateLimitPolicy?:CreationRateLimitPolicy;
  modelId?:string;
  sleepForRecovery?(milliseconds:number,signal:AbortSignal):Promise<void>;
}
export interface CreationRunInput {
  task_session_id: TaskSessionId; continuation_id: string;
  model_call_limit: number|null; tool_call_limit: number|null; signal: AbortSignal;
  /** Host observer for the durable transition, before preparing the next model call. */
  on_continuation_resumed?(): Promise<void>;
  /** Host-bound durable explicit command; never model supplied or an automatic notice. */
  context_retry?: {event_id:string;type:"user.message"|"control.notice";text:string};
}
type ExecutionInput = CreationRunInput & { conversation_id?: string };
export interface CreationRunResult {
  status: "awaiting_review" | "completed" | "yielded" | "unknown" | "running" | "blocked" | "cancelled";
  reason: string;
  /** In-process host proof; never reconstructed from a journal or model message. */
  cause?: CreationModelNotDispatchedError;
}
function minimumRemaining(local:number|null,total:number|null):number|null{return local===null?total:total===null?local:Math.min(local,total);}
function canNarrowExecution(state: CreationStateV2, selection: CreationRunnerDependencies["executionSelection"]) {
  const {execution_policy: policy, phase, pending_review} = state.session;
  return policy.mode === "direct" && selection && selection.inputRevision <= state.document.revision &&
    phase === "working" && !pending_review && !state.pipeline_stage_review && !state.production_phase;
}
async function recoverySleep(milliseconds:number,signal:AbortSignal):Promise<void>{
  signal.throwIfAborted();
  await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);signal.removeEventListener("abort",abort);reject(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},milliseconds);
    signal.addEventListener("abort",abort,{once:true});
  });
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function boundedOutput(value: unknown) {
  const result = preflightSafeJsonValue(value, { maxSerializedBytes: 256 * 1024, maxArrayItems: 4096, maxDepth: 64, maxNodes: 65536, maxObjectKeys: 2048, maxStringBytes: 256 * 1024 });
  if (!result.ok) throw new Error("observation_limit");
  return result.value;
}
async function digest(value: unknown,serialize:(value:unknown)=>string=canonical): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialize(value))))).map(b => b.toString(16).padStart(2, "0")).join("");
}
function outputContext(state: CreationStateV2) {
  return { document: state.document, scope: state.session.scope, project_id: state.session.project_id ?? null,
    current_stage: state.session.current_stage, phase: state.session.phase, execution_policy: state.session.execution_policy };
}
type JournalSnapshot = Awaited<ReturnType<NonNullable<CreationJournalStore["snapshot"]>>>;
async function scan(journal: CreationJournalStore, id: TaskSessionId, visit: (event: Event) => void, snapshot?: JournalSnapshot): Promise<void> {
  if (snapshot) { snapshot.events.forEach(event => visit(event)); return; }
  if (journal.visit) { await journal.visit(id, visit); return; }
  let cursor: number | undefined;
  do {
    // A single journal entry can approach 1 MiB. Ports without a verified
    // snapshot or streaming visitor must still bound peak page memory.
    const page = await journal.page(id, { ...(cursor === undefined ? {} : { after_sequence: cursor }), limit: 1 });
    for (const event of page.items) visit(event);
    cursor = page.next_cursor;
  } while (cursor !== undefined);
}
async function findEvent(journal: CreationJournalStore, id: TaskSessionId, predicate: (event: Event) => boolean): Promise<Event | undefined> {
  let found: Event | undefined;
  await scan(journal, id, event => { if (predicate(event)) found = event; });
  return found;
}
const providerContextRetryReason = "Compact after explicit provider context-window rejection";

/** Try a whole optional window once. On overflow, preserve recency and never
 * measure the same rejected full set again as the final single addition. */
async function admitRecent<T>(newest: T[], admit: (group: T[]) => Promise<boolean>, limit = newest.length) {
  const count = Math.min(newest.length, limit);
  if (count <= 0 || await admit(newest.slice(0, count))) return;
  let accepted = 0;
  for (const [index, item] of newest.entries()) {
    if (accepted === limit) break;
    if (index === count - 1 && accepted === index) continue;
    if (await admit([item])) accepted++;
  }
}

function compactRecoveryChatText(value:string) {
  if (value.length <= 512) return value;
  // A UTF-16 unit contributes at most 3 bytes, which keeps this optional evidence below its UTF-8 bound.
  const prefix=value.slice(0,512);
  return prefix.replace(/[\uD800-\uDBFF]$/u,"")+"…";
}

function deriveSourceStep(events: readonly Event[], requestId: string, index: number, document: CreationStateV2["document"]) {
  let first: Extract<CreationDecisionV2, {type:"command"}> | undefined;
  let decisionId: string | undefined;
  let intent: {id:string; operation:string} | undefined;
  const outputs: unknown[] = [];
  for (const event of events) {
    const p = event.payload;
    if (p.type === "model.decision" && p.request_event_id === requestId) {
      if ((p.source_step?.index ?? 0) !== outputs.length || decisionId || intent) throw Error("source_batch_invalid_step");
      if (!p.source_step && p.decision.type === "command") first = p.decision;
      decisionId = event.event_id;
    } else if (p.type === "action.intent" && p.decision_event_id === decisionId) {
      intent = {id:event.event_id, operation:p.operation_id};
    } else if (p.type === "action.observation" && intent && p.action_event_id === intent.id &&
        p.operation_id === intent.operation && p.status === "succeeded") {
      outputs.push(p.output);
      intent = undefined;
      decisionId = undefined;
    }
  }
  if (!first?.source_batch || outputs.length !== index) throw Error("source_batch_missing_receipt");
  return nextSourceStep(first.source_batch, outputs, document, first.assistant_message);
}

/** A pending decision needs its original request, action and receipts, not a
 * new model prompt. Use the same verified prefix, even on crash recovery. */
function decisionHistory(snapshot: JournalSnapshot, decisionId: string) {
  const records = snapshot.events;
  const decision = records.findLast(event => event.event_id === decisionId);
  if (decision?.payload.type !== "model.decision") throw Error("decision_missing");
  const requestId = decision.payload.request_event_id;
  const intent = records.findLast(event => event.payload.type === "action.intent" && event.payload.decision_event_id === decisionId);
  const events = records.filter(event => event === decision || event === intent || event.event_id === requestId ||
    (event.payload.type === "application.receipt" || event.payload.type === "action.observation") &&
    event.payload.action_event_id === intent?.event_id);
  const latestUser = records.findLast(event => event.payload.type === "user.message");
  const trustedSequence = records.findLast(event => event.payload.type === "control.notice" || event.payload.type === "user.message")?.sequence ?? -1;
  return { decisionOnly: true as const, events, latestUser, trustedSequence };
}

/** Retains essential corrections/cursors and bounded recent evidence; historical documents are discarded. */
async function history(journal: CreationJournalStore, id: TaskSessionId, conversationId?:string, snapshot?: JournalSnapshot) {
  const recovery=new CreationRecoveryTracker();
  const contextReads=new CreationContextReads();
  const workspaceReads=new WorkspaceReadLocations();
  snapshot ??= await journal.snapshot?.(id);
  const head = snapshot ? snapshot.head : await journal.readHead(id); const c = head?.continuation;
  const conversation = c?.conversation;
  const currentReview = conversation?.conversation_id === conversationId && conversation?.binding.phase !== "working"
    ? conversation?.binding : undefined;
  const required = new Set([c?.active_decision?.event_id, c?.active_action?.event_id, c?.active_request?.event_id, c?.conversation?.active_request?.event_id, c?.conversation?.active_decision?.event_id, c?.conversation?.active_action?.event_id]);
  const essential = new Map<string, Event>(); const recent = new Map<string, Event[]>();
  const operationTools = new Map<string, Command["tool"]>();
  const operationSequences = new Map<string, number>();
  let acknowledgedCatalogRevision: number | undefined;
  let pendingCatalogRequest: { id: string; revision: number } | undefined;
  let currentTool: Command["tool"] = { id: "creation.application", version: "1.0.0" };
  let essentialBytes = 0; let recentBytes = 0;
  let checkpoint: CreationContextCheckpointV1 | undefined;
  const compactionRequests = new Map<string,string>(); const failedCompactions = new Map<string,{unknown:boolean;sequence:number}>();
  let providerContextRetries=0,contextRetryPending=false;
  let rejectedContextBytes: number | undefined;
  let contextRetryStop: "provider_context_limit" | "model_request_failed" | undefined;
  let lastModelRequest: Event | undefined;
  let latestUser: Event | undefined; let trustedSequence = -1;
  let responseBeforeNextUser: Event | undefined;
  let precedingReply: Event | undefined;
  let priorReview: {id:string; start:Event; reply?:Event} | undefined;
  let planningObservation: Event | undefined;
  let outputRepair: CreationOutputRepair | undefined; let repairRequest: string | undefined; let feedbackPending = false;
  const recoveryChat = new Map<string,NonNullable<CreationTurnV2["prior_recovery_chat"]>[number]>();
  const size = (e: Event) => new TextEncoder().encode(JSON.stringify(e)).byteLength;
  await scan(journal, id, event => {
    const p = event.payload;
    if(p.type==="recovery.chat.message"){
      recoveryChat.set(event.event_id,{document_revision:event.document_revision,question:compactRecoveryChatText(p.text)});
      if(recoveryChat.size>4)recoveryChat.delete(recoveryChat.keys().next().value!);
      return;
    }
    if(p.type==="recovery.chat.reply"){
      const question=recoveryChat.get(p.message_event_id);
      if(question&&question.document_revision===event.document_revision)question.answer=compactRecoveryChatText(p.text);
      return;
    }
    // Maintenance has its own recovery chain; its failures cannot exhaust the
    // outer work or a later user conversation. Cumulative quotas remain shared.
    if(("conversation_id" in p?p.conversation_id:undefined)===conversationId)recovery.accept(event);
    else if(p.type==="user.message" || p.type==="control.notice"&&p.restart_recovery===true)recovery.clearRateLimit();
    if(p.type==="context.compaction.request")compactionRequests.set(event.event_id,p.history_digest);
    if(p.type==="context.compaction.failure"&&p.reason!=="context_changed"){const key=compactionRequests.get(p.request_event_id);if(key)failedCompactions.set(key,{unknown:p.unknown,sequence:event.sequence});}
    if(p.type==="context.compaction.completed"){
      checkpoint=p.checkpoint;contextRetryPending=false;
      for(const [key,value] of essential)if(value.sequence<=checkpoint.through_sequence&&(value.payload.type==="user.message"||value.payload.type==="control.notice")){essentialBytes-=size(value);essential.delete(key);}
      const assistants=recent.get("assistant.response")??[];const retained=assistants.filter(value=>value.sequence>checkpoint!.through_sequence);recentBytes-=assistants.filter(value=>value.sequence<=checkpoint!.through_sequence).reduce((sum,value)=>sum+size(value),0);recent.set("assistant.response",retained);
    }
    if (p.type === "user.message" || p.type === "control.notice") trustedSequence = event.sequence;
    if (p.type === "control.notice") feedbackPending = false;
    // Keep one exact question/answer pair even when the historical prefix is compacted.
    if (p.type === "conversation.start") {
      const b = p.binding;
      if (p.conversation_id === conversationId && precedingReply &&
          (precedingReply.stage !== event.stage || precedingReply.document_revision !== event.document_revision)) precedingReply = undefined;
      priorReview = currentReview && p.conversation_id !== conversationId && p.continuation_id === c?.continuation_id &&
        b.phase === currentReview.phase && b.work_digest === currentReview.work_digest && b.review_digest === currentReview.review_digest &&
        b.policy_digest === currentReview.policy_digest && b.scope_digest === currentReview.scope_digest && b.model_digest === currentReview.model_digest &&
        canonical(b.outer_action ?? null) === canonical(currentReview.outer_action ?? null) &&
        latestUser?.payload.type === "user.message" && latestUser.event_id === b.message_event_id &&
        latestUser.sequence === b.message_sequence && latestUser.sequence === trustedSequence &&
        latestUser.task_session_id === id && latestUser.stage === event.stage && latestUser.document_revision === event.document_revision &&
        !isCreationResourceMaintenance(latestUser.payload.text)
        ? {id:p.conversation_id,start:event} : undefined;
    } else if (p.type === "assistant.response") {
      responseBeforeNextUser = p.conversation_id === conversationId ? event : undefined;
      if (priorReview) {
        if (priorReview.id === p.conversation_id && p.continuation_id === c?.continuation_id &&
            event.task_session_id === id && event.stage === priorReview.start.stage &&
            event.document_revision === priorReview.start.document_revision) priorReview.reply = event;
        else priorReview = undefined;
      }
    } else if (p.type === "conversation.finish") {
      if (priorReview?.id === p.conversation_id && p.continuation_id === c?.continuation_id && p.reason === "reply") {
        responseBeforeNextUser = priorReview.reply;
      }
      priorReview = undefined;
    } else if (p.type === "control.notice" || p.type === "phase.feedback.response") {
      responseBeforeNextUser = undefined;
      priorReview = undefined;
    }
    if (("conversation_id" in p ? p.conversation_id : undefined) === conversationId) {
      if (p.type === "model.request") lastModelRequest = event;
      if (p.type === "model.retry" && p.reason === providerContextRetryReason) {
        providerContextRetries++;
        contextRetryPending = true;
        if (lastModelRequest?.event_id === p.request_event_id && lastModelRequest.payload.type === "model.request") {
          rejectedContextBytes = lastModelRequest.payload.context_measurement?.input_bytes;
        }
      }
      if (p.type === "model.decision") {
        rejectedContextBytes = undefined;
        contextRetryPending = false;
      }
      if (p.type === "model.failure" && p.context_retry_stop) contextRetryStop = p.context_retry_stop;
    }
    if (p.type === "user.message" || p.type === "control.notice" && p.restart_recovery === true) {
      contextReads.clear();providerContextRetries=0;contextRetryPending=false;rejectedContextBytes=undefined;contextRetryStop=undefined;
      if(p.type === "user.message"){
        latestUser = event;planningObservation = undefined;
        const candidate = responseBeforeNextUser;
        const prior = candidate?.payload;
        precedingReply = prior?.type === "assistant.response" && candidate?.stage === event.stage &&
          (prior.conversation_id === conversationId ||
            currentReview?.message_event_id === event.event_id && currentReview.message_sequence === event.sequence &&
            candidate.document_revision === event.document_revision && !isCreationResourceMaintenance(p.text))
          ? candidate : undefined;
        responseBeforeNextUser = undefined;
        priorReview = undefined;
      }
      outputRepair = undefined; repairRequest = undefined; feedbackPending = false;
    }
    if((p.type === "planning.observation" || p.type === "planning.preflight") && p.user_message_event_id === latestUser?.event_id) planningObservation = event;
    if (p.type === "model.retry" && p.output_repair && p.output_repair.message_event_id === latestUser?.event_id) { outputRepair = p.output_repair; feedbackPending = true; repairRequest = undefined; }
    if (p.type === "model.request" && feedbackPending) repairRequest = event.event_id;
    if ((p.type === "model.decision" || p.type === "model.failure") && p.request_event_id === repairRequest) feedbackPending = false;
    // A committed work revision/review ends this recovery episode. A later
    // invalid proposal gets its own bounded correction; reads, ordinary notices and
    // restarts cannot reset the cap or any cumulative execution budget.
    if(p.type==="application.receipt"&&("conversation_id" in p?p.conversation_id:undefined)===conversationId){outputRepair=undefined;repairRequest=undefined;feedbackPending=false;}
    if (p.type === "model.request") pendingCatalogRequest = { id: event.event_id, revision: p.resource_catalog.through_revision };
    workspaceReads.accept(event);
    if (p.type === "model.decision" && p.request_event_id === pendingCatalogRequest?.id) acknowledgedCatalogRevision = pendingCatalogRequest.revision;
    if (p.type === "model.decision") currentTool = p.decision.type === "command" ? p.decision.tool : { id: "creation.application", version: "1.0.0" };
    if (p.type === "action.intent") { operationTools.set(p.operation_id, currentTool); operationSequences.set(p.operation_id, event.sequence); }
    if(p.type==="action.observation"||p.type==="action.reconciliation"){
      const tool=operationTools.get(p.operation_id);
      if(tool)contextReads.accept({operation_id:p.operation_id,tool,status:p.status,output:p.output,source_event:{event_id:event.event_id,sequence:event.sequence,timestamp:event.timestamp,action_sequence:operationSequences.get(p.operation_id)!}});
    }
    if (operationTools.size > 128) {
      const retained = new Set([...essential.values(), ...(recent.get("action.observation") ?? []), ...(recent.get("action.reconciliation") ?? [])].flatMap(e => e.payload.type === "action.observation" || e.payload.type === "action.reconciliation" ? [e.payload.operation_id] : []));
      for (const operationId of operationTools.keys()) if (!retained.has(operationId) && operationId !== (p.type === "action.intent" ? p.operation_id : "")) { operationTools.delete(operationId); operationSequences.delete(operationId); }
    }
    const observationKey = p.type === "action.observation" || p.type === "action.reconciliation" ? `observation:${p.operation_id}` : event.event_id;
    const superseded = essential.get(observationKey);
    if (superseded) { essentialBytes -= size(superseded); essential.delete(observationKey); }
    if (p.type === "user.message" || p.type === "control.notice" || required.has(event.event_id) || (p.type === "action.observation" || p.type === "action.reconciliation") && p.status !== "succeeded") {
      essential.set(observationKey, event); essentialBytes += size(event);
      if (essentialBytes > 8 * 1024 * 1024) throw new Error("context_limit");
      return;
    }
    const limit = p.type === "assistant.response" ? 8 : p.type === "model.request" ? 1 :
      p.type === "action.intent" || p.type === "action.observation" || p.type === "action.reconciliation" || p.type === "application.receipt" ? 64 : 0;
    if (!limit) return;
    const group = recent.get(p.type) ?? []; group.push(event); recentBytes += size(event);
    if (group.length > limit) recentBytes -= size(group.shift()!);
    recent.set(p.type, group);
    while (recentBytes > 4 * 1024 * 1024) {
      const oldest = [...recent.values()].filter(g => g.length).sort((a,b) => a[0]!.sequence - b[0]!.sequence)[0]!;
      recentBytes -= size(oldest.shift()!);
    }
  }, snapshot);
  return { snapshotHead: snapshot?.head, events: [...essential.values(), ...[...recent.values()].flat()].sort((a,b) => a.sequence - b.sequence), operationTools, operationSequences, workspaceReads, acknowledgedCatalogRevision, latestUser, precedingReply, planningObservation, trustedSequence, outputRepair, feedbackPending, checkpoint, failedCompactions, providerContextRetries, contextRetryPending,rejectedContextBytes,contextRetryStop,recovery,contextReadObservations:contextReads.observations(),priorRecoveryChat:[...recoveryChat.values()] };
}
/** Used inside the trusted deterministic-media adapter, never accepts a replacement model payload. */
export async function resolveCreationOperationPayload(journal: CreationJournalStore, sessions: CreationSessionService, taskSessionId: TaskSessionId, operationId: string) {
  const state = await sessions.get(taskSessionId);
  const operation = state?.operations.find(op => op.id === operationId);
  if (!state || !operation) throw new Error("operation_payload_missing");
  const document = await sessions.store.getDocument(taskSessionId, operation.document_revision);
  if (!document || canonical(document.resource_bindings) !== canonical(operation.resource_versions)) throw new Error("operation_payload_mismatch");
  const snapshot = await journal.snapshot?.(taskSessionId);
  const find = (predicate: (event: Event) => boolean) => snapshot ? snapshot.events.findLast(predicate) : findEvent(journal, taskSessionId, predicate);
  const action = await find(e => e.payload.type === "action.intent" && e.payload.operation_id === operation.id);
  if (!action || action.payload.type !== "action.intent") throw new Error("operation_payload_missing");
  const decisionId = action.payload.decision_event_id;
  const decision = await find(e => e.event_id === decisionId);
  if (!decision || decision.payload.type !== "model.decision" || decision.payload.decision.type !== "command" ||
      action.document_revision !== operation.document_revision || decision.document_revision !== operation.document_revision ||
      action.stage !== operation.stage || decision.stage !== operation.stage ||
      await digest(decision.payload.decision.input) !== (operation.command_input_digest ?? operation.input_digest)) throw new Error("operation_payload_mismatch");
  return { command: parseCreationDecision(decision.payload.decision) as Command, operation, document };
}

export class CreationRunner {
  readonly #d: CreationRunnerDependencies;
  constructor(dependencies: CreationRunnerDependencies) {
    if(dependencies.maxNoProgressRetries!==undefined&&(!Number.isInteger(dependencies.maxNoProgressRetries)||dependencies.maxNoProgressRetries<0||dependencies.maxNoProgressRetries>10))throw Error("invalid_creation_recovery_policy");
    this.#d = dependencies;
  }
  private async state(id: TaskSessionId): Promise<CreationStateV2> {
    const state = await this.#d.sessions.get(id); if (!state) throw new Error("creation_session_missing"); return state;
  }
  private async requireReview(
    state: CreationStateV2, sourceId: string, mode: "interactive" | "plan_review",
    journalRevision: number, signal: AbortSignal,
  ) {
    const id = state.session.task_session_id;
    const operation_id = "workflow_" + await digest([id, sourceId]);
    if ((await this.#d.journal.readHead(id))?.revision !== journalRevision)
      throw Error("creation_selection_context_changed");
    signal.throwIfAborted();
    // Leave publication admission with the session store's original writer.
    await this.#d.sessions.setPolicy({
      task_session_id:id, operation_id,
      expected_revision:state.revision,
      execution_policy:mode === "plan_review"
        ? {schema_version:1, mode, approved_plan_revision:null}
        : {schema_version:1, mode},
    });
  }
  private async append(id: TaskSessionId, payload: Event["payload"], binding?: Pick<Event,"document_revision"|"stage">, eventId?: string, conversationId?: string, checkedHead?: CreationJournalHeadV2) {
    const head = checkedHead ?? await this.#d.journal.readHead(id);
    // Observations and settlements must refer to their original decision, even
    // if the user edits the current session while an operation is in flight.
    if (!binding) {
      const state = await this.state(id);
      binding = { document_revision: state.document.revision, stage: state.session.current_stage };
    }
    return this.#d.journal.append(creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id,
      event_id: eventId ?? crypto.randomUUID(), sequence: head?.event_count ?? 0,
      timestamp: this.#d.clock.now().toISOString(), document_revision: binding.document_revision,
      stage: binding.stage, payload: conversationId ? {...payload, conversation_id:conversationId} : payload }), head?.revision ?? null);
  }
  async message(input: { task_session_id: TaskSessionId; event_id: string; text: string }): Promise<void> {
    const previous = await findEvent(this.#d.journal, input.task_session_id, e => e.event_id === input.event_id);
    if (previous) {
      if (previous.payload.type !== "user.message" || previous.payload.text !== input.text) throw new Error("journal_id_conflict");
      return;
    }
    await this.append(input.task_session_id, { type: "user.message", text: input.text }, undefined, input.event_id);
  }
  private async previews(id: TaskSessionId, refs: unknown[], signal?: AbortSignal): Promise<ArtifactRef[]> {
    const result: ArtifactRef[] = [];
    for (const raw of refs) {
      signal?.throwIfAborted();
      const ref = artifactRefSchema.parse(raw);
      const verified = artifactRefSchema.parse(await this.#d.artifacts.verify(id, ref));
      signal?.throwIfAborted();
      if (canonical(ref) !== canonical(verified)) throw new Error("preview_identity_mismatch");
      result.push(verified);
    }
    return result;
  }
  private async response(id: TaskSessionId, continuationId: string, event: Event, events: Event[], conversationId?: string) {
    if (event.payload.type !== "model.decision") throw new Error("decision_missing");
    const decision = event.payload.decision;
    let refs: unknown[] = [];
    const intent = events.find(e => e.payload.type === "action.intent" && e.payload.decision_event_id === event.event_id);
    const observation = intent && events.findLast(e => e.payload.type === "action.observation" && e.payload.action_event_id === intent.event_id);
    if (observation?.payload.type === "action.observation" && observation.payload.status === "succeeded") {
      if (decision.type === "submit_review") {
        const document = await this.#d.sessions.store.getDocument(id, decision.document_revision);
        refs = decision.artifacts.map(ref => document?.artifacts.find(a => a.id === ref.id && a.revision === ref.revision)?.content).filter(ref => typeof ref === "object");
      } else if (observation.payload.output && typeof observation.payload.output === "object" && !Array.isArray(observation.payload.output) && Array.isArray(observation.payload.output.artifacts)) {
        refs = observation.payload.output.artifacts;
      }
    }
    const verified_previews = await this.previews(id, refs.slice(0, 32));
    await this.append(id, { type: "assistant.response", continuation_id: continuationId, decision_event_id: event.event_id,
      text: observation?.payload.type === "action.observation" && observation.payload.status === "failed" ? `Action failed: ${JSON.stringify(observation.payload.output)}` : decision.assistant_message, verified_previews }, event, undefined, conversationId);
  }
  /** Fresh trusted admission after preparation; owner services call it at their commit boundary. */
  private async admitAction(input: ExecutionInput, decisionEvent: Event, action: Event, expectedRevision: number) {
    if (decisionEvent.payload.type !== "model.decision" || action.payload.type !== "action.intent") throw new Error("action_missing");
    input.signal.throwIfAborted();
    const decision = decisionEvent.payload.decision;
    const metadata = decision.type === "command" ? this.#d.registry.snapshot().find(c => c.id === decision.tool.id && c.version === decision.tool.version) : undefined;

    const key = metadata?.idempotency === "keyed" ? await digest({ task_session_id: input.task_session_id, operation_id: action.payload.operation_id }) : undefined;
    const before = await this.state(input.task_session_id);
    const context = await this.#d.authorization.resolve(before, input.signal, decision.type === "command" ? { kind: "command", phase: "dispatch", operation_id: action.payload.operation_id, tool: decision.tool } : { kind: "context" });
    let latestFeedback: Extract<Event["payload"], { type: "user.message" }> | undefined;
    let requestSequence = -1;
    let trustedSequence = -1;
    let scannedCount = 0;
    const requestId = decisionEvent.payload.request_event_id;
    // Take a fresh snapshot after the grant and session reads. A prior loop's
    // snapshot cannot authorize a commit, even if the document revision matches.
    const current = this.#d.journal.snapshot ? await this.state(input.task_session_id) : undefined;
    const snapshot = await this.#d.journal.snapshot?.(input.task_session_id);
    await scan(this.#d.journal, input.task_session_id, event => {
      scannedCount = event.sequence + 1;
      if (event.event_id === requestId) requestSequence = event.sequence;
      if (event.payload.type === "user.message" || event.payload.type === "control.notice") {
        trustedSequence = event.sequence;
        latestFeedback = event.payload.type === "user.message" ? event.payload : undefined;
      }
    }, snapshot);
    const state = current ?? await this.state(input.task_session_id);
    const head = snapshot ? snapshot.head : await this.#d.journal.readHead(input.task_session_id);
    const continuation = head?.continuation;
    const lane = input.conversation_id ? continuation?.conversation : continuation;
    if ((!input.conversation_id && continuation?.status !== "active") || continuation?.continuation_id !== input.continuation_id ||
        input.conversation_id && continuation.conversation?.conversation_id !== input.conversation_id ||
        lane?.active_action?.event_id !== action.event_id || lane.active_action.operation_id !== action.payload.operation_id ||
        lane.active_decision?.event_id !== decisionEvent.event_id) throw new CreationActionAdmissionError("action_not_owned");
    if (head?.event_count !== scannedCount || requestSequence < 0 || trustedSequence > requestSequence ||
        before.revision !== expectedRevision || state.revision !== expectedRevision || state.document.revision !== action.document_revision ||
        state.session.current_stage !== action.stage || (!input.conversation_id && state.session.phase !== "working")) throw new CreationActionAdmissionError("stale_candidate");
    if(input.conversation_id) {
      const binding=continuation!.conversation!.binding;
      const quiescentWorking=binding.phase==="working"&&["active","yielded"].includes(continuation!.status)&&
        !continuation!.active_action&&!continuation!.active_request&&!continuation!.active_decision&&!continuation!.active_compaction&&!continuation!.phase_feedback;
      if (this.#d.conversationModelDigest !== binding.model_digest || await digest(state.document) !== binding.work_digest ||
          await digest({scope:state.session.scope,project_id:state.session.project_id??null}) !== binding.scope_digest ||
          await digest(state.session.pending_review??null) !== binding.review_digest || await digest(state.session.execution_policy) !== binding.policy_digest ||
          state.revision !== binding.state_revision+(state.model_calls?.length??0)-(binding.model_call_count??0)+(state.tool_calls?.length??0)-(binding.tool_call_count??0) || state.session.phase !== binding.phase ||
          !(decision.type === "command" && metadata && metadata.side_effect !== "external-cost" || decision.type === "revise_document" && (binding.phase === "awaiting_review" && !continuation!.active_action || quiescentWorking))) throw new CreationActionAdmissionError("stale_candidate");
    }
    input.signal.throwIfAborted();
    const request: AgentCommandRequestV1 | undefined = decision.type === "command" ? this.#d.registry.authorize({
      schema_version: 1, command_id: `cmd_${action.event_id.replaceAll("-", "")}`, task_id: context.task.id,
      command: decision.tool, input: decision.input, ...(key ? { idempotency_key: key } : {}),
    }, { ...context, signal: AbortSignal.any([context.signal, input.signal]) }) : undefined;
    return { state, context: { ...context, signal: AbortSignal.any([context.signal, input.signal]) }, request, latestFeedback };
  }
  private async act(input: ExecutionInput, decisionEvent: Event, action: Event, recovering: boolean): Promise<AgentCommandReconciliation> {
    if (decisionEvent.payload.type !== "model.decision" || action.payload.type !== "action.intent") throw new Error("action_missing");
    const decision = decisionEvent.payload.decision;
    const operation_id = action.payload.operation_id;
    const state = await this.state(input.task_session_id);
    const receipt = state.receipts.find(r => r.operation_id === operation_id);
    if (receipt) return { status: "succeeded", output: { receipt_revision: receipt.revision } };
    const existing = state.operations.find(o => o.id === operation_id);
    const observeOperation = async (expectedRevision: number) => {
      const op = await this.#d.operations.execute({ task_session_id: input.task_session_id, operation_id, expected_revision: expectedRevision }, async () => {
        await resolveCreationOperationPayload(this.#d.journal, this.#d.sessions, input.task_session_id, operation_id);
        await this.admitAction(input, decisionEvent, action, expectedRevision);
      });
      if(op.status==="succeeded"&&decision.type==="command"&&decision.tool.id==="creation.asset.analyze"){if(!this.#d.generation.project)throw Error("analysis_projection_unavailable");return {status:"succeeded" as const,output:await this.#d.generation.project(operation_id)};}
      const followup=["succeeded","failed"].includes(op.status)?await this.#d.generation.settled?.(operation_id,input.signal):undefined;
      return { status: op.status === "prepared" || op.status === "dispatched" ? "unknown" as const : op.status === "cancelled" ? "failed" as const : op.status, output: followup===undefined?op.outcome??{status:op.status}:{...(op.outcome??{status:op.status}),continuity_assessment:boundedOutput(followup)} };
    };
    if (existing) {
      if (existing.status !== "prepared") {
        // Submitted work reconciles against its original payload even after intent changes.
        await resolveCreationOperationPayload(this.#d.journal, this.#d.sessions, input.task_session_id, existing.id);
      }
      return observeOperation((await this.state(input.task_session_id)).revision);
    }
    const metadata = decision.type === "command" ? this.#d.registry.snapshot().find(c => c.id === decision.tool.id && c.version === decision.tool.version) : undefined;
    if(decision.type==="command"&&recovering&&metadata?.idempotency==="safe"&&metadata.side_effect==="local-read"&&metadata.has_read_only_lookup){
      const context=await this.#d.authorization.resolve(state,input.signal,{kind:"command",phase:"lookup",operation_id,tool:decision.tool});
      const originalRequest={schema_version:1 as const,command_id:`cmd_${action.event_id.replaceAll("-","")}`,task_id:context.task.id,command:decision.tool,input:decision.input};
      const observation=await this.#d.registry.lookupCreation(originalRequest,{...context,signal:AbortSignal.any([context.signal,input.signal])});
      if(observation!==undefined)return observation;
    }
    if (decision.type === "command" && recovering && metadata?.idempotency === "keyed" && metadata.side_effect !== "external-cost") {
      // Durable owner lookup is not a new mutation admission. Never turn a stale receipt into a resubmit.
      const idempotency_key = await digest({ task_session_id: input.task_session_id, operation_id });
      if (metadata.has_read_only_lookup) {
        const context = await this.#d.authorization.resolve(state, input.signal, { kind: "command", phase: "lookup", operation_id, tool: decision.tool });
        const originalRequest={ schema_version: 1 as const, command_id: `cmd_${action.event_id.replaceAll("-", "")}`,
          task_id: context.task.id, command: decision.tool, input: decision.input, idempotency_key };
        const originalContext={ ...context, signal: AbortSignal.any([context.signal, input.signal]) };
        const receipt = await this.#d.registry.lookupCreation(originalRequest,originalContext);
        if (receipt?.status === "unknown" && ["workspace.import", "creation.source.adopt"].includes(decision.tool.id)) {
          // Local source owners may finish the exact reserved, digest-keyed snapshot under the original grant.
          return this.#d.registry.executeCreation(originalRequest, originalContext, true);
        }
        if (receipt !== undefined) return receipt;
        // This restricted hook can only seal a no-effect failure, not renew a
        // dispatch/time grant or invoke the general repairing reconciliation path.
        const rejected=await this.#d.registry.settlePreflightCreation(originalRequest,originalContext);
        if(rejected)return rejected;
      }
      // Missing original proof requires the normal fresh admission/deadline. The
      // legacy reconciliation callback may repair state and is not a read-only lookup.

    }
    if(input.conversation_id && recovering) return {status:"unknown",output:{reason:"conversation_original_lookup_unavailable"}};
    const admission = await this.admitAction(input, decisionEvent, action, state.revision);
    let signal = admission.context.signal;
    const beforeCommit = async () => {
      signal.throwIfAborted();
      const current = await this.admitAction(input, decisionEvent, action, state.revision);
      signal = AbortSignal.any([signal, current.context.signal]);
      signal.throwIfAborted();
    };
    if (decision.type === "command") {
      if (metadata?.side_effect !== "external-cost") return this.#d.registry.executeCreation(admission.request!, admission.context, recovering);
      const pinned = await this.#d.generation.prepare(decision, admission.state, {operation_id, continuation_id: input.continuation_id, action, decision: decisionEvent});
      await beforeCommit();
      if (pinned.command_input_digest !== undefined && pinned.command_input_digest !== await digest(decision.input)) throw Error("generation_command_identity_mismatch");
      await beforeCommit();
      await this.#d.operations.prepare({ ...pinned, task_session_id: input.task_session_id, operation_id, expected_revision: state.revision,
        stage: action.stage, document_revision: action.document_revision, resource_versions: admission.state.document.resource_bindings }, beforeCommit);
      return observeOperation((await this.state(input.task_session_id)).revision);
    }
    const command = { task_session_id: input.task_session_id, operation_id, expected_revision: state.revision };
    if (decision.type === "revise_document") {
      if (admission.latestFeedback && admission.state.document.work_kind === "video" && decision.document.work_kind === "video") {
        const focus = await feedbackFocusForState(admission.state, admission.latestFeedback, this.#d.sessions.store);
        assertFocusedFeedbackRevision(admission.state.document, decision.document, focus);
      }
      // The artifact batch is read-only. Verify each identity and observe revocation
      // between reads, then re-admit the complete proposal at the owning store's CAS.
      const beforeRevision = async () => {
        await beforeCommit();
        await this.#d.resources.validateDocument?.(admission.state, decision.document, signal);
        await beforeCommit();
      };
      await beforeRevision();
      await this.previews(input.task_session_id, decision.document.artifacts.map(a => a.content).filter(ref => typeof ref === "object"), signal);
      const result = await this.#d.sessions.reviseDocument({ ...command, document: decision.document }, beforeRevision);
      return { status: "succeeded", output: { receipt_revision: result.revision } };
    }
    if (decision.type === "submit_review") {
      const required=await this.#d.generation.reviewCheck?.(admission.state,decision.stage,input.signal);
      await beforeCommit();
      if(required)return {status:"failed",output:{reason:"creation_continuity_analysis_required",required_action:{tool:{id:"creation.asset.analyze",version:"1.0.0"},input:{schema_version:2,...required,artifact:artifactRefSchema.parse(required.artifact),mode:"video",question:"Check declared continuity across shots: identity and apparent age, clothing, scene and art style."}}}};
      await this.previews(input.task_session_id, decision.artifacts.map(ref => state.document.artifacts.find(a => a.id === ref.id && a.revision === ref.revision)?.content).filter(ref => typeof ref === "object"), signal);
      const result = await this.#d.sessions.submitReview({ ...command, stage: decision.stage, document_revision: decision.document_revision, artifacts: decision.artifacts, summary: decision.summary }, beforeCommit);
      return { status: "succeeded", output: { receipt_revision: result.revision } };
    }
    throw new Error("invalid_action");
  }
  private async compactHistory(input: ExecutionInput, state: CreationStateV2, head: CreationJournalHeadV2, retained: Awaited<ReturnType<typeof history>>, recentUserLimit=8): Promise<"compacted"|"changed"|"unavailable"|"unknown"|"failed"|"rate_limited"> {
    if(!this.#d.decisions.summarizeContext)return "unavailable";
    if(head.continuation?.unknown_compaction)return "unknown";
    const messages=retained.events.filter(e=>e.payload.type==="user.message");
    const boundary=messages.slice(-recentUserLimit)[0]?.sequence??-1;
    const entries:import("@onepix/agent-contracts").CreationContextCompactionInputV1["entries"]=[];
    let bytes=new TextEncoder().encode(JSON.stringify(retained.checkpoint??null)).byteLength;
    for(const event of retained.events){
      if(event.sequence>=boundary||event.sequence<=(retained.checkpoint?.through_sequence??-1))continue;
      const p=event.payload;if(p.type!=="user.message"&&p.type!=="control.notice"&&p.type!=="assistant.response")continue;
      const entry={event_id:event.event_id,sequence:event.sequence,role:p.type==="assistant.response"?"assistant" as const:p.type==="control.notice"?"control" as const:"user" as const,text:p.text};
      const length=new TextEncoder().encode(JSON.stringify(entry)).byteLength;
      if(entries.length===128||bytes+length>128*1024)break;
      entries.push(entry);bytes+=length;
    }
    if(!entries.length)return "unavailable";
    const projectInput=()=>creationContextCompactionInputSchema.parse({schema_version:1,task_session_id:input.task_session_id,...(retained.checkpoint?{previous_checkpoint:retained.checkpoint}:{}),entries});
    let modelInput=projectInput();
    // A summary is a model request too: fit complete historical entries to its
    // actual pinned window before reserving any model/time allowance.
    while(this.#d.decisions.measureCompaction){
      await recoverySleep(0,input.signal);
      if(this.#d.decisions.measureCompaction(modelInput).fits)break;
      entries.pop();if(!entries.length)return "unavailable";
      modelInput=projectInput();
    }
    const history_digest=await digest(modelInput),through_sequence=entries.at(-1)!.sequence,source_count=(retained.checkpoint?.source_count??0)+entries.length;
    // Keep exact high-risk requirements outside the model's lossy summary. These are
    // historical quotes only, never original-message evidence for resource mutations.
    const quoted=new Map((retained.checkpoint?.quoted_constraints??[]).map(quote=>[quote.text,quote]));
    const requirement=/\b(?:must|never|without|keep|preserve|cannot|can't|don't|do not|no|not)\b|禁止|不得|不许|不要|不能|必须|务必|保留|保持|锁定|不变|无需|无(?:字幕|配音|音乐|旁白|标题)/iu;
    for(const entry of entries){if(entry.role!=="user")continue;
      for(const match of entry.text.matchAll(/[^。！？.!?;；\n]+[。！？.!?;；\n]?/gu)){
        if(!requirement.test(match[0]))continue;
        quoted.set(match[0],{event_id:entry.event_id,sequence:entry.sequence,offset:new TextEncoder().encode(entry.text.slice(0,match.index)).byteLength,text:match[0]});
      }
    }
    const quoted_constraints=[...quoted.values()].sort((a,b)=>a.sequence-b.sequence||a.offset-b.offset);
    if(!creationContextCheckpointSchema.safeParse({schema_version:1,through_sequence,history_digest,source_count,quoted_constraints,summary:{schema_version:1,goal:"",requirements:[],decisions:[],open_items:[],next_steps:[]}}).success)return "unavailable";
    const failed=retained.failedCompactions.get(history_digest);
    if(failed){
      if(failed.unknown)return "unknown";
      const explicit=input.context_retry,grant=explicit&&retained.events.find(event=>event.event_id===explicit.event_id&&event.payload.type===explicit.type&&"text" in event.payload&&event.payload.text===explicit.text&&event.document_revision===state.document.revision&&event.stage===state.session.current_stage);
      if((retained.latestUser?.sequence??-1)<=failed.sequence&&(grant?.sequence??-1)<=failed.sequence)return "failed";
    }
    const run={continuation_id:input.continuation_id,...(input.conversation_id?{conversation_id:input.conversation_id}:{})};
    const reserved=await this.#d.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:input.task_session_id,event_id:crypto.randomUUID(),sequence:head.event_count,timestamp:this.#d.clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,
      payload:{type:"context.compaction.request",...run,through_sequence,history_digest,source_count}}),head.revision);
    if(!reserved.appended)return "changed";
    const request=reserved.event;let timing:Awaited<ReturnType<CreationRunner["reserveTime"]>>,settled=false,received=false,invoked=false;
    const settle=async()=>{if(settled)return undefined;const result=await timing?.settle();settled=true;return result;};
    try{
      timing=await this.reserveTime(input,request,"model");
      invoked=true;const output=await this.#d.decisions.summarizeContext(modelInput,{signal:timing?.signal??input.signal});received=true;
      const parsedSummary=creationContextSummarySchema.safeParse(output);
      if(!parsedSummary.success){
        await settle();
        await this.append(input.task_session_id,{type:"context.compaction.failure",...run,request_event_id:request.event_id,unknown:false,reason:"invalid_summary"},request);
        return "failed";
      }
      const summary=parsedSummary.data;
      const latest=await this.state(input.task_session_id),latestHistory=await history(this.#d.journal,input.task_session_id,input.conversation_id);
      const currentHead=latestHistory.snapshotHead??await this.#d.journal.readHead(input.task_session_id),continuation=currentHead?.continuation,lane=input.conversation_id?continuation?.conversation:continuation;
      const stable=!input.signal.aborted&&continuation?.status!=="cancelled"&&lane?.active_compaction?.event_id===request.event_id&&latestHistory.trustedSequence===retained.trustedSequence&&canonical(outputContext(latest))===canonical(outputContext(state))&&canonical(latest.session.pending_review??null)===canonical(state.session.pending_review??null)&&canonical(latest.session.confirmations)===canonical(state.session.confirmations);
      if(!stable){
        if(lane?.active_compaction?.event_id===request.event_id){await settle();await this.append(input.task_session_id,{type:"context.compaction.failure",...run,request_event_id:request.event_id,unknown:false,reason:input.signal.aborted?"cancelled":"context_changed"},request);}
        return "changed";
      }
      const settlement=await settle();
      const afterTime=settlement?.head??currentHead!;
      // Session edits need not append a journal event. Recheck both stores and the
      // original host authority after settling time; retain the precheck head for CAS.
      await this.#d.authorization.resolve(await this.state(input.task_session_id),input.signal,{kind:"context"});
      const finalHistory=await history(this.#d.journal,input.task_session_id,input.conversation_id),finalState=await this.state(input.task_session_id);
      if(input.signal.aborted||finalHistory.trustedSequence!==retained.trustedSequence||canonical(outputContext(finalState))!==canonical(outputContext(state))||canonical(finalState.session.pending_review??null)!==canonical(state.session.pending_review??null)||canonical(finalState.session.confirmations)!==canonical(state.session.confirmations)){
        await this.append(input.task_session_id,{type:"context.compaction.failure",...run,request_event_id:request.event_id,unknown:false,reason:input.signal.aborted?"cancelled":"context_changed"},request);
        return "changed";
      }
      const result=await this.#d.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:input.task_session_id,event_id:crypto.randomUUID(),sequence:afterTime!.event_count,timestamp:this.#d.clock.now().toISOString(),document_revision:request.document_revision,stage:request.stage,
        payload:{type:"context.compaction.completed",...run,request_event_id:request.event_id,checkpoint:{schema_version:1,through_sequence,history_digest,source_count,quoted_constraints,summary}}}),afterTime!.revision);
      return result.appended?"compacted":"changed";
    }catch(error){
      try{this.#d.recordFailure?.(error,"compaction");}catch{/* Observation only. */}
      const current=await this.#d.journal.readHead(input.task_session_id),lane=input.conversation_id?current?.continuation?.conversation:current?.continuation;
      const known=!invoked||received||error instanceof ProviderOperationError&&["CONFIG_INVALID","CAPABILITY_UNAVAILABLE","AUTHENTICATION_FAILED","PERMISSION_DENIED","RATE_LIMITED","QUOTA_EXCEEDED","UPSTREAM_REJECTED","OUTPUT_INVALID","OUTPUT_REJECTED"].includes(error.failure.code)||error instanceof CreationSessionError;
      if(lane?.active_compaction?.event_id===request.event_id){
        if(known)await settle();
        const limit = !received && error instanceof ProviderOperationError && error.failure.code==="RATE_LIMITED"
          ? modelRateLimit({failure:error.failure,modelId:this.#d.modelId,policy:this.#d.rateLimitPolicy,
            canRetry:false,attempt:1,inputTokens:0,now:this.#d.clock.now()}) : undefined;
        await this.append(input.task_session_id,{type:"context.compaction.failure",...run,request_event_id:request.event_id,unknown:!known,reason:received?"context_changed":error instanceof CreationSessionError?"budget_exhausted":
          error instanceof ProviderOperationError && error.failure.code==="OUTPUT_INVALID"?"invalid_summary":"request_failed",
          ...(limit?.outcome==="paused" ? {rate_limit:limit} : {}),
          ...(error instanceof ProviderOperationError && {provider_code:error.failure.code,provider_phase:error.failure.phase})},request);
        if (limit) return "rate_limited";
      }
      return received?"changed":known?"failed":"unknown";
    }
  }
  private async reserveTime(input:ExecutionInput,call:Event,kind:"model"|"tool",checkedHead?:CreationJournalHeadV2) {
    const head = checkedHead ?? await this.#d.journal.readHead(input.task_session_id);
    const c=head!.continuation!,time=c.execution_time;
    if(!time)return undefined;
    if(time.reservations.some(item=>item.call_event_id===call.event_id))throw Error("original_time_reservation_required");
    const reserved_ms=time.policy.max_active_ms===null?time.policy.max_dispatch_ms:Math.min(time.policy.max_dispatch_ms,time.policy.max_active_ms-time.charged_ms);
    if(reserved_ms<=0)throw Error("active_time_budget_exhausted");
    await this.append(input.task_session_id,{type:"execution.time.reserve",continuation_id:c.continuation_id,call_event_id:call.event_id,kind,reserved_ms},call,undefined,input.conversation_id,head);
    const now=()=>this.#d.activeTimeClock?.now()??performance.now(),started=now();
    return {signal:AbortSignal.any([input.signal,AbortSignal.timeout(reserved_ms)]),settle:(elapsed_ms?:number)=>this.append(input.task_session_id,{type:"execution.time.settle",continuation_id:c.continuation_id,call_event_id:call.event_id,elapsed_ms:Math.min(reserved_ms,Math.max(0,Math.ceil(elapsed_ms??now()-started)))},call,undefined,input.conversation_id)};
  }
  // Only the sender which has not yet dispatched may close this request. A
  // concurrent reservation is evidence that dispatch cannot be ruled out.
  private async closeChangedModelRequest(input: ExecutionInput, request: Event): Promise<CreationRunResult | undefined> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const head = await this.#d.journal.readHead(input.task_session_id);
      const current = head?.continuation;
      if (!current || current.continuation_id !== input.continuation_id)
        return { status: "blocked", reason: "active_continuation" };
      const lane = input.conversation_id ? current.conversation : current;
      if (lane?.active_request?.event_id !== request.event_id ||
          (input.conversation_id && current.conversation?.conversation_id !== input.conversation_id))
        return current.status === "cancelled" ? { status: "cancelled", reason: "cancelled" }
          : { status: "blocked", reason: "active_continuation" };
      if (current.execution_time?.reservations.some(r => r.call_event_id === request.event_id))
        return { status: "unknown", reason: "model_reply_unknown" };
      try {
        await this.append(input.task_session_id, { type: "model.failure", continuation_id: current.continuation_id,
          request_event_id: request.event_id, message: "Context changed before model invocation" },
          request, undefined, input.conversation_id, head);
        return;
      } catch (error) {
        if (!(error instanceof CreationJournalError && error.code === "journal_conflict")) throw error;
      }
    }
    throw new CreationJournalError("journal_conflict");
  }
  private async cancelledActionOutcome(input:ExecutionInput,decision:Event,action:Event,outcome:AgentCommandReconciliation):Promise<CreationRunResult|undefined> {
    const head=await this.#d.journal.readHead(input.task_session_id),cursor=head?.continuation;
    if(input.conversation_id||cursor?.status!=="cancelled"||cursor.continuation_id!==input.continuation_id||action.payload.type!=="action.intent")return;
    const operationId=action.payload.operation_id;
    const state=await this.state(input.task_session_id),operation=state.operations.find(value=>value.id===operationId);
    const ledgerTerminal=operation&&["succeeded","failed","cancelled"].includes(operation.status)&&["succeeded","failed"].includes(operation.outcome?.status??"")&&!operation.provider_calls?.some(call=>["unknown","dispatched"].includes(call.status));
    let terminal=outcome.status==="succeeded"||outcome.status==="failed"&&ledgerTerminal?outcome:undefined;
    if(!terminal&&!input.signal.aborted)terminal=await this.#d.lookupCancelledAction?.(action,decision,input.signal);
    if(terminal?.status==="succeeded"||terminal?.status==="failed"){
      await this.append(input.task_session_id,{type:"action.reconciliation",continuation_id:input.continuation_id,action_event_id:action.event_id,decision_event_id:action.payload.decision_event_id,operation_id:action.payload.operation_id,status:terminal.status,output:boundedOutput(terminal.output)},action);
      return {status:"cancelled",reason:"cancelled"};
    }
    return {status:"cancelled",reason:"reconciliation_pending"};
  }
  private async ownsConversationRevision(state:CreationStateV2,lane:NonNullable<NonNullable<CreationJournalHeadV2["continuation"]>["conversation"]>):Promise<boolean>{
    if(!["awaiting_review","working"].includes(lane.binding.phase)||state.session.phase!=="working")return false;
    const decisions=new Set<string>();let committed=false;
    await scan(this.#d.journal,state.session.task_session_id,event=>{
      const p=event.payload;if(!("conversation_id" in p)||p.conversation_id!==lane.conversation_id)return;
      if(p.type==="model.decision"&&p.decision.type==="revise_document"&&event.stage===state.session.current_stage&&canonical(p.decision.document)===canonical(state.document))decisions.add(event.event_id);
      // The state CAS is authoritative even if publication of its journal receipt was interrupted.
      if(p.type==="action.intent"&&decisions.has(p.decision_event_id)&&state.receipts.some(receipt=>receipt.operation_id===p.operation_id&&(lane.revision_receipt===undefined||receipt.revision===lane.revision_receipt)))committed=true;
    });
    return committed;
  }
  private async finishConversationRevision(input:CreationRunInput,lane:NonNullable<NonNullable<CreationJournalHeadV2["continuation"]>["conversation"]>):Promise<void>{
    const resumeReview=lane.binding.phase==="awaiting_review";
    await this.append(input.task_session_id,{type:"conversation.finish",continuation_id:input.continuation_id,conversation_id:lane.conversation_id,reason:"document_revised",...(resumeReview?{resume_work:true as const}:{})});
    // Working conversations retain their yielded outer cursor. Resume it through
    // the ordinary transition, preserving its original cumulative allowance.
    if(!resumeReview&&(await this.#d.journal.readHead(input.task_session_id))?.continuation?.status==="yielded"){
      await this.append(input.task_session_id,{type:"continuation.resume",continuation_id:input.continuation_id,reason:"authorized_work_progression"});
      try{await input.on_continuation_resumed?.();}catch{/* Observation only. */}
    }
  }
  async run(input: CreationRunInput): Promise<CreationRunResult> {
    const flow = this.advance(input);
    if (this.#d.drive) return this.#d.drive(flow);
    // Direct hosts (fixtures and deterministic embedded ports) can supply decisions
    // without installing an interactive conversation runtime.
    let current = await flow.next();
    while (!current.done) {
      let decision: CreationDecisionV2;
      try { decision = await current.value.decide(); }
      catch (error) { current = await flow.throw(error); continue; }
      current = await flow.next(decision);
    }
    return current.value;
  }

  private async *advance(input: CreationRunInput): CreationStepFlow {
    const id = input.task_session_id;
    try {
      let head = await this.#d.journal.readHead(id); let state = await this.state(id);
      let conversationId = head?.continuation?.conversation?.conversation_id;
      let refreshMaintenance=false;
      if(conversationId){
        const c=head!.continuation!,lane=c.conversation!,binding=lane.binding;
        const identityChanged=await digest(state.session.execution_policy)!==binding.policy_digest||await digest({scope:state.session.scope,project_id:state.session.project_id??null})!==binding.scope_digest||this.#d.conversationModelDigest!==binding.model_digest;
        const workChanged=state.session.phase!==binding.phase||await digest(state.document)!==binding.work_digest||await digest(state.session.pending_review??null)!==binding.review_digest;
        const changed=identityChanged||workChanged&&!await this.ownsConversationRevision(state,lane);
        if(changed){
          if(lane.active_request)return{status:"unknown",reason:"model_reply_unknown"};
          if(lane.active_compaction||lane.active_action||lane.active_decision)return{status:"blocked",reason:"conversation_reconciliation_required"};
          const explicit=input.context_retry;
          const grant=explicit&&await findEvent(this.#d.journal,id,event=>event.event_id===explicit.event_id&&event.payload.type===explicit.type&&"text" in event.payload&&event.payload.text===explicit.text&&event.sequence>binding.message_sequence&&event.document_revision===state.document.revision&&event.stage===state.session.current_stage);
          if(!grant)return{status:"blocked",reason:"conversation_context_changed"};
          input.signal.throwIfAborted();
          if(c.continuation_id!==input.continuation_id||(await this.state(id)).revision!==state.revision||(await this.#d.journal.readHead(id))?.revision!==head!.revision)return{status:"blocked",reason:"conversation_context_changed"};
          await this.append(id,{type:"conversation.finish",continuation_id:c.continuation_id,conversation_id:conversationId,reason:"context_changed",superseded_by:{event_id:grant.event_id,sequence:grant.sequence}});
          head=await this.#d.journal.readHead(id);conversationId=undefined;refreshMaintenance=true;
        }
      }
      if(!conversationId && head?.continuation?.status === "cancelled")return {status:"cancelled",reason:"cancelled"};
      // A direct controller.send followed by continue has no context_retry.
      // Only a fresh explicit user event may open the host-only follow-up lane.
      const tail = !input.context_retry && !conversationId && state.session.phase === "working" &&
        head?.event_count ? await findEvent(this.#d.journal,id,event=>event.sequence===head!.event_count-1) : undefined;
      const explicit = input.context_retry ?? (tail?.payload.type === "user.message" && isCollaborationAddress(tail.payload.text)
        ? {event_id:tail.event_id,...tail.payload} : undefined);
      const addressed = explicit?.type==="user.message" && isCollaborationAddress(explicit.text);
      const maintenanceRequest=explicit?.type==="user.message"&&(addressed||isCreationResourceMaintenance(explicit.text))?explicit:undefined;
      if(!conversationId && (state.session.phase !== "working"||refreshMaintenance||maintenanceRequest)) {
        const records:Event[]=[]; await scan(this.#d.journal,id,event=>{if(records.length>=10000)throw Error("context_limit");records.push(event);});
        const requests=new Map<string,number>(),decisions=new Map<string,number>(); let answered=-1;
        for(const event of records){const p=event.payload;if(p.type==="model.request")requests.set(event.event_id,event.sequence);if(p.type==="model.decision")decisions.set(event.event_id,requests.get(p.request_event_id)??-1);if(p.type==="assistant.response")answered=Math.max(answered,decisions.get(p.decision_event_id)??-1);}
        // A pending outer decision already covers messages seen by its original request.
        const coveredThrough = Math.max(answered, decisions.get(head?.continuation?.active_decision?.event_id ?? "") ?? -1);
        const message=records.findLast(event=>event.payload.type==="user.message" && event.sequence>coveredThrough && !head?.continuation?.consumed_conversations.includes(event.event_id));
        const exactMaintenance=maintenanceRequest&&message?.event_id===maintenanceRequest.event_id&&message.payload.type==="user.message"&&message.payload.text===maintenanceRequest.text;
        const followup = message?.payload.type==="user.message" && isCollaborationAddress(message.payload.text) ? message.payload : undefined;
        if ((addressed && !exactMaintenance) || followup && (followup.images?.length || head?.continuation?.active_action))
          return {status:"blocked",reason:"collaboration_followup_unavailable"};
        if(message && (state.session.phase!=="working"||refreshMaintenance||exactMaintenance) && !head?.continuation?.active_request && !head?.continuation?.phase_feedback && (!head?.continuation?.active_decision || head.continuation.active_action)) {
          if(!this.#d.conversationModelDigest)return {status:"blocked",reason:"conversation_model_binding_missing"};
          if(!head?.continuation) {await this.append(id,{type:"continuation.start",continuation_id:input.continuation_id,model_call_limit:input.model_call_limit,tool_call_limit:input.tool_call_limit,...(this.#d.executionTimePolicy?{active_time_policy:this.#d.executionTimePolicy}:{})});head=await this.#d.journal.readHead(id);}
          if(head!.continuation!.continuation_id!==input.continuation_id)return {status:"blocked",reason:"original_conversation_continuation_required"};
          conversationId=crypto.randomUUID();
          await this.append(id,{type:"conversation.start",continuation_id:input.continuation_id,conversation_id:conversationId,binding:{...(followup?{collaboration_followup:true as const}:{}),...(head!.continuation!.active_action?{outer_action:{event_id:head!.continuation!.active_action!.event_id,operation_id:head!.continuation!.active_action!.operation_id,digest:await digest(records.find(event=>event.event_id===head!.continuation!.active_action!.event_id))}}:{}),message_event_id:message.event_id,message_sequence:message.sequence,message_digest:await digest(message),state_revision:state.revision,model_call_count:state.model_calls?.length??0,tool_call_count:state.tool_calls?.length??0,work_digest:await digest(state.document),scope_digest:await digest({scope:state.session.scope,project_id:state.session.project_id??null}),review_digest:await digest(state.session.pending_review??null),policy_digest:await digest(state.session.execution_policy),model_digest:this.#d.conversationModelDigest,phase:state.session.phase}});
          head=await this.#d.journal.readHead(id);
        }
      }
      if (addressed && !head?.continuation?.conversation?.binding.collaboration_followup)
        return {status:"blocked",reason:"collaboration_followup_unavailable"};
      const execution:ExecutionInput={...input,...(conversationId?{conversation_id:conversationId}:{})};
      const append=(taskId:TaskSessionId,payload:Event["payload"],binding?:Pick<Event,"document_revision"|"stage">)=>this.append(taskId,payload,binding,undefined,conversationId);
      if (!conversationId && (!head?.continuation || head.continuation.status !== "active")) {
        if (state.session.phase !== "working") return { status: state.session.phase, reason: state.session.phase };
        if(head?.continuation?.continuation_id===input.continuation_id) {
          if(head.continuation.status!=="yielded")return {status:"yielded",reason:"continuation_finished"};
          let yielded:Event|undefined, latestIntent=-1, latestUserId:string|undefined, planningObservation:Event|undefined;
          let retryEvent:Event|undefined, activation:Event|undefined;
          const grant=input.context_retry;
          await scan(this.#d.journal,id,event=>{
            const p=event.payload;
            if(p.type==="continuation.yield"&&p.continuation_id===input.continuation_id)yielded=event;
            if(p.type==="user.message"||p.type==="control.notice"){
              latestIntent=event.sequence;
              if(grant && event.event_id===grant.event_id && p.type===grant.type && p.text===grant.text)retryEvent=event;
              // Activation is a receipt for the preceding message, not a second human instruction.
              if(p.type==="control.notice" && retryEvent?.payload.type==="user.message" &&
                  event.sequence===retryEvent.sequence+1 && /^Creation intent grant: ([a-zA-Z0-9_-]+) [a-f0-9]{64}$/u.exec(p.text)?.[1]===retryEvent.event_id)
                activation=event;
            }
            if(p.type==="user.message"){latestUserId=event.event_id;planningObservation=undefined;}
            if((p.type==="planning.observation"||p.type==="planning.preflight"&&p.work_id===state.document.id)&&p.user_message_event_id===latestUserId)planningObservation=event;
          });
          const confirmed=yielded&&state.session.current_stage!==yielded.stage&&state.session.confirmations.some(item=>item.stage===yielded!.stage&&item.document_revision===yielded!.document_revision);
          const planningRecovery=yielded&&planningObservation&&planningObservation.sequence>yielded.sequence&&planningObservation.document_revision===state.document.revision&&planningObservation.stage===state.session.current_stage&&state.session.execution_policy.mode==="plan_review"&&state.session.execution_policy.approved_plan_revision===null;
          const unsent=yielded?.payload.type==="continuation.yield" && (yielded.payload.reason==="model_not_dispatched" ||
            (grant && yielded.payload.interruption?.request_status==="not_dispatched")) ? yielded : undefined;
          // The same host continuation can reacquire its proven-unsent call within its original quota.
          // A newly approved pipeline owns subsequent progress even when the old sender retries.
          const retryUnsent=unsent && latestIntent<unsent.sequence && unsent.stage===state.session.current_stage &&
            unsent.document_revision===state.document.revision && !state.session.pending_review &&
            !(state.session.execution_policy.mode==="plan_review" && state.session.execution_policy.approved_plan_revision!==null) &&
            (!grant || retryEvent && retryEvent.stage===unsent.stage && retryEvent.document_revision===unsent.document_revision &&
              (retryEvent.sequence===latestIntent || activation?.sequence===latestIntent &&
                activation.event_id==="control_"+await digest("intent_"+grant.event_id)));
          if(!yielded||latestIntent<=yielded.sequence&&!confirmed&&!planningRecovery&&!retryUnsent){
            if(yielded?.payload.type==="continuation.yield"&&["context_compaction_unknown","context_compaction_failed","provider_context_limit","context_limit"].includes(yielded.payload.reason))return {status:"blocked",reason:yielded.payload.reason};
            return {status:"yielded",reason:"continuation_finished"};
          }
          await this.append(id,{type:"continuation.resume",continuation_id:input.continuation_id,reason:"authorized_work_progression"});
          try { await input.on_continuation_resumed?.(); } catch { /* Observation only. */ }
        } else
        await this.append(id, { type: "continuation.start", continuation_id: input.continuation_id, model_call_limit: input.model_call_limit, tool_call_limit: input.tool_call_limit, ...(this.#d.executionTimePolicy?{active_time_policy:this.#d.executionTimePolicy}:{}) });
      }
      // Only the first pass is guaranteed to precede any dispatch by this invocation.
      let beforeFirstStep = true;
      let waitedForRetry: number | undefined;
      for (;;) {
        let snapshot = await this.#d.journal.snapshot?.(id);
        head = snapshot ? snapshot.head : await this.#d.journal.readHead(id); state = await this.state(id);
        const c = head!.continuation!; const lane = conversationId ? c.conversation! : c; const run = { continuation_id: c.continuation_id };
        const hostDecision = !!conversationId && c.conversation?.binding.collaboration_followup === true;
        if (c.continuation_id !== input.continuation_id) return { status: "blocked", reason: "active_continuation" };
        if(c.status === "cancelled" && !lane.active_action)return {status:"cancelled",reason:"cancelled"};
        if (input.signal.aborted) {
          if (lane.active_action) {
            const operation = state.operations.find(op => op.id === lane.active_action!.operation_id);
            if (operation) await this.#d.operations.cancel({ task_session_id: id, operation_id: operation.id, expected_revision: state.revision });
            // Keep the journal cursor: cancellation cannot erase a mutation's unknown receipt.
            return { status: "cancelled", reason: "reconciliation_pending" };
          }
          const loss = this.#d.executionInterruption?.(input.signal.reason);
          if (loss && !conversationId && !lane.active_request && !lane.active_decision && !lane.active_compaction &&
              !c.unknown_compaction && !c.phase_feedback && !c.execution_time?.reservations.some(r => r.retained)) {
            const retry = beforeFirstStep && loss.request_status === "not_dispatched";
            const interruption = retry ? loss : {...loss, request_status:"unknown" as const};
            await append(id, {type:"continuation.yield", ...run, reason:loss.reason, interruption});
            return retry ? {status:"blocked", reason:loss.reason, cause:new CreationModelNotDispatchedError()}
              : {status:"yielded", reason:loss.reason};
          }
          if (loss) return {status:"blocked", reason:"reconciliation_pending"};
          if(!conversationId)await append(id, { type: "continuation.cancel", ...run, reason: "cancelled" }); return { status: "cancelled", reason: "cancelled" };
        }
        beforeFirstStep = false;
        if(lane.active_compaction)return {status:"blocked",reason:"context_compaction_unknown"};
        if (lane.active_request) return { status: "unknown", reason: "model_reply_unknown" };
        if(conversationId&&c.conversation?.response?.type==="revise_document"&&c.conversation.revision_receipt!==undefined&&await this.ownsConversationRevision(state,c.conversation)){
          await this.finishConversationRevision(input,c.conversation);
          conversationId=undefined;delete execution.conversation_id;continue;
        }
        if(!conversationId&&this.#d.phaseFeedback&&lane.active_action){
          const result=await new CreationPhaseFeedbackRunner({...this.#d,port:this.#d.phaseFeedback!}).run(input);
          if(result)return result;
          snapshot = undefined;
        }
        const retainedHistory = lane.active_decision && snapshot
          ? decisionHistory(snapshot, lane.active_decision.event_id)
          : await history(this.#d.journal, id, conversationId, snapshot);
        const batch = lane.active_decision?.source_batch;
        const batchEvents: Event[] = [];
        if (batch) {
          // Retain only this request's short tail, even if the context window
          // has already evicted its earliest action receipts.
          await scan(this.#d.journal, id, e => {
            if (batchEvents.length || e.event_id === batch.request_event_id) batchEvents.push(e);
          }, snapshot);
        }
        snapshot = undefined; // Do not pin old documents across the model or tool call.
        const { events, latestUser, trustedSequence } = retainedHistory;
        // A fresh explicit instruction can require review even after a draft.
        // Only the original input may delegate that choice to the model.
        const originalInput = this.#d.executionSelection?.inputRevision === state.document.revision;
        const direction = !conversationId && canNarrowExecution(state, this.#d.executionSelection) &&
          latestUser?.payload.type === "user.message" &&
          (originalInput || latestUser.document_revision === state.document.revision && latestUser.stage === state.session.current_stage)
          ? creationDirection(latestUser.payload.text).selection : undefined;
        if (!lane.active_decision && !lane.active_action && latestUser &&
            (direction === "plan_review" || direction === "interactive")) {
          await this.requireReview(state, latestUser.event_id, direction, head!.revision, input.signal);
          continue;
        }
        const selectExecution = originalInput && direction === "agent";
        if (lane.active_decision) {
          const event = events.find(e => e.event_id === lane.active_decision!.event_id)!;
          if (event.payload.type !== "model.decision") throw new Error("decision_missing");
          // Recover a journaled selection before any effect. A crash after this
          // commit leaves a stricter policy, which closes selection on replay.
          if (selectExecution && !lane.active_action && lane.active_decision.action_status !== "completed" &&
              !event.payload.conversation_id && event.stage === state.session.current_stage &&
              event.document_revision === state.document.revision) {
            const decision = event.payload.decision;
            const selected = decision.type === "revise_document" ? decision.execution_mode :
              decision.type === "reply" && decision.planning_intent === "ready" ? "plan_review" : undefined;
            if (selected === "plan_review" || selected === "interactive") {
              const requestId = event.payload.request_event_id;
              const request = events.find(e => e.event_id === requestId);
              if (request?.payload.type !== "model.request" || request.payload.conversation_id ||
                  request.payload.continuation_id !== c.continuation_id || trustedSequence > request.sequence ||
                  request.document_revision !== event.document_revision || request.stage !== event.stage)
                throw Error("creation_selection_context_changed");
              await this.requireReview(state, requestId, selected, head!.revision, input.signal);
              continue;
            }
          }
          if (batch && batch.index < batch.count * 3 && batch.succeeded) {
            let step: CreationDecisionV2 | undefined;
            let reason = "source_batch_context_changed";
            if (!conversationId && state.session.phase === "working" && !state.session.pending_review &&
                state.document.revision === event.document_revision && state.session.current_stage === event.stage &&
                batchEvents[0]?.payload.type === "model.request" && trustedSequence <= batchEvents[0].sequence) {
              try {
                step = deriveSourceStep(batchEvents, batch.request_event_id, batch.index + 1, state.document);
              } catch (error) {
                reason = error instanceof Error && /^source_batch_[a-z_]+$/u.test(error.message) ? error.message : "source_batch_invalid_receipt";
              }
            }
            try {
              await this.append(id, step ? { type:"model.decision", ...run, request_event_id:batch.request_event_id,
                source_step:{previous_decision_event_id:event.event_id,index:batch.index+1}, decision:step }
                : {type:"assistant.response", ...run, decision_event_id:event.event_id,
                  text:"Source preparation stopped: " + reason, verified_previews:[]}, event, undefined, undefined, head!);
            } catch (error) {
              if (!(error instanceof CreationJournalError && error.code === "journal_conflict")) throw error;
            }
            continue;
          }
          if (batch && batch.index > 0 && !lane.active_action && lane.active_decision.action_status === "pending" &&
              state.document.revision === event.document_revision) {
            // A queued local step (including after restart) is bound to the
            // model's exact file list and the receipts of its predecessors.
            const expected = deriveSourceStep(batchEvents, batch.request_event_id, batch.index, state.document);
            if (canonicalCreationValue(expected) !== canonicalCreationValue(event.payload.decision))
              throw Error("source_batch_step_mismatch");
          }
          if (lane.active_decision.action_status === "completed" || event.payload.decision.type === "reply") {
            await this.response(id, c.continuation_id, event, events, conversationId);
            if(conversationId && event.payload.decision.type==="revise_document" && c.conversation?.revision_receipt!==undefined) {
              const changed=await this.state(id);
              if(changed.session.phase!=="working" || changed.document.revision!==event.payload.decision.document.revision)throw Error("conversation_revision_receipt_mismatch");
              await this.finishConversationRevision(input,c.conversation);
              conversationId=undefined;delete execution.conversation_id;continue;
            }
            if (event.payload.decision.type === "reply") { await append(id, conversationId ? { type:"conversation.finish", ...run, conversation_id:conversationId, reason:"reply" } : {type:"continuation.yield",...run,reason:"reply"}); return { status: "yielded", reason: "reply" }; }
            continue;
          }
          if(conversationId && c.active_action && this.#d.phaseFeedback && ["revise_document","submit_review"].includes(event.payload.decision.type)) {
            const requestId = event.payload.request_event_id;
            let request: Event | undefined, feedback: Event | undefined;
            await scan(this.#d.journal,id,value=>{
              if(value.event_id===requestId) request=value;
              if(value.event_id===c.conversation!.binding.message_event_id) feedback=value;
            });
            if(!request||!feedback)throw Error("conversation_original_context_missing");
            const outcome=await new CreationPhaseFeedbackRunner({...this.#d,port:this.#d.phaseFeedback}).run({...input,adopt:{decision:event,request,feedback}});
            if(!outcome)throw Error("conversation_phase_application_unavailable");
            return outcome;
          }
          if (!lane.active_action && c.tool_call_limit !== null && c.tool_calls >= c.tool_call_limit) {
            if(!conversationId)await append(id, { type: "continuation.cancel", ...run, reason: "tool_budget" }); return { status: "blocked", reason: "tool_budget" };
          }
          if(!lane.active_action&&c.execution_time&&c.execution_time.policy.max_active_ms!==null&&c.execution_time.charged_ms>=c.execution_time.policy.max_active_ms)return {status:"blocked",reason:"active_time_budget_exhausted"};
          const previous = lane.active_action && events.find(e => e.event_id === lane.active_action!.event_id);
          const action = previous ?? (await append(id, { type: "action.intent", ...run, decision_event_id: event.event_id, operation_id: crypto.randomUUID() }, event)).event;
          if (action.payload.type !== "action.intent") throw new Error("action_missing");
          if(event.payload.decision.type==="command")try{
            const reservation={task_session_id:id,call_id:`tool_${action.event_id}`,request_digest:await digest(event.payload.decision)};
            if(this.#d.reserveToolCall)await this.#d.reserveToolCall(reservation);else await this.#d.operations.reserveToolCall(reservation);
          }catch(error){
            if(error instanceof CreationSessionError&&error.code==="BUDGET_EXCEEDED")return{status:"blocked",reason:"tool_budget"};
            throw error;
          }
          let outcome: AgentCommandReconciliation;
          const paid=event.payload.decision.type==="command"&&this.#d.registry.snapshot().some(tool=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&tool.id===event.payload.decision.tool.id&&tool.version===event.payload.decision.tool.version&&tool.side_effect==="external-cost");
          // These local actions always reserve time before dispatch under a timed policy.
          // A crash in the intent/reservation gap is provably pre-dispatch. Bind
          // the first reservation to that exact head and reuse the operation ID.
          const undispatched = !!previous && !!batch && !!c.execution_time && !paid &&
            !c.execution_time.reservations.some(r => r.call_event_id === action.event_id) &&
            !batchEvents.some(e => (e.payload.type === "action.observation" || e.payload.type === "application.receipt" ||
              e.payload.type === "action.reconciliation") && e.payload.action_event_id === action.event_id);
          const recovering = !!previous && !undispatched;
          const timing = !recovering && !paid ? await this.reserveTime(execution, action, "tool", undispatched ? head! : undefined) : undefined;
          try { outcome = await this.act(timing?{...execution,signal:timing.signal}:execution, event, action, recovering); }
          catch (error) {
            if (error instanceof CreationActionAdmissionError && error.message === "action_not_owned") {
              const owner = (await this.#d.journal.readHead(id))?.continuation;
              return { status: owner?.status === "cancelled" ? "cancelled" : "blocked", reason: "action_not_owned" };
            }
            const latest = await this.state(id);
            const ledgerOperation = latest.operations.find(o => o.id === (action.payload.type === "action.intent" ? action.payload.operation_id : ""));
            const pendingOperation = ledgerOperation && ["prepared", "dispatched", "running", "unknown"].includes(ledgerOperation.status);
            const uncertain = pendingOperation || (!ledgerOperation && !!previous && !(error instanceof CreationActionAdmissionError) && recovering);
            const proposalConflict = !uncertain && event.payload.decision.type === "revise_document" && error instanceof CreationSessionError && error.proposal_conflict
              ? { proposal_conflict: error.proposal_conflict, affected_ids: [...error.affected_ids] }
              : {};
            outcome = { status: uncertain ? "unknown" : "failed", output: { reason: error instanceof Error ? error.message.slice(0, 4096) : "command_failed", ...proposalConflict, ...(error instanceof CreationExecutionInputFailure?{validation:error.validation}:{}),...(!uncertain&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="pipeline.execute"?{failed_command_proposal:{history_tool:"creation.history.read",event_sequence:event.sequence,decision_event_id:event.event_id}}:{}) } };
          }
          const cancelled=await this.cancelledActionOutcome(execution,event,action,outcome);
          if(cancelled)return cancelled;
          try {
          if(timing&&(outcome.status==="succeeded"||outcome.status==="failed"))await timing.settle();
          if (outcome.status === "succeeded" && (event.payload.decision.type === "revise_document" || event.payload.decision.type === "submit_review") &&
              !events.some(e => e.payload.type === "application.receipt" && e.payload.action_event_id === action.event_id)) {
            const receiptState = await this.state(id);
            const operationId = action.payload.operation_id;
            const receipt = receiptState.receipts.find(r => r.operation_id === operationId);
            if (!receipt) throw new Error("application_receipt_missing");
            await append(id, { type: "application.receipt", ...run, action_event_id: action.event_id, operation_id: operationId, receipt_revision: receipt.revision }, action);
          }
          await append(id, { type: "action.observation", ...run, action_event_id: action.event_id, operation_id: action.payload.operation_id, status: outcome.status, output: boundedOutput(outcome.output) }, action);
          } catch(error) {
            const cancelled=await this.cancelledActionOutcome(execution,event,action,outcome);
            if(cancelled)return cancelled;
            throw error;
          }
          if (outcome.status === "unknown" || outcome.status === "running") return { status: outcome.status, reason: "operation_pending" };
          continue;
        }
        if (!conversationId && state.session.phase !== "working") {
          await append(id, { type: state.session.phase === "completed" ? "continuation.finish" : "continuation.yield", ...run, reason: state.session.phase });
          return { status: state.session.phase, reason: state.session.phase };
        }
        if ("decisionOnly" in retainedHistory) throw Error("decision_missing");
        const { operationTools, operationSequences, acknowledgedCatalogRevision, outputRepair, feedbackPending, checkpoint } = retainedHistory;
        const recovery=retainedHistory.recovery.snapshot(state.session.current_stage,state.document.revision,this.#d.maxNoProgressRetries??2);
        const rateLimit = retainedHistory.recovery.rateLimit(state.session.current_stage,state.document.revision);
        if (rateLimit?.retryAt === null) {
          if (!conversationId) await append(id,{type:"continuation.yield",...run,reason:rateLimit.reason});
          return {status:"blocked",reason:rateLimit.reason};
        }
        // A fresh human question may receive an ordinary response in the maintenance
        // lane; all lanes retain the original task allowance and operation ownership.
        const explicitQuestion=conversationId&&c.conversation&&!c.conversation.response&&c.conversation.binding.message_sequence>recovery.failure_sequence;
        const finishQueuedFormatCorrection=recovery.reason==="recovery_exhausted"&&recovery.format_correction_available&&feedbackPending&&outputRepair&&
          outputRepair.message_event_id===latestUser?.event_id&&outputRepair.trusted_sequence===trustedSequence&&outputRepair.context_digest===await digest(outputContext(state));
        if(recovery.blocked&&!explicitQuestion&&!finishQueuedFormatCorrection){
          const reason=recovery.reason!;
          await append(id,conversationId?{type:"conversation.finish",...run,conversation_id:conversationId,reason}:{type:"continuation.yield",...run,reason});
          return{status:"blocked",reason};
        }
        if (!hostDecision && c.model_call_limit !== null && c.model_calls >= c.model_call_limit) { if(!conversationId)await append(id, { type: "continuation.yield", ...run, reason: "model_budget" }); return { status: "yielded", reason: "model_budget" }; }
        if (retainedHistory.contextRetryStop) {
          const reason = retainedHistory.contextRetryStop;
          if (!conversationId) await append(id, {type:"continuation.yield", ...run, reason});
          return {status:"blocked",reason};
        }
        if(c.execution_time&&c.execution_time.policy.max_active_ms!==null&&c.execution_time.charged_ms>=c.execution_time.policy.max_active_ms)return {status:"blocked",reason:"active_time_budget_exhausted"};
        // Sleep only after the rejection is durable. On restart, wait just the
        // outstanding interval. Re-read state, cancellation and budgets afterwards.
        if (rateLimit && waitedForRetry !== rateLimit.sequence) {
          const remaining = rateLimit.retryAt - this.#d.clock.now().getTime();
          waitedForRetry = rateLimit.sequence;
          if (remaining > 120_000) return {status:"blocked",reason:"model_request_failed"};
          if (remaining > 0) {
            try { await (this.#d.sleepForRecovery ?? recoverySleep)(remaining,input.signal); }
            catch (sleepError) { if (!input.signal.aborted) throw sleepError; }
            continue;
          }
        }
        const context = await this.#d.authorization.resolve(state, input.signal, { kind: "context" });
        // A reservation alone does not prove its notices reached the model.
        const cursor = acknowledgedCatalogRevision ?? state.session.resource_catalog_revision;
        const resources = await this.#d.resources.resolve(state, cursor);
        const fresh = await this.state(id); const freshHead = await this.#d.journal.readHead(id);
        if (fresh.revision !== state.revision || freshHead?.revision !== head?.revision) continue;
        // Keep every user instruction. Adjacent duplicate notices add no new state.
        // Only the hard message limit and a real upstream rejection require
        // compaction before measuring the current turn (reserve one preview).
        if (hostDecision && (latestUser?.payload.type!=="user.message" ||
            latestUser.event_id!==c.conversation!.binding.message_event_id || !isCollaborationAddress(latestUser.payload.text)))
          return {status:"blocked",reason:"collaboration_followup_unavailable"};
        // Host-directed replies use the addressed thread, never a paid
        // compaction of unrelated conversation history.
        const messageEvents = hostDecision ? [latestUser!] : requiredCreationMessages(events);
        if(!hostDecision && (retainedHistory.contextRetryPending||messageEvents.length>63)){
          const result=await this.compactHistory(execution,state,head!,retainedHistory);
          if(result==="compacted"||result==="changed")continue;
          // With no older history to summarize, optional prompt material may
          // still be removed before measuring the retry.
          if (result !== "unavailable" || retainedHistory.rejectedContextBytes === undefined) {
            const reason=result==="unknown"?"context_compaction_unknown":result==="failed"||result==="rate_limited"?"context_compaction_failed":retainedHistory.contextRetryPending?"provider_context_limit":"context_limit";
            if(!conversationId)await append(id,{type:"continuation.yield",...run,reason});
            return {status:"blocked",reason};
          }
        }
        const retryingContext = retainedHistory.rejectedContextBytes !== undefined;
        let turn: CreationTurnV2; let applied: readonly CreationAppliedResourceV1[];
        let measurement: ReturnType<NonNullable<CreationContextBudgetPort["measure"]>> | undefined;
        try {
          const catalog = resourceChangesPageSchema.parse(resources.catalog);
          const catalogScope = state.session.project_id ? {kind:"project" as const,project_id:state.session.project_id} : {kind:"global" as const};
          if (catalog.after_revision !== cursor || !sameResourceScope(catalog.scope,catalogScope)) throw Error("creation_catalog_binding_mismatch");
          applied = parseCreationAppliedResources(resources.applied_resources);
          const latestUser = retainedHistory.latestUser;
          const currentFeedback = latestUser?.payload.type === "user.message" && latestUser.sequence === trustedSequence
            ? latestUser.payload : undefined;
          const activation = resources.activated_intent_context;
          const hasCurrentUserContext = currentFeedback !== undefined || latestUser?.payload.type === "user.message" &&
            activation?.user_event_id === latestUser.event_id && activation.activation_sequence === trustedSequence &&
            activation.work_id === state.document.id;
          const messagesWith = (responses: readonly Event[]): CreationTurnV2["messages"] =>
            [...messageEvents, ...responses].sort((a,b) => a.sequence - b.sequence).map(event => {
              const {payload} = event;
              if (payload.type === "assistant.response") {
                return {role:"assistant",text:payload.text,previews:payload.verified_previews};
              }
              if (payload.type !== "user.message" && payload.type !== "control.notice") throw Error("creation_message_projection_mismatch");
              const current = hasCurrentUserContext && event.event_id === latestUser?.event_id &&
                payload.type === "user.message" ? payload : undefined;
              return {role:"user",text:payload.text,previews:[],
                ...(current?.history_quotes ? {history_quotes:current.history_quotes} : {}),
                ...(current?.images?.length?{images:current.images}:{})};
            });
          const messages = messagesWith([]);
          // Seed evicted exact reads first; ordinary events then restore their real order.
          const observations = new Map<string, CreationTurnV2["observations"][number]>(retainedHistory.contextReadObservations.map(row=>[row.operation_id,row]));
          for (const e of events) if (e.payload.type === "action.observation" || e.payload.type === "action.reconciliation") {
            const observation = e.payload;
            const tool = operationTools.get(observation.operation_id);
            if (!tool) throw new Error("context_limit");
            observations.delete(observation.operation_id);
            const {disposition}=creationOperationOutcome(observation.status,observation.output,tool.id);
            const workspace_read = observation.status==="succeeded" && tool.id==="workspace.read" &&
              retainedHistory.workspaceReads.forReceipt(observation.action_event_id,observation.operation_id);
            observations.set(observation.operation_id, { operation_id: observation.operation_id, tool, ...(disposition?{disposition}:{}), status: observation.status, output: observation.output, source_event:{event_id:e.event_id,sequence:e.sequence,timestamp:e.timestamp,action_sequence:operationSequences.get(observation.operation_id)!,...(workspace_read?{workspace_read}:{})} });
          }
          const ordinaryObservations=[...observations.values()],latestSuccess=ordinaryObservations.findLast(row=>row.status==="succeeded");
          const latestBrowser=ordinaryObservations.findLast(row=>{
            if(row.status!=="succeeded"||!row.tool.id.startsWith("browser."))return false;
            const output=row.output;if(!output||typeof output!=="object"||Array.isArray(output))return false;
            return browserObservationSchema.safeParse("observation" in output?output.observation:output).success;
          });
          const essentialFull=new Set([latestSuccess?.operation_id,latestBrowser?.operation_id,...retainedHistory.contextReadObservations.map(row=>row.operation_id)]),durable=resources.durable_observations;
          if(durable&&(durable.items.length>32||new TextEncoder().encode(JSON.stringify(durable)).byteLength>16*1024))throw Error("context_limit");
          const durableIds=new Set<string>();
          for(const fact of durable?.items??[]){
            if(fact.status!=="succeeded")throw Error("context_limit");
            const ordinary=observations.get(fact.operation_id);
            if(ordinary&&ordinary.status!=="succeeded")continue;
            if(ordinary&&canonical(ordinary.tool)!==canonical(fact.tool))throw Error("context_limit");
            durableIds.add(fact.operation_id);
            if(!essentialFull.has(fact.operation_id))observations.set(fact.operation_id,{...fact,...(ordinary?.source_event?{source_event:ordinary.source_event}:{})});
          }
          if(durable?.truncated){
            const notice={operation_id:"context:durable-action-evidence",tool:{id:"creation.application",version:"1.0.0"},status:"succeeded" as const,output:{schema_version:1,kind:"durable_action_evidence",truncated:true,retained:durable.items.length,history_tool:"creation.history.read"}};
            observations.set(notice.operation_id,notice);durableIds.add(notice.operation_id);
          }
          const orderedObservations=[...observations.values()];
          // Verified compact completion facts and the current full browser cursor are essential;
          // older page bodies remain optional history in their original durable journal.
          const selectedObservations=new Set(orderedObservations.filter(row=>row.status!=="succeeded"||essentialFull.has(row.operation_id)||durableIds.has(row.operation_id)));
          const successes = recentCreationEvidence(orderedObservations, selectedObservations, latestUser);
          const { scope, project_id, current_stage, phase, execution_policy } = state.session;
          const planningObservation=retainedHistory.planningObservation;
          const preflight=planningObservation?.payload.type==="planning.preflight" && planningObservation.document_revision===state.document.revision && planningObservation.stage===current_stage && planningObservation.payload.work_id===state.document.id ? planningObservation.payload : undefined;
          const feedbackFocus = currentFeedback && await feedbackFocusForState(state, currentFeedback, this.#d.sessions.store);
          const productionContinuation = projectProductionContinuation(state);
          const remainingTools = minimumRemaining(c.tool_call_limit===null?null:c.tool_call_limit-c.tool_calls,state.parent_allowance?.max_tool_calls==null?null:Math.max(0,state.parent_allowance.max_tool_calls-(state.tool_calls?.length??0)));
          const sourceBatchAllowed = !conversationId && !selectExecution && phase === "working" &&
            !state.session.pending_review && !applied.some(page => page.trial_id) && (remainingTools === null || remainingTools >= 4) &&
            ["workspace.stat","workspace.import","creation.source.adopt"].every(id =>
              context.task.allowed_commands.some(tool => tool.id === id && tool.version === "1.0.0"));
          turn = parseCreationTurn({ schema_version: 2, task_session_id: id, ...(feedbackPending && outputRepair && outputRepair.trusted_sequence === trustedSequence && outputRepair.context_digest === await digest(outputContext(state)) ? { output_feedback: outputRepair.feedback } : {}), scope, ...(project_id ? { project_id } : {}), current_stage, phase, execution_policy, document: JSON.parse(canonicalCreationValue(state.document)), current_work_ref:{id:state.document.id,revision:state.document.revision,digest:await digest(state.document,canonicalCreationValue)}, ...(state.initial_work_kinds?{initial_work_kinds:state.initial_work_kinds}:{}),
            ...(execution_policy.mode==="plan_review"&&execution_policy.approved_plan_revision===null&&planningObservation?.payload.type==="planning.observation"&&planningObservation.document_revision<=state.document.revision?{planning_feedback:{...planningObservation.payload,document_revision:planningObservation.document_revision,stage:planningObservation.stage}}:{}),
            ...(execution_policy.mode==="plan_review"&&execution_policy.approved_plan_revision===null&&preflight?{planning_preflight_feedback:{type:preflight.type,operation_id:preflight.operation_id,user_message_event_id:preflight.user_message_event_id,work_id:preflight.work_id,issues:preflight.issues,document_revision:state.document.revision,stage:current_stage}}:{}),
            ...(feedbackFocus ? { feedback_focus: feedbackFocus } : {}),
            ...(hasCurrentUserContext && resources.native_outcome ? {native_outcome:resources.native_outcome} : {}),
            ...(resources.series_episode_baselines?.length ? {series_episode_baselines:resources.series_episode_baselines} : {}),
            ...(selectExecution ? { execution_selection: "agent" } : {}),
            ...(sourceBatchAllowed ? { source_batch_allowed: true } : {}),
            ...(productionContinuation ? { production_continuation: productionContinuation } : {}),
            messages, ...(retainedHistory.latestUser?.payload.type==="user.message"?{current_user_request:{event_id:retainedHistory.latestUser.event_id,sequence:retainedHistory.latestUser.sequence,text:retainedHistory.latestUser.payload.text}}:{}), ...(checkpoint?{context_checkpoint:checkpoint}:{}), review_state: {
              ...(state.session.pending_review ? { pending_review: (({ summary: _summary, ...ref }) => ref)(state.session.pending_review) } : {}),
              confirmations: state.session.confirmations.map(({ summary: _summary, ...ref }) => ref),
            }, observations: orderedObservations.filter(o => selectedObservations.has(o)), tools: this.#d.registry.creationDescriptors(context.task.allowed_commands,{defer_large_schemas:context.task.allowed_commands.some(ref=>ref.id==="creation.tools.describe")}).filter(tool=>hostDecision?tool.tool.id==="creation.review.delegate":!conversationId||tool.side_effect!=="external-cost"),
            ...(resources.execution_inputs?{execution_inputs:resources.execution_inputs}:{}),resource_catalog: catalog, resource_context_issues: resources.diagnostics ?? [],...(resources.source_links?{source_links:resources.source_links}:{}),...(resources.file_references?{file_references:resources.file_references}:{}),
            ...(resources.asset_references?.length ? { asset_references: resources.asset_references } : {}),
            ...(c.execution_time&&c.execution_time.policy.max_active_ms!==null?{remaining_active_ms:c.execution_time.policy.max_active_ms-c.execution_time.charged_ms}:{}), remaining_model_calls: c.model_call_limit===null?null:c.model_call_limit - c.model_calls, remaining_tool_calls: remainingTools });
          // Prompt admission re-parses complete candidates. Let the host service
          // its execution heartbeat and cancellation between bounded candidates.
          await recoverySleep(0,input.signal);
          let measured=this.#d.context.measure?.(turn,applied);
          if(measured&&(!measured.fits||retryingContext)&&turn.tools.some(row=>row.tool.id==="creation.tools.describe"&&row.schema_state!=="deferred")){
            // Before paying for history compaction, remove only optional inline contracts.
            // Exact observed schemas and every current authority/evidence field remain intact.
            turn=parseCreationTurn({...turn,tools:this.#d.registry.creationDescriptors(context.task.allowed_commands,{defer_large_schemas:true,inline_schema_budget_bytes:0}).filter(tool=>hostDecision?tool.tool.id==="creation.review.delegate":!conversationId||tool.side_effect!=="external-cost")});
            measured=this.#d.context.measure?.(turn,applied);
          }
          if(!hostDecision&&measured&&(measured.band==="compact"||measured.band==="overflow")){
            // Keep the normal recent window when it fits. On actual overflow,
            // summarize the older prefix while keeping the latest user exact.
            const result=await this.compactHistory(execution,state,head!,retainedHistory,measured.fits?8:1);
            if(result==="compacted"||result==="changed")continue;
            if(result==="unknown"||result==="rate_limited"||result==="failed"&&(!measured.fits||retryingContext)){
              const reason=result==="unknown"?"context_compaction_unknown":"context_compaction_failed";
              if(!conversationId)await append(id,{type:"continuation.yield",...run,reason});
              return {status:"blocked",reason};
            }
          }
          if (!(measured?.fits ?? this.#d.context.fits(turn, applied))) throw new Error("context_limit");
          measurement = measured;
          // The adapter builds the complete provider envelope to measure a candidate.
          // Keep its measurement with the selected turn, including when an addition fails.
          const admitCandidate = (candidate: CreationTurnV2, preceding = false) => {
            const usage = this.#d.context.measure?.(candidate, applied);
            if (!(usage?.fits ?? this.#d.context.fits(candidate, applied))) return false;
            if (preceding) {
              const rejectedBytes = retainedHistory.rejectedContextBytes;
              if (rejectedBytes !== undefined && (!usage || usage.input_bytes >= rejectedBytes)) return false;
            } else if (usage && usage.utilization >= .7) return false;
            turn = candidate;
            measurement = usage;
            return true;
          };
          if(!retryingContext&&retainedHistory.priorRecoveryChat.length){
            try {
              const candidate=parseCreationTurn({...turn,prior_recovery_chat:retainedHistory.priorRecoveryChat});
              admitCandidate(candidate);
            } catch { /* Optional prior discussion cannot block the current request. */ }
          }
          const selectedReplies: Event[] = [];
          const precedingReply = hasCurrentUserContext ? retainedHistory.precedingReply : undefined;
          if (precedingReply) {
            try {
              const candidate = parseCreationTurn({...turn,messages:messagesWith([precedingReply])});
              if (admitCandidate(candidate, true)) selectedReplies.push(precedingReply);
            } catch { /* An oversized prior reply can be omitted independently of the current answer. */ }
          }
          // Try the working set once. If it exceeds the schema or prompt budget,
          // admit individual results in recency order, keeping the payload chronological.
          const admitReads = async (group: CreationTurnV2["observations"]) => {
            await recoverySleep(0,input.signal);
            try {
              const candidate = parseCreationTurn({ ...turn, observations: orderedObservations.filter(o => selectedObservations.has(o)||group.includes(o)) });
              if (admitCandidate(candidate)) {
                group.forEach(row=>selectedObservations.add(row));
                return true;
              }
            } catch { /* Optional evidence cannot displace required context. */ }
            return false;
          };
          if (!retryingContext) await admitRecent(successes.reverse(), admitReads);
          // Optional assistant history only consumes space after all essential state fits.
          const admitReplies = async (group: Event[]) => {
            await recoverySleep(0,input.signal);
            try {
              const candidate = parseCreationTurn({...turn,messages:messagesWith([...selectedReplies,...group])});
              if (admitCandidate(candidate)) {
                selectedReplies.push(...group);
                return true;
              }
            } catch { /* Prior replies are optional. */ }
            return false;
          };
          if (!retryingContext) await admitRecent(optionalCreationReplies(events, turn, conversationId, precedingReply), admitReplies, 8 - selectedReplies.length);
        } catch { input.signal.throwIfAborted();if(!conversationId)await append(id, { type: "continuation.yield", ...run, reason: "context_limit" }); return { status: "blocked", reason: "context_limit" }; }
        await recoverySleep(0,input.signal);
        const rejectedBytes = retainedHistory.rejectedContextBytes;
        if (rejectedBytes !== undefined && (measurement === undefined || measurement.input_bytes >= rejectedBytes)) {
          if (!conversationId) await append(id, { type:"continuation.yield", ...run, reason:"provider_context_limit" });
          return {status:"blocked",reason:"provider_context_limit"};
        }
        const source = this.#d.context.source;
        const request = await this.#d.journal.append(creationJournalEventSchema.parse({ schema_version: 2, task_session_id: id,
          event_id: crypto.randomUUID(), sequence: head!.event_count, timestamp: this.#d.clock.now().toISOString(),
          document_revision: state.document.revision, stage: state.session.current_stage,
          payload: { type: "model.request", ...run, ...(hostDecision?{host_decision:true}:{}), ...(conversationId?{conversation_id:conversationId}:{}), ...(turn.output_feedback?{output_repair_for:turn.output_feedback.failed_request_event_id}:{}),
            ...(measurement ? { context_measurement: measurement, ...(source ? { context_budget: { source, input_budget_tokens: measurement.input_budget_tokens } } : {}) } : {}),
            resource_catalog: turn.resource_catalog, resource_context_issues: turn.resource_context_issues, applied_resources: applied.map(creationAppliedResourceProof) } }), head!.revision);
        if (!request.appended) return { status: "unknown", reason: "model_reply_unknown" };
        const reservedState = await this.state(id); const reservedHead = await this.#d.journal.readHead(id);
        let timing: Awaited<ReturnType<CreationRunner["reserveTime"]>>;
        let changed = reservedState.revision !== state.revision || reservedHead?.revision !== request.head.revision;
        if (!changed && !hostDecision) {
          try {
            // The reservation must commit against the checked context, not a
            // later head that may already contain a correction or cancellation.
            timing = await this.reserveTime(execution, request.event, "model", reservedHead);
          } catch (error) {
            if (!(error instanceof CreationJournalError && error.code === "journal_conflict")) throw error;
            changed = true;
          }
        }
        if (changed) {
          const result = await this.closeChangedModelRequest(execution, request.event);
          if (result) return result;
          continue;
        }
        let decision: CreationDecisionV2;
        try {
          decision = parseCreationDecision(yield {
            id: request.event.event_id, signal: timing?.signal ?? input.signal,
            prompt: turn.current_user_request?.text ?? "Continue the approved task",
            tools: turn.tools, observations: turn.observations,
            decide: onProposal => this.#d.decisions.decide(turn, {
              signal: timing?.signal ?? input.signal, applied_resources: applied,
              ...(onProposal ? { onProposal } : {}),
            }),
          });
          if (decision.type === "command" && decision.source_batch) {
            if (!turn.source_batch_allowed) throw new CreationToolReviewError("disabled");
            const overBudget = turn.remaining_tool_calls !== null && decision.source_batch.files.length * 3 + 1 > turn.remaining_tool_calls;
            try {
              if (overBudget) throw Error("source_batch_tool_limit");
              nextSourceStep(decision.source_batch, [], state.document, decision.assistant_message);
            } catch {
              await timing?.settle();
              await append(id, { type:"model.failure", ...run, request_event_id:request.event.event_id,
                message: overBudget ? "Source batch exceeds tool budget" : "Invalid source batch" }, request.event);
              const reason = overBudget ? "tool_budget" : "model_request_failed";
              await append(id, { type:"continuation.yield", ...run, reason });
              return {status:"blocked", reason};
            }
          }
          // Keep an unchanged preflight blocker or exhausted planning episode out of another plan request.
          if((turn.planning_feedback||turn.planning_preflight_feedback)&&decision.type==="reply"&&decision.planning_intent==="ready")decision={...decision,planning_intent:"none"};
        }
        catch (error) {
          if (error instanceof CreationToolReviewError) {
            await timing?.settle();
            await append(id, {type:"model.failure", ...run, request_event_id:request.event.event_id,
              message:"Model request failed: " + error.message.toUpperCase()}, request.event);
            if (!conversationId) await append(id, {type:"continuation.yield", ...run, reason:"model_authorization_denied"});
            return {status:"blocked",reason:"model_authorization_denied"};
          }
          if(error instanceof CreationModelNotDispatchedError){
            try{this.#d.recordFailure?.(error,"model",{caller_aborted:input.signal.aborted,dispatch_aborted:timing?.signal.aborted??false});}catch{/* Observation only. */}
            await timing?.settle(0);
            if (error.reason === "model_authorization_denied") {
              await append(id, { type: "model.failure", ...run, request_event_id: request.event.event_id,
                message: "Model request failed: AUTHORIZATION_DENIED" }, request.event);
              if (!conversationId) await append(id, { type: "continuation.yield", ...run, reason: error.reason });
              return { status: "blocked", reason: error.reason };
            }
            const failure=await append(id,{type:"model.failure",...run,request_event_id:request.event.event_id,message:creationModelNotDispatchedMessage},request.event);
            if(!conversationId && await settledUnsentCreationRequest(this.#d.journal,failure.head)){
              // CAS against the settled request: a later edit or control event owns its own continuation.
              await this.#d.journal.append({...failure.event,event_id:crypto.randomUUID(),sequence:failure.head.event_count,
                payload:{type:"continuation.yield",...run,reason:"model_not_dispatched"}},failure.head.revision);
            }
            return {status:"blocked",reason:"model_not_dispatched",cause:error};
          }
          if(error instanceof CreationSessionError&&error.code==="BUDGET_EXCEEDED"){
            await timing?.settle();
            await append(id,{type:"model.failure",...run,request_event_id:request.event.event_id,message:"Task service call budget exhausted"},request.event);
            if(!conversationId)await append(id,{type:"continuation.yield",...run,reason:"model_budget"});
            return {status:"blocked",reason:"model_budget"};
          }
          if(error instanceof ProviderOperationError&&error.failure.code==="UPSTREAM_REJECTED"&&error.failure.phase==="submit"&&error.failure.detail==="context_window_exceeded"&&!error.failure.retryable){
            await timing?.settle();
            if(measurement&&(this.#d.maxNoProgressRetries??2)>0&&!retainedHistory.providerContextRetries&&!input.signal.aborted){await append(id,{type:"model.retry",...run,request_event_id:request.event.event_id,reason:providerContextRetryReason},request.event);continue;}
            await append(id,{type:"model.failure",...run,request_event_id:request.event.event_id,message:"Provider context window exceeded",context_retry_stop:"provider_context_limit"},request.event);
            if(!conversationId)await append(id,{type:"continuation.yield",...run,reason:"provider_context_limit"});
            return {status:"blocked",reason:"provider_context_limit"};
          }
          if (error instanceof ProviderOperationError && ["CONFIG_INVALID","CAPABILITY_UNAVAILABLE","AUTHENTICATION_FAILED","PERMISSION_DENIED","RATE_LIMITED","QUOTA_EXCEEDED","UPSTREAM_REJECTED","OUTPUT_INVALID","OUTPUT_REJECTED"].includes(error.failure.code)) {
            const settlement = await timing?.settle();
            const charged = (settlement ?? request).head.continuation!;
            const active = charged.execution_time;
            // The snapshot precedes this request. If already recovering, this
            // rejection also consumes a slot in the task's no-progress budget.
            const attempts = recovery.attempts + (recovery.failure_sequence >= 0 ? 1 : 0);
            const limit = error.failure.code==="RATE_LIMITED" ? modelRateLimit({
              failure:error.failure, policy:this.#d.rateLimitPolicy, modelId:this.#d.modelId,
              attempt:(rateLimit?.attempt??0)+1, inputTokens:measurement?.input_tokens_estimate??0, now:this.#d.clock.now(),
              canRetry:!retryingContext && !input.signal.aborted && !recovery.blocked &&
                (this.#d.maxNoProgressRetries??2)>attempts &&
                (charged.model_call_limit===null || charged.model_calls<charged.model_call_limit) &&
                (!active || active.policy.max_active_ms===null || active.charged_ms<active.policy.max_active_ms),
            }) : undefined;
            if (limit?.outcome==="retrying") {
              await append(id,{type:"model.retry",...run,request_event_id:request.event.event_id,
                reason:"Retry explicit temporary model rejection: RATE_LIMITED",rate_limit:limit},request.event);
              continue;
            }
            if(!retryingContext&&error.failure.retryable&&error.failure.phase==="submit"&&error.failure.code==="UPSTREAM_REJECTED"&&(this.#d.maxNoProgressRetries??2)>0&&!input.signal.aborted){
              const delay=Math.max(Math.min(5000,500*2**attempts),error.failure.retry_after_ms??0);
              if(delay<=5000){
                await append(id,{type:"model.retry",...run,request_event_id:request.event.event_id,reason:`Retry explicit temporary model rejection: ${error.failure.code}`},request.event);
                if(attempts<(this.#d.maxNoProgressRetries??2))try{await (this.#d.sleepForRecovery??recoverySleep)(delay,input.signal);}catch(sleepError){if(!input.signal.aborted)throw sleepError;}
                continue;
              }
            }
            if (!retryingContext && error instanceof CreationDecisionOutputFailure && (this.#d.maxNoProgressRetries??2)>0 && latestUser && !outputRepair && !input.signal.aborted) {
              const current = await this.state(id), currentHistory = await history(this.#d.journal, id, conversationId);
              const currentHead = currentHistory.snapshotHead ?? await this.#d.journal.readHead(id);
              const currentContinuation = currentHead?.continuation, currentLane = conversationId ? currentContinuation?.conversation : currentContinuation;
              const time = currentContinuation?.execution_time;
              const sameContext = currentHistory.trustedSequence === trustedSequence && currentHistory.latestUser?.event_id === latestUser.event_id &&
                canonical(current.document) === canonical(state.document) && current.session.scope === state.session.scope && current.session.project_id === state.session.project_id &&
                current.session.current_stage === state.session.current_stage && current.session.phase === state.session.phase && canonical(current.session.execution_policy) === canonical(state.session.execution_policy);
              if (sameContext && !currentHistory.outputRepair && currentContinuation && (conversationId ? currentContinuation.status !== "cancelled" && currentContinuation.conversation?.conversation_id === conversationId : currentContinuation.status === "active") && currentContinuation.continuation_id === input.continuation_id && currentLane?.active_request?.event_id === request.event.event_id &&
                  (currentContinuation.model_call_limit === null || currentContinuation.model_calls < currentContinuation.model_call_limit) &&
                  (!time || time.policy.max_active_ms === null || time.charged_ms < time.policy.max_active_ms)) {
                // model.retry closes the known rejected request. The next loop must reserve a new ordinary call.
                await append(id, { type: "model.retry", ...run, request_event_id: request.event.event_id, reason: "Correct one received invalid decision",
                  output_repair: { message_event_id: latestUser.event_id, context_digest: await digest(outputContext(state)), trusted_sequence: trustedSequence, feedback: { ...error.diagnostic, failed_request_event_id: request.event.event_id } } }, request.event);
                continue;
              }
            }
            const configurationIssue = error.failure.code === "CONFIG_INVALID" ? providerLocalConfigurationIssueSchema.safeParse(error.failure.detail) : undefined;
            const decodeReason = error.failure.code === "OUTPUT_INVALID" &&
              ["provider_output_incomplete", "provider_output_rejected", "provider_response_contract_invalid", "provider_json_content_invalid"].includes(error.failure.detail ?? "")
              ? ` (${error.failure.detail})` : "";
            await append(id, {type:"model.failure",...run,request_event_id:request.event.event_id,message:`Model request failed: ${error.failure.code}${decodeReason}`,
              provider_phase: error.failure.phase,
              ...(limit ? {rate_limit:limit} : {}),
              ...(configurationIssue?.success ? {configuration_issue: configurationIssue.data} : {}),
              ...(retryingContext ? {context_retry_stop:"model_request_failed"} : {}),
              ...(error instanceof CreationDecisionOutputFailure ? { output_validation: error.diagnostic } : {})},request.event);
            if (!conversationId) await append(id,{type:"continuation.yield",...run,reason:"model_request_failed"});
            return {status:"blocked",reason:"model_request_failed"};
          }
          try{this.#d.recordFailure?.(error,"model",{caller_aborted:input.signal.aborted,dispatch_aborted:timing?.signal.aborted??false});}catch{/* Observation only. */}
          await append(id, { type: "model.unknown", ...run, request_event_id: request.event.event_id, message: "Model reply unavailable; explicit host recovery required" }, request.event);
          return { status: "unknown", reason: "model_reply_unknown" };
        }
        await timing?.settle();
        await append(id, { type: "model.decision", ...run, ...(hostDecision?{host_decision:true as const}:{}), request_event_id: request.event.event_id, decision }, request.event);
      }
    } catch (error) { try{this.#d.recordFailure?.(error);}catch{/* Observation only. */} return { status: "blocked", reason: error instanceof Error ? error.message : "runner_failed" }; }
  }
}
