import type { DesktopPlanningGuidance } from "../resources/planning-guidance.js";
import type { PlanningGenerateOrigin } from "../resources/planning-guidance.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import {
  agentActivityEventSchema,
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanRequestV2Schema,
  agentPlanningResearchOwnerSchema,
  agentSessionIdSchema,
  agentSessionSchema,
  AgentPlanningFailure,
  MAX_AGENT_CONTEXT_BYTES,
  MAX_AGENT_SKILLS,
  type AgentGoalRequestV1 as InternalAgentGoalRequestV1,
  type AgentActivityEventV1,
  type AgentActivitySnapshotV1,
  type AgentPublicErrorV1,
  type AgentSkillReferenceV1,
  type AgentManagedToolsV1,
  type AgentModelOverrides,


  type AgentToolMetadataV1,
  type AgentApprovalDecisionV1,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  agentActivityId,
  canonicalJson,
  parseAgentExecutionRequest,
  projectAgentActivityLabel,
  projectAgentExecutionCapabilities,projectEpisodePlans,
  recordAgentActivity,
} from "@onepix/agent-planning";
import type { AgentPlanningRuntimeTraceV1 } from "@onepix/agent-runtime";
import type {
  AgentActivitySink,
  AgentCurrentValidationPort,
  AgentPlanningCoordinator,
  AgentPlanningPreparerPort,
  ContextAssembler,

  PreparedAgentPlanningContext,
} from "@onepix/agent-planning";
import {
  agentCurrentSessionValueSchema,
  agentActivitySnapshotViewSchema,
  agentOwnerTokenSchema,
  agentSessionViewSchema,
  agentStatusEventSchema,
  taskWorkspaceSelectionSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type AgentAvailabilityV1,
  type AgentActivitySnapshotViewV1,
  type AgentSessionViewV1,
  type TaskWorkspaceSelectionV1,
  type UtilityCommand,
  type UtilityEvent,
  type SearchConnectorId,
} from "@onepix/contracts";
import {
  pipelineReferenceSchema,
  taskIdSchema,
  taskWorkspaceRecordSchema,
  type ContractVersion,
  type TaskId,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import {
  TaskWorkspaceRetryableDeleteError,
  type TaskWorkspaceOwnership,
} from "@onepix/persistence";
import {
  type AgentRecoveryResult,
} from "./recovery.js";
import { appendPlanningResearchContextItems, planningResearchRequested, restrictPlanningTools, type PlanningResearchScope, type DesktopPlanningResearchPort } from "./planning-research.js";
import { ToolRegistry } from "@onepix/tools";
import { canonicalCreationValue, type ResourceAccessContext } from "@onepix/application";
import type { SkillRuntimeGrants } from "@onepix/library-management";
import type {
  AgentRuntimeFactory,
} from "./runtime-factory.js";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
type AgentCommand = Extract<UtilityCommand, { type: `agent.${string}` }>;

export interface AgentUtilitySessionRepository {
  get(agentSessionId: string): Promise<AgentSessionV1 | undefined>;
  list(): Promise<readonly AgentSessionV1[]>;
  save(session: AgentSessionV1, expectedRevision: number | null): Promise<boolean>;
}

export interface AgentUtilityServiceDependencies {
  readonly planningResearchScope?: PlanningResearchScope;
  readonly sourceGuidance?:Pick<DesktopPlanningGuidance,"bind"|"claim"|"verifyGenerateOrigin"|"recoverGenerate"|"lookupSelection">;
  readonly creationApproval?:{approve(decision:AgentApprovalDecisionV1):Promise<AgentSessionV1>;hasApproval?(agentSessionId:string):Promise<boolean>};
  readonly activities?: {
    interruptSessions(agentSessionIds: readonly string[], timestamp: string): Promise<void>;
    snapshot(agentSessionId: string): Promise<AgentActivitySnapshotViewV1>;
  } | undefined;
  readonly clock: { now(): string };
  readonly coordinator: Pick<
    AgentPlanningCoordinator,
    "approveAndStart" | "cancel" | "dispose" | "plan" | "claimPlanningSession" | "refuseClaimedPlanningSession" | "planClaimed" | "reject" | "replay"
  >;
  readonly documents: { deleteDocument(documentId: string): Promise<boolean> };
  readonly execution: { dispose(): void };
  readonly nextOwnerToken: () => string;
  readonly publish: (event: UtilityEvent) => void;
  readonly resourceUsage?: {
    capturePlan(agentSessionId: string, bundleDigest: string): void;
    discard(agentSessionId: string): void;
    dispose(): void;
    finishPlanning(agentSessionId: string): void;
  };
  readonly runtime: {
    availability(): Promise<AgentAvailabilityV1>;
    managedToolDefaults?(
      overrides?: AgentModelOverrides,
    ): Promise<AgentManagedToolsV1 | undefined>;
  };
  readonly sessions: AgentUtilitySessionRepository & {listReadOnly?():Promise<readonly AgentSessionV1[]>};
  readonly workspace: {
    capturePlan(binding: AgentWorkspacePlanBinding): void;
  };
}

export interface AgentTaskSessionPlanningResult {
  readonly agent_session_id: string;
  readonly failure_code?: string;
  readonly error?: import("@onepix/agent-contracts").AgentPublicErrorV1;
  readonly original_generate?: import("@onepix/contracts").TaskSessionGenerateRequestV1;
  readonly pipeline_task_id?: TaskId;
  readonly plan?: NonNullable<AgentSessionViewV1["plan"]>;
  readonly status: AgentSessionV1["status"];
}

export interface AgentActivityJournalStore {
  append(event: AgentActivityEventV1): Promise<AgentActivitySnapshotV1>;
  get(agentSessionId: string): Promise<AgentActivitySnapshotV1 | undefined>;
  interruptOpen(
    agentSessionId: string,
    timestamp: string,
  ): Promise<AgentActivitySnapshotV1 | undefined>;
}

export class AgentActivityJournal implements AgentActivitySink {
  readonly #clock: { now(): string };
  readonly #publish: (event: UtilityEvent) => void;
  readonly #sequences = new Map<string, number>();
  readonly #store: AgentActivityJournalStore;
  readonly #tails = new Map<string, Promise<void>>();
  readonly #unavailable = new Set<string>();

  constructor(dependencies: {
    readonly clock: { now(): string };
    readonly publish: (event: UtilityEvent) => void;
    readonly store: AgentActivityJournalStore;
  }) {
    this.#clock = dependencies.clock;
    this.#publish = dependencies.publish;
    this.#store = dependencies.store;
  }

  record(input: Parameters<AgentActivitySink["record"]>[0]): Promise<void> {
    const previous = this.#tails.get(input.agent_session_id) ?? Promise.resolve();
    const operation = previous.then(() => this.#persist(input));
    this.#tails.set(input.agent_session_id, operation.catch(() => undefined));
    return operation;
  }

  async snapshot(agentSessionId: string): Promise<AgentActivitySnapshotViewV1> {
    const id = agentSessionIdSchema.parse(agentSessionId);
    if (this.#unavailable.has(id)) {
      return agentActivitySnapshotViewSchema.parse({
        agent_session_id: id,
        record_status: "unavailable",
      });
    }
    try {
      const snapshot = await this.#store.get(id);
      if (snapshot === undefined) {
        return agentActivitySnapshotViewSchema.parse({
          agent_session_id: id,
          record_status: "missing",
        });
      }
      this.#sequences.set(
        id,
        Math.max(this.#sequences.get(id) ?? 0, snapshot.last_sequence),
      );
      return agentActivitySnapshotViewSchema.parse({
        record_status: "available",
        snapshot,
      });
    } catch {
      this.#unavailable.add(id);
      return agentActivitySnapshotViewSchema.parse({
        agent_session_id: id,
        record_status: "unavailable",
      });
    }
  }

  async interruptSessions(
    agentSessionIds: readonly string[],
    timestamp: string,
  ): Promise<void> {
    for (const rawId of agentSessionIds) {
      const id = agentSessionIdSchema.parse(rawId);
      try {
        const snapshot = await this.#store.interruptOpen(id, timestamp);
        if (snapshot !== undefined) this.#sequences.set(id, snapshot.last_sequence);
        this.#unavailable.delete(id);
      } catch {
        this.#unavailable.add(id);
      }
    }
  }

  async #persist(input: Parameters<AgentActivitySink["record"]>[0]): Promise<void> {
    const id = agentSessionIdSchema.parse(input.agent_session_id);
    let event: AgentActivityEventV1;
    try {
      const currentSequence = this.#sequences.get(id) ??
        (await this.#store.get(id))?.last_sequence ?? 0;
      event = agentActivityEventSchema.parse({
        ...input,
        schema_version: 1,
        sequence: currentSequence + 1,
        timestamp: this.#clock.now(),
      });
      const snapshot = await this.#store.append(event);
      this.#sequences.set(id, snapshot.last_sequence);
      this.#unavailable.delete(id);
    } catch (error) {
      this.#unavailable.add(id);
      try {
        this.#publish(utilityEventSchema.parse({
          activity: {
            agent_session_id: id,
            record_status: "unavailable",
          },
          request_id: `activity_unavailable_${id}`,
          schema_version: 1,
          timestamp: this.#clock.now(),
          type: "agent.activity-unavailable",
        }));
      } catch {
        // Publication failure cannot replace the authoritative storage failure.
      }
      throw error;
    }
    try {
      this.#publish(utilityEventSchema.parse({
        event,
        request_id: `activity_${id}_${String(event.sequence)}`,
        schema_version: 1,
        timestamp: this.#clock.now(),
        type: "agent.activity",
      }));
    } catch {
      // The persisted snapshot repairs a transient publication failure.
    }
  }
}

