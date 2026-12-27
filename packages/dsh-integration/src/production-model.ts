import { LlmAdapter, resolveRetryPolicy, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";

// The onepix route and its journal owner share one resolved policy. Do not
// install a failed-step loop here: complete() has already settled the request.
const retryPolicy = resolveRetryPolicy({
  mode: "normal", backoff: {initialDelayMs: 15_000, maxDelayMs: 120_000},
}, "onepix.retryPolicy");
export const productionRateLimitPolicy = Object.freeze({
  maxRetries: retryPolicy.mode === "normal" && retryPolicy.retryableCodes.includes("RATE_LIMIT") ? retryPolicy.maxRetries : 0,
  initialDelayMs: retryPolicy.initialDelayMs,
  maxDelayMs: retryPolicy.maxDelayMs,
  jitterRatio: retryPolicy.jitterRatio,
});

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ModelMessage {
  role: "user" | "assistant" | "tool" | "system" | "developer";
  text: string;
  callId?: string;
  calls?: ModelToolCall[];
}

export interface ProductionToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProductionTool extends ProductionToolSchema {
  /** Opt in only for independent reads that share neither writes nor a mutable cursor. */
  concurrentRead?: true;
  execute(args: unknown, context: { callId: string; signal: AbortSignal; finish(text: string): void }): Promise<unknown>;
}

export interface ModelStep {
  model: string;
  messages: ModelMessage[];
  tools: ProductionToolSchema[];
  step: number;
  signal: AbortSignal;
}

export interface ProductionConversation {
  prompt: string;
  sessionId: string;
  model: string;
  stepLimit: number | null;
  tools: readonly ProductionTool[];
  signal?: AbortSignal;
  autoReview?: (input: ProductionReviewRequest) => Promise<string>;
  complete(step: ModelStep): Promise<{ text?: string; calls?: ModelToolCall[] }>;
}

export interface ProductionReviewRequest {
  system: string;
  messages: readonly string[];
  signal: AbortSignal;
}

export class ProductionReviewError extends Error {
  constructor(readonly outcome: "denied" | "failed") {
    super("auto_review_" + outcome);
  }
}

function messagesForModel({ messages }: GenerateOptions): ModelMessage[] {
  return messages.map(message => {
    const calls = message.content.flatMap(block => block.type === "tool-call"
      ? [{ id: block.id, name: block.name, arguments: block.arguments }] : []);
    return {
      role: message.role,
      text: message.content.map(block => block.type === "text" ? block.text : "").join(""),
      ...(message.role === "tool" ? { callId: message.toolCallId } : {}),
      ...(calls.length ? { calls } : {}),
    };
  });
}

export class ProductionModel extends LlmAdapter {
  steps = 0;
  readonly callIds = new Set<string>();
  text: string | undefined;
  failure: unknown;
  constructor(private readonly input: ProductionConversation) { super(); }

  override providerRetryPolicy(provider: string) {
    return provider === "onepix" ? retryPolicy : undefined;
  }

  override async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    try {
      const signal = AbortSignal.any([this.input.signal, options.signal].filter((s): s is AbortSignal => s !== undefined));
      signal.throwIfAborted();
      if (this.failure !== undefined) throw this.failure;
      if (options.purpose === "auto-review") {
        if (!this.input.autoReview || !options.system || options.tools?.length) throw new ProductionReviewError("failed");
        const text = await this.input.autoReview({
          system: options.system, messages: messagesForModel(options).map(message => message.text), signal,
        });
        signal.throwIfAborted();
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text };
        yield { type: "block-end", index: 0, block: { type: "text", text } };
        yield { type: "finish", reason: { kind: "stop" } };
        return;
      }
      if (this.input.stepLimit !== null && this.steps >= this.input.stepLimit) throw Error("model_budget");
      const response = await this.input.complete({
        step: ++this.steps, model: options.model, signal,
        tools: options.tools ?? [], messages: messagesForModel(options),
      });
      signal.throwIfAborted();
      // Validate the whole batch before yielding even the first tool block.
      for (const { id, name } of response.calls ?? []) {
        if (!id.trim() || this.callIds.has(id)) throw Error("model_call_id_invalid");
        this.callIds.add(id);
        if (!this.input.tools.some(tool => tool.name === name)) throw Error("model_tool_unavailable");
      }
      let index = 0;
      if (response.text) {
        yield { type: "block-start", index, blockType: "text" };
        yield { type: "text-delta", index, text: response.text };
        yield { type: "block-end", index, block: { type: "text", text: response.text } };
        index++;
      }
      for (const call of response.calls ?? []) {
        const id = ToolCallId(call.id);
        yield { type: "block-start", index, blockType: "tool-call" };
        yield { type: "tool-call-delta", index, id, name: call.name, argumentsDelta: call.arguments };
        yield { type: "block-end", index, block: { type: "tool-call", id, name: call.name, arguments: call.arguments } };
        index++;
      }
      if (response.calls?.length) yield { type: "finish", reason: { kind: "tool-calls" } };
      else {
        if (!response.text?.trim()) throw Error("model_empty_response");
        this.text = response.text;
        yield { type: "finish", reason: { kind: "stop" } };
      }
    } catch (error) {
      this.failure ??= options.purpose === "auto-review" ? new ProductionReviewError("failed") : error ?? Error("model_interrupted");
      throw error;
    }
  }
}
