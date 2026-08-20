import {
  budgetPolicySchema,
  preflightSafeJsonValue,
  type JsonValue,
} from "@onepix/agent-contracts";
import {
  pipelineReferenceSchema,
  projectIdSchema,
  renderStyleIdSchema,
  skillReferenceSchema,
  taskTemplateIdSchema,
  templateBundleRefSchema,
  toolReferenceSchema,
} from "@onepix/domain";
import { z } from "zod";

const boundedTextSchema = z.string().trim().min(1).max(16_384);
const runIdSchema = z.string().regex(/^run_[a-f0-9]{32}$/u);
const taskIdSchema = z.string().regex(/^agtask_[a-f0-9]{32}$/u);
const commandIdSchema = z.string().regex(/^cmd_[a-f0-9]{32}$/u);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const artifactKindSchema = z.string().min(1).max(64).regex(/^[a-z][a-z0-9.-]*$/u);
const jsonValueSchema = z.unknown().transform((value, context): JsonValue => {
  const result = preflightSafeJsonValue(value, {
    maxArrayItems: 4_096,
    maxDepth: 64,
    maxNodes: 32_768,
    maxObjectKeys: 2_048,
    maxSerializedBytes: 2 * 1_024 * 1_024,
    maxStringBytes: 2 * 1_024 * 1_024,
  });
  if (!result.ok) {
    const first = result.issues[0];
    context.addIssue({
      code: "custom",
      message: first?.message ?? "Expected a bounded JSON value",
    });
    return z.NEVER;
  }
  return result.value;
});
export const relativeWorkspacePathSchema = z.string().min(1).max(512).superRefine((value, context) => {
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:/u.test(value) ||
    value.includes("\\") ||
    value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    context.addIssue({ code: "custom", message: "Expected a confined relative workspace path" });
  }
});

export const agentArtifactSchema = z.object({
  artifact_id: z.string().min(1).max(128).regex(/^artifact_[a-zA-Z0-9._-]+$/u),
  digest: digestSchema,
  kind: artifactKindSchema,
  label: z.string().min(1).max(256),
}).strict();

export const agentCommandRequestSchema = z.object({
  command: toolReferenceSchema,
  command_id: commandIdSchema,
  idempotency_key: digestSchema.optional(),
  input: jsonValueSchema,
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();

export const agentCommandObservationSchema = z.object({
  attempt: z.number().int().min(1).max(9),
  command_id: commandIdSchema,
  output: jsonValueSchema,
  schema_version: z.literal(1),
  status: z.enum(["completed", "failed"]),
  task_id: taskIdSchema,
}).strict();

export const agentTaskSchema = z.object({
  allocated_write_paths: z.array(relativeWorkspacePathSchema).max(64),
  allowed_commands: z.array(toolReferenceSchema).min(1).max(64),
  depends_on: z.array(taskIdSchema).max(32),
  goal: boundedTextSchema,
  id: taskIdSchema,
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  required_artifact_kinds: z.array(artifactKindSchema).max(32),
  skill: skillReferenceSchema,
  worker_role: artifactKindSchema,
}).strict().superRefine((task, context) => {
  if (new Set(task.depends_on).size !== task.depends_on.length) {
    context.addIssue({ code: "custom", message: "Agent task contains a duplicate dependency" });
  }
  const commandKeys = task.allowed_commands.map((command) => `${command.id}@${command.version}`);
  if (new Set(commandKeys).size !== commandKeys.length) {
    context.addIssue({ code: "custom", message: "Agent task contains a duplicate command" });
  }
  if (new Set(task.allocated_write_paths).size !== task.allocated_write_paths.length) {
    context.addIssue({ code: "custom", message: "Agent task contains a duplicate write path" });
  }
});

export const agentAutonomyPolicySchema = z.object({
  allow_safe_local_reads: z.boolean(),
  allow_safe_local_writes: z.boolean(),
  max_parallel_workers: z.number().int().min(1).max(8),
}).strict();

export const agentApprovalGrantSchema = z.object({
  approval_id: z.string().min(1).max(128),
  approved_commands: z.array(toolReferenceSchema).max(64),
  budget: budgetPolicySchema,
  bundle_digest: digestSchema,
}).strict().superRefine((grant, context) => {
  const keys = grant.approved_commands.map((command) => `${command.id}@${command.version}`);
  if (new Set(keys).size !== keys.length) {
    context.addIssue({ code: "custom", message: "Agent approval contains a duplicate command" });
  }
});

const learningLibraryScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);

const learningTaskTemplateReferenceSchema = z.object({
  project_id: projectIdSchema,
  revision: z.number().int().safe().nonnegative(),
  task_template_id: taskTemplateIdSchema,
}).strict();

const learningRenderStyleReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ bundle: templateBundleRefSchema, kind: z.literal("compiled-bundle") }).strict(),
  z.object({
    kind: z.literal("managed"),
    render_style_id: renderStyleIdSchema,
    revision: z.number().int().safe().nonnegative(),
  }).strict(),
]);

