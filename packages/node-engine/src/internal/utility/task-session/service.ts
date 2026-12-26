import {providerRequestTimeoutPolicy} from "@onepix/model-ports";
import { setTaskArchive, settledForArchive } from "./archive.js";
import { createHash } from "node:crypto";

import type {
  AgentConversationContextItemV1,
  AgentConversationDecisionV1,
  AgentConversationRequestV1,
  AgentConversationSkillV1,
  AgentConversationTurnV1,
} from "@onepix/agent-contracts";
import type { AgentConversationDecisionPort } from "@onepix/agent-runtime";
import type {
  TaskConversationStore,
  TaskSessionStore,
} from "@onepix/application";
import {
  taskSessionApproveRequestSchema,
  taskSessionCancelRequestSchema,
  taskSessionCreateAgentRequestSchema,
  taskSessionCreateManualRequestSchema,
  taskSessionDeleteRequestSchema,
  taskSessionGenerateRequestSchema,
  taskSessionGetRequestSchema,
  taskSessionListRequestSchema,
  taskSessionRejectRequestSchema,
  taskSessionSendRequestSchema,
  taskSessionSubscriptionEventSchema,
  taskSessionUpdateRequestSchema,
  type AgentPlanRequestIpcV1,
  type AgentPlanSummaryV1,
  type TaskSessionApproveRequestV1,
  type TaskSessionCancelRequestV1,
  type TaskSessionCreateAgentRequestV1,
  type TaskSessionCreateManualRequestV1,
  type TaskSessionDeleteRequestV1,
  type TaskSessionDeleteResultV1,
  type TaskSessionDetailViewV1,
  type TaskSessionGenerateRequestV1,
  type TaskSessionGetRequestV1,
  type TaskSessionListRequestV1,
  type TaskSessionPageViewV1,
  type TaskSessionRejectRequestV1,
  type TaskSessionRunSummaryV1,
  type TaskSessionSendRequestV1,
  type TaskSessionSubscriptionEventV1,
  type TaskSessionSummaryViewV1,
  type TaskSessionUpdateRequestV1,
} from "@onepix/contracts";
import {
  onePixErrorCodeSchema,
  taskConversationEventSchema,
  taskSessionSchema,
  type OnePixErrorCode,
  type TaskConversationEventV1,
  type TaskId,
  type TaskSessionId,
  type TaskSessionV1,
} from "@onepix/domain";

interface ActiveConversationOperation {
  readonly controller: AbortController;
  readonly operationId: string;
  cancelledByUser: boolean;
  deltaSequence: number;
  turnSequence?: number;
}

type AssistantFailureStage = "cancellation" | "context" | "conversation" | "planning";

export interface TaskSessionPlanningResult {
  readonly agent_session_id: string;
  readonly error?: import("@onepix/agent-contracts").AgentPublicErrorV1;
  readonly original_generate?: import("@onepix/contracts").TaskSessionGenerateRequestV1;
  readonly failure_code?: string;
  readonly pipeline_task_id?: TaskId;
  readonly plan?: AgentPlanSummaryV1;
  readonly status?: string;
}

export interface TaskSessionPlannerPort {
  approve(agentSessionId: string, signal?: AbortSignal): Promise<TaskSessionPlanningResult>;
  cancel(agentSessionId: string, signal?: AbortSignal): Promise<TaskSessionPlanningResult>;
  get(agentSessionId: string, signal?: AbortSignal): Promise<TaskSessionPlanningResult | undefined>;
  plan(request: AgentPlanRequestIpcV1, signal?: AbortSignal): Promise<TaskSessionPlanningResult>;
  reject(agentSessionId: string, reason: string, signal?: AbortSignal): Promise<TaskSessionPlanningResult>;
}

export interface TaskSessionConversationContextPort {
  load(
    taskSession: TaskSessionV1,
    signal?: AbortSignal,
  ): Promise<{
    readonly context: readonly AgentConversationContextItemV1[];
    readonly skills: readonly AgentConversationSkillV1[];
  }>;
}

export interface UtilityTaskSessionServiceDependencies {
  readonly clock: { now(): Date };
  readonly context: TaskSessionConversationContextPort;
  readonly conversation: AgentConversationDecisionPort;
  readonly conversations: TaskConversationStore;
  readonly histories?: { delete(taskId: TaskId, signal: AbortSignal): Promise<void> } | undefined;
  readonly planner: TaskSessionPlannerPort;
  readonly reconcile?: (() => Promise<void>) | undefined;
  readonly runs?: {
    cancel(taskId: TaskId): Promise<void>;
    status?(taskId: TaskId): Promise<"cancelled" | "completed" | "failed" | "running" | undefined>;
  } | undefined;
  readonly sessions: TaskSessionStore;
}

export class UtilityTaskSessionService {
  readonly #dependencies: UtilityTaskSessionServiceDependencies;
  readonly #listeners = new Set<(event: TaskSessionSubscriptionEventV1) => void>();
  readonly #activeConversations = new Map<TaskSessionId, ActiveConversationOperation>();
  readonly #pendingRunOutcomes = new Map<
    TaskId,
    "cancelled" | "completed" | "failed"
  >();
  readonly #sequences = new Map<TaskSessionId, number>();

