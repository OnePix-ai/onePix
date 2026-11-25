import {
  Usage,
  type AgentInputItem,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type StreamEvent,
} from "@openai/agents";
import {
  AgentPlanningFailure,
  measurePromptContext, resolveAgentContextBudget, type ContextBudgetV1, type ContextMeasurementV1,
  agentManagedToolsSchema,
  type AgentManagedToolsV1,
} from "@onepix/agent-contracts";
import {
  ProviderOperationError,
  generationCapabilitySelectionSchema,
  managedTextGenerationRequestSchema,
  managedTextGenerationResultSchema,
  strictJsonValueSchema,
  textGenerationImageRequestSchema,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  textGenerationOutputDiagnosticV1Schema,
  type TextGenerationOutputDiagnosticV1,
  textGenerationStreamEventSchema,
  type ManagedTextGenerationPort,
  type GenerationResourceRef,
  type ManagedToolTraceEntry,
  type StrictJsonValue,
  type TextGenerationPort,
  type TextGenerationRequest,
} from "@onepix/model-ports";

const MAX_OUTPUT_TOKENS = 32_768;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const textEncoder = new TextEncoder();

function invalidOutputFailure(
  config: ParsedModelBridgeConfig,
  correlation_id: string,
  outputDiagnostic?: TextGenerationOutputDiagnosticV1,
): ProviderOperationError {
  return new ProviderOperationError({
    adapter: { id: "onepix.agent-model-bridge", version: "1.0.0" },
    code: "OUTPUT_INVALID", correlation_id, detail: "The received model response does not satisfy the expected JSON output contract.",
    phase: "decode", provider_id: config.provider_id, retryable: false,
    ...(outputDiagnostic ? { output_diagnostic: outputDiagnostic } : {}),
  });
}

function copyOutputDiagnostic(value: unknown): TextGenerationOutputDiagnosticV1 | undefined {
  const parsed = textGenerationOutputDiagnosticV1Schema.safeParse(value);
  if (!parsed.success) return undefined;
  if (parsed.data.reported_tokens) Object.freeze(parsed.data.reported_tokens);
  return Object.freeze(parsed.data);
}

function rejectedOutputDiagnostic(value: unknown, maxOutputTokens: number): TextGenerationOutputDiagnosticV1 {
  const observed = copyOutputDiagnostic(value);
  return textGenerationOutputDiagnosticV1Schema.parse({
    ...observed,
    schema_version: 1,
    boundary: "schema",
    classification: "schema_rejected",
    completion_reason: observed?.completion_reason ?? "unknown",
    requested_output_tokens: maxOutputTokens,
  });
}

export interface ModelBridgeConfig {
  readonly context_window_tokens?: number;
  readonly reasoning?: TextGenerationRequest["reasoning"];
  readonly managed_text_generation?: ManagedTextGenerationPort | undefined;
  readonly max_output_tokens: number;
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly text_generation: TextGenerationPort;
}

interface ParsedModelBridgeConfig extends ModelBridgeConfig {
  readonly context_budget: ContextBudgetV1;
  readonly max_output_tokens: number;
}

interface ParsedManagedTools {
  readonly max_calls: number;
  readonly tools: readonly AgentManagedToolsV1["tools"][number][];
}