export interface AgentWorkspacePlanBinding {
  readonly agent_session_id: string;
  readonly bundle_digest: string;
  readonly workspace: TaskWorkspaceSelectionV1;
}

interface CapturedAgentWorkspacePlan extends AgentWorkspacePlanBinding {
  status: "available" | "bound";
  task_id?: TaskId;
}

type AgentWorkspaceCreateOutcome =
  | { readonly ownership: TaskWorkspaceOwnership; readonly status: "created" }
  | {
      readonly error: Error;
      readonly ownership?: TaskWorkspaceOwnership;
      readonly status: "failed";
    };

interface AgentWorkspaceRollbackState {
  readonly pending: TaskWorkspaceOwnership[];
  readonly primary: Error;
  status: "available" | "consumed" | "in_flight";
}

export class AgentWorkspaceBindingStore {
  readonly #clock: { now(): string };
  readonly #plans = new Map<string, CapturedAgentWorkspacePlan>();
  readonly #rollbacks = new WeakMap<object, AgentWorkspaceRollbackState>();
  readonly #sessions: Pick<AgentUtilitySessionRepository, "get">;
  readonly #workspaces: {
    load?(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
    createOwned(record: TaskWorkspaceRecordV1): Promise<AgentWorkspaceCreateOutcome>;
    deleteIfOwned(ownership: TaskWorkspaceOwnership): Promise<boolean>;
  };

  constructor(dependencies: {
    readonly clock: { now(): string };
    readonly sessions: Pick<AgentUtilitySessionRepository, "get">;
    readonly workspaces: {
      load?(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
    createOwned(record: TaskWorkspaceRecordV1): Promise<AgentWorkspaceCreateOutcome>;
      deleteIfOwned(ownership: TaskWorkspaceOwnership): Promise<boolean>;
    };
  }) {
    this.#clock = dependencies.clock;
    this.#sessions = dependencies.sessions;
    this.#workspaces = dependencies.workspaces;
  }

  capturePlan(binding: AgentWorkspacePlanBinding): void {
    const workspace = taskWorkspaceSelectionSchema.parse(binding.workspace);
    const digest = sha256Schema.parse(binding.bundle_digest);
    const sessionId = agentSessionIdSchema.parse(binding.agent_session_id);
    const existing = this.#plans.get(digest);
    if (existing) {
      if (existing.agent_session_id !== sessionId || canonicalJson(existing.workspace) !== canonicalJson(workspace)) throw new Error("agent_workspace_binding_changed");
      return;
    }
    this.#plans.set(digest, {
      agent_session_id: sessionId,
      bundle_digest: digest,
      status: "available",
      workspace,
    });
  }

  async restorePlan(session: AgentSessionV1, guidance: Pick<DesktopPlanningGuidance,"verifyOriginal">, signal?: AbortSignal): Promise<void> {
    const admission=session.planning_admission, bundle=session.bundle;
    if(!admission || !bundle || bundle.agent_session_id!==session.agent_session_id) throw Error("planning_original_source_unknown");
    await guidance.verifyOriginal(session.goal_request,signal,session.agent_session_id);
    const workspace=taskWorkspaceSelectionSchema.parse(admission.original_request.workspace);
    const scope=workspace.project_id?{kind:"project",project_id:workspace.project_id}:{kind:"global"};
    if(canonicalJson(admission.original_request)!==canonicalJson(admission.host_selection.host_request) || canonicalJson(scope)!==canonicalJson(admission.host_selection.scope)) throw Error("planning_original_source_conflict");
    const current=await this.#sessions.get(session.agent_session_id);
    if(canonicalJson(current)!==canonicalJson(session))throw Error("planning_original_source_conflict");
    signal?.throwIfAborted();
    this.capturePlan({agent_session_id:session.agent_session_id,bundle_digest:bundle.bundle_digest,workspace});
  }

  async bindBeforeStart(idempotencyKey: string, rawTaskId: TaskId): Promise<void> {
    const digest = sha256Schema.parse(idempotencyKey);
    const taskId = taskIdSchema.parse(rawTaskId);
    const binding = this.#plans.get(digest);
    if (binding === undefined) throw new Error("agent_workspace_binding_missing");
    const session = await this.#sessions.get(binding.agent_session_id);
    if (
      session?.bundle?.bundle_digest !== digest ||
      !["awaiting_approval", "starting", "started"].includes(session.status)
    ) {
      throw new Error("agent_workspace_binding_changed");
    }
    if (binding.status === "bound") {
      if (binding.task_id !== taskId) throw new Error("agent_workspace_binding_changed");
      return;
    }
    const request = session.bundle.execution_request;
    const taskIds = request.kind === "batch"
      ? [
          taskId,
          ...desktopBatchCreateInputSchema.parse(request.input).topics.map((_topic, index) =>
            stableAgentTaskId(digest, `child-${index}`)
          ),
        ]
      : [taskId];
    const timestamp = this.#clock.now();
    const ownerships: TaskWorkspaceOwnership[] = [];
    try {
      for (const workspaceTaskId of taskIds) {
        const existing = await this.#workspaces.load?.(workspaceTaskId);
        if (existing) {
          if (existing.task_id !== workspaceTaskId || existing.display_title !== binding.workspace.display_title || existing.output_policy !== binding.workspace.output_policy || existing.project_id !== binding.workspace.project_id) throw Error("agent_workspace_binding_changed");
          continue;
        }
        const outcome = await this.#workspaces.createOwned(taskWorkspaceRecordSchema.parse({
          created_at: timestamp,
          display_title: binding.workspace.display_title,
          output_policy: binding.workspace.output_policy,
          ...(binding.workspace.project_id === undefined
            ? {}
            : { project_id: binding.workspace.project_id }),
          schema_version: 1,
          task_id: workspaceTaskId,
          updated_at: timestamp,
        }));
        if (outcome.ownership !== undefined) ownerships.push(outcome.ownership);
        if (outcome.status === "failed") throw outcome.error;
      }
    } catch (error) {
      const primary = error instanceof Error
        ? error
        : new Error("agent_workspace_creation_failed");
      if (ownerships.length === 0) {
        throw sanitizedWorkspaceFailure("agent_workspace_binding_failed", primary);
      }
      const rollback = sanitizedWorkspaceFailure(
        "agent_workspace_rollback_failed",
        primary,
      );
      this.#rollbacks.set(rollback, {
        pending: [...ownerships],
        primary,
        status: "available",
      });
      try {
        await this.retryRollback(rollback);
      } catch (cleanupError) {
        throw cleanupError;
      }
      throw sanitizedWorkspaceFailure("agent_workspace_binding_failed", primary);
    }
    binding.status = "bound";
    binding.task_id = taskId;
  }

  ownsRollback(value: unknown): value is object {
    if ((typeof value !== "object" && typeof value !== "function") || value === null) {
      return false;
    }
    return this.#rollbacks.get(value)?.status === "available";
  }

  retryRollback(rollback: object): Promise<void> {
    const state = this.#rollbacks.get(rollback);
    if (state === undefined || state.status !== "available") {
      return Promise.reject(new Error("agent_workspace_rollback_unavailable"));
    }
    state.status = "in_flight";
    return this.#retryRollback(rollback, state);
  }

  async #retryRollback(
    rollback: object,
    state: AgentWorkspaceRollbackState,
  ): Promise<void> {
    let failed = false;
    for (let index = state.pending.length - 1; index >= 0; index -= 1) {
      try {
        await this.#workspaces.deleteIfOwned(state.pending[index]!);
        state.pending.splice(index, 1);
      } catch (error) {
        if (!(error instanceof TaskWorkspaceRetryableDeleteError)) {
          state.pending.splice(index, 1);
        }
        failed = true;
      }
    }
    if (failed) {
      if (state.pending.length === 0) {
        state.status = "consumed";
        this.#rollbacks.delete(rollback);
      } else {
        state.status = "available";
      }
      throw rollback;
    }
    state.status = "consumed";
    this.#rollbacks.delete(rollback);
  }
}