  constructor(dependencies: UtilityTaskSessionServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async initialize(): Promise<void> {
    await this.#dependencies.reconcile?.();
    await this.#reconcileRunningSessions();
  }

  subscribe(listener: (event: TaskSessionSubscriptionEventV1) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async createAgent(
    rawRequest: TaskSessionCreateAgentRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionCreateAgentRequestSchema.parse(rawRequest);
    signal?.throwIfAborted();
    const existing = await this.#dependencies.sessions.get(request.task_session_id);
    if (existing !== undefined) {
      if (request.initial_message === undefined) return this.#detail(existing, {}, signal);
      return this.#resumeInitialAgentMessage(existing, request, request.initial_message, signal);
    }
    const timestamp = this.#dependencies.clock.now().toISOString();
    const session = taskSessionSchema.parse({
      agent_session_ids: [],
      ...(request.agent_composition === undefined
        ? {}
        : { agent_composition: request.agent_composition }),
      created_at: timestamp,
      display_title: request.display_title,
      kind: "agent",
      output_policy: request.output_policy,
      phase: request.initial_message === undefined ? "draft" : "conversing",
      ...(request.project_id === undefined ? {} : { project_id: request.project_id }),
      revision: 0,
      run_task_ids: [],
      schema_version: 1,
      task_session_id: request.task_session_id,
      updated_at: timestamp,
    });
    if (!(await this.#dependencies.sessions.save(session, null))) {
      const reconciled = await this.#dependencies.sessions.get(session.task_session_id);
      if (reconciled === undefined) throw conflictError();
      if (request.initial_message === undefined) return this.#detail(reconciled, {}, signal);
      return this.#resumeInitialAgentMessage(
        reconciled,
        request,
        request.initial_message,
        signal,
      );
    }
    if (request.initial_message === undefined) {
      const detail = await this.#detail(session, {}, signal);
      this.#publish(detail);
      return detail;
    }
    return this.#resumeInitialAgentMessage(session, request, request.initial_message, signal);
  }

  async createManual(
    rawRequest: TaskSessionCreateManualRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionCreateManualRequestSchema.parse(rawRequest);
    signal?.throwIfAborted();
    const existing = await this.#dependencies.sessions.get(request.task_session_id);
    if (existing !== undefined) return this.#detail(existing, {}, signal);
    const timestamp = this.#dependencies.clock.now().toISOString();
    const session = taskSessionSchema.parse({
      agent_session_ids: [],
      created_at: timestamp,
      display_title: request.display_title,
      kind: "manual",
      manual_draft: request.draft,
      output_policy: request.output_policy,
      phase: "draft",
      ...(request.project_id === undefined ? {} : { project_id: request.project_id }),
      revision: 0,
      run_task_ids: [],
      schema_version: 1,
      task_session_id: request.task_session_id,
      updated_at: timestamp,
    });
    if (!(await this.#dependencies.sessions.save(session, null))) throw conflictError();
    const detail = await this.#detail(session, {}, signal);
    this.#publish(detail);
    return detail;
  }

  async send(
    rawRequest: TaskSessionSendRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionSendRequestSchema.parse(rawRequest);
    if (request.recovery_control) throw new Error("task_recovery_original_operation_missing");
    const session = await this.#required(request.task_session_id);
    if (session.kind !== "agent") throw new Error("task_session_kind_invalid");
    return this.#runConversation(session, request, "auto", signal);
  }

  async generate(
    rawRequest: TaskSessionGenerateRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionGenerateRequestSchema.parse(rawRequest);
    const session = await this.#required(request.task_session_id);
    if (session.kind !== "agent") throw new Error("task_session_kind_invalid");
    return this.#runConversation(session, request, "user_requested", signal);
  }

  async get(
    rawRequest: TaskSessionGetRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionGetRequestSchema.parse(rawRequest);
    return this.#detail(await this.#required(request.task_session_id), request, signal);
  }

  async list(
    rawRequest: TaskSessionListRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionPageViewV1> {
    const request = taskSessionListRequestSchema.parse(rawRequest);
    signal?.throwIfAborted();
    const page = await this.#dependencies.sessions.list({
      archived: request.archived ?? false,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.page_size === undefined ? {} : { limit: request.page_size }),
      ...(request.phase === undefined ? {} : { phase: request.phase }),
      ...(request.project_id === undefined ? {} : { project_id: request.project_id }),
      ...(request.search === undefined ? {} : { search: request.search }),
    });
    return {
      items: await Promise.all(page.items.map((session) => this.#summary(session))),
      ...(page.next_cursor === undefined ? {} : { next_cursor: page.next_cursor }),
      schema_version: 1,
    };
  }

  async update(
    rawRequest: TaskSessionUpdateRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionUpdateRequestSchema.parse(rawRequest);
    signal?.throwIfAborted();
    let current = await this.#required(request.task_session_id);
    if (request.archived !== undefined) {
      const next = await setTaskArchive(this.#dependencies.sessions, current,
        {expected_revision: request.expected_revision, archived: request.archived}, this.#dependencies.clock,
        async () => (await this.#summary(current)).can_archive === true, conflictError);
      const detail = await this.#detail(next, {}, signal);
      this.#publish(detail);
      return detail;
    }
    if (current.archived_at) throw conflictError();
    if (current.revision !== request.expected_revision) {
      const matches =
        (request.display_title === undefined || current.display_title === request.display_title) &&
        (request.draft === undefined || JSON.stringify(current.manual_draft) === JSON.stringify(request.draft)) &&
        (request.agent_composition === undefined ||
          JSON.stringify(current.agent_composition) === JSON.stringify(request.agent_composition)) &&
        (request.run_task_id === undefined || current.run_task_ids.includes(request.run_task_id));
      if (matches) return this.#detail(current, {}, signal);
      throw conflictError();
    }
    if (request.draft !== undefined && current.kind !== "manual") {
      throw new Error("task_session_kind_invalid");
    }
    if (request.agent_composition !== undefined && current.kind !== "agent") {
      throw new Error("task_session_kind_invalid");
    }
    const next = taskSessionSchema.parse({
      ...current,
      ...(request.display_title === undefined ? {} : { display_title: request.display_title }),
      ...(request.agent_composition === undefined
        ? {}
        : { agent_composition: request.agent_composition }),
      ...(request.draft === undefined ? {} : { manual_draft: request.draft }),
      ...(request.run_task_id === undefined ? {} : {
        phase: "running" as const,
        run_task_ids: current.run_task_ids.includes(request.run_task_id)
          ? current.run_task_ids
          : [...current.run_task_ids, request.run_task_id],
      }),
      revision: current.revision + 1,
      updated_at: this.#dependencies.clock.now().toISOString(),
    });
    if (!(await this.#dependencies.sessions.save(next, current.revision))) throw conflictError();
    if (request.run_task_id !== undefined) {
      const outcome = this.#pendingRunOutcomes.get(request.run_task_id) ??
        await this.#dependencies.runs?.status?.(request.run_task_id);
      if (outcome === "cancelled" || outcome === "completed" || outcome === "failed") {
        await this.observeRunOutcome(request.run_task_id, outcome);
      }
    }
    const reconciled = request.run_task_id === undefined
      ? next
      : await this.#required(request.task_session_id);
    const detail = await this.#detail(reconciled, {}, signal);
    this.#publish(detail);
    return detail;
  }

  async approve(
    rawRequest: TaskSessionApproveRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionApproveRequestSchema.parse(rawRequest);
    return this.#agentMutation(request, "approve", undefined, signal);
  }

  async reject(
    rawRequest: TaskSessionRejectRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionRejectRequestSchema.parse(rawRequest);
    return this.#agentMutation(request, "reject", request.reason, signal);
  }

  async cancel(
    rawRequest: TaskSessionCancelRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    const request = taskSessionCancelRequestSchema.parse(rawRequest);
    let current = await this.#required(request.task_session_id);
    if (current.kind === "manual") {
      if (current.revision !== request.expected_revision) throw conflictError();
      if (current.phase !== "running") return this.#detail(current, {}, signal);
      const taskId = current.run_task_ids.at(-1);
      if (taskId === undefined || this.#dependencies.runs === undefined) {
        throw new Error("task_session_run_unavailable");
      }
      await this.#dependencies.runs.cancel(taskId);
      current = await this.#required(request.task_session_id);
      if (current.last_outcome === "cancelled" && current.phase === "idle") {
        return this.#detail(current, {}, signal);
      }
      const next = taskSessionSchema.parse({
        ...current,
        last_outcome: "cancelled",
        phase: "idle",
        revision: current.revision + 1,
        updated_at: this.#dependencies.clock.now().toISOString(),
      });
      if (!(await this.#dependencies.sessions.save(next, current.revision))) throw conflictError();
      const detail = await this.#detail(next, {}, signal);
      this.#publish(detail);
      return detail;
    }
    const active = this.#activeConversations.get(request.task_session_id);
    if (active !== undefined) {
      if (current.revision !== request.expected_revision) throw conflictError();
      active.cancelledByUser = true;
      active.controller.abort(taskCancelledError());
      if (active.turnSequence === undefined) {
        return this.#detail(current, {}, signal);
      }
      const events = await this.#failRunningActivities(
        current.task_session_id,
        active.operationId,
      );
      await this.#appendAssistantFailure(
        current.task_session_id,
        active.operationId,
        "cancellation",
        {
          code: "TASK_CANCELLED",
          reason: "user_cancelled",
          retryable: true,
        },
        events,
      );
      current = await this.#settleCancelledConversation(request.task_session_id);
      const detail = await this.#detail(current, {}, signal);
      this.#publish(detail);
      return detail;
    }
    if (!["awaiting_approval", "planning", "running"].includes(current.phase)) {
      if (current.revision !== request.expected_revision) throw conflictError();
      return this.#detail(current, {}, signal);
    }
    if (current.phase === "planning") {
      if (current.revision !== request.expected_revision) throw conflictError();
      const events = await this.#failRunningActivities(
        current.task_session_id,
        request.idempotency_key,
      );
      await this.#appendAssistantFailure(
        current.task_session_id,
        request.idempotency_key,
        "cancellation",
        {
          code: "TASK_CANCELLED",
          reason: "user_cancelled",
          retryable: true,
        },
        events,
      );
      current = await this.#settleCancelledConversation(request.task_session_id);
      return this.#detail(current, {}, signal);
    }
    return this.#agentMutation(request, "cancel", undefined, signal);
  }

  async delete(
    rawRequest: TaskSessionDeleteRequestV1,
    signal?: AbortSignal,
  ): Promise<TaskSessionDeleteResultV1> {
    const request = taskSessionDeleteRequestSchema.parse(rawRequest);
    signal?.throwIfAborted();
    let current = await this.#required(request.task_session_id);
    if (["planning", "running"].includes(current.phase)) {
      throw Object.assign(new Error("task_session_active"), { code: "TASK_ACTIVE" });
    }
    if (current.revision !== request.expected_revision) throw conflictError();
    try {
      for (const taskId of [...current.run_task_ids].reverse()) {
        await this.#dependencies.histories?.delete(
          taskId,
          signal ?? new AbortController().signal,
        );
      }
    } catch (error) {
      const warning = taskSessionSchema.parse({
        ...current,
        persistence_warning: true,
        revision: current.revision + 1,
        updated_at: this.#dependencies.clock.now().toISOString(),
      });
      if (await this.#dependencies.sessions.save(warning, current.revision)) {
        this.#publish(await this.#detail(warning, {}, signal));
      }
      throw error;
    }
    if (!(await this.#dependencies.sessions.remove(
      request.task_session_id,
      current.revision,
    ))) throw conflictError();
    await this.#dependencies.conversations.remove(request.task_session_id);
    return { removed: true, task_session_id: request.task_session_id };
  }

  async observeRunOutcome(
    taskId: TaskId,
    outcome: "cancelled" | "completed" | "failed",
  ): Promise<void> {
    this.#rememberPendingRunOutcome(taskId, outcome);
    let linked = await this.#linkedRunSession(taskId);
    if (linked === undefined) {
      linked = await this.#linkedRunSession(taskId);
      if (linked === undefined) return;
    }
    for (;;) {
      if (
        linked.run_task_ids.at(-1) !== taskId ||
        (linked.phase === "idle" && linked.last_outcome === outcome)
      ) {
        this.#pendingRunOutcomes.delete(taskId);
        return;
      }
      const next = taskSessionSchema.parse({
        ...linked,
        last_outcome: outcome,
        phase: "idle",
        revision: linked.revision + 1,
        updated_at: this.#dependencies.clock.now().toISOString(),
      });
      if (await this.#dependencies.sessions.save(next, linked.revision)) {
        this.#pendingRunOutcomes.delete(taskId);
        const detail = await this.#detail(next, {});
        this.#publish(detail);
        return;
      }
      linked = await this.#required(linked.task_session_id);
    }
  }

  async #linkedRunSession(taskId: TaskId): Promise<TaskSessionV1 | undefined> {
    let cursor: TaskSessionId | undefined;
    do {
      const page = await this.#dependencies.sessions.list({
        ...(cursor === undefined ? {} : { cursor }),
        limit: 100,
      });
      const linked = page.items.find((session) => session.run_task_ids.includes(taskId));
      if (linked !== undefined) return linked;
      cursor = page.next_cursor;
    } while (cursor !== undefined);
    return undefined;
  }

  #rememberPendingRunOutcome(
    taskId: TaskId,
    outcome: "cancelled" | "completed" | "failed",
  ): void {
    this.#pendingRunOutcomes.delete(taskId);
    this.#pendingRunOutcomes.set(taskId, outcome);
    while (this.#pendingRunOutcomes.size > 100) {
      const oldest = this.#pendingRunOutcomes.keys().next().value;
      if (oldest === undefined) break;
      this.#pendingRunOutcomes.delete(oldest);
    }
  }

