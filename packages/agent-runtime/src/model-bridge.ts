import {
  Usage,
  type AgentInputItem,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type StreamEvent,
} from "@openai/agents";
import {
  generationCapabilitySelectionSchema,
  strictJsonValueSchema,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  type StrictJsonValue,
  type TextGenerationPort,
} from "@onepix/model-ports";

const MAX_OUTPUT_TOKENS = 32_768;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_PROMPT_BYTES = 512 * 1024;
const textEncoder = new TextEncoder();

export interface ModelBridgeConfig {
  readonly max_output_tokens: number;
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
  readonly text_generation: TextGenerationPort;
}

interface ParsedModelBridgeConfig extends ModelBridgeConfig {
  readonly max_output_tokens: number;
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
  if (
    keys.join("\u0000") !==
      "max_output_tokens\u0000model_id\u0000profile_id\u0000provider_id\u0000text_generation" ||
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
    !Number.isSafeInteger(value.max_output_tokens) ||
    value.max_output_tokens <= 0
  ) {
    throw new Error("agent_model_bridge_config_invalid");
  }
  return Object.freeze({
    max_output_tokens: Math.min(value.max_output_tokens, MAX_OUTPUT_TOKENS),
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

function buildPrompt(request: ModelRequest): string {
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
  const prompt = parts.join("\n\n");
  if (textEncoder.encode(prompt).byteLength > MAX_PROMPT_BYTES) {
    throw new Error("agent_prompt_too_large");
  }
  return prompt;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

class OnePixTextGenerationModel implements Model {
  constructor(
    private readonly config: ParsedModelBridgeConfig,
    private readonly parseOutputValue: (value: unknown) => StrictJsonValue,
  ) {}

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    const signal = request.signal ?? new AbortController().signal;
    throwIfAborted(signal);
    assertNoAuthorityBearingRequestFields(request);
    const prompt = buildPrompt(request);
    const digest = await sha256Hex(prompt);
    const maxOutputTokens = Math.min(
      request.modelSettings.maxTokens ?? this.config.max_output_tokens,
      this.config.max_output_tokens,
      MAX_OUTPUT_TOKENS,
    );
    const generationRequest = textGenerationRequestSchema.safeParse({
      correlation_id: `correlation_${digest.slice(0, 26)}`,
      max_output_tokens: maxOutputTokens,
      prompt,
      response_format: "json",
      selection: {
        model_id: this.config.model_id,
        profile_id: this.config.profile_id,
        provider_id: this.config.provider_id,
      },
      task_id: `task_agent_model_${digest.slice(0, 16)}`,
      temperature: request.modelSettings.temperature ?? 0,
    });
    if (!generationRequest.success) {
      throw new Error("agent_model_request_invalid");
    }
    const result = textGenerationResultSchema.parse(await this.config.text_generation.generate(
      generationRequest.data,
      signal,
    ));
    throwIfAborted(signal);
    if (result.response_format !== "json") {
      throw new Error("agent_model_output_invalid");
    }
    const output = this.parseOutputValue(result.response);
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
    throw new Error("agent_streaming_unsupported");
  }
}

export class OnePixAgentsModelProvider {
  readonly #config: ParsedModelBridgeConfig;
  readonly #model: OnePixTextGenerationModel;

  constructor(config: ModelBridgeConfig) {
    this.#config = parseConfig(config);
    this.#model = new OnePixTextGenerationModel(
      this.#config,
      (value) => this.parseOutput(value),
    );
  }

  getModel(modelName?: string): OnePixTextGenerationModel {
    if (modelName !== undefined && modelName !== this.#config.model_id) {
      throw new Error("agent_model_id_mismatch");
    }
    return this.#model;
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
