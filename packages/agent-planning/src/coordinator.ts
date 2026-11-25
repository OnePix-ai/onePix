import { planningValidationFeedback, planningValidationFailureDiagnostic, type PlanningValidationFailureDiagnostic } from "./planning-validation-diagnostic.js";
import {
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanningAdmissionSchema,
  agentSessionIdSchema,
  type AgentPlanningAdmissionV1,
  agentPlanBundleSchema,
  agentSessionSchema,
  agentTraceLinkSchema,
  AgentPlanningFailure,
  type AgentApprovalDecisionV1,
  type AgentGoalRequestV1,
  type AgentPlanBundleV1,
  type AgentPlanCandidateV2,
  type AgentPublicErrorV1,
  type AgentSessionV1,
  type AgentPlanningFeedbackV1,
} from "@onepix/agent-contracts";

import { canonicalJson, canonicalSha256 } from "./canonical.js";
import {
  agentActivityId,
  projectAgentActivityLabel,
  recordAgentActivity,
  type AgentActivityRecordInput,
} from "./activity.js";
import {
  AgentExecutionModelUnavailableError,
  type ValidatedAgentPlanBundleV1,
} from "./plan-validator.js";
import {
  AgentExecutionStartRetryableError,
  type AgentPlanningCoordinatorDependencies,
} from "./ports.js";
import { reduceAgentSession, type AgentSessionEvent } from "./session-machine.js";

function publicPlanningFailure(
  error: unknown,
  fallback: AgentPublicErrorV1,
): AgentPublicErrorV1 {
  return error instanceof AgentPlanningFailure
    ? { code: error.code, diagnostic: error.diagnostic, retryable: error.retryable }
    : fallback;
}

function retainDeterministicFeedback(
  failure: AgentPublicErrorV1,
  feedback: AgentPlanningFeedbackV1 | undefined,
): AgentPublicErrorV1 {
  if (!failure.diagnostic || failure.diagnostic.planning_feedback || !feedback || feedback.kind === "unexpected") {
    return failure;
  }
  return {
    ...failure,
    diagnostic: { ...failure.diagnostic, planning_feedback: feedback },
  };
}

interface InFlightApprovalStart {
  readonly binding: string;
  readonly promise: Promise<AgentSessionV1>;
}

const MAX_DETERMINISTIC_VALIDATION_ATTEMPTS = 2;

function shouldRetryDeterministicValidation(
  failure: AgentPublicErrorV1,
  attempt: number,
): boolean {
  return attempt < MAX_DETERMINISTIC_VALIDATION_ATTEMPTS &&
    failure.retryable &&
    failure.code === "invalid_model_output" &&
    failure.diagnostic?.reason === "model_output_schema_mismatch";
}

export class AgentPlanningCoordinator {
  readonly #approvalStarts = new Map<string, InFlightApprovalStart>();
  readonly #cancellations = new Map<string, Promise<AgentSessionV1>>();
  readonly #dependencies: AgentPlanningCoordinatorDependencies;
  readonly #activityAttempts = new Map<string, number>();
  readonly #planningControllers = new Map<string, AbortController>();
  #disposed = false;

  constructor(dependencies: AgentPlanningCoordinatorDependencies) {
    this.#dependencies = dependencies;
  }