  async #resumeInitialAgentMessage(
    session: TaskSessionV1,
    request: TaskSessionCreateAgentRequestV1,
    initialMessage: string,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    return this.#runConversation(session, {
      expected_revision: session.revision,
      idempotency_key: request.idempotency_key,
      message: initialMessage,
      schema_version: 1,
      task_session_id: request.task_session_id,
    }, "auto", signal);
  }

  async #runConversation(
    session: TaskSessionV1,
    request: TaskSessionSendRequestV1 | TaskSessionGenerateRequestV1,
    planningIntent: "auto" | "user_requested",
    externalSignal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    externalSignal?.throwIfAborted();
    if (session.archived_at) throw conflictError();
    if (this.#activeConversations.has(session.task_session_id)) throw taskActiveError();
    const active: ActiveConversationOperation = {
      cancelledByUser: false,
      controller: new AbortController(),
      deltaSequence: 0,
      operationId: request.idempotency_key,
    };
    const abortFromExternal = (): void => active.controller.abort(externalSignal?.reason);
    externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
    this.#activeConversations.set(session.task_session_id, active);
    try {
      return await this.#converse(
        session,
        request,
        planningIntent,
        active,
      );
    } finally {
      externalSignal?.removeEventListener("abort", abortFromExternal);
      if (this.#activeConversations.get(session.task_session_id) === active) {
        this.#activeConversations.delete(session.task_session_id);
      }
    }
  }

  async #converse(
    initialSession: TaskSessionV1,
    request: TaskSessionSendRequestV1 | TaskSessionGenerateRequestV1,
    planningIntent: "auto" | "user_requested",
    active: ActiveConversationOperation,
  ): Promise<TaskSessionDetailViewV1> {
    const { signal } = active.controller;
    this.#assertActive(initialSession.task_session_id, active);
    let events = await this.#allEvents(initialSession.task_session_id);
    this.#assertActive(initialSession.task_session_id, active);
    const operationSuffix = request.idempotency_key.slice("task_session_operation_".length);
    const userEventId = `task_session_event_${operationSuffix}`;
    const assistantEventId = derivedEventId(request.idempotency_key, "assistant");
    const linkedEventId = derivedEventId(request.idempotency_key, "plan");
    const priorAssistant = events.find((event) => event.event_id === assistantEventId);
    const priorLink = events.find((event) => event.event_id === linkedEventId);
    if (priorAssistant !== undefined && (
      planningIntent === "auto" || priorLink !== undefined || initialSession.phase === "awaiting_approval"
    )) {
      return this.#detail(await this.#required(initialSession.task_session_id), {}, signal);
    }
    let latestUserMessage: string;
    let latestUserEvent: TaskConversationEventV1 | undefined;
    if ("message" in request) {
      const priorUser = events.find((event) => event.event_id === userEventId);
      if (priorUser === undefined) {
        if (initialSession.revision !== request.expected_revision) throw conflictError();
        const appended = await this.#dependencies.conversations.append(
          taskConversationEventSchema.parse({
            event_id: userEventId,
            payload: { message: request.message, type: "user.message" },
            schema_version: 1,
            sequence: nextSequence(events),
            task_session_id: initialSession.task_session_id,
            timestamp: this.#dependencies.clock.now().toISOString(),
          }),
          lastSequence(events),
        );
        if (appended.appended) {
          events = [...events, appended.event];
          await this.#dependencies.sessions.updateLatestUserMessage(
            initialSession.task_session_id,
            request.message,
          );
        }
      }
      latestUserMessage = request.message;
      latestUserEvent = events.find((event) => event.event_id === userEventId);
    } else {
      if (initialSession.revision !== request.expected_revision) throw conflictError();
      const latest = [...events].reverse().find((event) => event.payload.type === "user.message");
      if (latest?.payload.type !== "user.message") {
        throw new Error("task_session_message_required");
      }
      latestUserMessage = latest.payload.message;
      latestUserEvent = latest;
    }
    if (latestUserEvent?.payload.type !== "user.message") {
      throw new Error("task_session_message_required");
    }
    active.turnSequence = latestUserEvent.sequence;
    if (signal.aborted) {
      if (active.cancelledByUser) {
        await this.#appendAssistantFailure(
          initialSession.task_session_id,
          request.idempotency_key,
          "cancellation",
          {
            code: "TASK_CANCELLED",
            reason: "user_cancelled",
            retryable: true,
          },
          events,
        );
        await this.#settleCancelledConversation(initialSession.task_session_id);
      }
      throw taskCancelledError();
    }
    this.#assertActive(initialSession.task_session_id, active);
    this.#publish(await this.#detail(
      await this.#required(initialSession.task_session_id),
      {},
      signal,
    ));
    let stage: AssistantFailureStage = "context";
    try {
      for (const kind of ["knowledge", "skills"] as const) {
        events = await this.#appendProcessActivity(
          initialSession.task_session_id,
          request.idempotency_key,
          kind,
          "running",
          0,
          events,
        );
      }
      const loaded = await this.#dependencies.context.load(initialSession, signal);
      this.#assertActive(initialSession.task_session_id, active);
      for (const [kind, itemCount] of [
        ["knowledge", loaded.context.filter((item) => item.kind === "knowledge").length],
        ["skills", loaded.skills.length],
      ] as const) {
        events = await this.#appendProcessActivity(
          initialSession.task_session_id,
          request.idempotency_key,
          kind,
          "completed",
          itemCount,
          events,
        );
      }
      stage = "conversation";
      events = await this.#appendProcessActivity(
        initialSession.task_session_id,
        request.idempotency_key,
        "decision",
        "running",
        0,
        events,
      );
      const conversationRequest: AgentConversationRequestV1 = {
        context: [...loaded.context],
        latest_user_message: latestUserMessage,
        planning_intent: planningIntent,
        recent_turns: recentTurns(events),
        ...latestRollingSummary(events),
        schema_version: 1,
        skills: [...loaded.skills],
        task_session_id: initialSession.task_session_id,
      };
      const decision = await this.#dependencies.conversation.decide(
        conversationRequest,
        {
          ...(initialSession.agent_composition?.model_overrides === undefined
            ? {}
            : { modelOverrides: initialSession.agent_composition.model_overrides }),
          onAssistantDelta: (text) => this.#publishReplyDelta(
            initialSession.task_session_id,
            active,
            text,
          ),
          signal,
        },
      );
      this.#assertActive(initialSession.task_session_id, active);
      events = await this.#appendProcessActivity(
        initialSession.task_session_id,
        request.idempotency_key,
        "decision",
        "completed",
        1,
        events,
      );
      const assistant = await this.#dependencies.conversations.append(
        assistantEvent(
          initialSession.task_session_id,
          assistantEventId,
          events,
          decision,
          this.#dependencies.clock.now(),
        ),
        lastSequence(events),
      );
      if (assistant.appended) events = [...events, assistant.event];
      this.#publish(await this.#detail(
        await this.#required(initialSession.task_session_id),
        {},
        signal,
      ));
      if (decision.decision === "continue") {
        this.#assertActive(initialSession.task_session_id, active);
        const next = await this.#saveConversationPhase(initialSession);
        const detail = await this.#detail(next, {}, signal);
        return detail;
      }
      stage = "planning";
      events = await this.#appendProcessActivity(
        initialSession.task_session_id,
        request.idempotency_key,
        "planning",
        "running",
        0,
        events,
      );
      await this.#savePhase(initialSession.task_session_id, "planning");
      const planned = await this.#dependencies.planner.plan(
        planningRequest(initialSession, decision),
        signal,
      );
      this.#assertActive(initialSession.task_session_id, active);
      const planningFailed = ["cancelled", "failed", "interrupted"].includes(
        planned.status ?? "",
      );
      events = await this.#appendProcessActivity(
        initialSession.task_session_id,
        request.idempotency_key,
        "planning",
        planningFailed ? "failed" : "completed",
        planningFailed ? 0 : 1,
        events,
      );
      const linked = await this.#dependencies.conversations.append(
        taskConversationEventSchema.parse({
          event_id: linkedEventId,
          payload: {
            agent_session_id: planned.agent_session_id,
            request_sequence: assistant.event.sequence,
            type: "plan.linked",
          },
          schema_version: 1,
          sequence: nextSequence(events),
          task_session_id: initialSession.task_session_id,
          timestamp: this.#dependencies.clock.now().toISOString(),
        }),
        lastSequence(events),
      );
      if (linked.appended) events = [...events, linked.event];
      const current = await this.#required(initialSession.task_session_id);
      if (planningFailed) {
        events = await this.#appendAssistantFailure(
          initialSession.task_session_id,
          request.idempotency_key,
          "planning",
          normalizeFailure(planned.error ? {
            code: planned.error.diagnostic?.reason ?? planned.error.code,
            retryable: planned.error.retryable,
          } : planned.failure_code),
          events,
        );
        const retryable = taskSessionSchema.parse({
          ...current,
          agent_session_ids: current.agent_session_ids.includes(planned.agent_session_id)
            ? current.agent_session_ids
            : [...current.agent_session_ids, planned.agent_session_id],
          current_agent_session_id: planned.agent_session_id,
          phase: "conversing",
          revision: current.revision + 1,
          updated_at: this.#dependencies.clock.now().toISOString(),
        });
        if (!(await this.#dependencies.sessions.save(retryable, current.revision))) {
          throw conflictError();
        }
        const detail = await this.#detail(retryable, {}, signal);
        this.#publish(detail);
        return detail;
      }
      const next = taskSessionSchema.parse({
        ...current,
        agent_session_ids: current.agent_session_ids.includes(planned.agent_session_id)
          ? current.agent_session_ids
          : [...current.agent_session_ids, planned.agent_session_id],
        current_agent_session_id: planned.agent_session_id,
        phase: "awaiting_approval",
        revision: current.revision + 1,
        updated_at: this.#dependencies.clock.now().toISOString(),
      });
      if (!(await this.#dependencies.sessions.save(next, current.revision))) throw conflictError();
      const detail = await this.#detail(next, {}, signal, planned.plan);
      this.#publish(detail);
      return detail;
    } catch (error) {
      if (signal.aborted) {
        if (!active.cancelledByUser) {
          events = await this.#failRunningActivities(
            initialSession.task_session_id,
            request.idempotency_key,
          );
          await this.#appendAssistantFailure(
            initialSession.task_session_id,
            request.idempotency_key,
            "cancellation",
            { code: "TASK_CANCELLED", retryable: true },
            events,
          );
          await this.#settleCancelledConversation(initialSession.task_session_id);
        }
        throw taskCancelledError();
      }
      if (stage === "context") {
        for (const kind of ["knowledge", "skills"] as const) {
          events = await this.#appendProcessActivity(
            initialSession.task_session_id,
            request.idempotency_key,
            kind,
            "failed",
            0,
            events,
          );
        }
      } else if (stage === "conversation") {
        events = await this.#appendProcessActivity(
          initialSession.task_session_id,
          request.idempotency_key,
          "decision",
          "failed",
          0,
          events,
        );
      } else if (stage === "planning") {
        events = await this.#appendProcessActivity(
          initialSession.task_session_id,
          request.idempotency_key,
          "planning",
          "failed",
          0,
          events,
        );
      }
      await this.#appendAssistantFailure(
        initialSession.task_session_id,
        request.idempotency_key,
        stage,
        normalizeFailure(error),
        events,
      );
      if (stage === "planning") {
        await this.#savePhase(initialSession.task_session_id, "conversing");
      }
      throw error;
    }
  }

  async #saveConversationPhase(initial: TaskSessionV1): Promise<TaskSessionV1> {
    return this.#savePhase(initial.task_session_id, "conversing");
  }

  async #savePhase(
    taskSessionId: TaskSessionId,
    phase: TaskSessionV1["phase"],
  ): Promise<TaskSessionV1> {
    const current = await this.#required(taskSessionId);
    if (current.phase === phase) return current;
    const next = taskSessionSchema.parse({
      ...current,
      phase,
      revision: current.revision + 1,
      updated_at: this.#dependencies.clock.now().toISOString(),
    });
    if (!(await this.#dependencies.sessions.save(next, current.revision))) throw conflictError();
    this.#publish(await this.#detail(next, {}));
    return next;
  }

  async #agentMutation(
    request: TaskSessionApproveRequestV1 | TaskSessionCancelRequestV1 | TaskSessionRejectRequestV1,
    operation: "approve" | "cancel" | "reject",
    reason: string | undefined,
    signal?: AbortSignal,
  ): Promise<TaskSessionDetailViewV1> {
    let current = await this.#required(request.task_session_id);
    if (current.revision !== request.expected_revision) throw conflictError();
    const agentSessionId = current.current_agent_session_id;
    if (agentSessionId === undefined) throw new Error("task_session_agent_missing");
    if (operation === "cancel" && current.phase === "running") {
      const taskId = current.run_task_ids.at(-1);
      if (taskId === undefined || this.#dependencies.runs === undefined) {
        throw new Error("task_session_run_unavailable");
      }
      await this.#dependencies.runs.cancel(taskId);
      current = await this.#required(request.task_session_id);
      if (current.last_outcome === "cancelled" && current.phase === "idle") {
        return this.#detail(current, {}, signal);
      }
    }
    const result = operation === "approve"
      ? await this.#dependencies.planner.approve(agentSessionId, signal)
      : operation === "cancel"
      ? await this.#dependencies.planner.cancel(agentSessionId, signal)
      : await this.#dependencies.planner.reject(agentSessionId, reason!, signal);
    if (operation === "approve" && result.pipeline_task_id === undefined) {
      throw new Error("task_session_run_unavailable");
    }
    const next = taskSessionSchema.parse({
      ...current,
      ...(operation === "cancel" ? { last_outcome: "cancelled" as const } : {}),
      phase: operation === "approve" ? "running" : "idle",
      revision: current.revision + 1,
      updated_at: this.#dependencies.clock.now().toISOString(),
      ...(operation === "approve" && result.pipeline_task_id !== undefined &&
          !current.run_task_ids.includes(result.pipeline_task_id)
        ? { run_task_ids: [...current.run_task_ids, result.pipeline_task_id] }
        : {}),
    });
    if (!(await this.#dependencies.sessions.save(next, current.revision))) throw conflictError();
    if (operation === "approve" && result.pipeline_task_id !== undefined) {
      const status = await this.#dependencies.runs?.status?.(result.pipeline_task_id);
      if (status !== undefined && status !== "running") {
        await this.observeRunOutcome(result.pipeline_task_id, status);
        return this.#detail(await this.#required(current.task_session_id), {}, signal, result.plan);
      }
    }
    const detail = await this.#detail(next, {}, signal, result.plan);
    this.#publish(detail);
    return detail;
  }

  #assertActive(
    taskSessionId: TaskSessionId,
    active: ActiveConversationOperation,
  ): void {
    active.controller.signal.throwIfAborted();
    if (this.#activeConversations.get(taskSessionId) !== active) {
      throw taskCancelledError();
    }
  }

  #publishReplyDelta(
    taskSessionId: TaskSessionId,
    active: ActiveConversationOperation,
    text: string,
  ): void {
    this.#assertActive(taskSessionId, active);
    if (active.turnSequence === undefined) throw new Error("task_session_message_required");
    const event = taskSessionSubscriptionEventSchema.parse({
      delta_sequence: active.deltaSequence,
      operation_id: active.operationId,
      schema_version: 1,
      sequence: this.#nextSubscriptionSequence(taskSessionId),
      task_session_id: taskSessionId,
      text,
      timestamp: this.#dependencies.clock.now().toISOString(),
      turn_sequence: active.turnSequence,
      type: "reply.delta",
    });
    active.deltaSequence += 1;
    this.#notify(event);
  }

  async #appendAssistantFailure(
    taskSessionId: TaskSessionId,
    operationId: string,
    stage: AssistantFailureStage,
    failure: {
      readonly code: OnePixErrorCode;
      readonly reason?: string;
      readonly retryable: boolean;
    },
    knownEvents?: readonly TaskConversationEventV1[],
  ): Promise<TaskConversationEventV1[]> {
    let events = knownEvents === undefined
      ? await this.#allEvents(taskSessionId)
      : [...knownEvents];
    const eventId = derivedEventId(operationId, `failure-${stage}`);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (events.some((event) => event.event_id === eventId)) break;
      try {
        const appended = await this.#dependencies.conversations.append(
          taskConversationEventSchema.parse({
            event_id: eventId,
            payload: {
              code: failure.code,
              ...(failure.reason === undefined ? {} : { reason: failure.reason }),
              retryable: failure.retryable,
              stage,
              type: "assistant.failure",
            },
            schema_version: 1,
            sequence: nextSequence(events),
            task_session_id: taskSessionId,
            timestamp: this.#dependencies.clock.now().toISOString(),
          }),
          lastSequence(events),
        );
        if (appended.appended) events = [...events, appended.event];
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        events = await this.#allEvents(taskSessionId);
      }
    }
    this.#publish(await this.#detail(await this.#required(taskSessionId), {}));
    return events;
  }

  async #settleCancelledConversation(taskSessionId: TaskSessionId): Promise<TaskSessionV1> {
    for (;;) {
      const current = await this.#required(taskSessionId);
      if (current.last_outcome === "cancelled" && current.phase === "conversing") {
        return current;
      }
      const next = taskSessionSchema.parse({
        ...current,
        last_outcome: "cancelled",
        phase: "conversing",
        revision: current.revision + 1,
        updated_at: this.#dependencies.clock.now().toISOString(),
      });
      if (await this.#dependencies.sessions.save(next, current.revision)) {
        this.#publish(await this.#detail(next, {}));
        return next;
      }
    }
  }

  async #appendProcessActivity(
    taskSessionId: TaskSessionId,
    operationId: string,
    kind: "decision" | "knowledge" | "planning" | "skills",
    status: "completed" | "failed" | "running",
    itemCount: number,
    events: readonly TaskConversationEventV1[],
  ): Promise<TaskConversationEventV1[]> {
    const eventId = derivedEventId(operationId, `process-${kind}-${status}`);
    let currentEvents = [...events];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (currentEvents.some((event) => event.event_id === eventId)) return currentEvents;
      try {
        const appended = await this.#dependencies.conversations.append(
          taskConversationEventSchema.parse({
            event_id: eventId,
            payload: {
              item_count: itemCount,
              kind,
              status,
              type: "process.activity",
            },
            schema_version: 1,
            sequence: nextSequence(currentEvents),
            task_session_id: taskSessionId,
            timestamp: this.#dependencies.clock.now().toISOString(),
          }),
          lastSequence(currentEvents),
        );
        if (!currentEvents.some((event) => event.event_id === appended.event.event_id)) {
          currentEvents = [...currentEvents, appended.event].sort(
            (left, right) => left.sequence - right.sequence,
          );
        }
        if (appended.appended) {
          this.#publish(await this.#detail(await this.#required(taskSessionId), {}));
        }
        return currentEvents;
      } catch (error) {
        if (attempt === 2) throw error;
        currentEvents = await this.#allEvents(taskSessionId);
      }
    }
    return currentEvents;
  }

  async #failRunningActivities(
    taskSessionId: TaskSessionId,
    operationId: string,
  ): Promise<TaskConversationEventV1[]> {
    let events = await this.#allEvents(taskSessionId);
    const latest = new Map<
      "decision" | "knowledge" | "planning" | "skills",
      "completed" | "failed" | "running"
    >();
    for (const event of events) {
      if (event.payload.type === "process.activity") {
        latest.set(event.payload.kind, event.payload.status);
      }
    }
    for (const [kind, status] of latest) {
      if (status !== "running") continue;
      events = await this.#appendProcessActivity(
        taskSessionId,
        operationId,
        kind,
        "failed",
        0,
        events,
      );
    }
    return events;
  }

  async #detail(
    session: TaskSessionV1,
    request: Pick<TaskSessionGetRequestV1, "conversation_after_sequence" | "conversation_page_size">,
    signal?: AbortSignal,
    knownPlan?: AgentPlanSummaryV1,
  ): Promise<TaskSessionDetailViewV1> {
    signal?.throwIfAborted();
    const conversation = await this.#dependencies.conversations.page(session.task_session_id, {
      ...(request.conversation_after_sequence === undefined
        ? {}
        : { after_sequence: request.conversation_after_sequence }),
      limit: request.conversation_page_size ?? 50,
    });
    const publicAgent = knownPlan !== undefined || session.current_agent_session_id === undefined
      ? undefined
      : await this.#dependencies.planner.get(session.current_agent_session_id, signal);
    return {
      agent_attempt_ids: [...session.agent_session_ids],
      ...(session.archived_at ? {archived_at: session.archived_at} : {}),
      conversation: [...conversation.items],
      ...(conversation.next_cursor === undefined
        ? {}
        : { conversation_next_cursor: conversation.next_cursor }),
      created_at: session.created_at,
      ...(session.agent_composition === undefined || "schema_version" in session.agent_composition
        ? {}
        : { agent_composition: session.agent_composition }),
      ...(session.current_agent_session_id === undefined
        ? {}
        : { current_agent_attempt_id: session.current_agent_session_id }),
      display_title: session.display_title,
      kind: session.kind,
      ...(session.last_outcome === undefined ? {} : { last_outcome: session.last_outcome }),
      ...(session.manual_draft === undefined ? {} : { manual_draft: session.manual_draft }),
      output_policy: session.output_policy,
      ...(session.persistence_warning === undefined
        ? {}
        : { persistence_warning: session.persistence_warning }),
      phase: session.phase,
      ...((knownPlan ?? publicAgent?.plan) === undefined
        ? {}
        : { plan: knownPlan ?? publicAgent!.plan! }),
      ...(session.project_id === undefined ? {} : { project_id: session.project_id }),
      revision: session.revision,
      runs: await this.#runs(session),
      schema_version: 1,
      task_session_id: session.task_session_id,
      updated_at: session.updated_at,
    };
  }

  async #summary(session: TaskSessionV1): Promise<TaskSessionSummaryViewV1> {
    const runs = await this.#runs(session);
    const summary: TaskSessionSummaryViewV1 = {
      ...(session.archived_at ? {archived_at: session.archived_at} : {}),
      created_at: session.created_at,
      display_title: session.display_title,
      kind: session.kind,
      ...(session.last_outcome === undefined ? {} : { last_outcome: session.last_outcome }),
      ...(runs.at(-1) === undefined ? {} : { latest_run: runs.at(-1)! }),
      output_policy: session.output_policy,
      ...(session.persistence_warning === undefined
        ? {}
        : { persistence_warning: session.persistence_warning }),
      phase: session.phase,
      ...(session.project_id === undefined ? {} : { project_id: session.project_id }),
      revision: session.revision,
      run_count: runs.length,
      schema_version: 1,
      task_session_id: session.task_session_id,
      updated_at: session.updated_at,
    };
    if (!session.archived_at && !this.#activeConversations.has(session.task_session_id) &&
        settledForArchive(summary)) summary.can_archive = true;
    return summary;
  }

  async #runs(session: TaskSessionV1): Promise<TaskSessionRunSummaryV1[]> {
    return Promise.all(session.run_task_ids.map(async (taskId, index) => {
      const latest = index === session.run_task_ids.length - 1;
      const persisted = await this.#dependencies.runs?.status?.(taskId);
      const status = persisted ?? (latest
        ? session.phase === "running" ? "running" : session.last_outcome ?? "queued"
        : "queued");
      return {
        artifact_available: status === "completed",
        ordinal: index + 1,
        selected: latest,
        status,
        task_id: taskId,
        updated_at: session.updated_at,
      };
    }));
  }

  async #reconcileRunningSessions(): Promise<void> {
    if (this.#dependencies.runs?.status === undefined) return;
    let cursor: TaskSessionId | undefined;
    do {
      const page = await this.#dependencies.sessions.list({
        ...(cursor === undefined ? {} : { cursor }),
        limit: 100,
        phase: "running",
      });
      for (const session of page.items) {
        if (session.phase !== "running") continue;
        const taskId = session.run_task_ids.at(-1);
        if (taskId === undefined) continue;
        const status = await this.#dependencies.runs.status(taskId);
        if (status !== "cancelled" && status !== "completed" && status !== "failed") {
          continue;
        }
        const next = taskSessionSchema.parse({
          ...session,
          last_outcome: status,
          phase: "idle",
          revision: session.revision + 1,
          updated_at: this.#dependencies.clock.now().toISOString(),
        });
        await this.#dependencies.sessions.save(next, session.revision);
      }
      cursor = page.next_cursor;
    } while (cursor !== undefined);
  }

  async #required(taskSessionId: TaskSessionId): Promise<TaskSessionV1> {
    const session = await this.#dependencies.sessions.get(taskSessionId);
    if (session === undefined) throw Object.assign(new Error("task_session_not_found"), {
      code: "TASK_SESSION_NOT_FOUND",
    });
    return session;
  }

  async #allEvents(taskSessionId: TaskSessionId): Promise<TaskConversationEventV1[]> {
    const events: TaskConversationEventV1[] = [];
    let afterSequence: number | undefined;
    do {
      const page = await this.#dependencies.conversations.page(taskSessionId, {
        ...(afterSequence === undefined ? {} : { after_sequence: afterSequence }),
        limit: 100,
      });
      events.push(...page.items);
      afterSequence = page.next_cursor;
    } while (afterSequence !== undefined);
    return events;
  }

  #publish(detail: TaskSessionDetailViewV1): void {
    const event: TaskSessionSubscriptionEventV1 = {
      detail,
      schema_version: 1,
      sequence: this.#nextSubscriptionSequence(detail.task_session_id),
      task_session_id: detail.task_session_id,
      timestamp: this.#dependencies.clock.now().toISOString(),
    };
    this.#notify(event);
  }

  #nextSubscriptionSequence(taskSessionId: TaskSessionId): number {
    const sequence = (this.#sequences.get(taskSessionId) ?? 0) + 1;
    this.#sequences.set(taskSessionId, sequence);
    return sequence;
  }

  #notify(event: TaskSessionSubscriptionEventV1): void {
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* One observer cannot break persistence. */ }
    }
  }
}

