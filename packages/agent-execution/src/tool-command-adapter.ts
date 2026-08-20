import { agentTraceSchema, type AgentTraceEventV1 } from "@onepix/agent-contracts";
import { taskIdSchema, toolReferenceSchema, type TaskId } from "@onepix/domain";
import {
  createToolBudgetAccount,
  validateToolDefinition,
  type RegisteredToolDefinition,
  type ToolBudgetAccount,
  type ToolCancellationToken,
  type ToolContext,
  type ToolDefinition,
  type ToolSchema,
  type ToolTraceEmitter,
  type ToolTraceSink,
} from "@onepix/tools";
import { z, type ZodType } from "zod";

import {
  terminalAgentCommandError,
  type AgentCommandDefinition,
  type AgentCommandExecutionContext,
} from "./command-registry.js";

const emptyArtifactReferences: ToolContext["artifactReferences"] = Object.freeze([]);
const emptyUseCases: ToolContext["useCases"] = Object.freeze({});
const zeroBudgetConsumption: ToolContext["budgetConsumption"] = Object.freeze({
  approval_requests: 0,
  cost_microunits: 0,
  time_ms: 0,
  tool_calls: 1,
});

const commandIdSchema = z.string().regex(/^cmd_[a-f0-9]{32}$/u);
const monitorEventSchema = z.object({
  code: z.literal("tool_trace_delivery_failed"),
  command_id: commandIdSchema,
  pipeline_task_id: taskIdSchema,
  tool: toolReferenceSchema,
}).strict();

export type AgentToolAdapterMonitorEvent = z.infer<typeof monitorEventSchema>;

export interface AgentToolAdapterMonitor {
  report(event: AgentToolAdapterMonitorEvent): Promise<void>;
}

/**
 * Adapts closed Tool definitions into the narrower Agent command boundary.
 *
 * Trace failures are reported to the captured monitor and then converted to a
 * terminal error. The Agent command registry retains terminal keyed outcomes,
 * so a failure after a possible mutation cannot replay that mutation.
 */
export function adaptToolDefinitionsForAgent(
  definitions: readonly ToolDefinition<unknown, unknown>[],
  traceValue: ToolTraceSink,
  monitorValue: AgentToolAdapterMonitor,
): readonly AgentCommandDefinition<unknown, unknown>[] {
  const trace = captureTraceSink(traceValue);
  const monitor = captureMonitor(monitorValue);
  const budgetAccounts = new Map<string, ToolBudgetAccount>();
  const adapted = definitions.map((definition) =>
    adaptDefinition(validateToolDefinition(definition), trace, monitor, budgetAccounts)
  );
  return Object.freeze(adapted);
}

function adaptDefinition(
  definition: RegisteredToolDefinition<unknown, unknown>,
  trace: ToolTraceSink,
  monitor: AgentToolAdapterMonitor,
  budgetAccounts: Map<string, ToolBudgetAccount>,
): AgentCommandDefinition<unknown, unknown> {
  if (definition.idempotency === "unsafe") {
    throw new Error("Unsafe Tool idempotency is not supported by Agent commands");
  }
  const command: AgentCommandDefinition<unknown, unknown> = {
    approval: definition.approval,
    description: `Run Tool ${definition.id}.`,
    async execute(input, agentContext) {
      try {
        const cancellation = cancellationFor(agentContext.signal);
        cancellation.throwIfAborted();
        const parsedInput = definition.inputSchema.parse(input);
        const pipelineTaskId = pipelineTaskIdFor(agentContext);
        const budget = budgetAccountFor(agentContext, budgetAccounts);
        const toolContext: ToolContext = Object.freeze({
          artifactReferences: emptyArtifactReferences,
          budget,
          budgetConsumption: zeroBudgetConsumption,
          cancellation,
          pipelineTaskId,
          trace: traceEmitterFor(trace, monitor, definition, agentContext, pipelineTaskId),
          useCases: emptyUseCases,
        });
        const output = await definition.execute(parsedInput, toolContext);
        const parsedOutput = definition.outputSchema.parse(output);
        if (definition.trace === "input") {
          await emitTrace(trace, monitor, definition, agentContext, pipelineTaskId, parsedInput);
        }
        return parsedOutput;
      } catch (error) {
        throw terminalAgentCommandError(error);
      }
    },
    id: definition.id,
    idempotency: definition.idempotency,
    inputSchema: registeredSchema(definition.inputSchema),
    outputSchema: registeredOutputSchema(definition.outputSchema),
    sideEffect: definition.sideEffect,
    version: definition.version,
  };
  return Object.freeze(command);
}