function abortError(): DOMException {
  return new DOMException("The Agent model request was aborted", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function parseConfig(value: ModelBridgeConfig): ParsedModelBridgeConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("agent_model_bridge_config_invalid");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors).sort();
  const allowed = new Set([
    "managed_text_generation",
    "reasoning",
    "context_window_tokens",
    "max_output_tokens",
    "model_id",
    "profile_id",
    "provider_id",
    "text_generation",
  ]);
  if (
    ![
      "max_output_tokens",
      "model_id",
      "profile_id",
      "provider_id",
      "text_generation",
    ].every((key) => keys.includes(key)) ||
    keys.some((key) => !allowed.has(key)) ||
    Object.values(descriptors).some((descriptor) => !("value" in descriptor))
  ) {
    throw new Error("agent_model_bridge_config_invalid");
  }
  const selection = generationCapabilitySelectionSchema.safeParse({
    model_id: value.model_id,
    profile_id: value.profile_id,
    provider_id: value.provider_id,
  });
  if (
    !selection.success ||
    typeof value.text_generation?.generate !== "function" ||
    (value.managed_text_generation !== undefined &&
      (typeof value.managed_text_generation.generate !== "function" ||
        typeof value.managed_text_generation.generateManaged !== "function")) ||
    !Number.isSafeInteger(value.max_output_tokens) ||
    value.max_output_tokens <= 0
  ) {
    throw new Error("agent_model_bridge_config_invalid");
  }
  let context_budget: ContextBudgetV1;
  try {
    context_budget = resolveAgentContextBudget(value.max_output_tokens, value.context_window_tokens);
  } catch {
    throw new Error("agent_model_bridge_config_invalid");
  }
  const reasoning = textGenerationRequestSchema.shape.reasoning.safeParse(value.reasoning);
  if (!reasoning.success) throw new Error("agent_model_bridge_config_invalid");
  return Object.freeze({
    context_budget,
    ...(reasoning.data ? { reasoning: reasoning.data } : {}),
    ...(value.managed_text_generation === undefined
      ? {}
      : { managed_text_generation: value.managed_text_generation }),
    max_output_tokens: context_budget.max_output_tokens,
    model_id: selection.data.model_id,
    profile_id: selection.data.profile_id,
    provider_id: selection.data.provider_id,
    text_generation: value.text_generation,
  });
}

function assertNoAuthorityBearingRequestFields(request: ModelRequest): void {
  if (request.tools.length > 0) {
    throw new Error("agent_tools_unsupported");
  }
  if (request.handoffs.length > 0) {
    throw new Error("agent_handoffs_unsupported");
  }
  if (
    request.previousResponseId !== undefined ||
    request.conversationId !== undefined ||
    request.prompt !== undefined
  ) {
    throw new Error("agent_stateful_request_unsupported");
  }
  if (request.modelSettings.providerData !== undefined) {
    throw new Error("agent_provider_data_unsupported");
  }
  if (request.outputType === "text" || request.outputType.type !== "json_schema") {
    throw new Error("agent_output_type_unsupported");
  }
}

function textFromContent(
  content: unknown,
  textType: "input_text" | "output_text",
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("agent_input_unsupported");
  }
  const parts: string[] = [];
  for (const item of content) {
    if (
      item === null ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      (item as { type?: unknown }).type !== textType ||
      typeof (item as { text?: unknown }).text !== "string"
    ) {
      throw new Error("agent_input_unsupported");
    }
    parts.push((item as { text: string }).text);
  }
  return parts.join("\n");
}

function textFromInputItem(item: AgentInputItem): string {
  if (item.type !== undefined && item.type !== "message") {
    throw new Error("agent_input_unsupported");
  }
  if (item.providerData !== undefined) {
    throw new Error("agent_provider_data_unsupported");
  }
  if (item.role === "system") {
    return `[SYSTEM]\n${item.content}`;
  }
  if (item.role === "user") {
    return `[USER]\n${textFromContent(item.content, "input_text")}`;
  }
  if (item.role === "assistant" && item.status === "completed") {
    return `[ASSISTANT]\n${textFromContent(item.content, "output_text")}`;
  }
  throw new Error("agent_input_unsupported");
}

