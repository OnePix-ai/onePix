import { timingSafeEqual } from "node:crypto";

import {
  agentApprovalDecisionV1Schema,
  agentGoalRequestSchema,
  agentPlanRequestV2Schema,
  agentSessionSchema,
  MAX_AGENT_CONTEXT_BYTES,
  type AgentGoalRequestV1 as InternalAgentGoalRequestV1,
  type AgentToolMetadataV1,
  type AgentSessionV1,
} from "@onepix/agent-contracts";
import {
  parseAgentExecutionRequest,
  type AgentExecutionRequestV1,
} from "@onepix/agent-planning";
import type {
  AgentPlanningCoordinator,
  AgentPlanningPreparerPort,
  ContextAssembler,
  PreparedAgentPlanningContext,
} from "@onepix/agent-planning";
import {
  agentCurrentSessionValueSchema,
  agentOwnerTokenSchema,
  agentSessionViewSchema,
  agentStatusEventSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type AgentAvailabilityV1,
  type AgentPlanSummaryV1,
  type AgentSessionViewV1,
  type UtilityCommand,
  type UtilityEvent,
} from "@onepix/contracts";
import {
  pipelineReferenceSchema,
  type ContractVersion,
} from "@onepix/domain";

import {
  recoverAgentSessions,
  type AgentRecoveryResult,
} from "./recovery.js";
import type {
  AgentRuntimeFactory,
} from "./runtime-factory.js";

type AgentCommand = Extract<UtilityCommand, { type: `agent.${string}` }>;

export interface AgentUtilitySessionRepository {
  get(agentSessionId: string): Promise<AgentSessionV1 | undefined>;
  list(): Promise<readonly AgentSessionV1[]>;
  save(session: AgentSessionV1, expectedRevision: number | null): Promise<boolean>;
}

export interface AgentUtilityServiceDependencies {
  readonly clock: { now(): string };
  readonly coordinator: Pick<
    AgentPlanningCoordinator,
    "approveAndStart" | "cancel" | "dispose" | "plan" | "reject" | "replay"
  >;
  readonly documents: { deleteDocument(documentId: string): Promise<boolean> };
  readonly execution: { dispose(): void };
  readonly nextOwnerToken: () => string;
  readonly publish: (event: UtilityEvent) => void;
  readonly runtime: { availability(): Promise<AgentAvailabilityV1> };
  readonly sessions: AgentUtilitySessionRepository;
}

export interface DesktopAgentPlanningPreparerDependencies {
  readonly context: Pick<ContextAssembler, "assemble">;
  readonly pipelines: readonly {
    readonly id: string;
    readonly version: ContractVersion;
  }[];
  readonly promptDigest: string;
  readonly runtime: Pick<AgentRuntimeFactory, "selection">;
  readonly toolMetadata: readonly AgentToolMetadataV1[];
}

export class DesktopAgentPlanningPreparer implements AgentPlanningPreparerPort {
  readonly #dependencies: DesktopAgentPlanningPreparerDependencies;

  constructor(dependencies: DesktopAgentPlanningPreparerDependencies) {
    this.#dependencies = dependencies;
  }

  async prepare(
    rawGoal: InternalAgentGoalRequestV1,
    agentSessionId: string,
  ): Promise<PreparedAgentPlanningContext> {
    const goal = agentGoalRequestSchema.parse(rawGoal);
    const pipelines = this.#dependencies.pipelines.map((pipeline) =>
      pipelineReferenceSchema.parse(pipeline)
    );
    const pipeline = goal.preferred_pipeline ?? pipelines.find(({ id }) => id === "standard");
    if (
      pipeline === undefined ||
      !pipelines.some((candidate) =>
        candidate.id === pipeline.id && candidate.version === pipeline.version
      )
    ) {
      throw new Error("agent_pipeline_unavailable");
    }
    const selectedSkill = {
      id: skillForGoal(goal, pipeline.id),
      version: goal.skill_set_version,
    } as const;
    const request = agentPlanRequestV2Schema.parse({
      agent_session_id: agentSessionId,
      budget: goal.budget,
      capability_requirements: goal.capability_requirements,
      constraints: goal.constraints,
      context_scopes: goal.context_scopes,
      goal: goal.goal,
      pipeline,
      prompt_version: goal.prompt_version,
      schema_version: 2,
      skill_set_version: goal.skill_set_version,
      target_artifacts: goal.desired_artifact_kinds.map((kind, index) => ({
        kind,
        path: `agent/${agentSessionId}/output-${String(index + 1).padStart(2, "0")}.${artifactExtension(kind)}`,
      })),
    });
    const selection = await this.#dependencies.runtime.selection();
    if (selection === undefined) throw new Error("agent_provider_unavailable");
    const assembled = await this.#dependencies.context.assemble({
      available_pipelines: pipelines,
      capability_catalog: selection.capability_catalog,
      max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
      prompt_digest: this.#dependencies.promptDigest,
      request,
      selected_skills: [selectedSkill],
      tool_metadata: [...this.#dependencies.toolMetadata],
    });
    return Object.freeze({
      context: assembled.context,
      expected_model_digest: selection.model_digest,
      request,
      validation: Object.freeze({
        context: assembled.context,
        expected_model_digest: selection.model_digest,
        request,
      }),
    });
  }
}

