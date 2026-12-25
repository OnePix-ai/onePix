import {
  planningArtifactCandidateSchema,
  planningResearchObservationSchema,
  planningResearchResultSchema,
  planningResearchTurnSchema,
  planningWorkerDecisionSchema,
  type PlanningArtifactCandidateV1,
  type PlanningResearchResultV1,
  type PlanningResearchTurnV1,
  type PlanningWorkerDecisionV1,
  type ResearchSourceV1,
} from "@onepix/agent-contracts";
import {
  browserPageSnapshotSchema,
  webSearchResultPageSchema,
} from "@onepix/research";
import { z } from "zod";

import { AgentCommandRegistry } from "./command-registry.js";
import {
  agentApprovalGrantSchema,
  agentAutonomyPolicySchema,
  agentTaskSchema,
  type AgentApprovalGrantV1,
  type AgentAutonomyPolicyV1,
  type AgentTaskV1,
} from "./contracts.js";

export interface PlanningResearchDecisionPort {
  decide(
    turn: PlanningResearchTurnV1,
    options: { readonly signal: AbortSignal },
  ): Promise<PlanningWorkerDecisionV1>;
}

type ResearchSteps = AsyncGenerator<PlanningResearchTurnV1, PlanningResearchResultV1, PlanningWorkerDecisionV1>;
export type ResearchDriver = (
  steps: ResearchSteps, decisions: PlanningResearchDecisionPort, signal: AbortSignal,
) => Promise<PlanningResearchResultV1>;

