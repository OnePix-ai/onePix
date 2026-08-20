import { toolReferenceSchema, type ContractVersion } from "@onepix/domain";
import type { JsonValue } from "@onepix/agent-contracts";
import { z, type ZodType } from "zod";

import {
  agentCommandRequestSchema,
  type AgentApprovalGrantV1,
  type AgentAutonomyPolicyV1,
  type AgentCommandRequestV1,
  type AgentTaskV1,
} from "./contracts.js";

const terminalCommandErrorMarker = Symbol("onepix.agent-terminal-command-error");

export class AgentTerminalCommandError extends Error {
  readonly [terminalCommandErrorMarker] = true;

  constructor() {
    super("Agent command reached a terminal execution boundary");
    this.name = "AgentTerminalCommandError";
  }
}

export function terminalAgentCommandError(error: unknown): AgentTerminalCommandError {
  if (isTerminalAgentCommandError(error)) return error;
  return new AgentTerminalCommandError();
}

export function isTerminalAgentCommandError(error: unknown): error is AgentTerminalCommandError {
  return error instanceof AgentTerminalCommandError && error[terminalCommandErrorMarker] === true;
}

export interface AgentCommandExecutionContext {
  readonly approval: AgentApprovalGrantV1;
  readonly autonomy: AgentAutonomyPolicyV1;
  readonly request: AgentCommandRequestV1;
  readonly signal: AbortSignal;
  readonly task: AgentTaskV1;
}

export type AgentCommandRunContext = Omit<AgentCommandExecutionContext, "request">;

export interface AgentCommandDefinition<I, O> {
  readonly approval: "always" | "conditional" | "never";
  readonly description: string;
  execute(input: I, context: AgentCommandExecutionContext): Promise<O>;
  readonly id: string;
  readonly idempotency: "keyed" | "safe";
  readonly inputSchema: ZodType<I>;
  readonly outputSchema: ZodType<O>;
  readonly sideEffect: "external-cost" | "local-read" | "local-write" | "none";
  readonly version: ContractVersion;
}

export interface AgentCommandMetadataV1 {
  readonly approval: "always" | "conditional" | "never";
  readonly description: string;
  readonly id: string;
  readonly idempotency: "keyed" | "safe";
  readonly side_effect: "external-cost" | "local-read" | "local-write" | "none";
  readonly version: ContractVersion;
}

type RegisteredDefinition = AgentCommandDefinition<unknown, unknown>;

export class AgentCommandRegistry {
  readonly #commands: ReadonlyMap<string, RegisteredDefinition>;
  readonly #keyedResults = new Map<
    string,
    { readonly fingerprint: string; readonly result: Promise<unknown> }
  >();

  constructor(definitions: readonly RegisteredDefinition[]) {
    const commands = new Map<string, RegisteredDefinition>();
    for (const rawDefinition of definitions) {
      const definition = validateDefinition(rawDefinition);
      const key = commandKey(definition);
      if (commands.has(key)) throw new Error("Duplicate Agent command registration");
      commands.set(key, definition);
    }
    this.#commands = commands;
  }

  snapshot(): readonly AgentCommandMetadataV1[] {
    return Object.freeze([...this.#commands.values()].map((command) => Object.freeze({
      approval: command.approval,
      description: command.description,
      id: command.id,
      idempotency: command.idempotency,
      side_effect: command.sideEffect,
      version: command.version,
    })).sort((left, right) =>
      left.id.localeCompare(right.id) || left.version.localeCompare(right.version)
    ));
  }

  validateInput(
    rawReference: { readonly id: string; readonly version: ContractVersion },
    input: unknown,
  ): JsonValue {
    const reference = toolReferenceSchema.parse(rawReference);
    const definition = this.#commands.get(commandKey(reference));
    if (definition === undefined) throw new Error("Unknown Agent command");
    const normalized = definition.inputSchema.parse(input);
    return deepFreeze(agentCommandRequestSchema.shape.input.parse(normalized));
  }

  async execute(rawRequest: AgentCommandRequestV1, context: AgentCommandRunContext): Promise<unknown> {
    const request = agentCommandRequestSchema.parse(rawRequest);
    if (request.task_id !== context.task.id) {
      throw new Error("Agent command task binding does not match the active worker");
    }
    const allowed = context.task.allowed_commands.some((command) =>
      command.id === request.command.id && command.version === request.command.version
    );
    if (!allowed) throw new Error("Agent command is not allowed by the worker Skill");
    const definition = this.#commands.get(commandKey(request.command));
    if (definition === undefined) throw new Error("Unknown Agent command");
    if (definition.idempotency === "keyed" && request.idempotency_key === undefined) {
      throw new Error("Agent command requires an idempotency key");
    }
    if (definition.idempotency === "safe" && request.idempotency_key !== undefined) {
      throw new Error("Safe Agent command cannot carry an idempotency key");
    }
    assertAutonomy(definition, context.autonomy);
    assertApproval(definition, request, context.approval);
    context.signal.throwIfAborted();
    const input = definition.inputSchema.parse(request.input);
    const execute = async (): Promise<unknown> => {
      const output = await definition.execute(input, Object.freeze({ ...context, request }));
      return definition.outputSchema.parse(output);
    };
    if (request.idempotency_key === undefined) return execute();
    const idempotencyKey = request.idempotency_key;
    const fingerprint = commandFingerprint(request, input);
    const existing = this.#keyedResults.get(idempotencyKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new Error("Agent idempotency key was reused for a different request");
      }
      return existing.result;
    }
    const result = execute();
    this.#keyedResults.set(idempotencyKey, { fingerprint, result });
    void result.catch((error: unknown) => {
      if (isTerminalAgentCommandError(error)) return;
      const cached = this.#keyedResults.get(idempotencyKey);
      if (cached?.result === result) this.#keyedResults.delete(idempotencyKey);
    });
    return result;
  }
}

