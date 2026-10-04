import {CreationPhaseFeedbackRunner,type CreationPhaseFeedbackPort} from "./creation-phase-feedback.js";
import { creationAppliedResourceProof, type CreationResourceContextIssue } from "@onepix/agent-contracts";
import {
  preflightSafeJsonValue, parseCreationAppliedResources, parseCreationDecision, parseCreationTurn,
  creationJournalEventSchema, type CreationJournalEventV1, type CreationJournalStore,
  type CreationDecisionPort, type CreationDecisionV1, type CreationTurnV1,
  type CreationAppliedResourceV1,
} from "@onepix/agent-contracts";
import {
  type CreationSessionService, type CreationOperationService, type CreationStateV1,
  type PrepareCreationOperationInput,
} from "@onepix/application";
import { resourceChangesPageSchema, sameResourceScope, type ResourceChangesPage, artifactRefSchema, type ArtifactRef, type TaskSessionId } from "@onepix/domain";
import type { AgentCommandRequestV1 } from "./contracts.js";
import { type AgentCommandRegistry, type AgentCommandRunContext, type AgentCommandReconciliation } from "./command-registry.js";

type Event = CreationJournalEventV1;
type Command = Extract<CreationDecisionV1, { type: "command" }>;
class CreationActionAdmissionError extends Error {
  constructor(reason: "stale_candidate" | "action_not_owned") { super(reason); }
}
export interface CreationResourceContextPort {
  /** Return one bounded real catalog page after the last model-acknowledged scanned revision. */
  resolve(state: CreationStateV1, afterCatalogRevision: number): Promise<{
    catalog: ResourceChangesPage;
    applied_resources: readonly CreationAppliedResourceV1[];
    diagnostics?: readonly CreationResourceContextIssue[];
    source_links?:CreationTurnV1["source_links"];
  }>;
}
export interface CreationContextBudgetPort {
  /** Pure measurement of the actual adapter prompt, including envelope/instructions overhead. */
  fits(turn: CreationTurnV1, resources: readonly CreationAppliedResourceV1[]): boolean;
}
export interface CreationRunnerDependencies {
  phaseFeedback?:CreationPhaseFeedbackPort;
  sessions: CreationSessionService; operations: CreationOperationService; journal: CreationJournalStore;
  registry: AgentCommandRegistry; decisions: CreationDecisionPort;
  authorization: { resolve(state: CreationStateV1, signal: AbortSignal,
    purpose: { kind: "context" } | { kind: "command"; phase: "lookup" | "dispatch"; operation_id: string; tool: Command["tool"] }
  ): Promise<AgentCommandRunContext> };
  resources: CreationResourceContextPort; context: CreationContextBudgetPort;
  artifacts: { verify(taskSessionId: TaskSessionId, reference: ArtifactRef): Promise<unknown> };
  generation: { project?(operationId:string):Promise<unknown>; prepare(command: Command, state: CreationStateV1, binding: { operation_id: string; continuation_id: string; action: Event; decision: Event }): Promise<Pick<PrepareCreationOperationInput, "capability" | "input_revision" | "estimated_cost" | "input_digest" | "command_input_digest" | "admission_digest">> };
  clock: { now(): Date };
}
export interface CreationRunInput {
  task_session_id: TaskSessionId; continuation_id: string;
  model_call_limit: number; tool_call_limit: number; signal: AbortSignal;
}
export interface CreationRunResult {
  status: "awaiting_review" | "completed" | "yielded" | "unknown" | "running" | "blocked" | "cancelled";
  reason: string;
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
async function digest(value: unknown): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value))))).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function scan(journal: CreationJournalStore, id: TaskSessionId, visit: (event: Event) => void): Promise<void> {
  if (journal.visit) { await journal.visit(id, visit); return; }
  let cursor: number | undefined;
  do {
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
/** Retains essential corrections/cursors and bounded recent evidence; historical documents are discarded. */
async function history(journal: CreationJournalStore, id: TaskSessionId) {
  const head = await journal.readHead(id); const c = head?.continuation;
  const required = new Set([c?.active_decision?.event_id, c?.active_action?.event_id, c?.active_request?.event_id]);
  const essential = new Map<string, Event>(); const recent = new Map<string, Event[]>();
  const operationTools = new Map<string, Command["tool"]>();
  let acknowledgedCatalogRevision: number | undefined;
  let pendingCatalogRequest: { id: string; revision: number } | undefined;
  let currentTool: Command["tool"] = { id: "creation.application", version: "1.0.0" };
  let essentialBytes = 0; let recentBytes = 0; let userCount = 0;
  const size = (e: Event) => new TextEncoder().encode(JSON.stringify(e)).byteLength;
  await scan(journal, id, event => {
    const p = event.payload;
    if (p.type === "model.request") pendingCatalogRequest = { id: event.event_id, revision: p.resource_catalog.through_revision };
    if (p.type === "model.decision" && p.request_event_id === pendingCatalogRequest?.id) acknowledgedCatalogRevision = pendingCatalogRequest.revision;
    if (p.type === "model.decision") currentTool = p.decision.type === "command" ? p.decision.tool : { id: "creation.application", version: "1.0.0" };
    if (p.type === "action.intent") operationTools.set(p.operation_id, currentTool);
    if (operationTools.size > 128) {
      const retained = new Set([...essential.values(), ...(recent.get("action.observation") ?? [])].flatMap(e => e.payload.type === "action.observation" ? [e.payload.operation_id] : []));
      for (const operationId of operationTools.keys()) if (!retained.has(operationId) && operationId !== (p.type === "action.intent" ? p.operation_id : "")) operationTools.delete(operationId);
    }
    const observationKey = p.type === "action.observation" ? `observation:${p.operation_id}` : event.event_id;
    const superseded = essential.get(observationKey);
    if (superseded) { essentialBytes -= size(superseded); essential.delete(observationKey); }
    if (p.type === "user.message" || p.type === "control.notice" || required.has(event.event_id) || p.type === "action.observation" && p.status !== "succeeded") {
      if ((p.type === "user.message" || p.type === "control.notice") && ++userCount > 64) throw new Error("context_limit");
      essential.set(observationKey, event); essentialBytes += size(event);
      if (essentialBytes > 2 * 1024 * 1024) throw new Error("context_limit");
      return;
    }
    const limit = p.type === "assistant.response" ? 8 : p.type === "model.request" ? 1 :
      p.type === "action.intent" || p.type === "action.observation" || p.type === "application.receipt" ? 64 : 0;
    if (!limit) return;
    const group = recent.get(p.type) ?? []; group.push(event); recentBytes += size(event);
    if (group.length > limit) recentBytes -= size(group.shift()!);
    recent.set(p.type, group);
    while (recentBytes > 4 * 1024 * 1024) {
      const oldest = [...recent.values()].filter(g => g.length).sort((a,b) => a[0]!.sequence - b[0]!.sequence)[0]!;
      recentBytes -= size(oldest.shift()!);
    }
  });
  return { events: [...essential.values(), ...[...recent.values()].flat()].sort((a,b) => a.sequence - b.sequence), operationTools, acknowledgedCatalogRevision };
}
/** Used inside the trusted deterministic-media adapter, never accepts a replacement model payload. */
export async function resolveCreationOperationPayload(journal: CreationJournalStore, sessions: CreationSessionService, taskSessionId: TaskSessionId, operationId: string) {
  const state = await sessions.get(taskSessionId);
  const operation = state?.operations.find(op => op.id === operationId);
  if (!state || !operation) throw new Error("operation_payload_missing");
  const document = await sessions.store.getDocument(taskSessionId, operation.document_revision);
  if (!document || canonical(document.resource_bindings) !== canonical(operation.resource_versions)) throw new Error("operation_payload_mismatch");
  const action = await findEvent(journal, taskSessionId, e => e.payload.type === "action.intent" && e.payload.operation_id === operation.id);
  if (!action || action.payload.type !== "action.intent") throw new Error("operation_payload_missing");
  const decisionId = action.payload.decision_event_id;
  const decision = await findEvent(journal, taskSessionId, e => e.event_id === decisionId);
  if (!decision || decision.payload.type !== "model.decision" || decision.payload.decision.type !== "command" ||
      action.document_revision !== operation.document_revision || decision.document_revision !== operation.document_revision ||
      action.stage !== operation.stage || decision.stage !== operation.stage ||
      await digest(decision.payload.decision.input) !== (operation.command_input_digest ?? operation.input_digest)) throw new Error("operation_payload_mismatch");
  return { command: parseCreationDecision(decision.payload.decision) as Command, operation, document };
}

export class CreationRunner {
  readonly #d: CreationRunnerDependencies;
  constructor(dependencies: CreationRunnerDependencies) { this.#d = dependencies; }
  private async state(id: TaskSessionId): Promise<CreationStateV1> {
    const state = await this.#d.sessions.get(id); if (!state) throw new Error("creation_session_missing"); return state;
  }
  private async append(id: TaskSessionId, payload: Event["payload"], binding?: Pick<Event,"document_revision"|"stage">, eventId?: string) {
    const head = await this.#d.journal.readHead(id); const state = await this.state(id);
    return this.#d.journal.append(creationJournalEventSchema.parse({ schema_version: 1, task_session_id: id,
      event_id: eventId ?? crypto.randomUUID(), sequence: head?.event_count ?? 0,
      timestamp: this.#d.clock.now().toISOString(), document_revision: binding?.document_revision ?? state.document.revision,
      stage: binding?.stage ?? state.session.current_stage, payload }), head?.revision ?? null);
  }
  async message(input: { task_session_id: TaskSessionId; event_id: string; text: string }): Promise<void> {
    const previous = await findEvent(this.#d.journal, input.task_session_id, e => e.event_id === input.event_id);
    if (previous) {
      if (previous.payload.type !== "user.message" || previous.payload.text !== input.text) throw new Error("journal_id_conflict");
      return;
    }
    await this.append(input.task_session_id, { type: "user.message", text: input.text }, undefined, input.event_id);
  }
  private async previews(id: TaskSessionId, refs: unknown[], afterVerification?: () => Promise<void>): Promise<ArtifactRef[]> {
    const result: ArtifactRef[] = [];
    for (const raw of refs) {
      const ref = artifactRefSchema.parse(raw);
      const verified = artifactRefSchema.parse(await this.#d.artifacts.verify(id, ref));
      if (canonical(ref) !== canonical(verified)) throw new Error("preview_identity_mismatch");
      if (afterVerification) await afterVerification();
      result.push(verified);
    }
    return result;
  }
  private async response(id: TaskSessionId, continuationId: string, event: Event, events: Event[]) {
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
      text: observation?.payload.type === "action.observation" && observation.payload.status === "failed" ? `Action failed: ${JSON.stringify(observation.payload.output)}` : decision.assistant_message, verified_previews }, event);
  }
  /** Fresh trusted admission after preparation; owner services call it at their commit boundary. */
  private async admitAction(input: CreationRunInput, decisionEvent: Event, action: Event, expectedRevision: number) {
    if (decisionEvent.payload.type !== "model.decision" || action.payload.type !== "action.intent") throw new Error("action_missing");
    input.signal.throwIfAborted();
    const decision = decisionEvent.payload.decision;
    const metadata = decision.type === "command" ? this.#d.registry.snapshot().find(c => c.id === decision.tool.id && c.version === decision.tool.version) : undefined;
    const key = metadata?.idempotency === "keyed" ? await digest({ task_session_id: input.task_session_id, operation_id: action.payload.operation_id }) : undefined;
    const before = await this.state(input.task_session_id);
    const context = await this.#d.authorization.resolve(before, input.signal, decision.type === "command" ? { kind: "command", phase: "dispatch", operation_id: action.payload.operation_id, tool: decision.tool } : { kind: "context" });
    let requestSequence = -1;
    let trustedSequence = -1;
    let scannedCount = 0;
    const requestId = decisionEvent.payload.request_event_id;
    await scan(this.#d.journal, input.task_session_id, event => {
      scannedCount = event.sequence + 1;
      if (event.event_id === requestId) requestSequence = event.sequence;
      if (event.payload.type === "user.message" || event.payload.type === "control.notice") trustedSequence = event.sequence;
    });
    const state = await this.state(input.task_session_id);
    const head = await this.#d.journal.readHead(input.task_session_id);
    const continuation = head?.continuation;
    if (continuation?.status !== "active" || continuation.continuation_id !== input.continuation_id ||
        continuation.active_action?.event_id !== action.event_id || continuation.active_action.operation_id !== action.payload.operation_id ||
        continuation.active_decision?.event_id !== decisionEvent.event_id) throw new CreationActionAdmissionError("action_not_owned");
    if (head?.event_count !== scannedCount || requestSequence < 0 || trustedSequence > requestSequence ||
        before.revision !== expectedRevision || state.revision !== expectedRevision || state.document.revision !== action.document_revision ||
        state.session.current_stage !== action.stage || state.session.phase !== "working") throw new CreationActionAdmissionError("stale_candidate");
    input.signal.throwIfAborted();
    const request: AgentCommandRequestV1 | undefined = decision.type === "command" ? this.#d.registry.authorize({
      schema_version: 1, command_id: `cmd_${action.event_id.replaceAll("-", "")}`, task_id: context.task.id,
      command: decision.tool, input: decision.input, ...(key ? { idempotency_key: key } : {}),
    }, { ...context, signal: AbortSignal.any([context.signal, input.signal]) }) : undefined;
    return { state, context: { ...context, signal: AbortSignal.any([context.signal, input.signal]) }, request };
  }
  private async act(input: CreationRunInput, decisionEvent: Event, action: Event, recovering: boolean): Promise<AgentCommandReconciliation> {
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
      return { status: op.status === "prepared" || op.status === "dispatched" ? "unknown" as const : op.status === "cancelled" ? "failed" as const : op.status, output: op.outcome ?? { status: op.status } };
    };
    if (existing) {
      if (existing.status !== "prepared") {
        // Submitted work reconciles against its original payload even after intent changes.
        await resolveCreationOperationPayload(this.#d.journal, this.#d.sessions, input.task_session_id, existing.id);
      }
      return observeOperation((await this.state(input.task_session_id)).revision);
    }
    const metadata = decision.type === "command" ? this.#d.registry.snapshot().find(c => c.id === decision.tool.id && c.version === decision.tool.version) : undefined;
    if (decision.type === "command" && recovering && metadata?.idempotency === "keyed" && metadata.side_effect !== "external-cost") {
      // Durable owner lookup is not a new mutation admission. Never turn a stale receipt into a resubmit.
      const idempotency_key = await digest({ task_session_id: input.task_session_id, operation_id });
      if (metadata.has_read_only_lookup) {
        const context = await this.#d.authorization.resolve(state, input.signal, { kind: "command", phase: "lookup", operation_id, tool: decision.tool });
        const receipt = await this.#d.registry.lookupCreation({ schema_version: 1, command_id: `cmd_${action.event_id.replaceAll("-", "")}`,
          task_id: context.task.id, command: decision.tool, input: decision.input, idempotency_key }, { ...context, signal: AbortSignal.any([context.signal, input.signal]) });
        if (receipt !== undefined) return receipt;
      }
      // Missing original proof requires the normal fresh admission/deadline. The
      // legacy reconciliation callback may repair state and is not a read-only lookup.

    }
    const admission = await this.admitAction(input, decisionEvent, action, state.revision);
    const beforeCommit = async () => { await this.admitAction(input, decisionEvent, action, state.revision); };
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
      await this.previews(input.task_session_id, decision.document.artifacts.map(a => a.content).filter(ref => typeof ref === "object"), beforeCommit);
      const result = await this.#d.sessions.reviseDocument({ ...command, document: decision.document }, beforeCommit);
      return { status: "succeeded", output: { receipt_revision: result.revision } };
    }
    if (decision.type === "submit_review") {
      await this.previews(input.task_session_id, decision.artifacts.map(ref => state.document.artifacts.find(a => a.id === ref.id && a.revision === ref.revision)?.content).filter(ref => typeof ref === "object"), beforeCommit);
      const result = await this.#d.sessions.submitReview({ ...command, stage: decision.stage, document_revision: decision.document_revision, artifacts: decision.artifacts, summary: decision.summary }, beforeCommit);
      return { status: "succeeded", output: { receipt_revision: result.revision } };
    }
    throw new Error("invalid_action");
  }
  async run(input: CreationRunInput): Promise<CreationRunResult> {
    const id = input.task_session_id;
    try {
      let head = await this.#d.journal.readHead(id); let state = await this.state(id);
      if (!head?.continuation || head.continuation.status !== "active") {
        if (state.session.phase !== "working") return { status: state.session.phase, reason: state.session.phase };
        if (head?.continuation?.continuation_id === input.continuation_id) return { status: "yielded", reason: "continuation_finished" };
        await this.append(id, { type: "continuation.start", continuation_id: input.continuation_id, model_call_limit: input.model_call_limit, tool_call_limit: input.tool_call_limit });
      }
      for (;;) {
        head = await this.#d.journal.readHead(id); state = await this.state(id);
        const c = head!.continuation!; const run = { continuation_id: c.continuation_id };
        if (c.continuation_id !== input.continuation_id) return { status: "blocked", reason: "active_continuation" };
        if (input.signal.aborted) {
          if (c.active_action) {
            const operation = state.operations.find(op => op.id === c.active_action!.operation_id);
            if (operation) await this.#d.operations.cancel({ task_session_id: id, operation_id: operation.id, expected_revision: state.revision });
            // Keep the journal cursor: cancellation cannot erase a mutation's unknown receipt.
            return { status: "cancelled", reason: "reconciliation_pending" };
          }
          await this.append(id, { type: "continuation.cancel", ...run, reason: "cancelled" }); return { status: "cancelled", reason: "cancelled" };
        }
        if (c.active_request) return { status: "unknown", reason: "model_reply_unknown" };
        if(this.#d.phaseFeedback&&c.active_action){const result=await new CreationPhaseFeedbackRunner({...this.#d,port:this.#d.phaseFeedback}).run(input);if(result)return result;}
        const { events, operationTools, acknowledgedCatalogRevision } = await history(this.#d.journal, id);
        if (c.active_decision) {
          const event = events.find(e => e.event_id === c.active_decision!.event_id)!;
          if (event.payload.type !== "model.decision") throw new Error("decision_missing");
          if (c.active_decision.action_status === "completed" || event.payload.decision.type === "reply") {
            await this.response(id, c.continuation_id, event, events);
            if (event.payload.decision.type === "reply") { await this.append(id, { type: "continuation.yield", ...run, reason: "reply" }); return { status: "yielded", reason: "reply" }; }
            continue;
          }
          if (!c.active_action && c.tool_calls >= c.tool_call_limit) {
            await this.append(id, { type: "continuation.cancel", ...run, reason: "tool_budget" }); return { status: "blocked", reason: "tool_budget" };
          }
          const previous = c.active_action && events.find(e => e.event_id === c.active_action!.event_id);
          const action = previous ?? (await this.append(id, { type: "action.intent", ...run, decision_event_id: event.event_id, operation_id: crypto.randomUUID() }, event)).event;
          if (action.payload.type !== "action.intent") throw new Error("action_missing");
          let outcome: AgentCommandReconciliation;
          try { outcome = await this.act(input, event, action, !!previous); }
          catch (error) {
            if (error instanceof CreationActionAdmissionError && error.message === "action_not_owned") {
              const owner = (await this.#d.journal.readHead(id))?.continuation;
              return { status: owner?.status === "cancelled" ? "cancelled" : "blocked", reason: "action_not_owned" };
            }
            const latest = await this.state(id);
            const ledgerOperation = latest.operations.find(o => o.id === (action.payload.type === "action.intent" ? action.payload.operation_id : ""));
            const pendingOperation = ledgerOperation && ["prepared", "dispatched", "running", "unknown"].includes(ledgerOperation.status);
            const uncertain = pendingOperation || (!ledgerOperation && !!previous && !(error instanceof CreationActionAdmissionError));
            outcome = { status: uncertain ? "unknown" : "failed", output: { reason: error instanceof Error ? error.message.slice(0, 4096) : "command_failed" } };
          }
          if (outcome.status === "succeeded" && (event.payload.decision.type === "revise_document" || event.payload.decision.type === "submit_review") &&
              !events.some(e => e.payload.type === "application.receipt" && e.payload.action_event_id === action.event_id)) {
            const receiptState = await this.state(id);
            const operationId = action.payload.operation_id;
            const receipt = receiptState.receipts.find(r => r.operation_id === operationId);
            if (!receipt) throw new Error("application_receipt_missing");
            await this.append(id, { type: "application.receipt", ...run, action_event_id: action.event_id, operation_id: operationId, receipt_revision: receipt.revision }, action);
          }
          await this.append(id, { type: "action.observation", ...run, action_event_id: action.event_id, operation_id: action.payload.operation_id, status: outcome.status, output: boundedOutput(outcome.output) }, action);
          if (outcome.status === "unknown" || outcome.status === "running") return { status: outcome.status, reason: "operation_pending" };
          continue;
        }
        if (state.session.phase !== "working") {
          await this.append(id, { type: state.session.phase === "completed" ? "continuation.finish" : "continuation.yield", ...run, reason: state.session.phase });
          return { status: state.session.phase, reason: state.session.phase };
        }
        if (c.model_calls >= c.model_call_limit) { await this.append(id, { type: "continuation.yield", ...run, reason: "model_budget" }); return { status: "yielded", reason: "model_budget" }; }
        const context = await this.#d.authorization.resolve(state, input.signal, { kind: "context" });
        // A reservation alone does not prove its notices reached the model.
        const cursor = acknowledgedCatalogRevision ?? state.session.resource_catalog_revision;
        const resources = await this.#d.resources.resolve(state, cursor);
        const fresh = await this.state(id); const freshHead = await this.#d.journal.readHead(id);
        if (fresh.revision !== state.revision || freshHead?.revision !== head?.revision) continue;
        let turn: CreationTurnV1; let applied: readonly CreationAppliedResourceV1[];
        try {
          const catalog = resourceChangesPageSchema.parse(resources.catalog);
          const catalogScope = state.session.project_id ? {kind:"project" as const,project_id:state.session.project_id} : {kind:"global" as const};
          if (catalog.after_revision !== cursor || !sameResourceScope(catalog.scope,catalogScope)) throw Error("creation_catalog_binding_mismatch");
          applied = parseCreationAppliedResources(resources.applied_resources);
          const messages: CreationTurnV1["messages"] = events.flatMap(e => e.payload.type === "user.message" || e.payload.type === "control.notice" ? [{ role: "user" as const, text: e.payload.text, previews: [] }] : []);
          const observations = new Map<string, CreationTurnV1["observations"][number]>();
          for (const e of events) if (e.payload.type === "action.observation") {
            const observation = e.payload;
            const tool = operationTools.get(observation.operation_id);
            if (!tool) throw new Error("context_limit");
            observations.set(observation.operation_id, { operation_id: observation.operation_id, tool, status: observation.status, output: observation.output });
          }
          const { scope, project_id, current_stage, phase, execution_policy } = state.session;
          turn = parseCreationTurn({ schema_version: 1, task_session_id: id, scope, ...(project_id ? { project_id } : {}), current_stage, phase, execution_policy, document: state.document,
            messages, review_state: {
              ...(state.session.pending_review ? { pending_review: (({ summary: _summary, ...ref }) => ref)(state.session.pending_review) } : {}),
              confirmations: state.session.confirmations.map(({ summary: _summary, ...ref }) => ref),
            }, observations: [...observations.values()].filter((o, index, all) => o.status !== "succeeded" || index >= all.length - 16), tools: this.#d.registry.creationDescriptors(context.task.allowed_commands),
            resource_catalog: catalog, resource_context_issues: resources.diagnostics ?? [],...(resources.source_links?{source_links:resources.source_links}:{}),
            remaining_model_calls: c.model_call_limit - c.model_calls, remaining_tool_calls: c.tool_call_limit - c.tool_calls });
          if (!this.#d.context.fits(turn, applied)) throw new Error("context_limit");
          // Optional assistant history only consumes space after all essential state fits.
          const selected = new Set<string>();
          for (const e of events.filter(e => e.payload.type === "assistant.response").slice(-8).reverse()) {
            if (e.payload.type !== "assistant.response") continue;
            selected.add(e.event_id);
            try {
              const candidate = parseCreationTurn({ ...turn, messages: events.flatMap<CreationTurnV1["messages"][number]>(entry => {
                const payload = entry.payload;
                if (payload.type === "user.message" || payload.type === "control.notice") return [{ role: "user" as const, text: payload.text, previews: [] as ArtifactRef[] }];
                if (payload.type === "assistant.response" && selected.has(entry.event_id)) return [{ role: "assistant" as const, text: payload.text, previews: payload.verified_previews }];
                return [];
              }) });
              if (this.#d.context.fits(candidate, applied)) turn = candidate; else selected.delete(e.event_id);
            } catch { selected.delete(e.event_id); }
          }
        } catch { await this.append(id, { type: "continuation.yield", ...run, reason: "context_limit" }); return { status: "blocked", reason: "context_limit" }; }
        const request = await this.#d.journal.append(creationJournalEventSchema.parse({ schema_version: 1, task_session_id: id,
          event_id: crypto.randomUUID(), sequence: head!.event_count, timestamp: this.#d.clock.now().toISOString(),
          document_revision: state.document.revision, stage: state.session.current_stage,
          payload: { type: "model.request", ...run, resource_catalog: turn.resource_catalog, resource_context_issues: turn.resource_context_issues, applied_resources: applied.map(creationAppliedResourceProof) } }), head!.revision);
        if (!request.appended) return { status: "unknown", reason: "model_reply_unknown" };
        const reservedState = await this.state(id); const reservedHead = await this.#d.journal.readHead(id);
        if (reservedState.revision !== state.revision || reservedHead?.revision !== request.head.revision) {
          await this.append(id, { type: "model.failure", ...run, request_event_id: request.event.event_id, message: "Context changed before model invocation" }, request.event);
          continue;
        }
        let decision: CreationDecisionV1;
        try { decision = parseCreationDecision(await this.#d.decisions.decide(turn, { signal: input.signal, applied_resources: applied })); }
        catch { await this.append(id, { type: "model.unknown", ...run, request_event_id: request.event.event_id, message: "Model reply unavailable; explicit host recovery required" }, request.event); return { status: "unknown", reason: "model_reply_unknown" }; }
        await this.append(id, { type: "model.decision", ...run, request_event_id: request.event.event_id, decision }, request.event);
      }
    } catch (error) { return { status: "blocked", reason: error instanceof Error ? error.message : "runner_failed" }; }
  }
}
