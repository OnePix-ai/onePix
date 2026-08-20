import {
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanBundleSchema,
  agentSessionSchema,
  agentTraceLinkSchema,
  type AgentApprovalDecisionV1,
  type AgentGoalRequestV1,
  type AgentPlanBundleV1,
  type AgentSessionV1,
} from "@onepix/agent-contracts";

import { canonicalJson } from "./canonical.js";
import type { ValidatedAgentPlanBundleV1 } from "./plan-validator.js";
import type { AgentPlanningCoordinatorDependencies } from "./ports.js";
import { reduceAgentSession, type AgentSessionEvent } from "./session-machine.js";

export class AgentPlanningCoordinator {
  readonly #dependencies: AgentPlanningCoordinatorDependencies;
  readonly #planningControllers = new Map<string, AbortController>();
  #disposed = false;

  constructor(dependencies: AgentPlanningCoordinatorDependencies) {
    this.#dependencies = dependencies;
  }

  async plan(rawGoal: AgentGoalRequestV1): Promise<AgentSessionV1> {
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
    const controller = new AbortController();
    this.#planningControllers.set(agentSessionId, controller);
    try {
      if (!await this.#dependencies.sessions.save(session, null)) {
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
        prepared = await this.#dependencies.preparer.prepare(goal, agentSessionId);
      } catch {
        return this.#fail(session, "internal_error", true);
      }
      if (controller.signal.aborted) return this.#current(agentSessionId);

      session = await this.#transition(session, {
        timestamp: this.#dependencies.clock.now(),
        type: "planning.started",
      });
      if (session.status !== "planning") return session;

      let result;
      try {
        result = await this.#dependencies.runtime.plan(
          prepared.request,
          prepared.context,
          { signal: controller.signal },
        );
      } catch {
        const current = await this.#current(agentSessionId);
        if (controller.signal.aborted || current.status === "cancelled") return current;
        return this.#fail(current, "provider_error", true);
      }
      const current = await this.#current(agentSessionId);
      if (controller.signal.aborted || current.status !== "planning") return current;
      if (result.status === "disabled") {
        return this.#fail(current, "agent_disabled", false);
      }

      let bundle;
      try {
        bundle = await this.#dependencies.validator.validate(result.candidate, prepared.validation);
      } catch {
        return this.#fail(current, "invalid_model_output", false);
      }
      const afterValidation = await this.#current(agentSessionId);
      if (controller.signal.aborted || afterValidation.status !== "planning") return afterValidation;
      return this.#transition(afterValidation, {
        bundle: agentPlanBundleSchema.parse(bundle),
        timestamp: this.#dependencies.clock.now(),
        type: "planning.completed",
      });
    } finally {
      this.#planningControllers.delete(agentSessionId);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const controller of this.#planningControllers.values()) controller.abort();
    this.#planningControllers.clear();
  }

  async cancel(agentSessionId: string): Promise<AgentSessionV1> {
    this.#planningControllers.get(agentSessionId)?.abort();
    const current = await this.#current(agentSessionId);
    if (["cancelled", "failed", "interrupted", "rejected", "stale", "started"].includes(current.status)) {
      return current;
    }
    return this.#transition(current, {
      timestamp: this.#dependencies.clock.now(),
      type: "session.cancelled",
    });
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

  async approveAndStart(rawDecision: AgentApprovalDecisionV1): Promise<AgentSessionV1> {
    const decision = agentApprovalDecisionV1Schema.parse(rawDecision);
    if (decision.decision !== "approved") {
      throw new Error("Approval-and-start requires an approved decision");
    }
    const current = await this.#current(decision.agent_session_id);
    if (current.bundle === undefined) {
      throw new Error("Agent session has no plan bundle to approve");
    }
    this.#assertApprovalBinding(decision, current.bundle);
    if (current.status === "starting" || current.status === "started") {
      return current;
    }
    if (current.status !== "awaiting_approval") {
      throw new Error(`Agent session cannot start from ${current.status}`);
    }

    const validation = await this.#dependencies.validation.current(current);
    const bundle = await this.#dependencies.validator.revalidateBundle(current.bundle, validation);
    if (canonicalJson(bundle) !== canonicalJson(current.bundle)) {
      throw new Error("Approved Agent plan bundle is stale");
    }
    const claim = await this.#tryTransition(current, {
      timestamp: this.#dependencies.clock.now(),
      type: "execution.starting",
    });
    if (!claim.committed) {
      return claim.session;
    }
    const starting = claim.session;

    try {
      const started = await this.#dependencies.start.start(bundle.execution_request, {
        approval: {
          approval_id: decision.approval_id,
          budget: decision.budget,
          bundle_digest: decision.bundle_digest,
        },
        idempotency_key: bundle.bundle_digest,
      });
      const completed = await this.#transition(starting, {
        pipeline_task_id: started.pipeline_task_id,
        timestamp: this.#dependencies.clock.now(),
        type: "execution.started",
      });
      if (completed.status === "started") {
        await this.#dependencies.trace.append(agentTraceLinkSchema.parse({
          agent_session_id: completed.agent_session_id,
          bundle_digest: bundle.bundle_digest,
          pipeline_task_id: completed.pipeline_task_id,
          plan_id: bundle.plan_id,
          schema_version: 1,
          type: "agent.pipeline-linked",
        }));
      }
      return completed;
    } catch (error) {
      const latest = await this.#current(decision.agent_session_id);
      if (latest.status === "starting") {
        await this.#fail(latest, "internal_error", true);
      }
      throw error;
    }
  }

  async #current(agentSessionId: string): Promise<AgentSessionV1> {
    const session = await this.#dependencies.sessions.get(agentSessionId);
    if (session === undefined) {
      throw new Error("Agent session was not found");
    }
    return agentSessionSchema.parse(session);
  }

  async #fail(
    session: AgentSessionV1,
    code: "agent_disabled" | "internal_error" | "invalid_model_output" | "provider_error",
    retryable: boolean,
  ): Promise<AgentSessionV1> {
    return this.#transition(session, {
      error: { code, retryable },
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