function sanitizedWorkspaceFailure(message: string, cause: Error): Error {
  const failure = new Error(message, { cause });
  failure.stack = `Error: ${message}`;
  return Object.freeze(failure);
}

function stableAgentTaskId(key: string, scope: string): TaskId {
  const digest = createHash("sha256").update(`${key}:${scope}`, "utf8").digest("hex");
  return taskIdSchema.parse(`task_${digest.slice(0, 26)}`);
}

function invalidPlanningInputFailure(): AgentPlanningFailure {
  return new AgentPlanningFailure({
    code: "invalid_request",
    diagnostic: {
      reason: "invalid_planning_input",
      schema_version: 1,
      stage: "context_assembly",
    },
    retryable: false,
  });
}

function preparationActivityFailure(
  error: unknown,
  fallback: AgentPublicErrorV1,
): AgentPublicErrorV1 {
  return error instanceof AgentPlanningFailure
    ? {
        code: error.code,
        diagnostic: error.diagnostic,
        retryable: error.retryable,
      }
    : fallback;
}


export interface DesktopAgentPlanningPreparerDependencies {
  readonly sourceGuidance?:Pick<DesktopPlanningGuidance,"load" | "verifyOriginal">;
  readonly research?: Pick<DesktopPlanningResearchPort, "capture" | "currentPolicy">;
  readonly activities?: AgentActivitySink | undefined;
  readonly builtinSkills: readonly AgentSkillReferenceV1[];
  readonly context: Pick<ContextAssembler, "assemble">;
  readonly pipelines: readonly {
    readonly id: string;
    readonly version: ContractVersion;
  }[];
  readonly promptDigest: string;
  readonly resourceUsage?: {
    beginPlanning(agentSessionId: string): void;
    finishPlanning(agentSessionId: string): void;
  };
  readonly runtime: Pick<AgentRuntimeFactory, "selection"> &
    Partial<Pick<AgentRuntimeFactory, "beginPlanning">>;
  readonly planningResearchScope?: PlanningResearchScope;
  readonly searchConnectors?: {
    available(): Promise<readonly SearchConnectorId[]>;
  } | undefined;
  readonly toolMetadata: readonly AgentToolMetadataV1[];
}

export class DesktopAgentPlanningPreparer implements AgentPlanningPreparerPort, AgentCurrentValidationPort {
  readonly #dependencies: DesktopAgentPlanningPreparerDependencies;

  constructor(dependencies: DesktopAgentPlanningPreparerDependencies) {
    this.#dependencies = dependencies;
  }

  async prepare(
    rawGoal: InternalAgentGoalRequestV1,
    agentSessionId: string,
    options?: {readonly signal:AbortSignal},
  ): Promise<PreparedAgentPlanningContext> {
    return this.#prepare(rawGoal, agentSessionId, true, options?.signal);
  }

  async current(rawSession: AgentSessionV1) {
    const session = agentSessionSchema.parse(rawSession);
    if (session.bundle === undefined) {
      throw new Error("Agent session has no persisted plan bundle to validate");
    }
    if (session.bundle.resolved_model_policy === undefined) throw new Error("agent_model_policy_missing");
    if (session.bundle.resolved_model_policy.schema_version !== 2) throw new Error("agent_model_policy_invalid");
    const prepared = await this.#prepare(session.goal_request, session.agent_session_id, false);
    const validation = prepared.validation;
    if (session.bundle.research_context_items === undefined) return validation;
    const context = await appendPlanningResearchContextItems(
      validation.context,
      session.bundle.research_context_items,
    );
    return { ...validation, context };
  }