function buildPrompt(request: Pick<ModelRequest, "input" | "systemInstructions" | "outputType">): string {
  const parts: string[] = [];
  if (request.systemInstructions !== undefined) {
    parts.push(`[SYSTEM_INSTRUCTIONS]\n${request.systemInstructions}`);
  }
  if (typeof request.input === "string") {
    parts.push(`[USER]\n${request.input}`);
  } else {
    parts.push(...request.input.map(textFromInputItem));
  }
  parts.push(`[OUTPUT_JSON_SCHEMA]\n${JSON.stringify(request.outputType)}`);
  return parts.join("\n\n");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

class OnePixTextGenerationModel implements Model {
  private readonly config: ParsedModelBridgeConfig;
  private readonly parseOutputValue: (value: unknown) => StrictJsonValue;
  private readonly managedTools?: ParsedManagedTools | undefined;
  private readonly recordManagedTrace?: ((trace: readonly ManagedToolTraceEntry[]) => void) | undefined;

  private readonly recordOutputDiagnostic?: ((value: unknown) => void) | undefined;
  private readonly images: readonly GenerationResourceRef[];

  constructor(
    config: ParsedModelBridgeConfig,
    parseOutputValue: (value: unknown) => StrictJsonValue,
    managedTools?: ParsedManagedTools,
    recordManagedTrace?: (trace: readonly ManagedToolTraceEntry[]) => void,
    recordOutputDiagnostic?: (value: unknown) => void,
    images: readonly GenerationResourceRef[] = [],
  ) {
    this.config = config;
    this.parseOutputValue = parseOutputValue;
    this.managedTools = managedTools;
    this.recordManagedTrace = recordManagedTrace;
    this.recordOutputDiagnostic = recordOutputDiagnostic;
    this.images = images;
  }

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    this.recordOutputDiagnostic?.(undefined);
    const signal = request.signal ?? new AbortController().signal;
    throwIfAborted(signal);
    assertNoAuthorityBearingRequestFields(request);
    const prompt = buildPrompt(request);
    if (!measurePromptContext(prompt, this.config.context_budget).fits) {
      throw new AgentPlanningFailure({ code: "invalid_request", retryable: false,
        diagnostic: { schema_version: 1, reason: "prompt_too_large", stage: "model_planning" } });
    }
    const digest = await sha256Hex(prompt);
    const maxOutputTokens = Math.min(
      request.modelSettings.maxTokens ?? this.config.max_output_tokens,
      this.config.max_output_tokens,
      MAX_OUTPUT_TOKENS,
    );
    const baseRequest = {
      correlation_id: `correlation_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`,
      max_output_tokens: maxOutputTokens,
      prompt,
      response_format: "json",
      ...(this.config.reasoning ? { reasoning: this.config.reasoning } : {}),
      selection: {
        model_id: this.config.model_id,
        profile_id: this.config.profile_id,
        provider_id: this.config.provider_id,
      },
      task_id: this.images[0]?.task_id ?? `task_agent_model_${digest.slice(0, 16)}`,
      temperature: request.modelSettings.temperature ?? 0,
    };
    let result;
    if (this.managedTools === undefined) {
      const port = this.config.text_generation;
      let received;
      if (this.images.length > 0) {
        const generationRequest = textGenerationImageRequestSchema.safeParse({ ...baseRequest, images: this.images });
        if (!generationRequest.success || !port.generateWithImages) throw new Error("agent_model_request_invalid");
        received = await port.generateWithImages(generationRequest.data, signal);
      } else {
        const generationRequest = textGenerationRequestSchema.safeParse(baseRequest);
        if (!generationRequest.success) throw new Error("agent_model_request_invalid");
        received = await port.generate(generationRequest.data, signal);
      }
      throwIfAborted(signal);
      const parsed = textGenerationResultSchema.safeParse(received);
      if (!parsed.success) throw invalidOutputFailure(this.config, baseRequest.correlation_id, rejectedOutputDiagnostic(undefined, maxOutputTokens));
      result = parsed.data;
    } else {
      const generationRequest = managedTextGenerationRequestSchema.safeParse({
        ...baseRequest,
        managed_tool_budget: { max_calls: this.managedTools.max_calls },
        managed_tools: this.managedTools.tools,
      });
      if (!generationRequest.success) throw new Error("agent_model_request_invalid");
      result = await this.#generateManaged(generationRequest.data, signal);
    }
    throwIfAborted(signal);
    this.recordOutputDiagnostic?.(result.output_diagnostic);
    let output: StrictJsonValue;
    try {
      if (result.response_format !== "json") throw new Error("agent_model_output_invalid");
      output = this.parseOutputValue(result.response);
    } catch {
      throw invalidOutputFailure(this.config, baseRequest.correlation_id, rejectedOutputDiagnostic(result.output_diagnostic, maxOutputTokens));
    }
    const usage = result.usage;
    return {
      output: [{
        content: [{ text: JSON.stringify(output), type: "output_text" }],
        role: "assistant",
        status: "completed",
        type: "message",
      }],
      usage: new Usage({
        input_tokens: usage?.input_tokens ?? 0,
        output_tokens: usage?.output_tokens ?? 0,
        requests: 1,
        total_tokens: usage?.total_tokens ?? 0,
      }),
    };
  }

  async *getStreamedResponse(_request: ModelRequest): AsyncIterable<StreamEvent> {
    this.recordOutputDiagnostic?.(undefined);
    const request = _request;
    const signal = request.signal ?? new AbortController().signal;
    throwIfAborted(signal);
    assertNoAuthorityBearingRequestFields(request);
    yield { type: "response_started" };

    if (
      this.images.length > 0 ||
      this.managedTools !== undefined ||
      this.config.text_generation.stream === undefined
    ) {
      const response = await this.getResponse(request);
      yield responseDoneEvent(
        response,
        "onepix_buffered_response",
      );
      return;
    }

    const prompt = buildPrompt(request);
    if (!measurePromptContext(prompt, this.config.context_budget).fits) {
      throw new AgentPlanningFailure({ code: "invalid_request", retryable: false,
        diagnostic: { schema_version: 1, reason: "prompt_too_large", stage: "model_planning" } });
    }
    const digest = await sha256Hex(prompt);
    const maxOutputTokens = Math.min(
      request.modelSettings.maxTokens ?? this.config.max_output_tokens,
      this.config.max_output_tokens,
      MAX_OUTPUT_TOKENS,
    );
    const generationRequest = textGenerationRequestSchema.safeParse({
      correlation_id: `correlation_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`,
      max_output_tokens: maxOutputTokens,
      prompt,
      response_format: "json",
      ...(this.config.reasoning ? { reasoning: this.config.reasoning } : {}),
      selection: {
        model_id: this.config.model_id,
        profile_id: this.config.profile_id,
        provider_id: this.config.provider_id,
      },
      task_id: `task_agent_model_${digest.slice(0, 16)}`,
      temperature: request.modelSettings.temperature ?? 0,
    });
    if (!generationRequest.success) throw new Error("agent_model_request_invalid");

    let expectedSequence = 0;
    let completed = false;
    for await (const eventValue of this.config.text_generation.stream(
      generationRequest.data,
      signal,
    )) {
      throwIfAborted(signal);
      const event = textGenerationStreamEventSchema.parse(eventValue);
      if (event.type === "text.delta") {
        if (completed || event.sequence !== expectedSequence) {
          throw new Error("agent_model_stream_invalid");
        }
        expectedSequence += 1;
        yield { delta: event.text, type: "output_text_delta" };
        continue;
      }
      if (completed || event.result.response_format !== "json") {
        throw new Error("agent_model_stream_invalid");
      }
      completed = true;
      this.recordOutputDiagnostic?.(event.result.output_diagnostic);
      let output: StrictJsonValue;
      try { output = this.parseOutputValue(event.result.response); }
      catch {
        throw invalidOutputFailure(this.config, generationRequest.data.correlation_id, rejectedOutputDiagnostic(event.result.output_diagnostic, maxOutputTokens));
      }
      const response: ModelResponse = {
        output: [{
          content: [{ text: JSON.stringify(output), type: "output_text" }],
          role: "assistant",
          status: "completed",
          type: "message",
        }],
        usage: usageFromResult(event.result),
      };
      yield responseDoneEvent(response, `onepix_${digest.slice(0, 26)}`);
    }
    if (!completed) throw new Error("agent_model_stream_invalid");
  }

  async #generateManaged(
    request: ReturnType<typeof managedTextGenerationRequestSchema.parse>,
    signal: AbortSignal,
  ) {
    const port = this.config.managed_text_generation;
    if (port === undefined) throw new Error("agent_managed_tools_unavailable");
    const received = await port.generateManaged(request, signal);
    throwIfAborted(signal);
    const result = managedTextGenerationResultSchema.safeParse(received);
    if (!result.success) throw invalidOutputFailure(this.config, request.correlation_id, rejectedOutputDiagnostic(undefined, request.max_output_tokens));
    this.recordManagedTrace?.(result.data.managed_tool_trace);
    return result.data;
  }
}