function recentTurns(
  events: readonly TaskConversationEventV1[],
): AgentConversationTurnV1[] {
  const turns: AgentConversationTurnV1[] = [];
  for (const event of events) {
    if (event.payload.type === "user.message") {
      turns.push({ role: "user", text: event.payload.message });
    }
    if (event.payload.type === "assistant.reply") {
      turns.push({ role: "assistant", text: event.payload.message });
    }
  }
  return turns.slice(-24);
}

function latestRollingSummary(events: readonly TaskConversationEventV1[]): {
  readonly rolling_summary?: string;
} {
  const event = [...events].reverse().find((candidate) =>
    candidate.payload.type === "assistant.reply"
  );
  return event?.payload.type === "assistant.reply"
    ? { rolling_summary: event.payload.rolling_summary }
    : {};
}

function assistantEvent(
  taskSessionId: TaskSessionId,
  eventId: string,
  events: readonly TaskConversationEventV1[],
  decision: AgentConversationDecisionV1,
  timestamp: Date,
): TaskConversationEventV1 {
  const summaryRevision = events.filter((event) =>
    event.payload.type === "assistant.reply"
  ).length + 1;
  return taskConversationEventSchema.parse({
    event_id: eventId,
    payload: {
      decision: decision.decision,
      message: decision.assistant_message,
      rolling_summary: decision.rolling_summary,
      rolling_summary_revision: summaryRevision,
      type: "assistant.reply",
    },
    schema_version: 1,
    sequence: nextSequence(events),
    task_session_id: taskSessionId,
    timestamp: timestamp.toISOString(),
  });
}