  async #prepare(
    rawGoal: InternalAgentGoalRequestV1,
    agentSessionId: string,
    trackResourceUsage: boolean,
    signal?:AbortSignal,
  ): Promise<PreparedAgentPlanningContext> {
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const activities = trackResourceUsage ? this.#dependencies.activities : undefined;
    const requestActivityId = agentActivityId(agentSessionId, "request_resolution");
    await recordAgentActivity(activities, {
      activity_id: requestActivityId,
      agent_session_id: agentSessionId,
      kind: "request_resolution",
      status: "running",
    });
    let pipelines;
    let pipeline;
    let primarySkills: AgentSkillReferenceV1[];
    let selectedSkills;
    let admittedSearchConnectors: readonly SearchConnectorId[] = [];
    let unresolvedRequest;
    try {
      pipelines = this.#dependencies.pipelines.map((candidate) =>
        pipelineReferenceSchema.parse(candidate)
      );
      pipeline = goal.preferred_pipeline ?? pipelines.find(({ id }) => id === "standard");
      if (
        pipeline === undefined ||
        !pipelines.some((candidate) =>
          candidate.id === pipeline!.id && candidate.version === pipeline!.version
        )
      ) {
        throw invalidPlanningInputFailure();
      }
      const taskId = goal.source_guidance_context?.task_session_id;
      try {
        const scope = taskId ? await this.#dependencies.planningResearchScope?.(taskId) : undefined;
        const enabled = await this.#dependencies.searchConnectors?.available() ?? [];
        admittedSearchConnectors = scope ? enabled.filter(id=>scope.includes(id)) : enabled;
      } catch {
        admittedSearchConnectors = [];
      }
      const builtinSkill = (id: string): AgentSkillReferenceV1 => {
        const skill = this.#dependencies.builtinSkills.find(entry => entry.id === id);
        if (!skill) throw invalidPlanningInputFailure();
        return { id: skill.id, version: skill.version };
      };
      primarySkills = skillsForGoal(goal, pipeline.id).map(builtinSkill);
      selectedSkills = goal.source_guidance_context
        ? primarySkills
        : selectedSkillsForGoal(goal, primarySkills, builtinSkill, admittedSearchConnectors);
      unresolvedRequest = agentPlanRequestV2Schema.parse({
        agent_session_id: agentSessionId,
        budget: goal.budget,
        capability_requirements: goal.capability_requirements,
        constraints: goal.constraints,
        context_scopes: goal.context_scopes,
        goal: goal.goal,
        ...(goal.managed_tools === undefined
          ? {}
          : { managed_tools: goal.managed_tools }),
        ...(goal.model_overrides === undefined
          ? {}
          : { model_overrides: goal.model_overrides }),
        pipeline,
        prompt_version: goal.prompt_version,
        schema_version: 2,
        skill_set_version: goal.skill_set_version,
        target_artifacts: goal.desired_artifact_kinds.map((kind, index) => ({
          kind,
          path: `agent/${agentSessionId}/output-${String(index + 1).padStart(2, "0")}.${artifactExtension(kind)}`,
        })),
      });
      await recordAgentActivity(activities, {
        activity_id: requestActivityId,
        agent_session_id: agentSessionId,
        detail: {
          pipeline,
          target_artifact_count: unresolvedRequest.target_artifacts.length,
        },
        kind: "request_resolution",
        status: "completed",
      });
    } catch (error) {
      await recordAgentActivity(activities, {
        activity_id: requestActivityId,
        agent_session_id: agentSessionId,
        error: preparationActivityFailure(error, {
          code: "invalid_request",
          diagnostic: {
            reason: "invalid_planning_input",
            schema_version: 1,
            stage: "context_assembly",
          },
          retryable: false,
        }),
        kind: "request_resolution",
        status: "failed",
      });
      throw error;
    }
    if (trackResourceUsage) {
      this.#dependencies.resourceUsage?.beginPlanning(agentSessionId);
    }
    let releasePlanningAttempt: (() => void) | undefined;
    const modelActivityId = agentActivityId(agentSessionId, "model_selection");
    let modelActivityOpen = true;
    await recordAgentActivity(activities, {
      activity_id: modelActivityId,
      agent_session_id: agentSessionId,
      kind: "model_selection",
      status: "running",
    });
    try {
      const selectionOverrides = goal.model_overrides;
      let managedToolActivityIndex = 0;
      const planningTrace = activities === undefined
        ? undefined
        : {
            record: async (trace: AgentPlanningRuntimeTraceV1) => {
              for (const entry of trace.managed_tool_trace ?? []) {
                managedToolActivityIndex += 1;
                const activityId = agentActivityId(
                  agentSessionId,
                  "managed_tool_invocation",
                  managedToolActivityIndex,
                );
                await recordAgentActivity(activities, {
                  activity_id: activityId,
                  agent_session_id: agentSessionId,
                  kind: "managed_tool_invocation",
                  status: "running",
                });
                const detail = {
                  citations: entry.citations.map(({ title, url }) => ({
                    title: projectAgentActivityLabel(title, "Managed source"),
                    url,
                  })),
                  elapsed_ms: entry.elapsed_ms,
                  result_count: entry.result_count,
                  tool: entry.tool,
                };
                await recordAgentActivity(activities, entry.status === "completed"
                  ? {
                      activity_id: activityId,
                      agent_session_id: agentSessionId,
                      detail,
                      kind: "managed_tool_invocation",
                      status: "completed",
                    }
                  : {
                      activity_id: activityId,
                      agent_session_id: agentSessionId,
                      detail,
                      error: {
                        code: "provider_error",
                        diagnostic: {
                          reason: "provider_request_failed",
                          schema_version: 1,
                          stage: "model_planning",
                        },
                        retryable: true,
                      },
                      kind: "managed_tool_invocation",
                      status: "failed",
                    });
              }
            },
          };
      const planningAttempt = trackResourceUsage &&
          this.#dependencies.runtime.beginPlanning !== undefined
        ? await this.#dependencies.runtime.beginPlanning(selectionOverrides, planningTrace)
        : undefined;
      const selection = trackResourceUsage &&
          this.#dependencies.runtime.beginPlanning !== undefined
        ? planningAttempt
        : await this.#dependencies.runtime.selection(selectionOverrides);
      if (selection === undefined) {
        throw new AgentPlanningFailure({
          code: "unavailable",
          diagnostic: {
            reason: "agent_unavailable",
            schema_version: 1,
            stage: "model_planning",
          },
          retryable: true,
        });
      }
      const selectedCatalogEntry = selection.capability_catalog.find((entry) =>
        entry.model_id === selection.model_id &&
        entry.profile_id === selection.profile_id &&
        entry.provider_id === selection.provider_id &&
        entry.workflow?.workflow_id === selection.resolved_model_policy.planning.workflow_id
      );
      await recordAgentActivity(activities, {
        activity_id: modelActivityId,
        agent_session_id: agentSessionId,
        ...(selectedCatalogEntry === undefined
          ? {}
          : {
              detail: {
                model_display_name: projectAgentActivityLabel(
                  selectedCatalogEntry.model_display_name,
                  "Configured model",
                ),
                provider_display_name: projectAgentActivityLabel(
                  selectedCatalogEntry.provider_display_name,
                  "Configured provider",
                ),
                ...(selectedCatalogEntry.workflow === undefined
                  ? {}
                  : {
                      workflow_display_name: projectAgentActivityLabel(
                        selectedCatalogEntry.workflow.display_name,
                        "Configured workflow",
                      ),
                    }),
              },
            }),
        kind: "model_selection",
        status: "completed",
      });
      modelActivityOpen = false;
      releasePlanningAttempt = planningAttempt?.release;
      const request = agentPlanRequestV2Schema.parse({
            ...unresolvedRequest,
            resolved_model_policy: selection.resolved_model_policy,
          });
      if((goal.source_guidance || goal.source_guidance_context) && !this.#dependencies.sourceGuidance)throw Error("planning_resource_host_unavailable");
      let methodSourcesCurrent: (() => Promise<void>) | undefined;
      const originalCurrent = async () => {
        await this.#dependencies.sourceGuidance?.verifyOriginal(goal, signal, agentSessionId);
        await methodSourcesCurrent?.();
      };
      await originalCurrent();
      const capture = planningAttempt?.researchDecisions && goal.source_guidance_context &&
          admittedSearchConnectors.length > 0
        ? this.#dependencies.research?.capture(
            request, admittedSearchConnectors,
            { assertActive: planningAttempt.assertActive, researchDecisions: planningAttempt.researchDecisions },
            goal.source_guidance_context.scope, async () => {
              await originalCurrent();
              const taskId = goal.source_guidance_context?.task_session_id;
              const scope = taskId ? await this.#dependencies.planningResearchScope?.(taskId) : undefined;
              if (scope && admittedSearchConnectors.some(id=>!scope.includes(id))) throw Error("planning_research_authority_changed");
            },
          )
        : undefined;
      const textTools = new ToolRegistry();
      const grants = async (access: ResourceAccessContext): Promise<SkillRuntimeGrants> => {
        planningAttempt?.assertActive();
        await originalCurrent();
        const binding = goal.source_guidance_context;
        if (!binding || access.actor !== "agent" ||
            canonicalCreationValue(access.task_scope) !== canonicalCreationValue(binding.scope)) {
          throw Error("planning_method_original_scope_conflict");
        }
        const research = await capture?.grants(access);
        const capabilities = [...(research?.capabilities ?? [])];
        if (selectedCatalogEntry?.capabilities.includes("text")) capabilities.push("text");
        const result: SkillRuntimeGrants = {
          tools: research?.tools ?? textTools,
          commands: research?.commands ?? [],
          capabilities,
          permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
          ...(research?.effect_availability ? { effect_availability: research.effect_availability } : {}),
        };
        await originalCurrent();
        planningAttempt?.assertActive();
        return result;
      };
      const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
      const initialGrants = planningAttempt && goal.source_guidance_context
        ? await grants({ actor: "agent", task_scope: goal.source_guidance_context.scope, allow_global: true })
        : undefined;
      const originalOwner = initialGrants ? {
        grants,
        proof: {
          agent_session_id: agentSessionId,
          request_digest: digest(request), authoritative_goal_digest: digest(goal),
          budget_digest: digest(request.budget), model_digest: selection.model_digest,
          provider_snapshot_id: selection.snapshot_id,
          grant_digest: digest((( { tools: _tools, ...data }: SkillRuntimeGrants) => data)(initialGrants)),
          ...(capture ? { research: { policy_digest: capture.policy_digest, commands: [...initialGrants.commands] } } : {}),
        },
      } : undefined;
      const guidance=await this.#dependencies.sourceGuidance?.load(goal,signal,agentSessionId, {
        selected: selectedSkills,
        primary: primarySkills,
        pipeline,
        registered_tools: this.#dependencies.toolMetadata,
        prepared_request: request,
        model_digest: selection.model_digest,
        retain_original_assessment: !trackResourceUsage,
        ...(this.#dependencies.research ? {
          current_research_policy: () => this.#dependencies.research!.currentPolicy(request),
        } : {}),
        ...(originalOwner ? { original_owner: originalOwner } : {}),
      });
      methodSourcesCurrent = guidance?.recheckSources;
      if (guidance?.method_metadata) {
        selectedSkills = guidance.method_metadata.map(({ id, version }) => ({ id, version }));
      }
      const usesResearch = planningResearchRequested(request) || guidance?.planning_methods?.some(method =>
        method.role === "method" && method.original_planning_eligibility.state === "usable" &&
        method.owner?.research !== undefined) === true;
      const researchOwner = capture && originalOwner?.proof.research && usesResearch
        ? agentPlanningResearchOwnerSchema.parse({
            schema_version: 1,
            evaluated_phase: "original_planning_capture",
            ...originalOwner.proof,
          })
        : guidance?.planning_research_owner;
      const assembled = await this.#dependencies.context.assemble({
        ...(researchOwner ? { planning_research_owner: researchOwner } : {}),
        ...(guidance?.analysis_scope?{analysis_scope:guidance.analysis_scope}:{}),
        ...(guidance ? {
          admitted_chunks: [...guidance.admitted_chunks],
          resource_directory: guidance.resource_directory,
          source_guidance: [...guidance.pages],
          ...(guidance.file_context?.length?{file_context:guidance.file_context}:{}),
          source_guidance_issues: [...guidance.diagnostics],
          source_citations: [...guidance.citations],
          knowledge_query: guidance.knowledge_query,
          ...(guidance.method_metadata ? { owned_skill_metadata: guidance.method_metadata, planning_methods: guidance.planning_methods, planning_skill_selection: guidance.planning_skill_selection } : {}),
        } : {}),
        available_pipelines: pipelines,
        capability_catalog: selection.capability_catalog,
        max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
        prompt_digest: this.#dependencies.promptDigest,
        request,
        selected_skills: selectedSkills,
        tool_metadata: [...this.#dependencies.toolMetadata],
      });
      await guidance?.recheck();
      return Object.freeze({
        context: assembled.context,
        context_report: assembled.report,
        expected_model_digest: selection.model_digest,
        ...(planningAttempt === undefined
          ? {}
          : {
              release: planningAttempt.release,
              ...(capture === undefined
                ? {}
                : {
                    research_decisions: capture.decisions,
                    research_connectors: admittedSearchConnectors,
                  }),
              runtime: planningAttempt.runtime,
            }),
        request,
        validation: Object.freeze({
          context: assembled.context,
          expected_model_digest: selection.model_digest,
          request,
        }),
      });
    } catch (error) {
      if (modelActivityOpen) {
        await recordAgentActivity(activities, {
          activity_id: modelActivityId,
          agent_session_id: agentSessionId,
          error: preparationActivityFailure(error, {
            code: "unavailable",
            diagnostic: {
              reason: "agent_unavailable",
              schema_version: 1,
              stage: "model_planning",
            },
            retryable: true,
          }),
          kind: "model_selection",
          status: "failed",
        });
      }
      releasePlanningAttempt?.();
      if (trackResourceUsage) {
        this.#dependencies.resourceUsage?.finishPlanning(agentSessionId);
      }
      throw error;
    }
  }
}