function usageFromResult(result: {
  readonly usage?: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly total_tokens: number;
  } | undefined;
}): Usage {
  return new Usage({
    input_tokens: result.usage?.input_tokens ?? 0,
    output_tokens: result.usage?.output_tokens ?? 0,
    requests: 1,
    total_tokens: result.usage?.total_tokens ?? 0,
  });
}

function responseDoneEvent(response: ModelResponse, id: string): StreamEvent {
  type ResponseDone = Extract<StreamEvent, { type: "response_done" }>;
  return {
    response: {
      id,
      output: response.output as ResponseDone["response"]["output"],
      usage: response.usage,
    },
    type: "response_done",
  };
}

export class OnePixAgentsModelProvider {
  readonly #config: ParsedModelBridgeConfig;
  readonly #model: OnePixTextGenerationModel;
  #managedToolTrace: readonly ManagedToolTraceEntry[] = Object.freeze([]);

  constructor(config: ModelBridgeConfig) {
    this.#config = parseConfig(config);
    this.#model = new OnePixTextGenerationModel(
      this.#config,
      (value) => this.parseOutput(value),
    );
  }

  measureContext(request: Pick<ModelRequest, "input" | "systemInstructions" | "outputType">): ContextMeasurementV1 {
    return measurePromptContext(buildPrompt(request), this.#config.context_budget);
  }

  /** Pure numeric snapshot; callers cannot mutate the pinned execution budget. */
  contextBudget(): Readonly<ContextBudgetV1> { return Object.freeze({...this.#config.context_budget}); }

  getModel(modelName?: string): OnePixTextGenerationModel {
    if (modelName !== undefined && modelName !== this.#config.model_id) {
      throw new Error("agent_model_id_mismatch");
    }
    return this.#model;
  }

  supportsInlineImages(): boolean {
    return typeof this.#config.text_generation.generateWithImages === "function";
  }

  /** Bind images to one model invocation without changing the cached text model. */
  modelWithImages(images: readonly GenerationResourceRef[]): OnePixTextGenerationModel {
    return new OnePixTextGenerationModel(this.#config, value => this.parseOutput(value), undefined, undefined, undefined, images);
  }

  getManagedModel(selectionValue: AgentManagedToolsV1): OnePixTextGenerationModel {
    return this.#managedModel(selectionValue);
  }

  #managedModel(selectionValue: AgentManagedToolsV1, recordOutputDiagnostic?: (value: unknown) => void): OnePixTextGenerationModel {
    if (this.#config.managed_text_generation === undefined) {
      throw new Error("agent_managed_tools_unavailable");
    }
    const selection = agentManagedToolsSchema.safeParse(selectionValue);
    if (!selection.success) throw new Error("agent_managed_tools_invalid");
    this.#managedToolTrace = Object.freeze([]);
    const tools = [...selection.data.tools];
    Object.freeze(tools);
    return new OnePixTextGenerationModel(
      this.#config,
      (value) => this.parseOutput(value),
      Object.freeze({
        max_calls: selection.data.max_calls,
        tools,
      }),
      (trace) => {
        const entries: ManagedToolTraceEntry[] = trace.map((entry) => {
          const citations = entry.citations.map((citation) =>
            Object.freeze({ ...citation })
          );
          Object.freeze(citations);
          return Object.freeze({ ...entry, citations });
        });
        Object.freeze(entries);
        this.#managedToolTrace = entries;
      },
      recordOutputDiagnostic,
    );
  }

  /** A planning invocation owns its capture; cached getModel remains stateless. */
  captureOutputDiagnostics(managedTools?: AgentManagedToolsV1): {
    model: OnePixTextGenerationModel;
    consume: () => TextGenerationOutputDiagnosticV1 | undefined;
  } {
    let diagnostic: TextGenerationOutputDiagnosticV1 | undefined;
    const record = (value: unknown) => { diagnostic = copyOutputDiagnostic(value); };
    const model = managedTools ? this.#managedModel(managedTools, record)
      : new OnePixTextGenerationModel(this.#config, value => this.parseOutput(value), undefined, undefined, record);
    return {
      model,
      consume: () => {
        const value = diagnostic;
        diagnostic = undefined;
        return value;
      },
    };
  }

  consumeManagedToolTrace(): readonly ManagedToolTraceEntry[] {
    const trace = this.#managedToolTrace;
    this.#managedToolTrace = Object.freeze([]);
    return trace;
  }

  /** Use only after an output was received and failed a local output contract. */
  invalidOutputFailure(correlation_id: string): ProviderOperationError {
    return invalidOutputFailure(this.#config, correlation_id);
  }

  parseOutput(value: unknown): StrictJsonValue {
    const parsed = strictJsonValueSchema.safeParse(value);
    if (!parsed.success || typeof parsed.data === "string") {
      throw new Error("agent_model_output_invalid");
    }
    const serialized = JSON.stringify(parsed.data);
    if (textEncoder.encode(serialized).byteLength > MAX_OUTPUT_BYTES) {
      throw new Error("agent_output_too_large");
    }
    return parsed.data;
  }
}

export function createOnePixAgentsModelProvider(
  config: ModelBridgeConfig,
): OnePixAgentsModelProvider {
  return new OnePixAgentsModelProvider(config);
}