  async claimPlanningSession(
    rawId: string,
    rawGoal: AgentGoalRequestV1,
    rawAdmission: AgentPlanningAdmissionV1,
  ): Promise<{ readonly created: boolean; readonly session: AgentSessionV1 }> {
    if (this.#disposed) throw Error("agent_coordinator_disposed");
    const id = agentSessionIdSchema.parse(rawId);
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const admission = agentPlanningAdmissionSchema.parse(rawAdmission);
    if (canonicalJson(admission.submitted_goal) !== canonicalJson(goal) || admission.submitted_goal_digest !== await canonicalSha256(goal)) {
      throw Error("planning_original_request_conflict");
    }
    const candidate = agentSessionSchema.parse({
      agent_session_id: id,
      created_at: this.#dependencies.clock.now(),
      updated_at: this.#dependencies.clock.now(),
      revision: 0,
      schema_version: 1,
      status: "idle",
      goal_request: goal,
      planning_admission: admission,
    });
    // Native-backed CAS is completed before defaults, readiness, prepare or model calls.
    const original = await this.#dependencies.sessions.get(id);
    if (!original && await this.#dependencies.sessions.save(candidate, null)) {
      return { created: true, session: candidate };
    }
    const retained = original ?? await this.#dependencies.sessions.get(id);
    if (!retained) throw Error("planning_original_session_unknown");
    if (!retained.planning_admission || canonicalJson(retained.planning_admission) !== canonicalJson(admission)) {
      throw Error("planning_original_request_conflict");
    }
    return { created: false, session: retained };
  }

  async refuseClaimedPlanningSession(
    rawId: string,
    rawAdmission: AgentPlanningAdmissionV1,
  ): Promise<AgentSessionV1> {
    if (this.#disposed) throw Error("agent_coordinator_disposed");
    const id = agentSessionIdSchema.parse(rawId);
    const admission = agentPlanningAdmissionSchema.parse(rawAdmission);
    const original = await this.#dependencies.sessions.get(id);
    if (!original?.planning_admission || original.status !== "idle" ||
      original.authoritative_goal_digest || original.revision !== 0 ||
      canonicalJson(original.planning_admission) !== canonicalJson(admission) ||
      canonicalJson(original.goal_request) !== canonicalJson(admission.submitted_goal)) {
      throw Error("planning_original_session_not_claimable");
    }
    return this.#transition(original, {
      type: "planning.refused",
      timestamp: this.#dependencies.clock.now(),
    });
  }