export class AgentUtilityService {
  readonly #dependencies: AgentUtilityServiceDependencies;
  readonly #owners = new Map<string, string>();
  readonly #sequences = new Map<string, number>();
  readonly #taskSessions = new Map<string, string>();
  #currentSessionId: string | undefined;
  #disposed = false;

  constructor(dependencies: AgentUtilityServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async initialize(): Promise<readonly AgentRecoveryResult[]> {
    const records = await (this.#dependencies.sessions.listReadOnly?.() ?? this.#dependencies.sessions.list());
    const recovered:readonly AgentRecoveryResult[]=records.map(session=>({session,status:session.status,retryable:false}));
    const current = [...recovered]
      .map((result) => result.session)
      .sort(compareSessions)
      .at(-1);
    for (const result of recovered) this.#indexTaskSession(result.session);
    this.#currentSessionId = current?.agent_session_id;
    return recovered;
  }

  availability(): Promise<AgentAvailabilityV1> {
    return this.#dependencies.runtime.availability();
  }

  async planForTask(request: Extract<AgentCommand, {
    type: "agent.plan";
  }>["request"], signal?: AbortSignal, origin?: PlanningGenerateOrigin): Promise<AgentTaskSessionPlanningResult> {
    signal?.throwIfAborted();
    const guidance = this.#dependencies.sourceGuidance;
    if (!guidance) throw Error("planning_resource_host_unavailable");
    const submission = await guidance.claim(request, origin);
    signal?.throwIfAborted();
    if (!submission.created) {
      const original = await this.#dependencies.sessions.get(submission.agent_session_id);
      if (!original) throw Error("planning_original_session_unknown");
      if (!original.planning_admission || canonicalJson(original.planning_admission) !== canonicalJson(submission.admission)) throw Error("planning_original_request_conflict");
      this.#setCurrent(original);
      if (origin) await guidance.verifyGenerateOrigin(request, origin);
      return taskSessionPlanningResult(original);
    }
    const claim = await this.#dependencies.coordinator.claimPlanningSession(submission.agent_session_id, request.request, submission.admission);
    if (origin) await guidance.verifyGenerateOrigin(request, origin);
    if (!claim.created) {
      this.#setCurrent(claim.session);
      return taskSessionPlanningResult(claim.session);
    }
    const availability = await this.availability();
    if (origin) await guidance.verifyGenerateOrigin(request, origin);
    if (!availability.available) {
      signal?.throwIfAborted();
      await guidance.bind(request);
      const refused = await this.#dependencies.coordinator.refuseClaimedPlanningSession(
        submission.agent_session_id, submission.admission,
      );
      await guidance.bind(request);
      if (origin) await guidance.verifyGenerateOrigin(request, origin);
      this.#setCurrent(refused);
      return taskSessionPlanningResult(refused);
    }
    const {
      managed_tools: _rendererManagedTools,
      ...rendererGoal
    } = request.request;
    const defaults = await this.#dependencies.runtime.managedToolDefaults?.(rendererGoal.model_overrides);
    if (origin) await guidance.verifyGenerateOrigin(request, origin);
    const binding = await this.#dependencies.sourceGuidance?.bind(request);
    const managedTools = restrictPlanningTools(defaults,binding?.task_session_id ? await this.#dependencies.planningResearchScope?.(binding.task_session_id) : undefined);
    const authoritativeGoal = agentGoalRequestSchema.parse({
      ...rendererGoal,
      ...(binding ? {
        source_guidance_context: binding
      } : {}),
      ...(managedTools === undefined ? {} : {
        managed_tools: managedTools
      })
    });
    if (authoritativeGoal.source_guidance && !this.#dependencies.sourceGuidance) throw Error("planning_resource_host_unavailable");
    const session = await this.#dependencies.coordinator.planClaimed(submission.agent_session_id, authoritativeGoal, signal ? {
      signal
    } : undefined);
    if (origin) await guidance.verifyGenerateOrigin(request, origin);
    if (["cancelled", "failed", "interrupted"].includes(session.status)) {
      this.#dependencies.resourceUsage?.discard(session.agent_session_id);
      this.#setCurrent(session);
      return taskSessionPlanningResult(session);
    }
    if (session.bundle === undefined || session.status !== "awaiting_approval") {
      this.#dependencies.resourceUsage?.discard(session.agent_session_id);
      throw new Error("agent_workspace_bundle_unavailable");
    }
    this.#dependencies.resourceUsage?.capturePlan(session.agent_session_id, session.bundle.bundle_digest);
    try {
      this.#dependencies.workspace.capturePlan(Object.freeze({
        agent_session_id: session.agent_session_id,
        bundle_digest: session.bundle.bundle_digest,
        workspace: request.workspace
      }));
    } catch (error) {
      this.#dependencies.resourceUsage?.discard(session.agent_session_id);
      throw error;
    }
    this.#setCurrent(session);
    return taskSessionPlanningResult(session);
  }

  async recoverForGenerate(
    request: import("@onepix/contracts").TaskSessionGenerateHostRequestV1,
    signal: AbortSignal | undefined,
    origin: PlanningGenerateOrigin,
  ): Promise<AgentTaskSessionPlanningResult> {
    signal?.throwIfAborted();
    const guidance = this.#dependencies.sourceGuidance;
    if (!guidance) throw Error("planning_resource_host_unavailable");
    const retained = await guidance.recoverGenerate(request, origin);
    const session = await this.#dependencies.sessions.get(retained.submission.agent_session_id);
    if (!session) throw Error("planning_original_session_unknown");
    if (canonicalJson(session.planning_admission) !== canonicalJson(retained.submission.admission)) {
      throw Error("planning_original_request_conflict");
    }
    await guidance.verifyGenerateOrigin(retained.request, origin);
    signal?.throwIfAborted();
    this.#setCurrent(session);
    return taskSessionPlanningResult(session);
  }

  async getForTask(agentSessionId: string): Promise<AgentTaskSessionPlanningResult | undefined> {
    const session = await this.#dependencies.sessions.get(
      agentSessionIdSchema.parse(agentSessionId),
    );
    return session === undefined ? undefined : taskSessionPlanningResult(session);
  }

  async approveForTask(agentSessionId: string): Promise<AgentTaskSessionPlanningResult> {
    const session = await this.#requiredSession(agentSessionId);
    if (
      session.bundle === undefined ||
      !["awaiting_approval","starting","started"].includes(session.status) ||
      (!await this.#dependencies.creationApproval?.hasApproval?.(session.agent_session_id)&&!reviewedSelectionsAreAvailable(session, await this.availability()))
    ) throw new Error("agent_approval_unavailable");
    const approved = agentApprovalDecisionV1Schema.parse({
      agent_session_id: session.agent_session_id,
      approval_id: session.approval_id??`approval-${session.bundle.plan_id}-${String(session.revision)}`,
      budget: session.bundle.plan.budget,
      bundle_digest: session.bundle.bundle_digest,
      context_digest: session.bundle.context_digest,
      decision: "approved",
      plan_id: session.bundle.plan_id,
      schema_version: 1,
    });
    if(!this.#dependencies.creationApproval)throw Error("creation_controller_unavailable");
    const next = await this.#dependencies.creationApproval.approve(approved);
    this.#setCurrent(next);
    return taskSessionPlanningResult(next);
  }

  async rejectForTask(agentSessionId: string): Promise<AgentTaskSessionPlanningResult> {
    const next = await this.#dependencies.coordinator.reject(
      agentSessionIdSchema.parse(agentSessionId),
    );
    this.#dependencies.resourceUsage?.discard(next.agent_session_id);
    this.#setCurrent(next);
    return taskSessionPlanningResult(next);
  }

  async cancelForTask(agentSessionId: string): Promise<AgentTaskSessionPlanningResult> {
    const next = await this.#dependencies.coordinator.cancel(
      agentSessionIdSchema.parse(agentSessionId),
    );
    this.#dependencies.resourceUsage?.discard(next.agent_session_id);
    this.#setCurrent(next);
    return taskSessionPlanningResult(next);
  }

  publishTransition(session: AgentSessionV1): void {
    if (this.#disposed) return;
    if (session.status === "awaiting_approval") {
      this.#dependencies.resourceUsage?.finishPlanning(session.agent_session_id);
    } else if (["cancelled", "failed", "rejected", "stale"].includes(session.status)) {
      this.#dependencies.resourceUsage?.finishPlanning(session.agent_session_id);
      this.#dependencies.resourceUsage?.discard(session.agent_session_id);
    }
    this.#setCurrent(session);
    this.#postStatus(`transition_${session.agent_session_id}`, session);
  }

  async handle(rawCommand: UtilityCommand): Promise<void> {
    const parsed = utilityCommandSchema.parse(rawCommand);
    if (!parsed.type.startsWith("agent.")) {
      throw new Error("agent_command_invalid");
    }
    const command = parsed as AgentCommand;
    if (this.#disposed) {
      this.#postFailure(command.request_id, "unavailable", true);
      return;
    }
    try {
      switch (command.type) {
        case "agent.activity-for-task": {
          const sessionId = this.#taskSessions.get(command.task_id);
          this.#post({
            activity: sessionId === undefined || this.#dependencies.activities === undefined
              ? null
              : await this.#dependencies.activities.snapshot(sessionId),
            request_id: command.request_id,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now(),
            type: "agent.activity-for-task",
          });
          return;
        }
        case "agent.availability":
          this.#post({
            availability: await this.availability(),
            request_id: command.request_id,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now(),
            type: "agent.availability",
          });
          return;
        case "agent.plan": {
          const result = await this.planForTask(command.request);
          const session = await this.#requiredSession(result.agent_session_id);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.current": {
          let session: AgentSessionV1 | undefined;
          let planningStates: import("@onepix/contracts").AgentPlanningStateV1[] | undefined;
          if (command.request) {
            const guidance = this.#dependencies.sourceGuidance;
            if (!guidance) throw Error("planning_resource_host_unavailable");
            planningStates = [];
            for (const selection of command.request.host_selections) {
              const original = await guidance.lookupSelection(selection);
              const candidate = original ? await this.#dependencies.sessions.get(original.agent_session_id) : undefined;
              if (candidate && canonicalJson(candidate.planning_admission) !== canonicalJson(original!.admission)) {
                throw Error("planning_original_request_conflict");
              }
              if (canonicalJson(await guidance.lookupSelection(selection)) !== canonicalJson(original)) {
                throw Error("planning_original_submission_unknown");
              }
              session = candidate;
              planningStates.push(candidate ? {
                owner_id: selection.owner_id, plan_operation_id: selection.plan_operation_id, status: "available",
                session: projectAgentSessionView(candidate, this.#owner(candidate.agent_session_id)),
              } : { owner_id: selection.owner_id, plan_operation_id: selection.plan_operation_id, status: "unknown" });
            }
          } else {
            session = await this.#current();
          }
          // This existing display-only query does not recapture a planning execution snapshot.
          const availability = await this.availability().catch(() => ({ available: false as const, reason: "utility_unavailable" as const }));
          this.#post({
            current: agentCurrentSessionValueSchema.parse({
              ...(planningStates ? { planning_states: planningStates } : {}),
              ...(session === undefined || this.#dependencies.activities === undefined
                ? {}
                : { activity: await this.#dependencies.activities.snapshot(
                    session.agent_session_id,
                  ) }),
              availability,
              session: session === undefined
                ? null
                : projectAgentSessionView(session, this.#owner(session.agent_session_id)),
            }),
            request_id: command.request_id,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now(),
            type: "agent.current",
          });
          return;
        }
        case "agent.cancel": {
          this.#assertOwner(command.agent_session_id, command.owner_token);
          const session = await this.#dependencies.coordinator.cancel(command.agent_session_id);
          this.#dependencies.resourceUsage?.discard(session.agent_session_id);
          this.#setCurrent(session);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.reject": {
          this.#assertOwner(command.request.agent_session_id, command.request.owner_token);
          const session = await this.#dependencies.coordinator.reject(
            command.request.agent_session_id,
          );
          this.#dependencies.resourceUsage?.discard(session.agent_session_id);
          this.#setCurrent(session);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.approve-and-start": {
          this.#assertOwner(command.decision.agent_session_id, command.decision.owner_token);
          const current = await this.#dependencies.sessions.get(
            command.decision.agent_session_id,
          );
          if (
            current === undefined ||
            (!await this.#dependencies.creationApproval?.hasApproval?.(current.agent_session_id)&&!reviewedSelectionsAreAvailable(
              current,
              await this.availability(),
            ))
          ) {
            this.#postFailure(command.request_id, "unavailable", true);
            return;
          }
          const { owner_token: _ownerToken, ...decision } = command.decision;
          const approved = agentApprovalDecisionV1Schema.parse(decision);
          if (approved.decision !== "approved") throw new Error("agent_decision_invalid");
          if(!this.#dependencies.creationApproval)throw Error("creation_controller_unavailable");
          const session = await this.#dependencies.creationApproval.approve(approved);
          this.#setCurrent(session);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.document-remove": {
          if (!await this.#dependencies.documents.deleteDocument(command.request.document_id)) {
            this.#postFailure(command.request_id, "document_not_found", false);
            return;
          }
          this.#post({
            document_id: command.request.document_id,
            request_id: command.request_id,
            schema_version: 1,
            timestamp: this.#dependencies.clock.now(),
            type: "agent.document-removed",
          });
          return;
        }
      }
    } catch (error) {
      this.#postFailure(
        command.request_id,
        isOwnershipError(error)
          ? "denied"
          : error instanceof AgentUnavailableError
          ? "unavailable"
          : "internal_error",
        !isOwnershipError(error),
      );
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#dependencies.coordinator.dispose();
    this.#dependencies.execution.dispose();
    this.#dependencies.resourceUsage?.dispose();
    const sessionId = this.#currentSessionId;
    if (sessionId !== undefined) {
      void this.#dependencies.coordinator.cancel(sessionId).catch(() => undefined);
    }
    this.#owners.clear();
    this.#sequences.clear();
    this.#taskSessions.clear();
  }

  async #current(): Promise<AgentSessionV1 | undefined> {
    return this.#currentSessionId === undefined
      ? undefined
      : this.#dependencies.sessions.get(this.#currentSessionId);
  }

  async #requiredSession(agentSessionId: string): Promise<AgentSessionV1> {
    const id = agentSessionIdSchema.parse(agentSessionId);
    const session = await this.#dependencies.sessions.get(id);
    if (session === undefined) throw new Error("agent_session_missing");
    return session;
  }

  #setCurrent(session: AgentSessionV1): void {
    const parsed = agentSessionSchema.parse(session);
    this.#currentSessionId = parsed.agent_session_id;
    this.#owner(parsed.agent_session_id);
    this.#indexTaskSession(parsed);
  }

  #indexTaskSession(session: AgentSessionV1): void {
    if (session.pipeline_task_id !== undefined) {
      this.#taskSessions.set(session.pipeline_task_id, session.agent_session_id);
    }
  }

  #owner(sessionId: string): string {
    const current = this.#owners.get(sessionId);
    if (current !== undefined) return current;
    const created = agentOwnerTokenSchema.parse(this.#dependencies.nextOwnerToken());
    this.#owners.set(sessionId, created);
    return created;
  }

  #assertOwner(sessionId: string, candidate: string): void {
    const expected = this.#owner(sessionId);
    const left = Buffer.from(expected, "utf8");
    const right = Buffer.from(candidate, "utf8");
    if (left.byteLength !== right.byteLength || !timingSafeEqual(left, right)) {
      throw new AgentOwnershipError();
    }
  }

  #postStatus(requestId: string, session: AgentSessionV1): void {
    if (this.#disposed) return;
    const sequence = this.#sequences.get(session.agent_session_id) ?? 0;
    this.#sequences.set(session.agent_session_id, sequence + 1);
    this.#post({
      event: agentStatusEventSchema.parse({
        schema_version: 1,
        sequence,
        session: projectAgentSessionView(
          session,
          this.#owner(session.agent_session_id),
        ),
        timestamp: this.#dependencies.clock.now(),
      }),
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now(),
      type: "agent.status",
    });
  }

  #postFailure(
    requestId: string,
    code: "denied" | "document_not_found" | "internal_error" | "unavailable",
    retryable: boolean,
  ): void {
    if (this.#disposed && code !== "unavailable") return;
    this.#post({
      error: { code, retryable },
      request_id: requestId,
      schema_version: 1,
      timestamp: this.#dependencies.clock.now(),
      type: "agent.failed",
    });
  }

  #post(event: unknown): void {
    this.#dependencies.publish(utilityEventSchema.parse(event));
  }
}