const learningRevisionSchema = z.number().int().safe().nonnegative();
const learningRecordIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);
const learningConfigurationCommandIds = new Set([
  "task-template.list",
  "task-template.create",
  "task-template.update",
  "task-template.remove",
  "render-style.list",
  "render-style.create",
  "render-style.update",
  "render-style.remove",
  "library.read",
  "library.draft-upsert",
  "library.change-request",
]);
const learningConfigurationFactSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("task-template.list"), project_id: projectIdSchema.optional() }).strict(),
  z.object({ command: z.literal("task-template.create"), project_id: projectIdSchema }).strict(),
  z.object({
    command: z.literal("task-template.update"),
    expected_revision: learningRevisionSchema,
    project_id: projectIdSchema,
    task_template_id: taskTemplateIdSchema,
  }).strict(),
  z.object({
    command: z.literal("task-template.remove"),
    expected_revision: learningRevisionSchema,
    project_id: projectIdSchema,
    task_template_id: taskTemplateIdSchema,
  }).strict(),
  z.object({ command: z.literal("render-style.list") }).strict(),
  z.object({
    base_bundle: templateBundleRefSchema,
    command: z.literal("render-style.create"),
  }).strict(),
  z.object({
    command: z.literal("render-style.update"),
    expected_revision: learningRevisionSchema,
    render_style_id: renderStyleIdSchema,
  }).strict(),
  z.object({
    command: z.literal("render-style.remove"),
    expected_revision: learningRevisionSchema,
    render_style_id: renderStyleIdSchema,
  }).strict(),
  z.object({
    command: z.literal("library.read"),
    library_kind: z.enum(["knowledge", "memory", "skill"]),
    scope: learningLibraryScopeSchema,
  }).strict(),
  z.object({
    command: z.literal("library.draft-upsert"),
    expected_revision: learningRevisionSchema.nullable(),
    record_id: learningRecordIdSchema,
    record_kind: z.enum(["knowledge-collection", "knowledge-document", "memory", "skill"]),
    scope: learningLibraryScopeSchema,
  }).strict(),
  z.object({
    command: z.literal("library.change-request"),
    expected_revision: learningRevisionSchema,
    library_kind: z.enum(["knowledge", "memory", "skill"]),
    operation: z.enum(["activate", "delete", "disable", "restore"]),
    record_id: learningRecordIdSchema,
    scope: learningLibraryScopeSchema,
  }).strict(),
]);

