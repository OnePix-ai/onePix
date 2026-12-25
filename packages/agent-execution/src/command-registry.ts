import { toolReferenceSchema, type ContractVersion } from "@onepix/domain";
import { portableJsonSchemaFromZod, portableJsonSchemaSchema, preflightSafeJsonValue, type CreationTurnV2, type JsonValue, type PortableJsonSchema } from "@onepix/agent-contracts";
import { z, type ZodType } from "zod";
import { CreationExecutionInputFailure } from "@onepix/agent-planning";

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

/** Trusted command-owner proof of rejection before any original effect reservation. */
export interface AgentCommandPreflightRejection {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

export interface AgentCommandDefinition<I, O> {
  readonly approval: "always" | "conditional" | "never";
  readonly description: string;
  execute(input: I, context: AgentCommandExecutionContext): Promise<O>;
  readonly id: string;
  readonly idempotency: "keyed" | "safe";
  readonly inputSchema: ZodType<I>;
  /** Model-facing structure for guarded parsers whose Zod input is unknown. */
  readonly inputJsonSchema?: PortableJsonSchema;
  readonly outputSchema: ZodType<O>;
  /** Synchronous owner-contract classification after output validation. Never infer
   * status from arbitrary content; explicit non-success original outcomes stay intact. */
  outcomeStatus?(output:O):AgentCommandReconciliation["status"];
  readonly sideEffect: "auxiliary" | "compute" | "external-cost" | "research" | "local-read" | "local-write" | "none";
  readonly version: ContractVersion;
  /** Read-only, also on recovery. Missing/unreadable receipts alone are not proof of rejection. */
  preflight?(input: I, context: AgentCommandExecutionContext, recovering: boolean): Promise<AgentCommandPreflightRejection | undefined>;
  /** Read only the original durable receipt; absence must never execute or repair. */
  lookup?(input: I, context: AgentCommandExecutionContext): Promise<AgentCommandReconciliation | undefined>;
  /** Trusted owner may seal only a proven pre-reservation rejection of this original
   * operation. May persist failure evidence, never reserve or execute target effects. */
  settlePreflight?(input:I,context:AgentCommandExecutionContext):Promise<AgentCommandPreflightRejection|undefined>;
  /** Owner must persist keyed receipts and reconcile without blind resubmission. */
  reconcile?(input: I, context: AgentCommandExecutionContext): Promise<AgentCommandReconciliation>;
}

export interface AgentCommandReconciliation {
  readonly status: "succeeded" | "failed" | "running" | "unknown";
  readonly output: unknown;
}

export interface AgentCommandMetadataV1 {
  readonly has_read_only_lookup?: true;
  readonly approval: "always" | "conditional" | "never";
  readonly description: string;
  readonly id: string;
  readonly idempotency: "keyed" | "safe";
  readonly side_effect: "auxiliary" | "compute" | "external-cost" | "research" | "local-read" | "local-write" | "none";
  readonly version: ContractVersion;
}

type RegisteredDefinition = AgentCommandDefinition<unknown, unknown>;

export class AgentCommandRegistry {
  readonly #commands: ReadonlyMap<string, RegisteredDefinition>;
  readonly #descriptorSchemas = new Map<string, {schema: PortableJsonSchema;bytes: number}>();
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
      ...(command.lookup ? { has_read_only_lookup: true as const } : {}),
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

