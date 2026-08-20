import {
  agentConfigurationCatalogSnapshotSchema,
  agentConfigurationPlanningRequestSchema,
  agentSessionIdSchema,
  configurationCatalogDigest,
  verifyAgentConfigurationPlanDigest,
  type AgentConfigurationCatalogSnapshotV1,
  type AgentConfigurationPlanV1,
  type BudgetPolicy,
} from "@onepix/agent-contracts";
import {
  AgentCapabilityRunner,
  AgentCommandRegistry,
  captureAgentRunStore,
  type AgentApprovalGrantV1,
  type AgentCapabilityExecutionPolicyV1,
  type AgentCapabilityRunResult,
  type AgentCommandDefinition,
  type AgentExecutionClock,
  type AgentRunStorePort,
  type AgentRunSettlementPort,
} from "@onepix/agent-execution";
import {
  portableJsonSchemaFromZod,
  type AgentConfigurationPlanningPort,
} from "@onepix/agent-runtime";
import { createHash } from "node:crypto";
import { projectIdSchema } from "@onepix/domain";
import { z } from "zod";

const configurationScopeFields = {
  project_id: projectIdSchema.optional(),
  scope: z.string().regex(/^(?:global|project_[a-z0-9]{26})$/u),
};

function refineConfigurationScope(
  request: { readonly project_id?: string | undefined; readonly scope: string },
  context: z.RefinementCtx,
): void {
  if (request.scope === "global") {
    if (request.project_id !== undefined) {
      context.addIssue({ code: "custom", message: "Global configuration scope cannot name a project" });
    }
  } else if (request.project_id !== request.scope) {
    context.addIssue({ code: "custom", message: "Project configuration scope must bind the same project" });
  }
}

const configurationScopeSchema = z.object(configurationScopeFields)
  .strict()
  .superRefine(refineConfigurationScope);

const proposalRequestSchema = z.object({
  agent_session_id: agentSessionIdSchema,
  budget: z.object({
    max_approval_points: z.number().int().nonnegative(),
    max_cost_microunits: z.number().int().nonnegative(),
    max_time_ms: z.number().int().nonnegative(),
    max_tool_calls: z.number().int().nonnegative(),
  }).strict(),
  goal: z.string().trim().min(1).max(16_384),
  ...configurationScopeFields,
}).strict().superRefine(refineConfigurationScope);

const learningScopeSchema = z.object({
  library_scope: z.union([z.literal("global"), projectIdSchema]),
  project_id: projectIdSchema.optional(),
}).strict().superRefine((scope, context) => {
  if (scope.library_scope === "global") {
    if (scope.project_id !== undefined) {
      context.addIssue({ code: "custom", message: "Global learning scope cannot name a project" });
    }
  } else if (scope.project_id !== scope.library_scope) {
    context.addIssue({ code: "custom", message: "Project learning scope must bind the same project" });
  }
});

export interface UtilityConfigurationAgentCatalogPort {
  capture(
    request: { readonly project_id?: string; readonly scope: string },
    signal: AbortSignal,
  ): Promise<AgentConfigurationCatalogSnapshotV1>;
  currentDigest(expectedDigest: string, signal: AbortSignal): Promise<string>;
  learningScope(expectedDigest: string, signal: AbortSignal): Promise<{
    readonly library_scope: "global" | `project_${string}`;
    readonly project_id?: `project_${string}`;
  }>;
}