const agentLearningContextDataSchema = z.object({
  admitted_commands: z.array(toolReferenceSchema).min(1).max(64),
  configuration_facts: z.array(learningConfigurationFactSchema).max(64),
  library_scope: learningLibraryScopeSchema,
  pipeline: pipelineReferenceSchema.optional(),
  render_styles: z.array(learningRenderStyleReferenceSchema).max(64),
  schema_version: z.literal(1),
  skills: z.array(skillReferenceSchema).min(1).max(64),
  task_templates: z.array(learningTaskTemplateReferenceSchema).max(64),
  template_bundles: z.array(templateBundleRefSchema).max(64),
}).strict().superRefine((context, refinement) => {
  assertUniqueReferences(context.admitted_commands, "Learning context contains a duplicate command", refinement);
  assertUniqueReferences(context.skills, "Learning context contains a duplicate Skill", refinement);
  assertUniqueReferences(context.template_bundles, "Learning context contains a duplicate template bundle", refinement, (entry) => `${entry.id}@${entry.version}:${entry.digest}`);
  assertUniqueReferences(context.task_templates, "Learning context contains a duplicate task template", refinement, (entry) => entry.task_template_id);
  assertUniqueReferences(context.render_styles, "Learning context contains a duplicate render style", refinement, (entry) => entry.kind === "managed"
    ? `managed:${entry.render_style_id}`
    : `compiled:${entry.bundle.id}@${entry.bundle.version}:${entry.bundle.digest}`);
  const admittedCommandIds = new Set(context.admitted_commands.map((entry) => entry.id));
  const configurationFactKeys = context.configuration_facts.map((fact) => JSON.stringify(fact));
  if (new Set(configurationFactKeys).size !== configurationFactKeys.length) {
    refinement.addIssue({ code: "custom", message: "Learning context contains a duplicate configuration fact" });
  }
  if (context.configuration_facts.some((fact) => !admittedCommandIds.has(fact.command))) {
    refinement.addIssue({
      code: "custom",
      message: "Learning context configuration fact is outside its admitted command grant",
    });
  }
  if (context.pipeline !== undefined && context.configuration_facts.length > 0) {
    refinement.addIssue({
      code: "custom",
      message: "Pipeline-backed learning context cannot retain configuration facts",
    });
  } else if (context.pipeline === undefined) {
    const expectedFactCommands = [...admittedCommandIds].filter((id) => learningConfigurationCommandIds.has(id)).sort();
    const actualFactCommands = [...new Set(context.configuration_facts.map((fact) => fact.command))].sort();
    if (JSON.stringify(expectedFactCommands) !== JSON.stringify(actualFactCommands)) {
      refinement.addIssue({
        code: "custom",
        message: "Learning context configuration facts must exactly cover admitted configuration commands",
      });
    }
  }
  if (context.configuration_facts.some((fact) =>
    "scope" in fact && JSON.stringify(fact.scope) !== JSON.stringify(context.library_scope)
  )) {
    refinement.addIssue({
      code: "custom",
      message: "Learning context configuration fact scope drifted from its trusted scope",
    });
  }
  const taskFactProjects = context.configuration_facts.flatMap((fact) => {
    switch (fact.command) {
      case "task-template.list":
        return fact.project_id === undefined ? [] : [fact.project_id];
      case "task-template.create":
      case "task-template.update":
      case "task-template.remove":
        return [fact.project_id];
      default:
        return [];
    }
  });
  const trustedProjectId = context.library_scope.kind === "project"
    ? context.library_scope.project_id
    : undefined;
  if (
    taskFactProjects.length > 0 &&
    (trustedProjectId === undefined || taskFactProjects.some((projectId) => projectId !== trustedProjectId))
  ) {
    refinement.addIssue({
      code: "custom",
      message: "Learning context task-template fact drifted from its trusted scope",
    });
  }
  if (
    context.library_scope.kind === "project" &&
    context.configuration_facts.some((fact) => fact.command === "task-template.list" && fact.project_id === undefined)
  ) {
    refinement.addIssue({
      code: "custom",
      message: "Learning context task-template list fact drifted from its trusted scope",
    });
  }
  if (context.task_templates.length > 0) {
    const scope = context.library_scope;
    if (scope.kind !== "project") {
      refinement.addIssue({
        code: "custom",
        message: "Learning context task templates require the same trusted project scope",
      });
    } else if (context.task_templates.some((entry) => entry.project_id !== scope.project_id)) {
      refinement.addIssue({
        code: "custom",
        message: "Learning context task template project drifted from its trusted scope",
      });
    }
  }
});

export const agentLearningContextSchema = agentLearningContextDataSchema.transform((context) =>
  deepFreeze(context)
);

function assertUniqueReferences<T>(
  values: readonly T[],
  message: string,
  context: z.RefinementCtx,
  key: (value: T) => string = (value) => {
    const reference = value as { readonly id: string; readonly version: string };
    return `${reference.id}@${reference.version}`;
  },
): void {
  const keys = values.map(key);
  if (new Set(keys).size !== keys.length) context.addIssue({ code: "custom", message });
}