export class AgentUtilityService {
  readonly #dependencies: AgentUtilityServiceDependencies;
  readonly #owners = new Map<string, string>();
  readonly #sequences = new Map<string, number>();
  #currentSessionId: string | undefined;
  #disposed = false;

  constructor(dependencies: AgentUtilityServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async initialize(): Promise<readonly AgentRecoveryResult[]> {
    const records = await this.#dependencies.sessions.list();
    const recovered = await recoverAgentSessions(records, {
      now: () => this.#dependencies.clock.now(),
      revalidate: async (session) => {
        await this.#dependencies.coordinator.replay(session.agent_session_id);
      },
      save: (session, expectedRevision) =>
        this.#dependencies.sessions.save(session, expectedRevision),
    });
    const current = [...recovered]
      .map((result) => result.session)
      .sort(compareSessions)
      .at(-1);
    this.#currentSessionId = current?.agent_session_id;
    return recovered;
  }

  availability(): Promise<AgentAvailabilityV1> {
    return this.#dependencies.runtime.availability();
  }

  publishTransition(session: AgentSessionV1): void {
    if (this.#disposed) return;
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
          const availability = await this.availability();
          if (!availability.available) {
            this.#postFailure(command.request_id, "unavailable", true);
            return;
          }
          const session = await this.#dependencies.coordinator.plan(command.request);
          this.#setCurrent(session);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.current": {
          const session = await this.#current();
          this.#post({
            current: agentCurrentSessionValueSchema.parse({
              availability: await this.availability(),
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
          this.#setCurrent(session);
          this.#postStatus(command.request_id, session);
          return;
        }
        case "agent.reject": {
          this.#assertOwner(command.request.agent_session_id, command.request.owner_token);
          const session = await this.#dependencies.coordinator.reject(
            command.request.agent_session_id,
          );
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
            !reviewedSelectionsAreAvailable(
              current,
              await this.availability(),
            )
          ) {
            this.#postFailure(command.request_id, "unavailable", true);
            return;
          }
          const { owner_token: _ownerToken, ...decision } = command.decision;
          const approved = agentApprovalDecisionV1Schema.parse(decision);
          if (approved.decision !== "approved") throw new Error("agent_decision_invalid");
          const session = await this.#dependencies.coordinator.approveAndStart(approved);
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
        isOwnershipError(error) ? "denied" : "internal_error",
        !isOwnershipError(error),
      );
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#dependencies.coordinator.dispose();
    this.#dependencies.execution.dispose();
    const sessionId = this.#currentSessionId;
    if (sessionId !== undefined) {
      void this.#dependencies.coordinator.cancel(sessionId).catch(() => undefined);
    }
    this.#owners.clear();
    this.#sequences.clear();
  }

  async #current(): Promise<AgentSessionV1 | undefined> {
    return this.#currentSessionId === undefined
      ? undefined
      : this.#dependencies.sessions.get(this.#currentSessionId);
  }