export function createUtilityConfigurationCatalogPort(
  registry: AgentCommandRegistry,
): UtilityConfigurationAgentCatalogPort {
  if (!(registry instanceof AgentCommandRegistry)) {
    throw new Error("Utility configuration catalog registry is invalid");
  }
  const available = new Set(registry.snapshot().map(commandKey));
  const readCommands = [
    { id: "library.read", version: "1.0.0" as const },
    { id: "render-style.list", version: "1.0.0" as const },
    { id: "task-template.list", version: "1.0.0" as const },
  ] as const;
  if (readCommands.some((command) => !available.has(commandKey(command)))) {
    throw new Error("Utility configuration catalog read command is unavailable");
  }
  const queries = new Map<string, { readonly project_id?: string; readonly scope: string }>();

  const capture = async (
    request: { readonly project_id?: string; readonly scope: string },
    signal: AbortSignal,
  ): Promise<AgentConfigurationCatalogSnapshotV1> => {
    const parsed = configurationScopeSchema.parse(request);
    const taskTemplates = outputArray(await executeSafeRead(
      registry,
      readCommands[2],
      parsed.project_id === undefined ? {} : { project_id: parsed.project_id },
      signal,
      0,
    ), "templates");
    const renderCatalog = plainRecord(await executeSafeRead(
      registry,
      readCommands[1],
      {},
      signal,
      1,
    ));
    const libraryRecords = (await Promise.all(
      (["knowledge", "memory", "skill"] as const).map(async (kind, index) =>
        outputArray(await executeSafeRead(
          registry,
          readCommands[0],
          { kind, limit: 100, scope: parsed.scope },
          signal,
          index + 2,
        ), "records")
      ),
    )).flat();
    const withoutDigest = agentConfigurationCatalogSnapshotSchema
      .omit({ catalog_digest: true })
      .parse({
        library_records: libraryRecords.map((entry) => {
          const value = plainRecord(entry);
          return {
            id: value.id,
            kind: value.kind,
            revision: value.revision,
            status: value.status,
            updated_at: value.updated_at,
          };
        }).sort(compareId("id")),
        query: {
          library_scope: parsed.scope,
          ...(parsed.project_id === undefined ? {} : { project_id: parsed.project_id }),
        },
        render_style_builtins: arrayValue(renderCatalog.builtins).map((entry) => {
          const value = plainRecord(entry);
          return {
            bundle: value.bundle,
            display_name: value.display_name,
            summary: value.summary,
          };
        }).sort((left, right) => {
          const leftBundle = plainRecord(left.bundle);
          const rightBundle = plainRecord(right.bundle);
          return String(leftBundle.id).localeCompare(String(rightBundle.id));
        }),
        render_styles: arrayValue(renderCatalog.managed).map((entry) => {
          const value = plainRecord(entry);
          return {
            description: value.description,
            display_name: value.display_name,
            render_style_id: value.render_style_id,
            revision: value.revision,
          };
        }).sort(compareId("render_style_id")),
        schema_version: 1,
        task_templates: taskTemplates.map((entry) => {
          const value = plainRecord(entry);
          return {
            description: value.description,
            display_name: value.display_name,
            project_id: value.project_id,
            revision: value.revision,
            task_template_id: value.task_template_id,
          };
        }).sort(compareId("task_template_id")),
      });
    const snapshot = agentConfigurationCatalogSnapshotSchema.parse({
      ...withoutDigest,
      catalog_digest: await configurationCatalogDigest(withoutDigest),
    });
    const query = parsed.project_id === undefined
      ? Object.freeze({ scope: parsed.scope })
      : Object.freeze({ project_id: parsed.project_id, scope: parsed.scope });
    queries.set(snapshot.catalog_digest, query);
    if (queries.size > 128) {
      const oldest = queries.keys().next().value;
      if (oldest !== undefined) queries.delete(oldest);
    }
    return snapshot;
  };

  const port: UtilityConfigurationAgentCatalogPort = {
    capture,
    async currentDigest(expectedDigest: string, signal: AbortSignal) {
      const query = queries.get(expectedDigest);
      if (query === undefined) throw new Error("Utility configuration catalog query is unavailable");
      return (await capture(query, signal)).catalog_digest;
    },
    async learningScope(expectedDigest: string) {
      const query = queries.get(expectedDigest);
      if (query === undefined) throw new Error("Utility configuration catalog query is unavailable");
      const parsed = learningScopeSchema.parse({
        library_scope: query.scope,
        ...(query.project_id === undefined ? {} : { project_id: query.project_id }),
      });
      if (parsed.library_scope === "global") {
        return Object.freeze({ library_scope: "global" as const });
      }
      const projectId = projectIdSchema.parse(parsed.library_scope) as `project_${string}`;
      return Object.freeze({ library_scope: projectId, project_id: projectId });
    },
  };
  return Object.freeze(port);
}

export interface UtilityConfigurationAgentDependencies {
  readonly catalog: UtilityConfigurationAgentCatalogPort;
  readonly clock: AgentExecutionClock;
  readonly commands: readonly AgentCommandDefinition<unknown, unknown>[];
  readonly planner: AgentConfigurationPlanningPort;
  readonly registry: AgentCommandRegistry;
  readonly settlement: AgentRunSettlementPort;
  readonly skill: AgentCapabilityExecutionPolicyV1;
  readonly store: AgentRunStorePort;
}