export function projectAgentSessionView(
  rawSession: AgentSessionV1,
  ownerToken: string,
): AgentSessionViewV1 {
  const session = agentSessionSchema.parse(rawSession);
  let bundle = session.bundle;
  let execution: ReturnType<typeof parseAgentExecutionRequest> | undefined;
  let status = session.status;
  let error = session.error;
  try {
    execution = bundle === undefined ? undefined : parseAgentExecutionRequest(bundle.execution_request);
  } catch (cause) {
    // An obsolete unapproved proposal remains durable history, never executable authority.
    if (!(cause instanceof z.ZodError) || session.approval_id !== undefined ||
        session.pipeline_task_id !== undefined || !["awaiting_approval", "rejected", "stale"].includes(session.status)) throw cause;
    bundle = undefined;
    status = "failed";
    error = { code: "invalid_model_output", diagnostic: {
      schema_version: 1, stage: "plan_validation", reason: "model_output_schema_mismatch",
    }, retryable: true };
  }
  const episodes=execution?projectEpisodePlans(execution):[];
  const capabilitySelections = execution === undefined ? undefined : [...new Map(
    projectAgentExecutionCapabilities(execution).map(({purpose,selection}) => {
      const value = {...selection,purpose};
      return [canonicalJson(value),value] as const;
    }),
  ).values()];
  return agentSessionViewSchema.parse({
    agent_session_id: session.agent_session_id,
    created_at: session.created_at,
    ...(error === undefined ? {} : { error }),
    goal: session.goal_request.goal,
    ...(session.goal_request.source_guidance?{source_guidance:session.goal_request.source_guidance}:{}),
    ...(session.interrupted_from === undefined
      ? {}
      : { interrupted_from: session.interrupted_from }),
    owner_token: agentOwnerTokenSchema.parse(ownerToken),
    ...(session.pipeline_task_id === undefined
      ? {}
      : { pipeline_task_id: session.pipeline_task_id }),
    ...(session.goal_request.selected_skills === undefined
      ? {}
      : { selected_skills: session.goal_request.selected_skills }),
    ...(bundle === undefined
      ? {}
      : {
          plan: {
            ...(episodes.length?{episode_plans:episodes}:{}),
            approval_points: bundle.plan.approval_points,
            budget: bundle.plan.budget,
            bundle_digest: bundle.bundle_digest,
            capability_selections: capabilitySelections!,
            capability_requirements: bundle.plan.capability_requirements,
            citations: bundle.citations,
            context_digest: bundle.context_digest,
            estimates: bundle.plan.estimates,
            execution: execution!.kind === "batch"
              ? { kind: execution!.kind, topics: execution!.input.topics }
              : { kind: execution!.kind },
            output_kinds: bundle.plan.target_artifacts.map(({ kind }) => kind),
            pipeline: bundle.plan.pipeline,
            plan_id: bundle.plan_id,
            skill: bundle.skill,
            steps: bundle.plan.steps.map((step) => ({
              description: step.description,
              id: step.id,
              stage: step.stage,
              tools: step.tools,
            })),
            warnings: [],
          },
        }),
    revision: session.revision,
    schema_version: 1,
    status,
    updated_at: session.updated_at,
  });
}

