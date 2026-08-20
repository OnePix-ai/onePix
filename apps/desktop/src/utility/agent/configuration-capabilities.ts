import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { agentTraceSchema, type AgentTraceEventV1 } from "@onepix/agent-contracts";
import {
  adaptToolDefinitionsForAgent,
  AgentCommandRegistry,
  type AgentCommandDefinition,
  type AgentToolAdapterMonitor,
} from "@onepix/agent-execution";
import {
  libraryScopeSchema,
  managedKnowledgeCollectionSchema,
  managedKnowledgeDocumentSchema,
  managedMemoryRecordSchema,
  managedSkillRecordSchema,
  type LibraryMutationCommandV1,
  type LibraryMutationResultV1,
  type ManagedLibraryRecordV1,
} from "@onepix/library-management";
import {
  createConfigurationToolDefinitions,
  createLibraryToolDefinitions,
  ToolRegistry,
  type AgentConfigurationManagementPort,
  type AgentLibraryManagementPort,
  type AgentLibraryMutationInput,
  type AgentLibraryMutationOutput,
  type AnyToolDefinition,
  type ToolCancellationToken,
  type ToolTraceSink,
} from "@onepix/tools";
import type {
  ProjectId,
  RenderStyleCreateInputV1,
  RenderStyleRecordV1,
  RenderStyleRemoveInputV1,
  RenderStyleUpdateInputV1,
  TaskTemplateCreateInputV1,
  TaskTemplateRecordV1,
  TaskTemplateRemoveInputV1,
  TaskTemplateUpdateInputV1,
} from "@onepix/domain";
import { templateBundleRefSchema } from "@onepix/domain";

interface TaskTemplateServicePort {
  create(input: TaskTemplateCreateInputV1): Promise<TaskTemplateRecordV1>;
  list(projectId?: ProjectId): Promise<readonly TaskTemplateRecordV1[]>;
  remove(input: TaskTemplateRemoveInputV1): Promise<{ readonly removed: true }>;
  update(input: TaskTemplateUpdateInputV1): Promise<TaskTemplateRecordV1>;
}

interface RenderStyleServicePort {
  create(input: RenderStyleCreateInputV1): Promise<RenderStyleRecordV1>;
  list(): Promise<{
    readonly builtins: readonly {
      readonly agentMetadata: { readonly summary: string };
      readonly digest: string;
      readonly displayName: string;
      readonly id: string;
      readonly version: string;
    }[];
    readonly managed: readonly RenderStyleRecordV1[];
  }>;
  remove(input: RenderStyleRemoveInputV1): Promise<{ readonly removed: true }>;
  update(input: RenderStyleUpdateInputV1): Promise<RenderStyleRecordV1>;
}

interface LibraryServicePort {
  get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined>;
  list(): Promise<readonly ManagedLibraryRecordV1[]>;
  mutate(command: LibraryMutationCommandV1): Promise<LibraryMutationResultV1>;
}

export interface UtilityConfigurationCapabilitiesDependencies {
  readonly clock: { now(): Date };
  readonly library: LibraryServicePort;
  readonly monitor: AgentToolAdapterMonitor;
  readonly renderStyles: RenderStyleServicePort;
  readonly taskTemplates: TaskTemplateServicePort;
  readonly trace: ToolTraceSink;
}

export interface UtilityConfigurationCapabilities {
  readonly commandRegistry: AgentCommandRegistry;
  readonly commands: readonly AgentCommandDefinition<unknown, unknown>[];
  readonly configurationPort: AgentConfigurationManagementPort;
  readonly libraryPort: AgentLibraryManagementPort;
  readonly toolRegistry: ToolRegistry;
  readonly tools: readonly AnyToolDefinition[];
}

export class FileAgentTraceSink implements ToolTraceSink {
  readonly #path: string;

  constructor(agentRoot: string) {
    this.#path = join(agentRoot, "tool-traces.v1.jsonl");
  }