export interface UtilityConfigurationAgent {
  propose(
    request: {
      readonly agent_session_id: string;
      readonly budget: BudgetPolicy;
      readonly goal: string;
      readonly project_id?: string;
      readonly scope: string;
    },
    options: { readonly signal: AbortSignal },
  ): Promise<AgentConfigurationPlanV1>;
  executeApproved(
    plan: AgentConfigurationPlanV1,
    approval: AgentApprovalGrantV1,
    options: { readonly signal: AbortSignal },
  ): Promise<AgentCapabilityRunResult>;
}

export function createUtilityConfigurationAgent(
  dependencies: UtilityConfigurationAgentDependencies,
): UtilityConfigurationAgent {
  const captured = captureDependencies(dependencies);
  const runner = new AgentCapabilityRunner({
    catalog: captured.catalog,
    clock: captured.clock,
    commands: captured.registry,
    settlement: captured.settlement,
    skill: captured.skill,
    store: captured.store,
  });
  const agent: UtilityConfigurationAgent = {
    async executeApproved(
      plan: AgentConfigurationPlanV1,
      approval: AgentApprovalGrantV1,
      options: { readonly signal: AbortSignal },
    ) {
      return runner.executeApproved(plan, approval, options);
    },
    async propose(
      rawRequest: {
        readonly agent_session_id: string;
        readonly budget: BudgetPolicy;
        readonly goal: string;
        readonly project_id?: string;
        readonly scope: string;
      },
      options: { readonly signal: AbortSignal },
    ) {
      if (options.signal.aborted) throw abortError();
      const request = proposalRequestSchema.parse(rawRequest);
      const catalog = agentConfigurationCatalogSnapshotSchema.parse(
        await captured.catalog.capture({
          ...(request.project_id === undefined ? {} : { project_id: request.project_id }),
          scope: request.scope,
        }, options.signal),
      );
      if (options.signal.aborted) throw abortError();
      const planningRequest = agentConfigurationPlanningRequestSchema.parse({
        agent_session_id: request.agent_session_id,
        budget: request.budget,
        catalog,
        commands: captured.commands.map((command) => ({
          command: { id: command.id, version: command.version },
          description: command.description,
          input_schema: portableJsonSchemaFromZod(command.inputSchema),
          side_effect: command.sideEffect,
        })),
        goal: request.goal,
        schema_version: 1,
      });
      const plan = await verifyAgentConfigurationPlanDigest(
        await captured.planner.propose(planningRequest, options),
      );
      if (
        plan.catalog_digest !== catalog.catalog_digest ||
        plan.goal !== request.goal ||
        JSON.stringify(plan.budget) !== JSON.stringify(request.budget)
      ) throw new Error("Agent configuration proposal drifted from the trusted request");
      if (plan.budget.max_tool_calls < plan.steps.length) {
        throw new Error("Agent configuration proposal has an insufficient tool budget");
      }
      for (const step of plan.steps) {
        const command = captured.commandMap.get(commandKey(step.command));
        if (command === undefined) throw new Error("Agent configuration proposal names an unavailable command");
        if (!command.inputSchema.safeParse(step.input).success) {
          throw new Error("Agent configuration proposal contains invalid command input");
        }
      }
      return plan;
    },
  };
  return Object.freeze(agent);
}

