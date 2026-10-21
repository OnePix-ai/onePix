import { createHash } from "node:crypto";

import { budgetPolicySchema } from "@onepix/agent-contracts";
import {
  parseAgentExecutionRequest,
  type AgentExecutionApprovalGrantV1,
  type AgentExecutionRequestV1,
  type AgentExecutionStartPort,
} from "@onepix/agent-planning";
import { taskIdSchema, toolReferenceSchema, type ContractVersion } from "@onepix/domain";
import { z } from "zod";

import { AgentCommandRegistry } from "./command-registry.js";
import { agentCommandRequestSchema } from "./contracts.js";
import {
  AgentExecutionOrchestrator,
  type AgentRunEventSink,
} from "./orchestrator.js";
import {
  createPipelineCommandDefinition,
  type ApprovedPipelineExecutionPort,
} from "./pipeline-command.js";
import {
  createWorkspaceCommandDefinitions,
  type AgentWorkspacePort,
} from "./workspace-commands.js";
import {
  captureAgentRunStore,
  type AgentRunStorePort,
} from "./run-store.js";
import {
  captureAgentRunSettlement,
  type AgentRunSettlementPort,
} from "./sedimentation.js";

export interface ManagedAgentExecutionStartDependencies {
  readonly delegate: ManagedAgentExecutionDelegatePort;
  readonly events?: AgentRunEventSink;
  readonly settlement: AgentRunSettlementPort;
  readonly skills: ManagedAgentSkillExecutionResolver;
  readonly store: AgentRunStorePort;
  readonly workspaceForRun?: (runId: string) => Promise<AgentWorkspacePort>;
}

export interface ManagedAgentExecutionDelegatePort {
  retryPending(options: { readonly idempotency_key: string }): Promise<void>;
  start(
    request: AgentExecutionRequestV1,
    options: {
      readonly approval: AgentExecutionApprovalGrantV1;
      readonly idempotency_key: string;
      readonly provider_invocation_scope: "agent-interactive";
    },
  ): Promise<{ readonly pipeline_task_id: string }>;
}

export interface ManagedAgentSkillExecutionPolicyV1 {
  readonly allowed_commands: readonly { readonly id: string; readonly version: ContractVersion }[];
  readonly completion_artifact_kinds: readonly string[];
  readonly max_retries: number;
  readonly max_turns: number;
  readonly worker_role: string;
}

export interface ManagedAgentSkillExecutionResolver {
  resolve(
    reference: { readonly id: string; readonly version: ContractVersion },
  ): ManagedAgentSkillExecutionPolicyV1 | undefined;
}

const executionNameSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9.-]*$/u);
const managedSkillPolicySchema = z.object({
  allowed_commands: z.array(toolReferenceSchema).min(1).max(64),
  completion_artifact_kinds: z.array(executionNameSchema).min(1).max(32),
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  worker_role: executionNameSchema,
}).strict();
const rootApprovalGrantSchema = z.object({
  agent_session_id: z.string().regex(/^agt_[a-f0-9]{32}$/u).optional(),
  approval_id: z.string().min(1).max(128),
  budget: budgetPolicySchema,
  bundle_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  context_digest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  plan_id: z.string().regex(/^pln_[a-f0-9]{32}$/u).optional(),
}).strict();