  #setCurrent(session: AgentSessionV1): void {
    const parsed = agentSessionSchema.parse(session);
    this.#currentSessionId = parsed.agent_session_id;
    this.#owner(parsed.agent_session_id);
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
  const bundle = session.bundle;
  return agentSessionViewSchema.parse({
    agent_session_id: session.agent_session_id,
    created_at: session.created_at,
    ...(session.error === undefined ? {} : { error: session.error }),
    ...(session.interrupted_from === undefined
      ? {}
      : { interrupted_from: session.interrupted_from }),
    owner_token: agentOwnerTokenSchema.parse(ownerToken),
    ...(session.pipeline_task_id === undefined
      ? {}
      : { pipeline_task_id: session.pipeline_task_id }),
    ...(bundle === undefined
      ? {}
      : {
          plan: {
            approval_points: bundle.plan.approval_points,
            budget: bundle.plan.budget,
            bundle_digest: bundle.bundle_digest,
            capability_selections: projectCapabilitySelections(
              parseAgentExecutionRequest(bundle.execution_request),
            ),
            capability_requirements: bundle.plan.capability_requirements,
            citations: bundle.citations,
            context_digest: bundle.context_digest,
            estimates: bundle.plan.estimates,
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
    status: session.status,
    updated_at: session.updated_at,
  });
}

type PlannedCapabilityPurpose =
  AgentPlanSummaryV1["capability_selections"][number]["purpose"];

function projectCapabilitySelections(execution: AgentExecutionRequestV1) {
  const selection = (
    purpose: PlannedCapabilityPurpose,
    value: {
      readonly model_id: string;
      readonly profile_id: string;
      readonly provider_id: string;
      readonly workflow_id?: string | undefined;
    },
  ) => ({
    model_id: value.model_id,
    profile_id: value.profile_id,
    provider_id: value.provider_id,
    purpose,
    ...(value.workflow_id === undefined ? {} : { workflow_id: value.workflow_id }),
  });
  switch (execution.kind) {
    case "standard":
      return [
        selection("text", execution.input.text_selection),
        selection("speech", execution.input.speech.selection),
        ...("mode" in execution.input.visual
          ? []
          : [selection("visual", execution.input.visual)]),
      ];
    case "batch":
      return [
        selection("text", execution.input.configuration.text_selection),
        selection("speech", execution.input.configuration.speech.selection),
        selection("visual", execution.input.configuration.visual),
      ];
    case "asset-based":
      return [
        selection("analysis", execution.input.analysis_selection),
        selection("text", execution.input.text_selection),
        selection("speech", execution.input.speech.selection),
        ...(execution.input.animation.mode === "provider"
          ? [selection("animation", execution.input.animation.selection)]
          : []),
      ];
    case "digital-human":
      return [
        selection("text", execution.input.text_selection),
        selection("speech", execution.input.speech.selection),
        selection("video", execution.input.video.selection),
        ...(execution.input.mode === "product"
          ? [selection("presenter", execution.input.presenter.selection)]
          : []),
      ];
    case "image-to-video":
    case "action-transfer":
      return [selection("video", execution.input.selection)];
  }
}

function reviewedSelectionsAreAvailable(
  rawSession: AgentSessionV1,
  availability: AgentAvailabilityV1,
): boolean {
  const session = agentSessionSchema.parse(rawSession);
  if (!availability.available || session.bundle === undefined) return false;
  const reviewed = projectCapabilitySelections(
    parseAgentExecutionRequest(session.bundle.execution_request),
  );
  return reviewed.every((selection) =>
    availability.capability_catalog.some((entry) =>
      entry.profile_id === selection.profile_id &&
      entry.provider_id === selection.provider_id &&
      entry.model_id === selection.model_id &&
      entry.workflow?.workflow_id === selection.workflow_id &&
      entry.capabilities.includes(capabilityForPurpose(selection.purpose))
    )
  );
}

function capabilityForPurpose(
  purpose: PlannedCapabilityPurpose,
): "image" | "speech" | "text" | "video" | "vision" {
  switch (purpose) {
    case "analysis": return "vision";
    case "presenter":
    case "visual": return "image";
    case "animation":
    case "video": return "video";
    case "speech": return "speech";
    case "text": return "text";
  }
}

function compareSessions(left: AgentSessionV1, right: AgentSessionV1): number {
  return left.updated_at.localeCompare(right.updated_at) ||
    left.agent_session_id.localeCompare(right.agent_session_id);
}

function skillForGoal(goal: InternalAgentGoalRequestV1, pipelineId: string): string {
  if (goal.capability_requirements.includes("batch")) return "batch";
  switch (pipelineId) {
    case "standard": return "script-to-video";
    case "asset-based": return "asset-based";
    case "digital-human": return "digital-human";
    case "image-to-video": return "image-to-video";
    case "action-transfer": return "action-transfer";
    default: throw new Error("agent_pipeline_unavailable");
  }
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

function isOwnershipError(error: unknown): error is AgentOwnershipError {
  return error instanceof AgentOwnershipError;
}