export const agentRunRequestSchema = z.object({
  approval: agentApprovalGrantSchema,
  autonomy: agentAutonomyPolicySchema,
  budget: budgetPolicySchema,
  goal: boundedTextSchema,
  learning_context: agentLearningContextSchema,
  required_artifact_kinds: z.array(artifactKindSchema).min(1).max(32),
  run_id: runIdSchema,
  schema_version: z.literal(1),
  tasks: z.array(agentTaskSchema).min(1).max(128),
}).strict().superRefine((request, context) => {
  if (JSON.stringify(request.approval.budget) !== JSON.stringify(request.budget)) {
    context.addIssue({ code: "custom", message: "Agent run budget does not match the approval grant" });
  }
  const referenceKey = (reference: { readonly id: string; readonly version: string }) =>
    `${reference.id}@${reference.version}`;
  const expectedSkills = [...new Set(request.tasks.map((task) => referenceKey(task.skill)))].sort();
  const actualSkills = request.learning_context.skills.map(referenceKey).sort();
  const expectedCommands = [...new Set(request.tasks.flatMap((task) => task.allowed_commands.map(referenceKey)))].sort();
  const actualCommands = request.learning_context.admitted_commands.map(referenceKey).sort();
  if (JSON.stringify(expectedSkills) !== JSON.stringify(actualSkills)) {
    context.addIssue({ code: "custom", message: "Agent run learning context Skill grant drifted from its tasks" });
  }
  if (JSON.stringify(expectedCommands) !== JSON.stringify(actualCommands)) {
    context.addIssue({ code: "custom", message: "Agent run learning context command grant drifted from its tasks" });
  }
});

const managerDelegateDecisionSchema = z.object({
  reason: z.string().min(1).max(1_024),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  type: z.literal("delegate"),
}).strict();

const managerApprovalDecisionSchema = z.object({
  reason: z.string().min(1).max(1_024),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  type: z.literal("request_approval"),
}).strict();

const managerFinishDecisionSchema = z.object({
  artifacts: z.array(agentArtifactSchema).max(128),
  schema_version: z.literal(1),
  summary: z.string().min(1).max(16_384),
  type: z.literal("finish"),
}).strict();

const managerFailDecisionSchema = z.object({
  code: z.enum(["budget_exhausted", "command_failed", "invalid_decision", "quality_failed"]),
  retryable: z.boolean(),
  schema_version: z.literal(1),
  type: z.literal("fail"),
}).strict();

export const managerDecisionSchema = z.discriminatedUnion("type", [
  managerDelegateDecisionSchema,
  managerApprovalDecisionSchema,
  managerFinishDecisionSchema,
  managerFailDecisionSchema,
]);

export const workerDecisionSchema = z.discriminatedUnion("type", [
  z.object({
    request: agentCommandRequestSchema,
    schema_version: z.literal(1),
    type: z.literal("command"),
  }).strict(),
  z.object({
    artifacts: z.array(agentArtifactSchema).max(128),
    schema_version: z.literal(1),
    summary: z.string().min(1).max(16_384),
    type: z.literal("complete"),
  }).strict(),
  z.object({
    code: z.enum(["command_denied", "command_failed", "invalid_decision", "quality_failed"]),
    retryable: z.boolean(),
    schema_version: z.literal(1),
    type: z.literal("fail"),
  }).strict(),
]);

export const agentTaskRecordSchema = z.object({
  artifacts: z.array(agentArtifactSchema).max(128),
  attempts: z.number().int().min(0).max(9),
  observations: z.array(agentCommandObservationSchema).max(128),
  specification: agentTaskSchema,
  status: z.enum(["pending", "running", "completed", "failed", "cancelled"]),
  summary: z.string().max(16_384).optional(),
}).strict();