  async emit(value: AgentTraceEventV1): Promise<void> {
    const event = agentTraceSchema.parse(value);
    await mkdir(dirname(this.#path), { mode: 0o700, recursive: true });
    await appendFile(this.#path, `${JSON.stringify(event)}\n`, {
      encoding: "utf8",
      flag: "a",
      mode: 0o600,
    });
  }
}

export function createUtilityConfigurationCapabilities(
  dependencies: UtilityConfigurationCapabilitiesDependencies,
): UtilityConfigurationCapabilities {
  const configurationPort = createConfigurationPort(
    dependencies.taskTemplates,
    dependencies.renderStyles,
  );
  const libraryPort = createLibraryPort(dependencies.library, dependencies.clock);
  const tools = Object.freeze([
    ...createConfigurationToolDefinitions(configurationPort),
    ...createLibraryToolDefinitions(libraryPort),
  ]) as readonly AnyToolDefinition[];
  const toolRegistry = new ToolRegistry(tools);
  const commands = adaptToolDefinitionsForAgent(
    tools,
    captureTrace(dependencies.trace),
    dependencies.monitor,
  );
  const commandRegistry = new AgentCommandRegistry(commands);
  return Object.freeze({
    commandRegistry,
    commands,
    configurationPort,
    libraryPort,
    toolRegistry,
    tools,
  });
}

function createConfigurationPort(
  taskTemplates: TaskTemplateServicePort,
  renderStyles: RenderStyleServicePort,
): AgentConfigurationManagementPort {
  const port: AgentConfigurationManagementPort = {
    async createRenderStyle(input, cancellation) {
      return checked(cancellation, () => renderStyles.create(input));
    },
    async createTaskTemplate(input, cancellation) {
      return checked(cancellation, () => taskTemplates.create(input));
    },
    async listRenderStyles(cancellation) {
      const catalog = await checked(cancellation, () => renderStyles.list());
      return Object.freeze({
        builtins: Object.freeze(catalog.builtins.map((entry) => Object.freeze({
          bundle: templateBundleRefSchema.parse({
            digest: entry.digest,
            id: entry.id,
            version: entry.version,
          }),
          display_name: entry.displayName,
          summary: entry.agentMetadata.summary,
        }))),
        managed: catalog.managed,
      });
    },
    async listTaskTemplates(projectId, cancellation) {
      return checked(cancellation, () =>
        taskTemplates.list(projectId as ProjectId | undefined)
      );
    },
    async removeRenderStyle(input, cancellation) {
      return checked(cancellation, () => renderStyles.remove(input));
    },
    async removeTaskTemplate(input, cancellation) {
      return checked(cancellation, () => taskTemplates.remove(input));
    },
    async updateRenderStyle(input, cancellation) {
      return checked(cancellation, () => renderStyles.update(input));
    },
    async updateTaskTemplate(input, cancellation) {
      return checked(cancellation, () => taskTemplates.update(input));
    },
  };
  return Object.freeze(port);
}

async function checked<T>(
  cancellation: ToolCancellationToken,
  operation: () => Promise<T>,
): Promise<T> {
  cancellation.throwIfAborted();
  const result = await operation();
  cancellation.throwIfAborted();
  return result;
}

function createLibraryPort(
  service: LibraryServicePort,
  clock: { now(): Date },
): AgentLibraryManagementPort {
  const port: AgentLibraryManagementPort = {
    async list(input) {
      const records = await service.list();
      return Object.freeze(records
        .filter((record) =>
          agentLibraryKind(record) === input.kind && sameLibraryScope(record, input.scope)
        )
        .slice(0, input.limit)
        .map((record) => Object.freeze({
          id: record.id,
          kind: agentLibraryKind(record),
          revision: record.revision,
          status: record.status,
          updated_at: record.updated_at,
        })));
    },
    async mutate(input) {
      const result = input.operation === "draft-upsert"
        ? await service.mutate({
            actor: "agent",
            expected_revision: input.expected_revision,
            operation: "upsert",
            record: createAgentDraftRecord(
              input,
              await service.get(input.record_id),
              clock.now().toISOString(),
            ),
            record_id: input.record_id,
            schema_version: 1,
          })
        : await service.mutate({
            actor: "agent",
            expected_revision: input.expected_revision,
            operation: input.operation,
            record_id: input.record_id,
            schema_version: 1,
          });
      return agentLibraryMutationOutput(input.record_id, result);
    },
  };
  return Object.freeze(port);
}

function captureTrace(trace: ToolTraceSink): ToolTraceSink {
  const emit = trace.emit.bind(trace);
  return Object.freeze({
    async emit(event: AgentTraceEventV1) {
      await emit(event);
    },
  });
}

function sameLibraryScope(
  record: ManagedLibraryRecordV1,
  scope: Parameters<AgentLibraryManagementPort["list"]>[0]["scope"],
): boolean {
  return record.scope.kind === scope.kind && (
    scope.kind === "global" || (
      record.scope.kind === "project" && record.scope.project_id === scope.project_id
    )
  );
}

function agentLibraryKind(
  record: ManagedLibraryRecordV1,
): "knowledge" | "memory" | "skill" {
  if (record.kind === "memory" || record.kind === "skill") return record.kind;
  return "knowledge";
}

function createAgentDraftRecord(
  input: Extract<AgentLibraryMutationInput, { readonly operation: "draft-upsert" }>,
  current: ManagedLibraryRecordV1 | undefined,
  timestamp: string,
): ManagedLibraryRecordV1 {
  const kind = input.record.kind;
  const scope = libraryScopeSchema.parse(input.record.scope);
  const common = {
    created_at: current?.created_at ?? timestamp,
    id: input.record_id,
    origin: "agent-created" as const,
    revision: input.expected_revision ?? 0,
    schema_version: 1 as const,
    scope,
    updated_at: timestamp,
  };
  if (kind === "memory") {
    return managedMemoryRecordSchema.parse({
      ...common,
      content: input.record.content,
      kind,
      name: input.record.name,
      status: current?.kind === "memory" ? current.status : "active",
    });
  }
  if (kind === "knowledge-collection") {
    return managedKnowledgeCollectionSchema.parse({
      ...common,
      description: input.record.description,
      display_name: input.record.display_name,
      kind,
      status: "disabled",
      version: input.record.version,
    });
  }
  if (kind === "knowledge-document") {
    return managedKnowledgeDocumentSchema.parse({
      ...common,
      collection_id: input.record.collection_id,
      content: input.record.content,
      display_name: input.record.display_name,
      kind,
      status: "disabled",
    });
  }
  if (kind === "skill") {
    return managedSkillRecordSchema.parse({
      ...common,
      kind,
      manifest: input.record.manifest,
      status: "draft",
      validation_issues: [],
    });
  }
  throw new Error("Invalid Agent library draft");
}

function agentLibraryMutationOutput(
  recordId: string,
  result: LibraryMutationResultV1,
): AgentLibraryMutationOutput {
  if (result.status === "approval_required") {
    return Object.freeze({ approval_id: result.approval_id, status: result.status });
  }
  if (result.status === "applied" && result.record !== null) {
    return Object.freeze({
      record_id: result.record.id,
      revision: result.record.revision,
      status: result.status,
    });
  }
  return Object.freeze({
    record_id: recordId,
    status: result.status === "invalid" ? "invalid" as const : "conflict" as const,
  });
}
