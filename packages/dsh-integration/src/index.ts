import { Context } from "@deepseek-ai/cordis";
import * as AutoReview from "@deepseek-ai/dsh-experimental-auto-review";
import { AUTO_PRESET } from "@deepseek-ai/dsh-permission-presets";
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { registerHostServices } from "./host-services.js";
export { searchSessions, type HistorySession } from "./session-search.js";
export { searchWeb } from "./web.js";
export { discoverSkills, type SkillDiscoveryEntry } from "./skills.js";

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

class ProductionModel extends LlmAdapter {
  steps = 0;
  readonly callIds = new Set<string>();
  text: string | undefined;
  failure: unknown;
  constructor(private readonly input: ProductionConversation) { super(); }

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

/** The scoped host has no shell and no ambient filesystem. Supply only the
 * preset and approval interfaces used by DSH. The plugin owns the policy,
 * history extraction, strict response parsing and the pre-execute decision. */
async function mountAutoReview(host: Context, model: ProductionModel) {
  let registered = false;
  host.provide("permissionPresets", {
    current: () => AUTO_PRESET,
    registerAuto(admit: () => void) {
      admit();
      registered = true;
      return async () => {registered = false;};
    },
  } as unknown as Context["permissionPresets"]);
  host.provide("approval", { overrideOf: () => "never" } as unknown as Context["approval"]);
  host.provide("workingDirectory", { ensure: async () => "/workspace" });
  await host.plugin(AutoReview);
  if (!registered) throw new ProductionReviewError("failed");
  host.on("tools/pre-execute", async (exec, next) => {
    if (!registered || !exec.agent || exec.name === "run_code") throw new ProductionReviewError("failed");
    const decision = await next();
    if (decision.kind !== "allow") {
      model.failure ??= new ProductionReviewError(
        decision.kind === "deny" && decision.info?.code === "AUTO_REVIEW_DENIED" ? "denied" : "failed");
    }
    return decision;
  }, { prepend: true });
}

/** Mount a scoped host. No user profile, provider credentials or ambient tools are loaded. */
export async function runProductionConversation(input: ProductionConversation): Promise<{ text: string; steps: number }> {
  input.signal?.throwIfAborted();
  const host = new Context();
  const model = new ProductionModel(input);
  try {
    await registerHostServices(host);
    if (input.autoReview) await mountAutoReview(host, model);
    host.llm.registerAdapter(["onepix"], model);
    for (const tool of input.tools) {
      host.tools.register({
        name: tool.name, description: tool.description, parameters: tool.parameters,
        isConcurrencySafe: () => tool.concurrentRead === true,
        output: {
          schema: { type: "string" },
          render: (_, value) => [{ type: "text", text: String(value) }],
        },
        async execute(args, exec) {
          exec.signal.throwIfAborted();
          if (model.failure !== undefined) throw model.failure;
          if (model.text !== undefined) throw Error("conversation_finished");
          try {
            return JSON.stringify(await tool.execute(args, {
              callId: exec.callId, signal: exec.signal,
              finish(text) { exec.concludeTurn(); model.text = text; },
            }));
          } catch (error) {
            // Never turn an ambiguous local commit into an automatic model retry.
            model.failure ??= error ?? Error("operation_interrupted");
            exec.concludeTurn();
            throw error;
          }
        },
      });
    }
    const { agent } = await host.agents.create({
      sessionId: SessionId(input.sessionId),
      agentOptions: { provider: "onepix", model: input.model },
    });
    const cancel = () => agent.cancel({ kind: "user" });
    input.signal?.addEventListener("abort", cancel, { once: true });
    try {
      input.signal?.throwIfAborted();
      agent.followup(createUserMessage({ content: [{ type: "text", text: input.prompt }], source: { kind: "user" } }));
      await agent.whenIdle();
      input.signal?.throwIfAborted();
      if (model.failure !== undefined) throw model.failure;
      if (model.text === undefined) throw Error("conversation_interrupted");
      return { text: model.text, steps: model.steps };
    } finally {
      input.signal?.removeEventListener("abort", cancel);
    }
  } finally {
    await host.fiber.dispose();
  }
}