function captureDependencies(dependencies: UtilityConfigurationAgentDependencies): {
  readonly catalog: UtilityConfigurationAgentCatalogPort;
  readonly clock: AgentExecutionClock;
  readonly commandMap: ReadonlyMap<string, AgentCommandDefinition<unknown, unknown>>;
  readonly commands: readonly AgentCommandDefinition<unknown, unknown>[];
  readonly planner: AgentConfigurationPlanningPort;
  readonly registry: AgentCommandRegistry;
  readonly settlement: AgentRunSettlementPort;
  readonly skill: AgentCapabilityExecutionPolicyV1;
  readonly store: AgentRunStorePort;
} {
  if (
    dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies) ||
    Reflect.ownKeys(dependencies).some((key) =>
      key !== "catalog" && key !== "clock" && key !== "commands" && key !== "planner" &&
      key !== "registry" && key !== "settlement" && key !== "skill" && key !== "store"
    ) ||
    typeof dependencies.catalog?.capture !== "function" ||
    typeof dependencies.catalog?.currentDigest !== "function" ||
    typeof dependencies.catalog?.learningScope !== "function" ||
    typeof dependencies.clock?.now !== "function" ||
    !Array.isArray(dependencies.commands) || dependencies.commands.length === 0 ||
    typeof dependencies.planner?.propose !== "function" ||
    !(dependencies.registry instanceof AgentCommandRegistry)
  ) throw new Error("Utility ConfigurationAgent dependencies are invalid");
  const registryCommands = new Set(dependencies.registry.snapshot().map(commandKey));
  const allowed = new Set(dependencies.skill.allowed_commands.map(commandKey));
  const commandMap = new Map<string, AgentCommandDefinition<unknown, unknown>>();
  for (const command of dependencies.commands) {
    const key = commandKey(command);
    if (commandMap.has(key) || !registryCommands.has(key) || !allowed.has(key)) {
      throw new Error("Utility ConfigurationAgent command catalog is invalid");
    }
    commandMap.set(key, command);
  }
  if (allowed.size !== commandMap.size || [...allowed].some((key) => !commandMap.has(key))) {
    throw new Error("Utility ConfigurationAgent Skill command catalog is invalid");
  }
  return Object.freeze({
    catalog: Object.freeze({
      capture: dependencies.catalog.capture.bind(dependencies.catalog),
      currentDigest: dependencies.catalog.currentDigest.bind(dependencies.catalog),
      learningScope: dependencies.catalog.learningScope.bind(dependencies.catalog),
    }),
    clock: Object.freeze({ now: dependencies.clock.now.bind(dependencies.clock) }),
    commandMap,
    commands: Object.freeze([...dependencies.commands]),
    planner: Object.freeze({ propose: dependencies.planner.propose.bind(dependencies.planner) }),
    registry: dependencies.registry,
    settlement: dependencies.settlement,
    skill: dependencies.skill,
    store: captureAgentRunStore(dependencies.store),
  });
}

function commandKey(command: { readonly id: string; readonly version: string }): string {
  return `${command.id}@${command.version}`;
}

async function executeSafeRead(
  registry: AgentCommandRegistry,
  command: { readonly id: string; readonly version: "1.0.0" },
  input: Record<string, unknown>,
  signal: AbortSignal,
  index: number,
): Promise<unknown> {
  const identity = createHash("sha256")
    .update(`${commandKey(command)}:${index}:${JSON.stringify(input)}`, "utf8")
    .digest("hex");
  const taskId = `agtask_${identity.slice(0, 32)}`;
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: 5,
  };
  return registry.execute({
    command,
    command_id: `cmd_${identity.slice(32, 64)}`,
    input: input as never,
    schema_version: 1,
    task_id: taskId,
  }, {
    approval: {
      approval_id: "configuration-catalog-read",
      approved_commands: [command],
      budget,
      bundle_digest: "0".repeat(64),
    },
    autonomy: {
      allow_safe_local_reads: true,
      allow_safe_local_writes: false,
      max_parallel_workers: 1,
    },
    signal,
    task: {
      allocated_write_paths: [],
      allowed_commands: [command],
      depends_on: [],
      goal: "Read a bounded trusted configuration catalog snapshot.",
      id: taskId,
      max_retries: 0,
      max_turns: 1,
      required_artifact_kinds: [],
      skill: { id: "configuration-management", version: "1.0.0" },
      worker_role: "configuration-management-worker",
    },
  });
}

function plainRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Utility configuration catalog returned invalid data");
  }
  return value as Record<string, unknown>;
}

function outputArray(value: unknown, key: string): unknown[] {
  return arrayValue(plainRecord(value)[key]);
}

function arrayValue(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Utility configuration catalog returned invalid data");
  return value;
}

function compareId(key: string) {
  return (left: Record<string, unknown>, right: Record<string, unknown>): number =>
    String(left[key]).localeCompare(String(right[key]));
}

function abortError(): DOMException {
  return new DOMException("The Utility ConfigurationAgent proposal was aborted", "AbortError");
}
