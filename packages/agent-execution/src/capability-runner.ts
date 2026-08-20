import { createHash } from "node:crypto";

import {
  canonicalSha256,
} from "@onepix/agent-planning";
import {
  verifyAgentConfigurationPlanDigest,
  type AgentConfigurationPlanV1,
} from "@onepix/agent-contracts";

import { AgentCommandRegistry } from "./command-registry.js";
import type {
  AgentApprovalGrantV1,
  AgentRunV1,
} from "./contracts.js";
import { agentApprovalGrantSchema } from "./contracts.js";
import {
  AgentExecutionOrchestrator,
  type AgentExecutionClock,
} from "./orchestrator.js";
import {
  captureAgentRunStore,
  type AgentRunStorePort,
} from "./run-store.js";

export interface AgentCapabilityCatalogDigestPort {
  currentDigest(expectedDigest: string, signal: AbortSignal): Promise<string>;
}

export interface AgentCapabilityExecutionPolicyV1 {
  readonly allowed_commands: readonly { readonly id: string; readonly version: string }[];
  readonly completion_artifact_kinds: readonly string[];
  readonly max_retries: number;
  readonly max_turns: number;
  readonly worker_role: string;
}

export interface AgentCapabilityRunnerDependencies {
  readonly catalog: AgentCapabilityCatalogDigestPort;
  readonly clock: AgentExecutionClock;
  readonly commands: AgentCommandRegistry;
  readonly skill: AgentCapabilityExecutionPolicyV1;
  readonly store: AgentRunStorePort;
}

export type AgentCapabilityRunResult =
  | { readonly run: AgentRunV1; readonly status: "cancelled" | "completed" | "failed" }
  | { readonly reason: "catalog_changed"; readonly status: "replan_required" };

export class AgentCapabilityRunner {
  readonly #catalog: AgentCapabilityCatalogDigestPort;
  readonly #clock: AgentExecutionClock;
  readonly #commands: AgentCommandRegistry;
  readonly #skill: AgentCapabilityExecutionPolicyV1;
  readonly #store: AgentRunStorePort;

  constructor(dependencies: AgentCapabilityRunnerDependencies) {
    const captured = captureDependencies(dependencies);
    this.#catalog = captured.catalog;
    this.#clock = captured.clock;
    this.#commands = captured.commands;
    this.#skill = captured.skill;
    this.#store = captured.store;
  }