  creationDescriptors(allowed: readonly { id: string; version: ContractVersion }[], options: {defer_large_schemas?:boolean;inline_schema_budget_bytes?:number} = {}): CreationTurnV2["tools"] {
    const commands=[...this.#commands.values()].filter(command=>allowed.some(ref=>ref.id===command.id&&ref.version===command.version));
    // Without the allowed bootstrap command every original input contract stays complete.
    const progressive=options.defer_large_schemas===true&&commands.some(command=>command.id==="creation.tools.describe");
    const ceiling=options.inline_schema_budget_bytes??16*1024;
    if(progressive&&(!Number.isSafeInteger(ceiling)||ceiling<0||ceiling>16*1024))throw Error("creation_schema_budget_invalid");
    const schemas=new Map(commands.map(command=>{
      const key=commandKey(command);let cached=this.#descriptorSchemas.get(key);
      if(!cached){const schema=command.inputJsonSchema??portableJsonSchemaFromZod(command.inputSchema,{reuseDefinitions:true});cached={schema,bytes:new TextEncoder().encode(JSON.stringify(schema)).byteLength};this.#descriptorSchemas.set(key,cached);}
      return [key,cached] as const;
    }));
    const inline=new Set(commands.filter(command=>command.id==="creation.tools.describe").map(command=>commandKey(command)));
    let remaining=Math.max(0,ceiling-[...inline].reduce((sum,key)=>sum+schemas.get(key)!.bytes,0));
    // Stable selection avoids registration order starving a last-registered bootstrap.
    for(const command of [...commands].sort((left,right)=>commandKey(left).localeCompare(commandKey(right)))){
      const key=commandKey(command),bytes=schemas.get(key)!.bytes;
      if(!inline.has(key)&&bytes<=2048&&bytes<=remaining){inline.add(key);remaining-=bytes;}
    }
    return commands.map(command=>{
      const key=commandKey(command),deferred=progressive&&!inline.has(key);
      return deepFreeze({tool:{id:command.id,version:command.version},description:command.description,side_effect:command.sideEffect,
        ...(deferred?{schema_state:"deferred" as const}:{}),input_schema:deferred?{type:"object",description:"Input schema deferred. Request creation.tools.describe for this exact tool before forming inputs. For pipeline.execute select one pipeline_kind; for resources.author select one resource_kind."}:schemas.get(key)!.schema});
    });
  }

  validateInput(
    rawReference: { readonly id: string; readonly version: ContractVersion },
    input: unknown,
  ): JsonValue {
    const reference = toolReferenceSchema.parse(rawReference);
    const definition = this.#commands.get(commandKey(reference));
    if (definition === undefined) throw new Error("Unknown Agent command");
    const parsed = definition.inputSchema.safeParse(input);
    if (!parsed.success) throw CreationExecutionInputFailure.fromZod(parsed.error);
    return deepFreeze(agentCommandRequestSchema.shape.input.parse(parsed.data));
  }

  authorize(rawRequest: AgentCommandRequestV1, context: AgentCommandRunContext): AgentCommandRequestV1 {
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
    this.validateInput(request.command, request.input);
    return request;
  }

  async lookupCreation(raw: AgentCommandRequestV1, context: AgentCommandRunContext): Promise<AgentCommandReconciliation | undefined> {
    const request = this.authorize(raw, context);
    const definition = this.#commands.get(commandKey(request.command))!;
    const rejected=await this.preflightCreation(definition,request,context,true);
    if(rejected)return rejected;
    if (!definition.lookup) return undefined;
    const result = await definition.lookup(definition.inputSchema.parse(request.input), { ...context, request });
    context.signal.throwIfAborted();
    if (result === undefined) return undefined;
    const safe = preflightSafeJsonValue(result, { maxSerializedBytes: 256 * 1024, maxStringBytes: 256 * 1024, maxArrayItems: 4096, maxObjectKeys: 2048, maxDepth: 64, maxNodes: 65536 });
    if (!safe.ok) throw Error("Invalid original command receipt");
    const parsed = z.object({ status: z.enum(["succeeded", "failed", "running", "unknown"]), output: z.unknown() }).strict().parse(safe.value);
    return this.observeOutcome(definition,parsed);
  }

  async executeCreation(raw: AgentCommandRequestV1, context: AgentCommandRunContext, recovering: boolean): Promise<AgentCommandReconciliation> {
    const request = this.authorize(raw, context);
    const definition = this.#commands.get(commandKey(request.command))!;
    if (definition.sideEffect === "external-cost") throw new Error("creation_operation_required");
    const rejected=await this.preflightCreation(definition,request,context,recovering);
    if(rejected)return rejected;
    if (definition.sideEffect === "local-write" || definition.idempotency === "keyed") {
      if (!definition.reconcile || definition.idempotency !== "keyed") throw new Error("durable_reconciliation_required");
      if (recovering || definition.sideEffect === "research") {
        try {
          const outcome = await definition.reconcile(definition.inputSchema.parse(request.input), { ...context, request });
          return this.observeOutcome(definition,outcome);
        } catch { return { status: "unknown", output: { reason: "durable_reconciliation_unknown" } }; }
      }
    }
    try {
      const outcome=this.observeOutcome(definition,{status:"succeeded",output:await this.execute(request,context)});
      if(outcome.status==="unknown"&&definition.idempotency==="keyed"){
        try{const receipt=await this.lookupCreation(request,context);if(receipt&&receipt.status!=="unknown")return receipt;}catch{/* Original uncertainty cannot be repaired by a read. */}
      }
      return outcome;
    }
    catch (error) {
      if (definition.idempotency === "keyed") {
        // A lost response is not a lost outcome. Only inspect the original receipt;
        // never reconcile by dispatching or execute the effect again here.
        try { const outcome = await this.lookupCreation(request, context); if (outcome) return outcome; } catch { /* unreadable evidence remains uncertain */ }
        return { status: "unknown", output: { reason: "durable_command_reply_unknown" } };
      }
      throw error;
    }
  }

  private observeOutcome(definition:RegisteredDefinition,outcome:AgentCommandReconciliation):AgentCommandReconciliation{
    const status=z.enum(["succeeded","failed","running","unknown"]).parse(outcome.status);
    if(status!=="succeeded")return outcome;
    const output=definition.outputSchema.parse(outcome.output);
    return{status:z.enum(["succeeded","failed","running","unknown"]).parse(definition.outcomeStatus?.(output)??"succeeded"),output};
  }

  async settlePreflightCreation(raw:AgentCommandRequestV1,context:AgentCommandRunContext):Promise<AgentCommandReconciliation|undefined>{
    const request=this.authorize(raw,context),definition=this.#commands.get(commandKey(request.command))!;
    if(definition.idempotency!=="keyed"||definition.sideEffect!=="local-write"||!definition.settlePreflight)return undefined;
    const rejection=await definition.settlePreflight(definition.inputSchema.parse(request.input),{...context,request});
    context.signal.throwIfAborted();
    if(!rejection)return undefined;
    const proof=z.object({code:z.string().min(1).max(128),message:z.string().min(1).max(2048),retryable:z.boolean()}).strict().parse(rejection);
    return{status:"failed",output:{...proof,reason:proof.code,applied:false,phase:"preflight"}};
  }

  private async preflightCreation(definition:RegisteredDefinition,request:AgentCommandRequestV1,context:AgentCommandRunContext,recovering:boolean):Promise<AgentCommandReconciliation|undefined>{
    const rejection = await definition.preflight?.(definition.inputSchema.parse(request.input), {...context,request}, recovering);
    if (rejection !== undefined) {
      const proof = z.object({code:z.string().min(1).max(128),message:z.string().min(1).max(2048),retryable:z.boolean()}).strict().parse(rejection);
      return {status:"failed",output:{...proof,reason:proof.code,applied:false,phase:"preflight"}};
    }
    return undefined;
  }

  async execute(rawRequest: AgentCommandRequestV1, context: AgentCommandRunContext): Promise<unknown> {
    const request = this.authorize(rawRequest, context);
    const definition = this.#commands.get(commandKey(request.command))!;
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
    "inputJsonSchema",
    "outputSchema",
    "outcomeStatus",
    "reconcile",
    "lookup",
    "preflight",
    "settlePreflight",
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
    (rawDefinition.lookup !== undefined && typeof rawDefinition.lookup !== "function") ||
    (rawDefinition.reconcile !== undefined && typeof rawDefinition.reconcile !== "function") ||
    (rawDefinition.preflight !== undefined && typeof rawDefinition.preflight !== "function") ||
    (rawDefinition.outcomeStatus !== undefined && typeof rawDefinition.outcomeStatus !== "function") ||
    (rawDefinition.settlePreflight !== undefined && (typeof rawDefinition.settlePreflight !== "function" || rawDefinition.idempotency !== "keyed" || rawDefinition.sideEffect !== "local-write" || !rawDefinition.lookup)) ||
    typeof rawDefinition.description !== "string" ||
    rawDefinition.description.length === 0 ||
    rawDefinition.description.length > 1_024 ||
    !(rawDefinition.inputSchema instanceof z.ZodType) ||
    !(rawDefinition.outputSchema instanceof z.ZodType) ||
    !["keyed", "safe"].includes(rawDefinition.idempotency) ||
    !["auxiliary", "compute", "external-cost", "research", "local-read", "local-write", "none"].includes(rawDefinition.sideEffect) ||
    !["always", "conditional", "never"].includes(rawDefinition.approval) ||
    (rawDefinition.sideEffect === "none" && rawDefinition.approval !== "never") ||
    (rawDefinition.sideEffect === "local-read" && rawDefinition.approval !== "never") ||
    (rawDefinition.sideEffect === "local-write" && rawDefinition.approval !== "conditional") ||
    (rawDefinition.sideEffect === "external-cost" && rawDefinition.approval !== "always") ||
    ((rawDefinition.sideEffect === "compute" || rawDefinition.sideEffect === "auxiliary") &&
      (rawDefinition.approval !== "conditional" || rawDefinition.idempotency !== "keyed" || !rawDefinition.lookup || !rawDefinition.reconcile)) ||
    (rawDefinition.sideEffect === "research" && (rawDefinition.approval !== "conditional" || rawDefinition.idempotency !== "keyed" || !rawDefinition.lookup || !rawDefinition.reconcile))
  ) {
    throw new Error("Invalid Agent command definition");
  }
  return Object.freeze({ ...rawDefinition, id: reference.id, version: reference.version,
    ...(rawDefinition.inputJsonSchema === undefined ? {} : { inputJsonSchema: portableJsonSchemaSchema.parse(rawDefinition.inputJsonSchema) }),
  });
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}