export class ManagedAgentExecutionStartPort implements AgentExecutionStartPort {
  readonly #dependencies: ManagedAgentExecutionStartDependencies;
  readonly #starts = new Map<string, {
    readonly fingerprint: string;
    readonly result: Promise<{ readonly pipeline_task_id: string }>;
  }>();

  constructor(dependencies: ManagedAgentExecutionStartDependencies) {
    this.#dependencies = Object.freeze({
      ...dependencies,
      settlement: captureAgentRunSettlement(dependencies.settlement),
      store: captureAgentRunStore(dependencies.store),
    });
  }

  retryPending(options: { readonly idempotency_key: string }): Promise<void> {
    const idempotencyKey = parseIdempotencyKey(options.idempotency_key);
    return this.#dependencies.delegate.retryPending({ idempotency_key: idempotencyKey });
  }

  start(
    rawRequest: AgentExecutionRequestV1,
    options: {
      readonly approval: AgentExecutionApprovalGrantV1;
      readonly idempotency_key: string;
    },
  ): Promise<{ readonly pipeline_task_id: string }> {
    let request: AgentExecutionRequestV1;
    let approval: AgentExecutionApprovalGrantV1;
    let idempotencyKey: string;
    try {
      request = parseAgentExecutionRequest(rawRequest);
      approval = rootApprovalGrantSchema.parse(options.approval);
      idempotencyKey = parseIdempotencyKey(options.idempotency_key);
      if (approval.bundle_digest !== idempotencyKey) {
        throw new Error("Managed Agent approval does not match the idempotency key");
      }
    } catch (error) {
      return Promise.reject(error);
    }
    const fingerprint = digest(JSON.stringify({ approval, request }));
    const existing = this.#starts.get(idempotencyKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        return Promise.reject(new Error("Managed Agent idempotency key was reused for a different request"));
      }
      return existing.result;
    }
    const started = this.#run(request, approval, idempotencyKey);
    this.#starts.set(idempotencyKey, { fingerprint, result: started });
    void started.catch(() => {
      if (this.#starts.get(idempotencyKey)?.result === started) {
        this.#starts.delete(idempotencyKey);
      }
    });
    return started;
  }

  async #run(
    request: AgentExecutionRequestV1,
    approval: AgentExecutionApprovalGrantV1,
    idempotencyKey: string,
  ): Promise<{ readonly pipeline_task_id: string }> {
    const observedTaskIds = new Set<string>();
    const delegate: ApprovedPipelineExecutionPort = {
      start: async (execution, options) => {
        const started = await this.#dependencies.delegate.start(execution, {
          approval,
          idempotency_key: options.idempotency_key,
          provider_invocation_scope: "agent-interactive",
        });
        const pipelineTaskId = taskIdSchema.parse(started.pipeline_task_id);
        observedTaskIds.add(pipelineTaskId);
        return { pipeline_task_id: pipelineTaskId };
      },
    };
    const runId = `run_${digest(`run:${idempotencyKey}`).slice(0, 32)}`;
    const taskId = `agtask_${digest(`task:${idempotencyKey}`).slice(0, 32)}`;
    const skillId = skillFor(request.kind);
    const skill = { id: skillId, version: "1.0.0" as const };
    const rawPolicy = this.#dependencies.skills.resolve(skill);
    if (rawPolicy === undefined) throw new Error("Managed Agent Skill execution policy was not found");
    const policy = managedSkillPolicySchema.parse(rawPolicy);
    const workspace = await this.#dependencies.workspaceForRun?.(runId);
    const commands = new AgentCommandRegistry([
      createPipelineCommandDefinition(delegate),
      ...(workspace === undefined ? [] : createWorkspaceCommandDefinitions(workspace)),
    ]);
    const registeredCommands = new Set(commands.snapshot().map((command) =>
      `${command.id}@${command.version}`
    ));
    if (policy.allowed_commands.some((command) =>
      !registeredCommands.has(`${command.id}@${command.version}`)
    )) {
      throw new Error("Managed Agent Skill policy contains an unregistered command");
    }
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: {
        async verify(artifact) {
          return artifact.kind === "pipeline-task" &&
            observedTaskIds.has(artifact.label) &&
            artifact.digest === digest(artifact.label);
        },
      },
      clock: { now: () => new Date().toISOString() },
      commands,
      ...(this.#dependencies.events === undefined ? {} : { events: this.#dependencies.events }),
      manager: {
        async decide({ ready_task_ids, run }) {
          const ready = ready_task_ids[0];
          if (ready !== undefined) {
            return { reason: "Execute the approved typed workflow.", schema_version: 1, task_id: ready, type: "delegate" };
          }
          return {
            artifacts: run.artifacts,
            schema_version: 1,
            summary: "The approved workflow was delegated and started.",
            type: "finish",
          };
        },
      },
      settlement: this.#dependencies.settlement,
      store: this.#dependencies.store,
      worker: {
        async decide({ task }) {
          const observation = task.observations.find((entry) => entry.attempt === task.attempts);
          if (observation === undefined) {
            return {
              request: agentCommandRequestSchema.parse({
                command: { id: "pipeline.execute", version: "1.0.0" },
                command_id: `cmd_${digest(`command:${idempotencyKey}:${task.attempts}`).slice(0, 32)}`,
                idempotency_key: idempotencyKey,
                input: request,
                schema_version: 1,
                task_id: task.specification.id,
              }),
              schema_version: 1,
              type: "command",
            };
          }
          const pipelineTaskId = taskIdSchema.parse(
            (observation.output as { readonly pipeline_task_id?: unknown }).pipeline_task_id,
          );
          return {
            artifacts: [{
              artifact_id: `artifact_pipeline-task-${digest(pipelineTaskId).slice(0, 16)}`,
              digest: digest(pipelineTaskId),
              kind: "pipeline-task",
              label: pipelineTaskId,
            }],
            schema_version: 1,
            summary: "The worker started the deterministic Pipeline task.",
            type: "complete",
          };
        },
      },
    });
    const run = await orchestrator.run({
      approval: {
        approval_id: approval.approval_id,
        approved_commands: policy.allowed_commands,
        budget: approval.budget,
        bundle_digest: approval.bundle_digest,
      },
      autonomy: {
        allow_safe_local_reads: workspace !== undefined,
        allow_safe_local_writes: workspace !== undefined,
        max_parallel_workers: 1,
      },
      budget: approval.budget,
      goal: "Execute the user-approved onePix creation plan.",
      learning_context: {
        admitted_commands: policy.allowed_commands,
        configuration_facts: [],
        library_scope: { kind: "global" },
        pipeline: pipelineFor(request.kind),
        render_styles: [],
        schema_version: 1,
        skills: [skill],
        template_bundles: mediaTemplateBundles(request),
      },
      required_artifact_kinds: policy.completion_artifact_kinds,
      run_id: runId,
      schema_version: 1,
      tasks: [{
        allocated_write_paths: workspace === undefined ? [] : ["execution-request.json"],
        allowed_commands: policy.allowed_commands,
        depends_on: [],
        goal: "Execute the approved typed creation request.",
        id: taskId,
        max_retries: policy.max_retries,
        max_turns: policy.max_turns,
        required_artifact_kinds: policy.completion_artifact_kinds,
        skill,
        worker_role: policy.worker_role,
      }],
    }, { signal: new AbortController().signal });
    if (run.status !== "completed") throw new Error(run.summary ?? "Managed Agent execution failed");
    const pipelineTaskId = run.artifacts.find((artifact) => artifact.kind === "pipeline-task")?.label;
    if (pipelineTaskId === undefined) throw new Error("Managed Agent execution did not return a Pipeline task");
    return Object.freeze({ pipeline_task_id: taskIdSchema.parse(pipelineTaskId) });
  }
}

function parseIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error("Managed Agent idempotency key is invalid");
  }
  return value;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function skillFor(kind: AgentExecutionRequestV1["kind"]): string {
  switch (kind) {
    case "series-production":return "series-production";
    case "short-drama":return "short-drama";
    case "asset-preparation":return "asset-preparation";
    case "standard": return "script-to-video";
    case "asset-based": return "asset-based";
    case "digital-human": return "digital-human";
    case "image-to-video": return "image-to-video";
    case "action-transfer": return "action-transfer";
    case "audio-transcription": return "audio-transcription";
    case "batch": return "batch";
  }
}

function pipelineFor(kind: AgentExecutionRequestV1["kind"]) {
  return Object.freeze({
    id: kind === "batch" ? "standard" : kind,
    version: "1.0.0" as const,
  });
}

function mediaTemplateBundles(request: AgentExecutionRequestV1) {
  if(request.kind==="series-production")return request.input.episodes.map(row=>row.recipe.template);
  if(request.kind==="short-drama")return[request.input.template];
  if (request.kind === "standard" || request.kind === "asset-based") {
    return [request.input.template];
  }
  return [];
}
