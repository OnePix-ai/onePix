import type { PlanningValidationFailureDiagnostic } from "./planning-validation-diagnostic.js";
import type {
  AgentContextV2,
  AgentGoalRequestV1,
  AgentPlanCandidateV2,
  AgentPlanRequestV2,
  PlanningResearchTurnV1,
  PlanningWorkerDecisionV1,
  AgentRuntimePortV2,
  AgentSessionV1,
  AgentTraceLinkV1,
  BudgetPolicy,
} from "@onepix/agent-contracts";

import type { AgentExecutionRequestV1 } from "./execution-request.js";
import type {
  PlanValidationContext,
  ValidatedAgentPlanBundleV1,
} from "./plan-validator.js";
import type { AgentActivitySink } from "./activity.js";
import type { AgentContextAssemblyReportV1 } from "./context-assembler.js";

export interface AgentClock {
  now(): string;
}

export interface AgentIdGenerator {
  nextSessionId(): string;
}

export interface AgentSessionStore {
  get(agentSessionId: string): Promise<AgentSessionV1 | undefined>;
  save(session: AgentSessionV1, expectedRevision: number | null): Promise<boolean>;
}

export interface PreparedAgentPlanningContext {
  readonly context: AgentContextV2;
  readonly context_report?: AgentContextAssemblyReportV1 | undefined;
  readonly expected_model_digest: string;
  /** Releases any provider snapshot retained for this planning attempt. */
  readonly release?: (() => void) | undefined;
  readonly request: AgentPlanRequestV2;
  /** Decision port bound to the retained planning-model snapshot. */
  readonly research_decisions?: AgentPlanningResearchDecisionPort | undefined;
  /** Connector order admitted when this planning context was assembled. */
  readonly research_connectors?: readonly ("exa" | "tavily")[] | undefined;
  /** Runtime bound to the same provider snapshot used while preparing context. */
  readonly runtime?: AgentRuntimePortV2 | undefined;
  readonly validation: PlanValidationContext;
}

export interface AgentPlanningResearchDecisionPort {
  decide(
    turn: PlanningResearchTurnV1,
    options: { readonly signal: AbortSignal },
  ): Promise<PlanningWorkerDecisionV1>;
}

export interface AgentPlanningPreparerPort {
  prepare(
    goal: AgentGoalRequestV1,
    agentSessionId: string,
    options?:{readonly signal:AbortSignal},
  ): Promise<PreparedAgentPlanningContext>;
}

export interface AgentPlanningResearchOutcomeV1 {
  readonly prepared: PreparedAgentPlanningContext;
  readonly request_count: number;
  readonly tool_call_count: number;
}

export interface AgentPlanningResearchPort {
  run(
    prepared: PreparedAgentPlanningContext,
    options: { readonly signal: AbortSignal },
  ): Promise<AgentPlanningResearchOutcomeV1>;
}

export interface AgentCurrentValidationPort {
  current(session: AgentSessionV1): Promise<PlanValidationContext>;
}

export interface AgentPlanValidatorPort {
  validate(
    candidate: AgentPlanCandidateV2,
    context: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1>;
  revalidateBundle(
    bundle: unknown,
    context: PlanValidationContext,
  ): Promise<ValidatedAgentPlanBundleV1>;
}

export interface AgentExecutionRequestNormalizerPort {
  normalize(
    candidate: AgentPlanCandidateV2,
    validation: PlanValidationContext,
  ): Promise<AgentPlanCandidateV2>;
}

export class AgentExecutionStartRetryableError extends Error {
  constructor() {
    super("agent_execution_start_retryable");
    Object.defineProperty(this, "name", {
      configurable: true,
      value: "AgentExecutionStartRetryableError",
    });
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface AgentExecutionStartPort {
  retryPending(options: { readonly idempotency_key: string }): Promise<void>;
  start(
    request: AgentExecutionRequestV1,
    options: {
      readonly approval: AgentExecutionApprovalGrantV1;
      readonly idempotency_key: string;
    },
  ): Promise<{ readonly pipeline_task_id: string }>;
}

export interface AgentExecutionApprovalGrantV1 {
  readonly agent_session_id?: string | undefined;
  readonly approval_id: string;
  readonly budget: BudgetPolicy;
  readonly bundle_digest: string;
  readonly context_digest?: string | undefined;
  readonly plan_id?: string | undefined;
}

export interface AgentTraceStore {
  append(event: AgentTraceLinkV1): Promise<void>;
}

export interface AgentPlanningCoordinatorDependencies {
  readonly activities?: AgentActivitySink | undefined;
  readonly clock: AgentClock;
  readonly ids: AgentIdGenerator;
  readonly normalizer: AgentExecutionRequestNormalizerPort;
  readonly onTransition?: (session: AgentSessionV1) => void;
  readonly recordValidationFailure?: (diagnostic: PlanningValidationFailureDiagnostic) => void;
  readonly preparer: AgentPlanningPreparerPort;
  readonly research?: AgentPlanningResearchPort | undefined;
  readonly runtime: AgentRuntimePortV2;
  readonly sessions: AgentSessionStore;
  readonly start: AgentExecutionStartPort;
  readonly trace: AgentTraceStore;
  readonly validation: AgentCurrentValidationPort;
  readonly validator: AgentPlanValidatorPort;
}