export const agentRunSchema = z.object({
  artifacts: z.array(agentArtifactSchema).max(128),
  created_at: z.iso.datetime({ offset: true }),
  request: agentRunRequestSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  schema_version: z.literal(1),
  status: z.enum(["created", "running", "awaiting_approval", "completed", "failed", "cancelled"]),
  summary: z.string().max(16_384).optional(),
  tasks: z.array(agentTaskRecordSchema).min(1).max(128),
  updated_at: z.iso.datetime({ offset: true }),
}).strict().superRefine((run, context) => {
  if (run.tasks.length !== run.request.tasks.length) {
    context.addIssue({ code: "custom", message: "Agent run task ledger does not match its request" });
  }
  for (const [index, task] of run.tasks.entries()) {
    const requested = run.request.tasks[index];
    if (requested === undefined || JSON.stringify(task.specification) !== JSON.stringify(requested)) {
      context.addIssue({ code: "custom", message: "Agent run task specification drifted from its request" });
    }
    if (task.observations.some((observation) => observation.task_id !== task.specification.id)) {
      context.addIssue({ code: "custom", message: "Agent command observation is bound to another task" });
    }
    const commandIds = task.observations.map((observation) => observation.command_id);
    if (new Set(commandIds).size !== commandIds.length) {
      context.addIssue({ code: "custom", message: "Agent task contains a duplicate command observation" });
    }
  }
  const artifactIds = run.artifacts.map((artifact) => artifact.artifact_id);
  if (new Set(artifactIds).size !== artifactIds.length) {
    context.addIssue({ code: "custom", message: "Agent run contains duplicate artifact identities" });
  }
  if (run.status === "completed") {
    if (run.tasks.some((task) => task.status !== "completed")) {
      context.addIssue({ code: "custom", message: "Completed Agent run contains an incomplete task" });
    }
    const available = new Set(run.artifacts.map((artifact) => artifact.kind));
    for (const required of run.request.required_artifact_kinds) {
      if (!available.has(required)) {
        context.addIssue({ code: "custom", message: `Completed Agent run is missing ${required}` });
      }
    }
  }
});

export function parseAgentRunRequest(value: unknown): AgentRunRequestV1 {
  const request = agentRunRequestSchema.parse(value);
  const taskIds = new Set<string>();
  for (const task of request.tasks) {
    if (taskIds.has(task.id)) throw new Error("Agent run contains a duplicate task ID");
    taskIds.add(task.id);
  }
  for (const task of request.tasks) {
    for (const dependency of task.depends_on) {
      if (!taskIds.has(dependency)) throw new Error("Agent task has an unknown dependency");
      if (dependency === task.id) throw new Error("Agent task dependency graph contains a cycle");
    }
  }
  assertAcyclic(request.tasks);
  return deepFreeze(structuredClone(request));
}

function assertAcyclic(tasks: readonly AgentTaskV1[]): void {
  const dependencies = new Map(tasks.map((task) => [task.id, task.depends_on]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (taskId: string): void => {
    if (visiting.has(taskId)) throw new Error("Agent task dependency graph contains a cycle");
    if (visited.has(taskId)) return;
    visiting.add(taskId);
    for (const dependency of dependencies.get(taskId) ?? []) visit(dependency);
    visiting.delete(taskId);
    visited.add(taskId);
  };
  for (const task of tasks) visit(task.id);
}

export type AgentArtifactV1 = z.infer<typeof agentArtifactSchema>;
export type AgentApprovalGrantV1 = z.infer<typeof agentApprovalGrantSchema>;
export type AgentAutonomyPolicyV1 = z.infer<typeof agentAutonomyPolicySchema>;
export type AgentCommandObservationV1 = z.infer<typeof agentCommandObservationSchema>;
export type AgentCommandRequestV1 = z.infer<typeof agentCommandRequestSchema>;
export type AgentLearningContextV1 = z.infer<typeof agentLearningContextSchema>;
export type AgentRunRequestV1 = z.infer<typeof agentRunRequestSchema>;
export type AgentRunV1 = z.infer<typeof agentRunSchema>;
export type AgentTaskRecordV1 = z.infer<typeof agentTaskRecordSchema>;
export type AgentTaskV1 = z.infer<typeof agentTaskSchema>;
export type ManagerDecisionV1 = z.infer<typeof managerDecisionSchema>;
export type WorkerDecisionV1 = z.infer<typeof workerDecisionSchema>;
export type RelativeWorkspacePath = z.infer<typeof relativeWorkspacePathSchema>;

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}