function assertApproval(
  definition: RegisteredDefinition,
  request: AgentCommandRequestV1,
  approval: AgentApprovalGrantV1,
): void {
  if (definition.approval === "never") return;
  const approved = approval.approved_commands.some((command) =>
    command.id === request.command.id && command.version === request.command.version
  );
  if (!approved) throw new Error("Agent command is outside the approved command grant");
}

function assertAutonomy(
  definition: RegisteredDefinition,
  autonomy: AgentAutonomyPolicyV1,
): void {
  if (definition.sideEffect === "local-read" && !autonomy.allow_safe_local_reads) {
    throw new Error("Agent run does not allow safe local reads");
  }
  if (definition.sideEffect === "local-write" && !autonomy.allow_safe_local_writes) {
    throw new Error("Agent run does not allow safe local writes");
  }
}

function commandFingerprint(request: AgentCommandRequestV1, input: unknown): string {
  try {
    return JSON.stringify({ command: request.command, input, task_id: request.task_id });
  } catch {
    throw new Error("Agent keyed command input must be serializable");
  }
}

function commandKey(reference: { readonly id: string; readonly version: ContractVersion }): string {
  return `${reference.id}@${reference.version}`;
}

function validateDefinition(rawDefinition: RegisteredDefinition): RegisteredDefinition {
  if (rawDefinition === null || typeof rawDefinition !== "object" || Array.isArray(rawDefinition)) {
    throw new Error("Invalid Agent command definition");
  }
  const allowedKeys = new Set([
    "approval",
    "description",
    "execute",
    "id",
    "idempotency",
    "inputSchema",
    "outputSchema",
    "sideEffect",
    "version",
  ]);
  if (Reflect.ownKeys(rawDefinition).some((key) => typeof key !== "string" || !allowedKeys.has(key))) {
    throw new Error("Invalid Agent command definition");
  }
  const reference = toolReferenceSchema.parse({
    id: rawDefinition.id,
    version: rawDefinition.version,
  });
  if (
    typeof rawDefinition.execute !== "function" ||
    typeof rawDefinition.description !== "string" ||
    rawDefinition.description.length === 0 ||
    rawDefinition.description.length > 1_024 ||
    !(rawDefinition.inputSchema instanceof z.ZodType) ||
    !(rawDefinition.outputSchema instanceof z.ZodType) ||
    !["keyed", "safe"].includes(rawDefinition.idempotency) ||
    !["external-cost", "local-read", "local-write", "none"].includes(rawDefinition.sideEffect) ||
    !["always", "conditional", "never"].includes(rawDefinition.approval) ||
    (rawDefinition.sideEffect === "none" && rawDefinition.approval !== "never") ||
    (rawDefinition.sideEffect === "local-read" && rawDefinition.approval !== "never") ||
    (rawDefinition.sideEffect === "local-write" && rawDefinition.approval !== "conditional") ||
    (rawDefinition.sideEffect === "external-cost" && rawDefinition.approval !== "always")
  ) {
    throw new Error("Invalid Agent command definition");
  }
  return Object.freeze({ ...rawDefinition, id: reference.id, version: reference.version });
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}