export interface PlanningResearchArtifactVerifierPort {
  verify(
    artifact: PlanningArtifactCandidateV1,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export interface PlanningResearchRunRequestV1 {
  readonly approval: AgentApprovalGrantV1;
  readonly autonomy: AgentAutonomyPolicyV1;
  readonly goal: string;
  readonly max_model_turns: number;
  readonly required_artifact_kinds: readonly string[];
  readonly run_id: string;
  readonly schema_version: 1;
  readonly task: AgentTaskV1;
}

export interface ManagedPlanningResearchRunnerDependencies {
  readonly artifacts: PlanningResearchArtifactVerifierPort;
  readonly commands: AgentCommandRegistry;
  readonly decisions: PlanningResearchDecisionPort;
}

type PlanningCommandDecisionRequest = Extract<
  PlanningWorkerDecisionV1,
  { readonly type: "command" }
>["request"];

const runRequestSchema: z.ZodType<PlanningResearchRunRequestV1> = z.object({
  approval: agentApprovalGrantSchema,
  autonomy: agentAutonomyPolicySchema,
  goal: z.string().trim().min(1).max(16_384),
  max_model_turns: z.number().int().min(1).max(64),
  required_artifact_kinds: z.array(z.string().regex(/^[a-z][a-z0-9.-]*$/u)).max(32),
  run_id: z.string().regex(/^run_[a-f0-9]{32}$/u),
  schema_version: z.literal(1),
  task: agentTaskSchema,
}).strict();

export class ManagedPlanningResearchRunner {
  readonly #dependencies: ManagedPlanningResearchRunnerDependencies;

  constructor(dependencies: ManagedPlanningResearchRunnerDependencies) {
    if (
      dependencies === null ||
      typeof dependencies !== "object" ||
      Array.isArray(dependencies) ||
      Reflect.ownKeys(dependencies).some((key) =>
        key !== "artifacts" && key !== "commands" && key !== "decisions"
      ) ||
      !(dependencies.commands instanceof AgentCommandRegistry) ||
      typeof dependencies.artifacts?.verify !== "function" ||
      typeof dependencies.decisions?.decide !== "function"
    ) throw new TypeError("Invalid planning research runner dependencies");
    this.#dependencies = Object.freeze({ ...dependencies });
  }

  async run(
    rawRequest: PlanningResearchRunRequestV1,
    options: { readonly signal: AbortSignal },
    drive?: ResearchDriver,
  ): Promise<PlanningResearchResultV1> {
    const flow = this.steps(runRequestSchema.parse(rawRequest), options);
    if (drive) return drive(flow, this.#dependencies.decisions, options.signal);
    let current = await flow.next();
    while (!current.done) current = await flow.next(await this.#dependencies.decisions.decide(current.value, options));
    return current.value;
  }

  private async *steps(request: PlanningResearchRunRequestV1, options: { readonly signal: AbortSignal }): ResearchSteps {
    options.signal.throwIfAborted();
    const observations = [];
    const artifacts: PlanningArtifactCandidateV1[] = [];
    const sources: ResearchSourceV1[] = [];
    const successfulRequests = new Map<string, number>();
    let toolCallCount = 0;

    for (let turnNumber = 1; turnNumber <= request.max_model_turns; turnNumber += 1) {
      options.signal.throwIfAborted();
      const turn = planningResearchTurnSchema.parse({
        required_artifact_kinds: request.required_artifact_kinds,
        allowed_commands: request.task.allowed_commands,
        artifacts,
        goal: request.goal,
        observations,
        phase: "research",
        schema_version: 1,
        sources,
        task_id: request.task.id,
        turn: turnNumber,
      });
      const decision = planningWorkerDecisionSchema.parse(yield turn);
      options.signal.throwIfAborted();

      if (decision.type === "command") {
        if (!isAdmittedCommand(request.task, decision.request)) {
          throw new Error("research_command_denied");
        }
        if (toolCallCount >= request.approval.budget.max_tool_calls) {
          throw new Error("research_budget_exhausted");
        }
        const fingerprint = canonicalRequestFingerprint(decision.request);
        if ((successfulRequests.get(fingerprint) ?? 0) >= 2) {
          throw new Error("research_repeated_command");
        }
        const output = await this.#dependencies.commands.execute(decision.request, {
          approval: request.approval,
          autonomy: request.autonomy,
          signal: options.signal,
          task: request.task,
        });
        toolCallCount += 1;
        successfulRequests.set(fingerprint, (successfulRequests.get(fingerprint) ?? 0) + 1);
        observations.push(planningResearchObservationSchema.parse({
          command_id: decision.request.command_id,
          output,
          schema_version: 1,
          status: "completed",
        }));
        mergeSources(sources, projectSources(output));
        continue;
      }

      if (decision.type === "artifact") {
        if (artifacts.some(({ artifact_id }) => artifact_id === decision.artifact.artifact_id)) {
          throw new Error("research_output_invalid");
        }
        const admittedSourceIds = new Set(sources.map(({ source_id }) => source_id));
        if (decision.artifact.source_ids.some((sourceId) => !admittedSourceIds.has(sourceId))) {
          throw new Error("research_output_invalid");
        }
        if (!await this.#dependencies.artifacts.verify(decision.artifact, options.signal)) {
          throw new Error("research_output_invalid");
        }
        artifacts.push(planningArtifactCandidateSchema.parse(decision.artifact));
        continue;
      }

      const completed = completeResearch(
        decision.artifact_ids,
        artifacts,
        sources,
        request.required_artifact_kinds,
        turnNumber,
        toolCallCount,
      );
      return planningResearchResultSchema.parse(completed);
    }

    throw new Error("research_budget_exhausted");
  }
}

function projectSources(output: unknown): readonly ResearchSourceV1[] {
  const search = webSearchResultPageSchema.safeParse(output);
  if (search.success) {
    return search.data.results.map((result) => ({
      canonical_url: result.canonical_url,
      content_digest: search.data.page_digest,
      retrieved_at: search.data.fetched_at,
      source_id: result.result_id,
      title: result.title,
    }));
  }
  const browser = browserPageSnapshotSchema.safeParse(output);
  if (browser.success) {
    return [{
      canonical_url: browser.data.canonical_url,
      content_digest: browser.data.content_digest,
      retrieved_at: browser.data.retrieved_at,
      source_id: `source_${createHash("sha256")
        .update(browser.data.canonical_url, "utf8")
        .digest("hex")
        .slice(0, 16)}`,
      title: browser.data.title || browser.data.canonical_url,
    }];
  }
  return [];
}

function mergeSources(
  target: ResearchSourceV1[],
  additions: readonly ResearchSourceV1[],
): void {
  for (const addition of additions) {
    const index = target.findIndex(({ source_id }) => source_id === addition.source_id);
    if (index < 0) target.push(addition);
    else target[index] = addition;
  }
}

function isAdmittedCommand(
  task: AgentTaskV1,
  request: PlanningCommandDecisionRequest,
): boolean {
  return request.task_id === task.id && task.allowed_commands.some((command) =>
    command.id === request.command.id && command.version === request.command.version
  );
}

function canonicalRequestFingerprint(
  request: PlanningCommandDecisionRequest,
): string {
  return JSON.stringify({ command: request.command, input: request.input, task_id: request.task_id });
}

function completeResearch(
  artifactIds: readonly string[],
  artifacts: readonly PlanningArtifactCandidateV1[],
  sources: readonly ResearchSourceV1[],
  requiredKinds: readonly string[],
  requestCount: number,
  toolCallCount: number,
): PlanningResearchResultV1 {
  if (new Set(artifactIds).size !== artifactIds.length) {
    throw new Error("research_output_invalid");
  }
  const selected = artifactIds.map((artifactId) =>
    artifacts.find((artifact) => artifact.artifact_id === artifactId)
  );
  if (selected.some((artifact) => artifact === undefined)) {
    throw new Error("research_output_invalid");
  }
  const admittedKinds = new Set(selected.map((artifact) => artifact!.kind));
  if (requiredKinds.some((kind) => !admittedKinds.has(kind as never))) {
    throw new Error("required_artifact_missing");
  }
  return planningResearchResultSchema.parse({
    artifacts: selected,
    request_count: requestCount,
    schema_version: 1,
    sources,
    status: "completed",
    tool_call_count: toolCallCount,
  });
}
import { createHash } from "node:crypto";