function taskSessionPlanningResult(
  rawSession: AgentSessionV1,
): AgentTaskSessionPlanningResult {
  const session = agentSessionSchema.parse(rawSession);
  const projected = projectAgentSessionView(
    session,
    `agt_owner_${"0".repeat(64)}`,
  );
  return Object.freeze({
    agent_session_id: session.agent_session_id,
    ...(projected.error === undefined
      ? {}
      : { failure_code: projected.error.diagnostic?.reason ?? projected.error.code }),
    ...(projected.error === undefined ? {} : { error: projected.error }),
    ...(session.planning_admission?.original_request.kind === "task_session_generate"
      ? { original_generate: session.planning_admission.original_request.generate }
      : {}),
    ...(session.pipeline_task_id === undefined
      ? {}
      : { pipeline_task_id: session.pipeline_task_id }),
    ...(projected.plan === undefined ? {} : { plan: projected.plan }),
    status: projected.status,
  });
}

function reviewedSelectionsAreAvailable(
  rawSession: AgentSessionV1,
  availability: AgentAvailabilityV1,
): boolean {
  const session = agentSessionSchema.parse(rawSession);
  if (!availability.available || session.bundle === undefined) return false;
  const reviewed = projectAgentExecutionCapabilities(
    parseAgentExecutionRequest(session.bundle.execution_request),
  );
  return reviewed.every(({ candidate_capabilities: candidateCapabilities, selection }) =>
    availability.capability_catalog.some((entry) =>
      entry.profile_id === selection.profile_id &&
      entry.provider_id === selection.provider_id &&
      entry.model_id === selection.model_id &&
      entry.workflow?.workflow_id === selection.workflow_id &&
      candidateCapabilities.some((capability) =>
        entry.capabilities.includes(capability)
      )
    )
  );
}