  async planClaimed(
    rawId: string,
    rawGoal: AgentGoalRequestV1,
    options?: { readonly signal: AbortSignal },
  ): Promise<AgentSessionV1> {
    if (this.#disposed) throw Error("agent_coordinator_disposed");
    const id = agentSessionIdSchema.parse(rawId);
    const original = await this.#dependencies.sessions.get(id);
    if (!original?.planning_admission || original.status !== "idle" || original.authoritative_goal_digest) {
      throw Error("planning_original_session_not_claimable");
    }
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const authoritativeGoalDigest = await canonicalSha256(goal);
    const bound = agentSessionSchema.parse({
      ...original,
      goal_request: goal,
      authoritative_goal_digest: authoritativeGoalDigest,
      revision: original.revision + 1,
      updated_at: this.#dependencies.clock.now(),
    });
    if (!await this.#dependencies.sessions.save(bound, original.revision)) {
      throw Error("planning_original_session_not_claimable");
    }
    return this.#planSession(bound, options);
  }

  async plan(rawGoal: AgentGoalRequestV1,options?:{readonly signal:AbortSignal}): Promise<AgentSessionV1> {
    if (this.#disposed) throw new Error("agent_coordinator_disposed");
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const agentSessionId = this.#dependencies.ids.nextSessionId();
    let session = agentSessionSchema.parse({
      agent_session_id: agentSessionId,
      created_at: this.#dependencies.clock.now(),
      goal_request: goal,
      revision: 0,
      schema_version: 1,
      status: "idle",
      updated_at: this.#dependencies.clock.now(),
    });
    return this.#planSession(session, options, true);
  }

  async #planSession(initial: AgentSessionV1, options?: { readonly signal: AbortSignal }, initialWrite = false): Promise<AgentSessionV1> {
    let session = initial;
    const goal = initial.goal_request;
    const agentSessionId = initial.agent_session_id;
    const controller = new AbortController();
    const abortOriginal=()=>controller.abort(options?.signal.reason);
    options?.signal.addEventListener("abort",abortOriginal,{once:true});
    if(options?.signal.aborted)abortOriginal();
    this.#planningControllers.set(agentSessionId, controller);
    let releasePrepared: (() => void) | undefined;
    try {
      if (initialWrite && !await this.#dependencies.sessions.save(session, null)) {
        throw new Error("Agent session ID is already in use");
      }
      if (controller.signal.aborted) return session;
      session = await this.#transition(session, {
        timestamp: this.#dependencies.clock.now(),
        type: "assembly.started",
      });
      if (session.status !== "assembling") return session;

      let prepared;
      try {
        prepared = await this.#dependencies.preparer.prepare(goal, agentSessionId,{signal:controller.signal});
        releasePrepared = prepared.release;
      } catch (error) {
        return this.#fail(session, publicPlanningFailure(error, {
          code: "internal_error",
          diagnostic: {
            reason: "unexpected_internal_failure",
            schema_version: 1,
            stage: "context_assembly",
          },
          retryable: true,
        }));
      }
      if (controller.signal.aborted) return this.#current(agentSessionId);

      session = await this.#transition(session, {
        timestamp: this.#dependencies.clock.now(),
        type: "planning.started",
      });
      if (session.status !== "planning") return session;

      let planningRequestCount = 1;
      if (this.#dependencies.research !== undefined) {
        try {
          const outcome = await this.#dependencies.research.run(prepared, {
            signal: controller.signal,
          });
          prepared = outcome.prepared;
          planningRequestCount += outcome.request_count;
        } catch (error) {
          const current = await this.#current(agentSessionId);
          if (controller.signal.aborted || current.status === "cancelled") return current;
          return this.#fail(current, publicPlanningFailure(error, {
            code: "provider_error",
            diagnostic: {
              reason: "provider_request_failed",
              schema_version: 1,
              stage: "model_planning",
            },
            retryable: true,
          }));
        }
        if (controller.signal.aborted) return this.#current(agentSessionId);
      }

      let planningFeedback: AgentPlanningFeedbackV1 | undefined;
      let inputRepairCandidate: AgentPlanCandidateV2 | undefined;
      for (
        let validationAttempt = 1;
        validationAttempt <= MAX_DETERMINISTIC_VALIDATION_ATTEMPTS;
        validationAttempt += 1
      ) {
        const generationActivityId = this.#nextActivityId(
          agentSessionId,
          "plan_generation",
        );
        await this.#record({
          activity_id: generationActivityId,
          agent_session_id: agentSessionId,
          kind: "plan_generation",
          status: "running",
        });

        let result;
        try {
          result = await (prepared.runtime ?? this.#dependencies.runtime).plan(
            prepared.request,
            prepared.context,
            {
              signal: controller.signal,
              ...(validationAttempt === 1
                ? {}
                : { validation_retry: "model_output_schema_mismatch" as const, planning_feedback: planningFeedback, input_repair_candidate: inputRepairCandidate }),
            },
          );
        } catch (error) {
          const current = await this.#current(agentSessionId);
          if (controller.signal.aborted || current.status === "cancelled") {
            await this.#record({
              activity_id: generationActivityId,
              agent_session_id: agentSessionId,
              kind: "plan_generation",
              status: "interrupted",
            });
            return current;
          }
          const failure = retainDeterministicFeedback(publicPlanningFailure(error, {
            code: "provider_error",
            diagnostic: {
              reason: "provider_request_failed",
              schema_version: 1,
              stage: "model_planning",
            },
            retryable: true,
          }), planningFeedback);
          await this.#record({
            activity_id: generationActivityId,
            agent_session_id: agentSessionId,
            error: failure,
            kind: "plan_generation",
            status: "failed",
          });
          return this.#fail(current, failure);
        }
        const current = await this.#current(agentSessionId);
        if (controller.signal.aborted || current.status !== "planning") {
          await this.#record({
            activity_id: generationActivityId,
            agent_session_id: agentSessionId,
            kind: "plan_generation",
            status: "interrupted",
          });
          return current;
        }
        if (result.status === "disabled") {
          const failure = retainDeterministicFeedback({
            code: "agent_disabled",
            diagnostic: {
              reason: "agent_unavailable",
              schema_version: 1,
              stage: "model_planning",
            },
            retryable: false,
          }, planningFeedback);
          await this.#record({
            activity_id: generationActivityId,
            agent_session_id: agentSessionId,
            error: failure,
            kind: "plan_generation",
            status: "failed",
          });
          return this.#fail(current, failure);
        }

        await this.#record({
          activity_id: generationActivityId,
          agent_session_id: agentSessionId,
          detail: { request_count: planningRequestCount },
          kind: "plan_generation",
          status: "completed",
        });
        const validationActivityId = this.#nextActivityId(
          agentSessionId,
          "plan_validation",
        );
        await this.#record({
          activity_id: validationActivityId,
          agent_session_id: agentSessionId,
          kind: "plan_validation",
          status: "running",
        });

        let bundle;
        let repairCandidate = result.candidate;
        let validationBoundary: PlanningValidationFailureDiagnostic["boundary"] = "normalization";
        try {
          const normalized = await this.#dependencies.normalizer.normalize(
            result.candidate,
            prepared.validation,
          );
          repairCandidate = normalized;
          validationBoundary = "validation";
          bundle = await this.#dependencies.validator.validate(
            normalized,
            prepared.validation,
          );
        } catch (error) {
          planningFeedback = planningValidationFeedback(error, validationBoundary);
          if (planningFeedback.kind === "validation" && planningFeedback.issues.some(issue =>
            issue.path[0] === "execution_request" && issue.path[1] === "input" && issue.path.length > 2)) {
            inputRepairCandidate = repairCandidate;
          }
          try {
            if (this.#dependencies.recordValidationFailure) {
              const diagnostic = planningValidationFailureDiagnostic(error, agentSessionId, validationAttempt, validationBoundary);
              if (diagnostic) this.#dependencies.recordValidationFailure(diagnostic);
            }
          } catch { /* Diagnostic observation cannot change validation, retries or admission. */ }
          const projected: AgentPublicErrorV1 = error instanceof AgentExecutionModelUnavailableError
            ? {
                capability: error.capability,
                code: "execution_model_unavailable",
                diagnostic: {
                  reason: "execution_model_unavailable",
                  schema_version: 1,
                  stage: "plan_validation",
                },
                retryable: false,
              }
            : publicPlanningFailure(error, {
                code: planningFeedback.kind === "unexpected" ? "internal_error" : "invalid_model_output",
                diagnostic: {
                  reason: planningFeedback.kind === "unexpected" ? "unexpected_internal_failure" : "model_output_schema_mismatch",
                  schema_version: 1,
                  stage: "plan_validation",
                },
                retryable: true,
              });
          const failure: AgentPublicErrorV1 = { ...projected, diagnostic: {
            ...projected.diagnostic!, planning_feedback: planningFeedback,
          } };
          await this.#record({
            activity_id: validationActivityId,
            agent_session_id: agentSessionId,
            error: failure,
            kind: "plan_validation",
            status: "failed",
          });
          if (
            prepared.request.managed_tools === undefined &&
            shouldRetryDeterministicValidation(failure, validationAttempt)
          ) {
            planningRequestCount += 1;
            continue;
          }
          return this.#fail(current, failure);
        }
        const afterValidation = await this.#current(agentSessionId);
        if (controller.signal.aborted || afterValidation.status !== "planning") {
          await this.#record({
            activity_id: validationActivityId,
            agent_session_id: agentSessionId,
            kind: "plan_validation",
            status: "interrupted",
          });
          return afterValidation;
        }
        if (prepared.context_report !== undefined) {
          await this.#record({
            activity_id: agentActivityId(agentSessionId, "knowledge_retrieval"),
            agent_session_id: agentSessionId,
            detail: {
              citations: bundle.citations.map((citation) => ({
                ...citation,
                display_label: projectAgentActivityLabel(
                  citation.display_label,
                  "Referenced source",
                ),
              })),
              cited_count: bundle.citations.length,
              retained_count: prepared.context_report.knowledge.retained_count,
              retrieved_count: prepared.context_report.knowledge.retrieved_count,
            },
            kind: "knowledge_retrieval",
            status: prepared.context_report.knowledge.retrieved_count === 0
              ? "skipped"
              : "completed",
          });
        }
        await this.#record({
          activity_id: validationActivityId,
          agent_session_id: agentSessionId,
          detail: { step_count: bundle.plan.steps.length },
          kind: "plan_validation",
          status: "completed",
        });
        return this.#transition(afterValidation, {
          bundle: agentPlanBundleSchema.parse(bundle),
          timestamp: this.#dependencies.clock.now(),
          type: "planning.completed",
        });
      }
      throw new Error("agent_planning_validation_retry_exhausted");
    } finally {
      try {
        releasePrepared?.();
      } catch {
        // Provider snapshot cleanup must not replace the persisted planning result.
      }
      this.#planningControllers.delete(agentSessionId);
      options?.signal.removeEventListener("abort",abortOriginal);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const controller of this.#planningControllers.values()) controller.abort();
    this.#planningControllers.clear();
  }

  cancel(agentSessionId: string): Promise<AgentSessionV1> {
    this.#planningControllers.get(agentSessionId)?.abort();
    const current = this.#cancellations.get(agentSessionId);
    if (current !== undefined) return current;
    const activeApproval = this.#approvalStarts.get(agentSessionId)?.promise;
    const cancellation = this.#cancel(agentSessionId, activeApproval);
    let tracked!: Promise<AgentSessionV1>;
    tracked = cancellation.finally(() => {
      if (this.#cancellations.get(agentSessionId) === tracked) {
        this.#cancellations.delete(agentSessionId);
      }
    });
    this.#cancellations.set(agentSessionId, tracked);
    return tracked;
  }

  async #cancel(
    agentSessionId: string,
    activeApproval: Promise<AgentSessionV1> | undefined,
  ): Promise<AgentSessionV1> {
    if (activeApproval !== undefined) {
      try {
        await activeApproval;
      } catch {
        // Cancellation still has to drain any cleanup retained by the failed start.
      }
    }
    const current = await this.#current(agentSessionId);
    if (["cancelled", "failed", "interrupted", "rejected", "stale", "started"].includes(current.status)) {
      return current;
    }
    let cleanupFailure: unknown;
    if (current.status === "starting") {
      if (current.bundle === undefined) {
        throw new Error("Starting Agent session has no persisted plan bundle");
      }
      try {
        await this.#dependencies.start.retryPending({
          idempotency_key: current.bundle.bundle_digest,
        });
      } catch (error) {
        if (error instanceof AgentExecutionStartRetryableError) throw error;
        cleanupFailure = error;
      }
    }
    const latest = await this.#current(agentSessionId);
    if (["cancelled", "failed", "interrupted", "rejected", "stale", "started"].includes(latest.status)) {
      if (cleanupFailure !== undefined) throw cleanupFailure;
      return latest;
    }
    const cancelled = await this.#transition(latest, {
      timestamp: this.#dependencies.clock.now(),
      type: "session.cancelled",
    });
    if (cleanupFailure !== undefined) throw cleanupFailure;
    return cancelled;
  }

  async reject(agentSessionId: string): Promise<AgentSessionV1> {
    const current = await this.#current(agentSessionId);
    return this.#transition(current, {
      timestamp: this.#dependencies.clock.now(),
      type: "session.rejected",
    });
  }

  async replay(agentSessionId: string): Promise<ValidatedAgentPlanBundleV1> {
    const current = await this.#current(agentSessionId);
    if (current.bundle === undefined) {
      throw new Error("Agent session has no persisted plan bundle to replay");
    }
    try {
      const validation = await this.#dependencies.validation.current(current);
      const replayed = await this.#dependencies.validator.revalidateBundle(current.bundle, validation);
      if (canonicalJson(replayed) !== canonicalJson(current.bundle)) {
        throw new Error("Replay changed the persisted Agent plan bundle");
      }
      return replayed;
    } catch {
      if (current.status === "awaiting_approval") {
        await this.#transition(current, {
          timestamp: this.#dependencies.clock.now(),
          type: "session.stale",
        });
      }
      throw new Error("Persisted Agent plan bundle is stale");
    }
  }

  approveAndStart(rawDecision: AgentApprovalDecisionV1): Promise<AgentSessionV1> {
    let decision: AgentApprovalDecisionV1;
    try {
      decision = agentApprovalDecisionV1Schema.parse(rawDecision);
    } catch (error) {
      return Promise.reject(error);
    }
    if (decision.decision !== "approved") {
      return Promise.reject(new Error("Approval-and-start requires an approved decision"));
    }
    if (this.#cancellations.has(decision.agent_session_id)) {
      return Promise.reject(new Error("Agent session cancellation is in progress"));
    }
    const binding = approvalStartBinding(decision);
    const active = this.#approvalStarts.get(decision.agent_session_id);
    if (active !== undefined) {
      if (active.binding !== binding) {
        return Promise.reject(new Error("Concurrent approval binding changed"));
      }
      return active.promise;
    }
    const operation = this.#approveAndStart(decision);
    let tracked!: Promise<AgentSessionV1>;
    tracked = operation.finally(() => {
      if (this.#approvalStarts.get(decision.agent_session_id)?.promise === tracked) {
        this.#approvalStarts.delete(decision.agent_session_id);
      }
    });
    this.#approvalStarts.set(decision.agent_session_id, { binding, promise: tracked });
    return tracked;
  }

  async #approveAndStart(
    decision: Extract<AgentApprovalDecisionV1, { readonly decision: "approved" }>,
  ): Promise<AgentSessionV1> {
    const current = await this.#current(decision.agent_session_id);
    if (current.bundle === undefined) {
      throw new Error("Agent session has no plan bundle to approve");
    }
    this.#assertApprovalBinding(decision, current.bundle);
    if (
      (current.status === "starting" || current.status === "started") &&
      current.approval_id !== decision.approval_id
    ) {
      throw new Error("Approval ID does not match the pending execution start");
    }
    if (current.status === "started") return current;
    if (current.status !== "awaiting_approval" && current.status !== "starting") {
      throw new Error(`Agent session cannot start from ${current.status}`);
    }
    if (current.status === "starting") {
      try {
        await this.#dependencies.start.retryPending({
          idempotency_key: current.bundle.bundle_digest,
        });
      } catch (error) {
        return this.#rethrowExecutionStartFailure(decision.agent_session_id, error);
      }
      if (this.#cancellations.has(decision.agent_session_id)) {
        return this.#current(decision.agent_session_id);
      }
    }
    const validation = await this.#dependencies.validation.current(current);
    let bundle: ValidatedAgentPlanBundleV1;
    try {
      bundle = await this.#dependencies.validator.revalidateBundle(
        current.bundle,
        validation,
      );
    } catch {
      throw new Error("Approved Agent plan bundle is stale");
    }
    if (canonicalJson(bundle) !== canonicalJson(current.bundle)) {
      throw new Error("Approved Agent plan bundle is stale");
    }
    if (this.#cancellations.has(decision.agent_session_id)) {
      return this.#current(decision.agent_session_id);
    }
    let starting: AgentSessionV1;
    if (current.status === "starting") {
      starting = current;
    } else {
      const claim = await this.#tryTransition(current, {
        approval_id: decision.approval_id,
        timestamp: this.#dependencies.clock.now(),
        type: "execution.starting",
      });
      if (!claim.committed) {
        if (
          (claim.session.status === "starting" || claim.session.status === "started") &&
          claim.session.approval_id !== decision.approval_id
        ) {
          throw new Error("Approval ID does not match the pending execution start");
        }
        return claim.session;
      }
      starting = claim.session;
    }

    const launchState = await this.#current(decision.agent_session_id);
    if (
      launchState.status !== "starting" ||
      launchState.revision !== starting.revision ||
      this.#cancellations.has(decision.agent_session_id)
    ) {
      return launchState;
    }

    const taskStartActivityId = this.#nextActivityId(
      decision.agent_session_id,
      "task_start",
    );
    await this.#record({
      activity_id: taskStartActivityId,
      agent_session_id: decision.agent_session_id,
      kind: "task_start",
      status: "running",
    });

    try {
      const started = await this.#dependencies.start.start(bundle.execution_request, {
        approval: {
          agent_session_id: decision.agent_session_id,
          approval_id: decision.approval_id,
          budget: decision.budget,
          bundle_digest: decision.bundle_digest,
          context_digest: decision.context_digest,
          plan_id: decision.plan_id,
        },
        idempotency_key: current.bundle.bundle_digest,
      });
      const completion = await this.#tryTransition(starting, {
        pipeline_task_id: started.pipeline_task_id,
        timestamp: this.#dependencies.clock.now(),
        type: "execution.started",
      });
      const completed = completion.session;
      if (completion.committed && completed.status === "started") {
        await this.#dependencies.trace.append(agentTraceLinkSchema.parse({
          agent_session_id: completed.agent_session_id,
          bundle_digest: current.bundle.bundle_digest,
          pipeline_task_id: completed.pipeline_task_id,
          plan_id: current.bundle.plan_id,
          schema_version: 1,
          type: "agent.pipeline-linked",
        }));
        await this.#record({
          activity_id: taskStartActivityId,
          agent_session_id: decision.agent_session_id,
          detail: { pipeline_task_id: started.pipeline_task_id },
          kind: "task_start",
          status: "completed",
        });
      } else {
        await this.#record({
          activity_id: taskStartActivityId,
          agent_session_id: decision.agent_session_id,
          kind: "task_start",
          status: "interrupted",
        });
      }
      return completed;
    } catch (error) {
      await this.#record({
        activity_id: taskStartActivityId,
        agent_session_id: decision.agent_session_id,
        error: publicPlanningFailure(error, {
          code: "internal_error",
          diagnostic: {
            reason: "unexpected_internal_failure",
            schema_version: 1,
            stage: "task_start",
          },
          retryable: true,
        }),
        kind: "task_start",
        status: "failed",
      });
      return this.#rethrowExecutionStartFailure(decision.agent_session_id, error);
    }
  }

  async #rethrowExecutionStartFailure(
    agentSessionId: string,
    error: unknown,
  ): Promise<never> {
    if (error instanceof AgentExecutionStartRetryableError) throw error;
    const latest = await this.#current(agentSessionId);
    if (latest.status === "starting") {
      await this.#fail(latest, publicPlanningFailure(error, {
        code: "internal_error",
        diagnostic: {
          reason: "unexpected_internal_failure",
          schema_version: 1,
          stage: "task_start",
        },
        retryable: true,
      }));
    }
    throw error;
  }

  async #current(agentSessionId: string): Promise<AgentSessionV1> {
    const session = await this.#dependencies.sessions.get(agentSessionId);
    if (session === undefined) {
      throw new Error("Agent session was not found");
    }
    return agentSessionSchema.parse(session);
  }

  #nextActivityId(
    agentSessionId: string,
    kind: AgentActivityRecordInput["kind"],
  ): string {
    const key = `${agentSessionId}\u0000${kind}`;
    const attempt = (this.#activityAttempts.get(key) ?? 0) + 1;
    this.#activityAttempts.set(key, attempt);
    return agentActivityId(agentSessionId, kind, attempt);
  }

  #record(input: AgentActivityRecordInput): Promise<void> {
    return recordAgentActivity(this.#dependencies.activities, input);
  }

  async #fail(
    session: AgentSessionV1,
    error: AgentPublicErrorV1,
  ): Promise<AgentSessionV1> {
    return this.#transition(session, {
      error,
      timestamp: this.#dependencies.clock.now(),
      type: "session.failed",
    });
  }

  async #transition(
    session: AgentSessionV1,
    event: AgentSessionEvent,
  ): Promise<AgentSessionV1> {
    return (await this.#tryTransition(session, event)).session;
  }

  async #tryTransition(
    session: AgentSessionV1,
    event: AgentSessionEvent,
  ): Promise<{ readonly committed: boolean; readonly session: AgentSessionV1 }> {
    const next = reduceAgentSession(session, event);
    if (await this.#dependencies.sessions.save(next, session.revision)) {
      this.#dependencies.onTransition?.(next);
      return { committed: true, session: next };
    }
    return {
      committed: false,
      session: await this.#current(session.agent_session_id),
    };
  }

  #assertApprovalBinding(
    decision: Extract<AgentApprovalDecisionV1, { readonly decision: "approved" }>,
    bundle: AgentPlanBundleV1,
  ): void {
    if (decision.plan_id !== bundle.plan_id) {
      throw new Error("Approval plan ID does not match the persisted bundle");
    }
    if (decision.bundle_digest !== bundle.bundle_digest) {
      throw new Error("Approval bundle digest does not match the persisted bundle");
    }
    if (decision.context_digest !== bundle.context_digest) {
      throw new Error("Approval context digest does not match the persisted bundle");
    }
    if (canonicalJson(decision.budget) !== canonicalJson(bundle.plan.budget)) {
      throw new Error("Approval budget does not match the persisted bundle");
    }
  }
}

function approvalStartBinding(
  decision: Extract<AgentApprovalDecisionV1, { readonly decision: "approved" }>,
): string {
  return canonicalJson({
    agent_session_id: decision.agent_session_id,
    approval_id: decision.approval_id,
    budget: decision.budget,
    bundle_digest: decision.bundle_digest,
    context_digest: decision.context_digest,
    decision: decision.decision,
    plan_id: decision.plan_id,
    schema_version: decision.schema_version,
  });
}
