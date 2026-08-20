import { createHash } from "node:crypto";

import {
  canonicalSha256,
} from "@onepix/agent-planning";
import {
  agentConfigurationCatalogSnapshotSchema,
  configurationCatalogDigest,
  verifyAgentConfigurationPlanDigest,
  type AgentConfigurationCatalogSnapshotV1,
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
import { agentLearningContextSchema } from "./contracts.js";
import {
  captureAgentRunStore,
  type AgentRunStorePort,
} from "./run-store.js";
import {
  captureAgentRunSettlement,
  type AgentRunSettlementPort,
} from "./sedimentation.js";

export interface AgentCapabilityCatalogSnapshotPort {
  currentSnapshot(expectedDigest: string, signal: AbortSignal): Promise<AgentConfigurationCatalogSnapshotV1>;
}

export interface AgentCapabilityExecutionPolicyV1 {
  readonly allowed_commands: readonly { readonly id: string; readonly version: string }[];
  readonly completion_artifact_kinds: readonly string[];
  readonly max_retries: number;
  readonly max_turns: number;
  readonly worker_role: string;
}

export interface AgentCapabilityRunnerDependencies {
  readonly catalog: AgentCapabilityCatalogSnapshotPort;
  readonly clock: AgentExecutionClock;
  readonly commands: AgentCommandRegistry;
  readonly settlement: AgentRunSettlementPort;
  readonly skill: AgentCapabilityExecutionPolicyV1;
  readonly store: AgentRunStorePort;
}

export type AgentCapabilityRunResult =
  | { readonly run: AgentRunV1; readonly status: "cancelled" | "completed" | "failed" }
  | { readonly reason: "catalog_changed"; readonly status: "replan_required" };

export class AgentCapabilityRunner {
  readonly #catalog: AgentCapabilityCatalogSnapshotPort;
  readonly #clock: AgentExecutionClock;
  readonly #commands: AgentCommandRegistry;
  readonly #skill: AgentCapabilityExecutionPolicyV1;
  readonly #settlement: AgentRunSettlementPort;
  readonly #store: AgentRunStorePort;

  constructor(dependencies: AgentCapabilityRunnerDependencies) {
    const captured = captureDependencies(dependencies);
    this.#catalog = captured.catalog;
    this.#clock = captured.clock;
    this.#commands = captured.commands;
    this.#skill = captured.skill;
    this.#settlement = captured.settlement;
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
    const currentCatalog = agentConfigurationCatalogSnapshotSchema.parse(
      await this.#catalog.currentSnapshot(plan.catalog_digest, options.signal),
    );
    const { catalog_digest: claimedDigest, ...currentCatalogValue } = currentCatalog;
    if (await configurationCatalogDigest(currentCatalogValue) !== claimedDigest) {
      throw new Error("Agent capability catalog returned an invalid digest");
    }
    if (claimedDigest !== plan.catalog_digest) {
      return Object.freeze({ reason: "catalog_changed", status: "replan_required" });
    }
    const learningContext = configurationLearningContext(plan, currentCatalog);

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
      settlement: this.#settlement,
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
      learning_context: learningContext,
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
      key !== "catalog" && key !== "clock" && key !== "commands" && key !== "settlement" && key !== "skill" && key !== "store"
    ) ||
    typeof dependencies.clock?.now !== "function" ||
    !(dependencies.commands instanceof AgentCommandRegistry)
  ) throw new Error("Agent capability runner dependencies are invalid");
  const catalog = captureCatalog(dependencies.catalog);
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
    catalog,
    clock: Object.freeze({ now: dependencies.clock.now.bind(dependencies.clock) }),
    commands: dependencies.commands,
    settlement: captureAgentRunSettlement(dependencies.settlement),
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

function captureCatalog(raw: AgentCapabilityCatalogSnapshotPort): AgentCapabilityCatalogSnapshotPort {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Agent capability runner dependencies are invalid");
  }
  const keys = Reflect.ownKeys(raw);
  const descriptor = Object.getOwnPropertyDescriptor(raw, "currentSnapshot");
  if (
    keys.length !== 1 || keys[0] !== "currentSnapshot" ||
    descriptor === undefined || !("value" in descriptor) || typeof descriptor.value !== "function"
  ) throw new Error("Agent capability runner dependencies are invalid");
  const currentSnapshot = descriptor.value as AgentCapabilityCatalogSnapshotPort["currentSnapshot"];
  return Object.freeze({
    async currentSnapshot(expectedDigest: string, signal: AbortSignal) {
      return Reflect.apply(currentSnapshot, undefined, [expectedDigest, signal]);
    },
  });
}