function compareSessions(left: AgentSessionV1, right: AgentSessionV1): number {
  return left.updated_at.localeCompare(right.updated_at) ||
    left.agent_session_id.localeCompare(right.agent_session_id);
}

function skillsForGoal(goal: InternalAgentGoalRequestV1, pipelineId: string): readonly string[] {
  if (goal.capability_requirements.includes("batch")) {
    if (pipelineId !== "standard") throw invalidPlanningInputFailure();
    return ["batch"];
  }
  switch (pipelineId) {
    case "standard": return ["script-to-video", "batch"];
    case "short-drama": return ["short-drama"];
    case "asset-preparation": return ["asset-preparation"];
    case "series-production": return ["series-production"];
    case "asset-based": return ["asset-based"];
    case "digital-human": return ["digital-human"];
    case "image-to-video": return ["image-to-video"];
    case "action-transfer": return ["action-transfer"];
    case "audio-transcription": return ["audio-transcription"];
    default: throw invalidPlanningInputFailure();
  }
}

function selectedSkillsForGoal(
  goal: InternalAgentGoalRequestV1,
  primary: readonly AgentSkillReferenceV1[],
  builtinSkill: (id: string) => AgentSkillReferenceV1,
  searchConnectors: readonly SearchConnectorId[] = [],
): AgentSkillReferenceV1[] {
  const selected = [...primary];
  const identities = new Set(selected.map(({ id, version }) => `${id}@${version}`));
  const researchRequested = goal.managed_tools?.tools.includes("web_search") === true ||
    shouldUseExternalResearch(goal, searchConnectors);
  const automatic = researchRequested
    ? [
        "workspace-authoring",
        "web-research",
        ...searchConnectors.map((id) => `${id}-search-connector`),
        "browser-research",
        "research-synthesis",
        "screenplay-writing",
        "video-production-planning",
      ]
    : [];
  for (const id of automatic) {
    const skill = builtinSkill(id);
    const identity = `${skill.id}@${skill.version}`;
    if (identities.has(identity)) continue;
    identities.add(identity);
    selected.push(skill);
  }
  const additional = [...(goal.selected_skills ?? [])].sort((left, right) =>
    `${left.id}@${left.version}`.localeCompare(`${right.id}@${right.version}`)
  );
  const availableConnectorSkills = new Set(
    searchConnectors.map((id) => `${id}-search-connector`),
  );
  for (const skill of additional) {
    if (
      connectorSkillId(skill.id) &&
      !availableConnectorSkills.has(skill.id)
    ) throw invalidPlanningInputFailure();
    const identity = `${skill.id}@${skill.version}`;
    if (identities.has(identity)) continue;
    identities.add(identity);
    selected.push(skill);
  }
  if (selected.length > MAX_AGENT_SKILLS) {
    throw invalidPlanningInputFailure();
  }
  return selected;
}

function connectorSkillId(id: string): boolean {
  return id === "exa-search-connector" || id === "tavily-search-connector";
}

function shouldUseExternalResearch(
  goal: InternalAgentGoalRequestV1,
  searchConnectors: readonly SearchConnectorId[],
): boolean {
  if (searchConnectors.length === 0) return false;
  if (goal.capability_requirements.some((capability) =>
    capability.startsWith("research.") || capability === "web.search"
  )) return true;
  if (goal.selected_skills?.some(({ id }) =>
    id === "web-research" || id === "browser-research" ||
    id === "exa-search-connector" || id === "tavily-search-connector"
  ) === true) return true;
  return /(?:search|research|current|latest|news|source|fact|compare|benchmark|搜索|检索|调研|资料|当前|最新|新闻|来源|事实|对比|比较)/iu
    .test(goal.goal);
}

function artifactExtension(kind: string): string {
  switch (kind) {
    case "audio": return "wav";
    case "image": return "png";
    case "video": return "mp4";
    default: return "json";
  }
}

class AgentOwnershipError extends Error {}
class AgentUnavailableError extends Error {}

function isOwnershipError(error: unknown): error is AgentOwnershipError {
  return error instanceof AgentOwnershipError;
}
