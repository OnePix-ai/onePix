import { describe, expect, it } from "vitest";
import { productionRateLimitPolicy, runProductionConversation, type ProductionTool } from "../src/index.js";
import { ProductionModel } from "../src/production-model.js";

const lookup: ProductionTool = {
  name: "take_lookup", description: "Find an admitted shot.",
  parameters: { type: "object", properties: { shot: { type: "string" } }, required: ["shot"], additionalProperties: false },
  execute: async (args) => ({ take: (args as { shot: string }).shot + "B" }),
};

describe("production conversation", () => {
  it("shares the registered DSH provider's bounded RATE_LIMIT policy with the host", () => {
    const adapter = new ProductionModel({sessionId:"test", prompt:"test", model:"test", tools:[], stepLimit:1,
      complete:async()=>({text:"done"})});
    const policy = adapter.providerRetryPolicy("onepix");
    expect(policy).toMatchObject({mode:"normal", retryableCodes:expect.arrayContaining(["RATE_LIMIT"])});
    expect(productionRateLimitPolicy).toMatchObject({initialDelayMs:15_000, maxDelayMs:120_000,
      jitterRatio:policy?.jitterRatio, maxRetries:policy?.mode==="normal"?policy.maxRetries:0});
  });
  it.each(["allow", "deny", "invalid", "offline"] as const)("requires a DSH review before any tool effect (%s)", async outcome => {
    const trace: string[] = [];
    const run = runProductionConversation({
      prompt: "Select the alternate take for shot 14", sessionId: "episode_01", model: "pinned", stepLimit: 2,
      tools: [{...lookup, async execute() {trace.push("committed"); return "ok";}}],
      autoReview: async ({system, messages, signal}) => {
        expect(system).toContain("REVIEW_POLICY");
        expect(messages.at(-1)).toContain("take_lookup");
        expect(messages.at(-1)).toContain("14B");
        expect(signal.aborted).toBe(false);
        trace.push("review");
        if (outcome === "offline") throw Error("unavailable");
        if (outcome === "invalid") return '{"decision":"allow"}';
        return JSON.stringify({risk:"medium", decision:outcome});
      },
      async complete({step}) {
        return step === 1 ? {calls:[{id:"choose-14",name:"take_lookup",arguments:'{"shot":"14B"}'}]} : {text:"done"};
      },
    });
    if (outcome === "allow") {
      await expect(run).resolves.toEqual({text:"done",steps:2});
      expect(trace).toEqual(["review","committed"]);
    } else {
      await expect(run).rejects.toThrow("auto_review_");
      expect(trace).toEqual(["review"]);
    }
  });
  it("uses a tool result to choose the next operation in one request and carries both call ids", async () => {
    const selected: unknown[] = [];
    const response = await runProductionConversation({
      sessionId: "episode_01", prompt: "Use the alternate take for shot 14", model: "fixture",
      tools: [lookup, { ...lookup, name: "select_take", execute: async (args, { callId }) => {
        selected.push([args, callId]);
        return { committed: true };
      } }],
      stepLimit: 3,
      async complete({ messages, tools, step }) {
        expect(tools.map(t => t.name).sort()).toEqual(["select_take", "take_lookup"]);
        if (step === 1) return { calls: [{ name: "take_lookup", id: "find-14", arguments: '{"shot":"14"}' }] };
        const receipts = messages.filter(m => m.role === "tool");
        expect(receipts[0]).toMatchObject({ callId: "find-14", text: '{"take":"14B"}' });
        if (step === 2) return { calls: [{ name: "select_take", id: "select-14b", arguments: '{"shot":"14B"}' }] };
        expect(receipts[1]).toMatchObject({ callId: "select-14b", text: '{"committed":true}' });
        return { text: "14B 已采用" };
      },
    });
    expect(selected).toEqual([[{ shot: "14B" }, "select-14b"]]);
    expect(response).toEqual({ text: "14B 已采用", steps: 3 });
  });

  it("runs declared reads together, preserving request ids and the following write barrier", async () => {
    const trace: string[] = [];
    const read: ProductionTool = {
      ...lookup, concurrentRead: true, async execute(_, { callId }) {
        trace.push("start " + callId);
        await new Promise(resolve => setTimeout(resolve, 25));
        trace.push("end " + callId);
        return callId;
      },
    };
    await runProductionConversation({
      prompt: "Read the two candidates then update the cut", sessionId: "preview", model: "fixture", stepLimit: 2,
      tools: [read, { ...lookup, name: "edit", async execute() { trace.push("edit"); return "ok"; } }],
      async complete({ step, messages }) {
        if (step === 1) return { calls: [
          { id: "a", name: "take_lookup", arguments: '{"shot":"14A"}' },
          { id: "b", name: "take_lookup", arguments: '{"shot":"14B"}' },
          { id: "write", name: "edit", arguments: '{"shot":"14B"}' },
        ] };
        expect(messages.filter(m => m.role === "tool").map(m => m.callId)).toEqual(["a", "b", "write"]);
        return { text: "done" };
      },
    });
    expect(trace.slice(0, 2).sort()).toEqual(["start a", "start b"]);
    expect(trace.slice(2, 4).sort()).toEqual(["end a", "end b"]);
    expect(trace.at(-1)).toBe("edit");
  });

  it("rejects a whole response with duplicate call ids before touching the project", async () => {
    let writes = 0;
    const call = { id: "duplicate", name: lookup.name, arguments: '{"shot":"14"}' };
    await expect(runProductionConversation({
      prompt: "take", sessionId: "preview", model: "fixture", stepLimit: 1,
      tools: [{ ...lookup, execute: async () => ++writes }],
      async complete() { return { calls: [call, call] }; },
    })).rejects.toThrow("model_call_id_invalid");
    expect(writes).toBe(0);
  });

  it("does not dispatch a second edit after an ambiguous first commit", async () => {
    let writes = 0;
    await expect(runProductionConversation({
      prompt: "take", sessionId: "preview", model: "fixture", stepLimit: 1,
      tools: [{ ...lookup, execute: async () => { writes++; throw Error("unknown_commit"); } }],
      async complete() {
        return { calls: ["first", "second"].map(id => ({ id, name: lookup.name, arguments: '{"shot":"14"}' })) };
      },
    })).rejects.toThrow("unknown_commit");
    expect(writes).toBe(1);
  });

  it("does not send a second model request after the task budget is exhausted", async () => {
    let count = 0;
    await expect(runProductionConversation({
      prompt: "Look up shot 14", sessionId: "ep1", model: "fixture", tools: [lookup], stepLimit: 1,
      async complete() {
        count++;
        return { calls: [{ id: "look", name: "take_lookup", arguments: '{"shot":"14"}' }] };
      },
    })).rejects.toThrow("model_budget");
    expect(count).toBe(1);
  });

  it("does not dispatch a partially allowed batch or an operation after cancellation", async () => {
    let writes = 0;
    for (const scenario of ["unknown", "cancel"]) {
      const controller = new AbortController();
      await expect(runProductionConversation({
        prompt: "take", sessionId: "preview", model: "fixture", stepLimit: 1,
        tools: [{ ...lookup, execute: async () => ++writes }], signal: controller.signal,
        async complete() {
          if (scenario === "cancel") controller.abort(new Error("stop"));
          return { calls: [
            { id: "first", name: lookup.name, arguments: '{"shot":"14"}' },
            { id: "second", name: "shell", arguments: "{}" },
          ] };
        },
      })).rejects.toThrow(scenario === "cancel" ? "stop" : "model_tool_unavailable");
    }
    expect(writes).toBe(0);
  });
});