function configurationLearningContext(
  plan: AgentConfigurationPlanV1,
  catalog: AgentConfigurationCatalogSnapshotV1,
) {
  const trusted = catalog.query;
  const libraryScope = trusted.library_scope === "global"
    ? { kind: "global" as const }
    : { kind: "project" as const, project_id: trusted.library_scope };
  const commandByKey = new Map<string, { readonly id: string; readonly version: string }>();
  const templateBundles = new Map<string, unknown>();
  const taskTemplates = new Map<string, unknown>();
  const renderStyles = new Map<string, unknown>();
  const configurationFacts = new Map<string, unknown>();
  const retainFact = (fact: Readonly<Record<string, unknown>>) => {
    configurationFacts.set(JSON.stringify(fact), fact);
  };
  for (const step of plan.steps) {
    commandByKey.set(commandKey(step.command), step.command);
    const input = plainInput(step.input);
    if (step.command.id === "task-template.list") {
      assertProjectInputScope(input.project_id, trusted.project_id);
      retainFact({ command: step.command.id, ...(trusted.project_id === undefined ? {} : { project_id: trusted.project_id }) });
    } else if (step.command.id === "task-template.create") {
      assertProjectInputScope(input.project_id, trusted.project_id);
      if (trusted.project_id === undefined) throw scopeDrift();
      retainFact({ command: step.command.id, project_id: trusted.project_id });
    } else if (step.command.id === "task-template.update" || step.command.id === "task-template.remove") {
      const member = exactMember(
        catalog.task_templates,
        "task_template_id",
        input.task_template_id,
        input.expected_revision,
      );
      if (trusted.project_id === undefined || member.project_id !== trusted.project_id) throw scopeDrift();
      const fact = {
        command: step.command.id,
        expected_revision: member.revision,
        project_id: member.project_id,
        task_template_id: member.task_template_id,
      };
      retainFact(fact);
      taskTemplates.set(member.task_template_id, {
        project_id: member.project_id,
        revision: member.revision,
        task_template_id: member.task_template_id,
      });
    } else if (step.command.id === "render-style.list") {
      retainFact({ command: step.command.id });
    } else if (step.command.id === "render-style.create") {
      const bundle = input.base_bundle;
      if (!isPlainRecord(bundle) || catalog.render_style_builtins.filter((entry) =>
        JSON.stringify(entry.bundle) === JSON.stringify(bundle)
      ).length !== 1) throw catalogMembershipFailure();
      retainFact({ base_bundle: bundle, command: step.command.id });
      templateBundles.set(JSON.stringify(bundle), bundle);
    } else if (step.command.id === "render-style.update" || step.command.id === "render-style.remove") {
      const member = exactMember(
        catalog.render_styles,
        "render_style_id",
        input.render_style_id,
        input.expected_revision,
      );
      const fact = {
        command: step.command.id,
        expected_revision: member.revision,
        render_style_id: member.render_style_id,
      };
      retainFact(fact);
      renderStyles.set(member.render_style_id, {
        kind: "managed",
        render_style_id: member.render_style_id,
        revision: member.revision,
      });
    } else if (step.command.id === "library.read") {
      assertLibraryInputScope(input.scope, trusted.library_scope);
      retainFact({
        command: step.command.id,
        library_kind: input.kind,
        scope: libraryScope,
      });
    } else if (step.command.id === "library.draft-upsert") {
      const record = plainInput(input.record);
      assertLibraryInputScope(record.scope, trusted.library_scope);
      if (input.expected_revision !== undefined) {
        const member = exactMember(catalog.library_records, "id", input.record_id, input.expected_revision);
        if (member.kind !== catalogLibraryKind(record.kind)) throw catalogMembershipFailure();
      }
      retainFact({
        command: step.command.id,
        expected_revision: input.expected_revision ?? null,
        record_id: input.record_id,
        record_kind: record.kind,
        scope: libraryScope,
      });
    } else if (step.command.id === "library.change-request") {
      const member = exactMember(catalog.library_records, "id", input.record_id, input.expected_revision);
      retainFact({
        command: step.command.id,
        expected_revision: member.revision,
        library_kind: member.kind,
        operation: input.operation,
        record_id: member.id,
        scope: libraryScope,
      });
    }
  }
  return agentLearningContextSchema.parse({
    admitted_commands: [...commandByKey.values()],
    configuration_facts: [...configurationFacts.values()],
    library_scope: libraryScope,
    render_styles: [...renderStyles.values()],
    schema_version: 1 as const,
    skills: [{ id: "configuration-management", version: "1.0.0" as const }],
    task_templates: [...taskTemplates.values()],
    template_bundles: [...templateBundles.values()],
  });
}

function catalogLibraryKind(recordKind: unknown): "knowledge" | "memory" | "skill" {
  if (recordKind === "memory" || recordKind === "skill") return recordKind;
  if (recordKind === "knowledge-collection" || recordKind === "knowledge-document") return "knowledge";
  throw catalogMembershipFailure();
}

function assertProjectInputScope(actual: unknown, expected: string | undefined): void {
  if (actual !== expected) throw scopeDrift();
}

function assertLibraryInputScope(actual: unknown, expected: string): void {
  if (actual !== expected) throw scopeDrift();
}

function exactMember<
  T extends { readonly revision: number },
  K extends keyof T,
>(members: readonly T[], key: K, identity: unknown, revision: unknown): T {
  const matches = members.filter((member) => member[key] === identity && member.revision === revision);
  if (matches.length !== 1) throw catalogMembershipFailure();
  return matches[0]!;
}

function scopeDrift(): Error {
  return new Error("Agent configuration plan scope drifted from the digest-bound catalog");
}

function catalogMembershipFailure(): Error {
  return new Error("Agent configuration plan target is not an exact digest-bound catalog member");
}

function plainInput(value: unknown): Readonly<Record<string, unknown>> {
  return isPlainRecord(value) ? value : {};
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
