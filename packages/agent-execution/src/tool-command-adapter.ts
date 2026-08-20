import { agentTraceSchema, type AgentTraceEventV1 } from "@onepix/agent-contracts";
import { taskIdSchema, type TaskId } from "@onepix/domain";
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

import type { AgentCommandDefinition, AgentCommandExecutionContext } from "./command-registry.js";

const emptyArtifactReferences: ToolContext["artifactReferences"] = Object.freeze([]);
const emptyUseCases: ToolContext["useCases"] = Object.freeze({});
const zeroBudgetConsumption: ToolContext["budgetConsumption"] = Object.freeze({
  approval_requests: 0,
  cost_microunits: 0,
  time_ms: 0,
  tool_calls: 0,
});

/**
 * Adapts closed Tool definitions into the narrower Agent command boundary.
 *
 * Tool context trace writes are observational. Once a keyed Tool has completed
 * its mutation, a trace-sink failure is deliberately ignored so the Agent
 * command registry can retain the successful keyed result and retries cannot
 * replay that mutation.
 */
export function adaptToolDefinitionsForAgent(
  definitions: readonly ToolDefinition<unknown, unknown>[],
  trace: ToolTraceSink,
): readonly AgentCommandDefinition<unknown, unknown>[] {
  const budgetAccounts = new Map<string, ToolBudgetAccount>();
  const adapted = definitions.map((definition) =>
    adaptDefinition(validateToolDefinition(definition), trace, budgetAccounts)
  );
  return Object.freeze(adapted);
}

function adaptDefinition(
  definition: RegisteredToolDefinition<unknown, unknown>,
  trace: ToolTraceSink,
  budgetAccounts: Map<string, ToolBudgetAccount>,
): AgentCommandDefinition<unknown, unknown> {
  if (definition.idempotency === "unsafe") {
    throw new Error("Unsafe Tool idempotency is not supported by Agent commands");
  }
  const command: AgentCommandDefinition<unknown, unknown> = {
    approval: definition.approval,
    description: `Run Tool ${definition.id}.`,
    async execute(input, agentContext) {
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
        trace: traceEmitterFor(trace, definition, agentContext),
        useCases: emptyUseCases,
      });
      const output = await definition.execute(parsedInput, toolContext);
      return definition.outputSchema.parse(output);
    },
    id: definition.id,
    idempotency: definition.idempotency,
    inputSchema: registeredSchema(definition.inputSchema),
    outputSchema: registeredSchema(definition.outputSchema),
    sideEffect: definition.sideEffect,
    version: definition.version,
  };
  return Object.freeze(command);
}

function registeredSchema<T>(schema: ToolSchema<T>): ZodType<T> {
  return z.unknown().transform((value) => schema.parse(value)) as ZodType<T>;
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
  definition: RegisteredToolDefinition<unknown, unknown>,
  context: AgentCommandExecutionContext,
): ToolTraceEmitter {
  return Object.freeze({
    async emit(argumentsValue: Readonly<Record<string, unknown>>) {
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
          pipeline_task_id: context.task.id,
          schema_version: 1,
          skill: context.task.skill,
          tool: { id: definition.id, version: definition.version },
        });
        await trace.emit(event);
      } catch {
        // Trace persistence is observational; see adaptToolDefinitionsForAgent.
      }
    },
  });
}