function planningRequest(
  session: TaskSessionV1,
  decision: AgentConversationDecisionV1,
): AgentPlanRequestIpcV1 {
  return {
    request: {
      budget: {
        max_approval_points: 3,
        max_cost_microunits: 0,
        // Contain the shared maximum provider request and its settlement for new plans.
        max_time_ms: providerRequestTimeoutPolicy.max_ms + providerRequestTimeoutPolicy.settlement_ms,
        max_tool_calls: 3,
      },
      capability_requirements: ["video-generation"],
      constraints: { language: "zh-CN" },
      context_scopes: session.project_id === undefined
        ? [{ id: "local", kind: "user" }]
        : [{ id: session.project_id, kind: "project" }],
      desired_artifact_kinds: ["video"],
      goal: decision.rolling_summary,
      ...(session.agent_composition?.model_overrides === undefined
        ? {}
        : { model_overrides: session.agent_composition.model_overrides }),
      preferred_pipeline: { id: "standard", version: "1.0.0" },
      prompt_version: "1.0.0",
      schema_version: 1,
      ...(session.agent_composition === undefined || "schema_version" in session.agent_composition
        ? {}
        : { selected_skills: session.agent_composition.selected_skills }),
      skill_set_version: "1.0.0",
    },
    workspace: {
      display_title: session.display_title,
      output_policy: session.output_policy,
      ...(session.project_id === undefined ? {} : { project_id: session.project_id }),
    },
  };
}