  async executeApproved(
    rawPlan: AgentConfigurationPlanV1,
    rawApproval: AgentApprovalGrantV1,
    options: { readonly signal: AbortSignal },
  ): Promise<AgentCapabilityRunResult> {
    const plan = await verifyAgentConfigurationPlanDigest(rawPlan);
    const approval = agentApprovalGrantSchema.parse(rawApproval);
    assertApproval(plan, approval, this.#commands);
    assertPlanAdmission(plan, this.#commands, this.#skill);
    assertPlanToolBudget(plan);
    await assertPlanInputs(plan, this.#commands);
    if (!options.signal.aborted) {
      const currentCatalogDigest = await this.#catalog.currentDigest(plan.catalog_digest, options.signal);
      if (!/^[a-f0-9]{64}$/u.test(currentCatalogDigest)) {
        throw new Error("Agent capability catalog returned an invalid digest");
      }
      if (currentCatalogDigest !== plan.catalog_digest) {
        return Object.freeze({ reason: "catalog_changed", status: "replan_required" });
      }
    }

    const receiptArtifacts = new Map<string, {
      readonly artifact_id: string;
      readonly digest: string;
      readonly kind: "configuration-receipt";
      readonly label: string;
    }>();
    const commands = this.#commands;
    const stepByTaskId = new Map(plan.steps.map((step) => [taskId(plan.digest, step.step_id), step]));
    const orchestrator = new AgentExecutionOrchestrator({
      artifacts: {
        async verify(artifact) {
          const expected = receiptArtifacts.get(artifact.artifact_id);
          return expected !== undefined &&
            expected.digest === artifact.digest &&
            expected.kind === artifact.kind &&
            expected.label === artifact.label;
        },
      },
      clock: this.#clock,
      commands,
      manager: {
        async decide({ ready_task_ids, run }) {
          const ready = [...ready_task_ids].sort()[0];
          if (ready !== undefined) {
            return {
              reason: "Execute the next dependency-ready frozen configuration step.",
              schema_version: 1,
              task_id: ready,
              type: "delegate" as const,
            };
          }
          return {
            artifacts: run.artifacts,
            schema_version: 1,
            summary: "Every approved configuration step returned a verified receipt.",
            type: "finish" as const,
          };
        },
      },
      store: this.#store,
      worker: {
        async decide({ task }) {
          const step = stepByTaskId.get(task.specification.id);
          if (step === undefined) {
            return { code: "invalid_decision", retryable: false, schema_version: 1, type: "fail" as const };
          }
          const observations = task.observations.filter((entry) => entry.attempt === task.attempts);
          if (observations.length === 0) {
            const metadata = commandMetadata(step.command, commands);
            return {
              request: {
                command: step.command,
                command_id: commandId(plan.digest, step.step_id),
                ...(metadata.idempotency === "keyed"
                  ? { idempotency_key: idempotencyKey(plan.digest, step.step_id) }
                  : {}),
                input: step.input,
                schema_version: 1,
                task_id: task.specification.id,
              },
              schema_version: 1,
              type: "command" as const,
            };
          }
          if (observations.length !== 1 || observations[0]?.status !== "completed") {
            return { code: "command_failed", retryable: false, schema_version: 1, type: "fail" as const };
          }
          const observation = observations[0];
          if (!isSuccessfulConfigurationReceipt(step.command.id, observation.output)) {
            return { code: "command_failed", retryable: false, schema_version: 1, type: "fail" as const };
          }
          const digest = await canonicalSha256(observation.output);
          const artifact = Object.freeze({
            artifact_id: `artifact_configuration-receipt-${hash(`${plan.digest}:${step.step_id}`).slice(0, 16)}`,
            digest,
            kind: "configuration-receipt" as const,
            label: `${step.command.id}@${step.command.version}:${step.step_id}`,
          });
          receiptArtifacts.set(artifact.artifact_id, artifact);
          return {
            artifacts: [artifact],
            schema_version: 1,
            summary: "The pre-bound command returned a validated configuration receipt.",
            type: "complete" as const,
          };
        },
      },
    });

    const run = await orchestrator.run({
      approval,
      autonomy: {
        allow_safe_local_reads: true,
        allow_safe_local_writes: true,
        max_parallel_workers: 1,
      },
      budget: plan.budget,
      goal: plan.goal,
      required_artifact_kinds: ["configuration-receipt"],
      run_id: `run_${hash(`run:${plan.digest}`).slice(0, 32)}`,
      schema_version: 1,
      tasks: plan.steps.map((step) => ({
        allocated_write_paths: [],
        allowed_commands: [step.command],
        depends_on: step.depends_on.map((dependency) => taskId(plan.digest, dependency)),
        goal: `Execute approved configuration step ${step.step_id}.`,
        id: taskId(plan.digest, step.step_id),
        max_retries: this.#skill.max_retries,
        max_turns: this.#skill.max_turns,
        required_artifact_kinds: ["configuration-receipt"],
        skill: { id: "configuration-management", version: "1.0.0" },
        worker_role: this.#skill.worker_role,
      })),
    }, { signal: options.signal });
    return Object.freeze({ run, status: run.status === "completed" ? "completed" : run.status === "cancelled" ? "cancelled" : "failed" });
  }
}

function captureDependencies(dependencies: AgentCapabilityRunnerDependencies): AgentCapabilityRunnerDependencies {
  if (
    dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies) ||
    Reflect.ownKeys(dependencies).some((key) =>
      key !== "catalog" && key !== "clock" && key !== "commands" && key !== "skill" && key !== "store"
    ) ||
    typeof dependencies.catalog?.currentDigest !== "function" ||
    typeof dependencies.clock?.now !== "function" ||
    !(dependencies.commands instanceof AgentCommandRegistry)
  ) throw new Error("Agent capability runner dependencies are invalid");
  const skill = dependencies.skill;
  if (
    skill === null || typeof skill !== "object" || Array.isArray(skill) ||
    !Array.isArray(skill.allowed_commands) || skill.allowed_commands.length === 0 ||
    !Array.isArray(skill.completion_artifact_kinds) ||
    !skill.completion_artifact_kinds.includes("configuration-receipt") ||
    !Number.isInteger(skill.max_retries) || skill.max_retries < 0 || skill.max_retries > 8 ||
    !Number.isInteger(skill.max_turns) || skill.max_turns < 2 || skill.max_turns > 32 ||
    typeof skill.worker_role !== "string" || !/^[a-z][a-z0-9.-]*$/u.test(skill.worker_role)
  ) throw new Error("Agent capability runner Skill must require configuration-receipt");
  return Object.freeze({
    catalog: Object.freeze({ currentDigest: dependencies.catalog.currentDigest.bind(dependencies.catalog) }),
    clock: Object.freeze({ now: dependencies.clock.now.bind(dependencies.clock) }),
    commands: dependencies.commands,
    skill: Object.freeze({
      allowed_commands: Object.freeze(skill.allowed_commands.map((command) => Object.freeze({ ...command }))),
      completion_artifact_kinds: Object.freeze([...skill.completion_artifact_kinds]),
      max_retries: skill.max_retries,
      max_turns: skill.max_turns,
      worker_role: skill.worker_role,
    }),
    store: captureAgentRunStore(dependencies.store),
  });
}

function assertApproval(
  plan: AgentConfigurationPlanV1,
  approval: AgentApprovalGrantV1,
  registry: AgentCommandRegistry,
): void {
  if (approval.bundle_digest !== plan.digest) {
    throw new Error("Agent approval digest does not match the configuration plan");
  }
  if (JSON.stringify(approval.budget) !== JSON.stringify(plan.budget)) {
    throw new Error("Agent approval budget does not match the configuration plan");
  }
  const metadata = new Map(registry.snapshot().map((entry) => [commandKey(entry), entry]));
  const expected = new Set(plan.steps
    .filter((step) => {
      const registered = metadata.get(commandKey(step.command));
      if (registered === undefined) throw new Error("Configuration plan command is not registered");
      return registered.side_effect !== "none" && registered.side_effect !== "local-read";
    })
    .map((step) => commandKey(step.command)));
  const approved = new Set(approval.approved_commands.map(commandKey));
  if (expected.size !== approved.size || [...expected].some((key) => !approved.has(key))) {
    throw new Error("Agent approval must match the exact command set in the configuration plan");
  }
}

function assertPlanAdmission(
  plan: AgentConfigurationPlanV1,
  registry: AgentCommandRegistry,
  skill: AgentCapabilityExecutionPolicyV1,
): void {
  const registered = new Set(registry.snapshot().map(commandKey));
  const allowed = new Set(skill.allowed_commands.map(commandKey));
  for (const step of plan.steps) {
    const key = commandKey(step.command);
    if (!registered.has(key)) throw new Error("Configuration plan command is not registered");
    if (!allowed.has(key)) throw new Error("Configuration plan command is outside the Skill grant");
  }
}

function assertPlanToolBudget(plan: AgentConfigurationPlanV1): void {
  if (plan.budget.max_tool_calls < plan.steps.length) {
    throw new Error("Agent configuration plan tool budget cannot execute every frozen step");
  }
}

async function assertPlanInputs(
  plan: AgentConfigurationPlanV1,
  registry: AgentCommandRegistry,
): Promise<void> {
  for (const step of plan.steps) {
    let normalized: unknown;
    try {
      normalized = registry.validateInput(step.command, step.input);
    } catch {
      throw new Error("Agent configuration plan contains invalid command input");
    }
    if (await canonicalSha256(normalized) !== await canonicalSha256(step.input)) {
      throw new Error("Agent configuration plan command input is not normalized");
    }
  }
}

function commandMetadata(
  command: { readonly id: string; readonly version: string },
  registry: AgentCommandRegistry,
) {
  const metadata = registry.snapshot().find((entry) => commandKey(entry) === commandKey(command));
  if (metadata === undefined) throw new Error("Configuration plan command is not registered");
  return metadata;
}

function commandKey(command: { readonly id: string; readonly version: string }): string {
  return `${command.id}@${command.version}`;
}

function taskId(planDigest: string, stepId: string): string {
  return `agtask_${hash(`task:${planDigest}:${stepId}`).slice(0, 32)}`;
}

function commandId(planDigest: string, stepId: string): string {
  return `cmd_${hash(`command:${planDigest}:${stepId}`).slice(0, 32)}`;
}

function idempotencyKey(planDigest: string, stepId: string): string {
  return hash(`idempotency:${planDigest}:${stepId}`);
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isSuccessfulConfigurationReceipt(commandId: string, output: unknown): boolean {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return false;
  const status = "status" in output ? output.status : undefined;
  if (commandId === "library.draft-upsert") return status === "applied";
  if (commandId === "library.change-request") return status === "approval_required";
  if (commandId === "library.read") return !("status" in output);
  if (status !== undefined && ["conflict", "invalid", "approval_required"].includes(String(status))) {
    return false;
  }
  return true;
}
