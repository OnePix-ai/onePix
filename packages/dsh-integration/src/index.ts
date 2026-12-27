import { Context } from "@deepseek-ai/cordis";
import * as AutoReview from "@deepseek-ai/dsh-experimental-auto-review";
import { AUTO_PRESET } from "@deepseek-ai/dsh-permission-presets";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { registerHostServices } from "./host-services.js";
import { ProductionModel, ProductionReviewError, type ProductionConversation } from "./production-model.js";

export { searchSessions, markedUserMessages, sessionTextLocator, type HistorySession } from "./session-search.js";
export { searchWeb, fetchWeb } from "./web.js";
export { discoverSkills, type SkillDiscoveryEntry } from "./skills.js";
export { runIndependentWork } from "./independent-work.js";
export { collaborate, delegateReviews } from "./collaboration.js";
export { runIsolatedCompute } from "./compute.js";
export {
  ProductionReviewError, productionRateLimitPolicy, type ModelToolCall, type ModelMessage, type ProductionToolSchema, type ProductionTool,
  type ModelStep, type ProductionConversation, type ProductionReviewRequest,
} from "./production-model.js";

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