function lastSequence(events: readonly TaskConversationEventV1[]): number | null {
  return events.at(-1)?.sequence ?? null;
}

function nextSequence(events: readonly TaskConversationEventV1[]): number {
  return (events.at(-1)?.sequence ?? -1) + 1;
}

function derivedEventId(operationId: string, purpose: string): string {
  return `task_session_event_${createHash("sha256")
    .update(`${operationId}:${purpose}`, "utf8")
    .digest("hex")
    .slice(0, 26)}`;
}

function conflictError(): Error & { readonly code: string } {
  return Object.assign(new Error("task_session_conflict"), {
    code: "TASK_SESSION_CONFLICT",
  });
}

function taskActiveError(): Error & { readonly code: string } {
  return Object.assign(new Error("task_session_active"), {
    code: "TASK_ACTIVE",
  });
}

function taskCancelledError(): Error & {
  readonly code: OnePixErrorCode;
  readonly retryable: boolean;
} {
  return Object.assign(new Error("task_cancelled"), {
    code: "TASK_CANCELLED" as const,
    retryable: true,
  });
}

function normalizeFailure(error: unknown): {
  readonly code: OnePixErrorCode;
  readonly reason?: string;
  readonly retryable: boolean;
} {
  const rawCode = typeof error === "string"
    ? error
    : error !== null && typeof error === "object" && "code" in error &&
        typeof error.code === "string"
    ? error.code
    : undefined;
  const parsedCode = onePixErrorCodeSchema.safeParse(rawCode);
  const retryable = error !== null && typeof error === "object" &&
      "retryable" in error && typeof error.retryable === "boolean"
    ? error.retryable
    : parsedCode.success
    ? !["AUTH_FAILED", "CONFIG_INVALID", "CONFIG_MISSING", "INPUT_INVALID", "PROVIDER_REJECTED",
        "TEMPLATE_INVALID"].includes(parsedCode.data)
    : true;
  const safeReason = rawCode !== undefined && !parsedCode.success &&
      /^[a-z0-9_]{1,64}$/u.test(rawCode)
    ? rawCode
    : undefined;
  return {
    code: parsedCode.success ? parsedCode.data : "WORKFLOW_FAILED",
    ...(safeReason === undefined ? {} : { reason: safeReason }),
    retryable,
  };
}