function registeredSchema<T>(schema: ToolSchema<T>): ZodType<T> {
  return z.unknown().transform((value) => schema.parse(value)) as ZodType<T>;
}

function registeredOutputSchema<T>(schema: ToolSchema<T>): ZodType<T> {
  return z.unknown().transform((value) => {
    try {
      return schema.parse(value);
    } catch (error) {
      throw terminalAgentCommandError(error);
    }
  }) as ZodType<T>;
}

function cancellationFor(signal: AbortSignal): ToolCancellationToken {
  return Object.freeze({
    get aborted() {
      return signal.aborted;
    },
    throwIfAborted() {
      if (signal.aborted) throw new Error("Agent command execution was cancelled");
    },
  });
}

function pipelineTaskIdFor(context: AgentCommandExecutionContext): TaskId {
  return taskIdSchema.parse(`agent_${context.task.id}`) as TaskId;
}

function budgetAccountFor(
  context: AgentCommandExecutionContext,
  accounts: Map<string, ToolBudgetAccount>,
): ToolBudgetAccount {
  const taskIdentity = context.task.id;
  const existing = accounts.get(taskIdentity);
  if (existing !== undefined) return existing;
  const account = createToolBudgetAccount({ account_id: `agent-command-${taskIdentity}` });
  accounts.set(taskIdentity, account);
  return account;
}

function traceEmitterFor(
  trace: ToolTraceSink,
  monitor: AgentToolAdapterMonitor,
  definition: RegisteredToolDefinition<unknown, unknown>,
  context: AgentCommandExecutionContext,
  pipelineTaskId: TaskId,
): ToolTraceEmitter {
  return Object.freeze({
    async emit(argumentsValue: Readonly<Record<string, unknown>>) {
      await emitTrace(trace, monitor, definition, context, pipelineTaskId, argumentsValue);
    },
  });
}

async function emitTrace(
  trace: ToolTraceSink,
  monitor: AgentToolAdapterMonitor,
  definition: RegisteredToolDefinition<unknown, unknown>,
  context: AgentCommandExecutionContext,
  pipelineTaskId: TaskId,
  argumentsValue: unknown,
): Promise<void> {
  try {
    const event: AgentTraceEventV1 = agentTraceSchema.parse({
      approval: { approval_id: context.approval.approval_id, decision: "approved" },
      arguments: argumentsValue,
      budget_consumption: zeroBudgetConsumption,
      model: {
        id: "agent-command-adapter",
        prompt_hash: "0".repeat(64),
        prompt_version: "1.0.0",
      },
      pipeline_task_id: pipelineTaskId,
      schema_version: 1,
      skill: context.task.skill,
      tool: { id: definition.id, version: definition.version },
    });
    await trace.emit(event);
  } catch {
    try {
      await monitor.report(monitorEventSchema.parse({
        code: "tool_trace_delivery_failed",
        command_id: context.request.command_id,
        pipeline_task_id: pipelineTaskId,
        tool: { id: definition.id, version: definition.version },
      }));
    } catch {
      // The monitor owner's process logger is the last-resort audit boundary.
    }
    throw terminalAgentCommandError(undefined);
  }
}

function captureTraceSink(value: ToolTraceSink): ToolTraceSink {
  const emit = captureCallable(value, "emit", "Invalid Agent Tool adapter trace sink");
  return Object.freeze({
    async emit(event: AgentTraceEventV1) {
      await Reflect.apply(emit, undefined, [event]);
    },
  });
}

function captureMonitor(value: AgentToolAdapterMonitor): AgentToolAdapterMonitor {
  const report = captureCallable(value, "report", "Invalid Agent Tool adapter monitor");
  return Object.freeze({
    async report(event: AgentToolAdapterMonitorEvent) {
      await Reflect.apply(report, undefined, [monitorEventSchema.parse(event)]);
    },
  });
}

function captureCallable(value: unknown, key: string, message: string): (...argumentsValue: unknown[]) => unknown {
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new Error(message);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 1 || keys[0] !== key) throw new Error(message);
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor) || typeof descriptor.value !== "function") {
    throw new Error(message);
  }
  return descriptor.value as (...argumentsValue: unknown[]) => unknown;
}
