import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  agentConfigs: [] as unknown[],
  finalOutput: undefined as unknown,
  runCalls: [] as unknown[],
}));

vi.mock("@openai/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openai/agents")>();
  class Agent {
    constructor(config: unknown) {
      sdk.agentConfigs.push(config);
      Object.assign(this, config);
    }
  }
  class Runner {
    async run(agent: unknown, input: unknown, options: unknown) {
      sdk.runCalls.push({ agent, input, options });
      return {
        finalOutput: sdk.finalOutput,
        state: { usage: { inputTokens: 1, outputTokens: 1, requests: 1, totalTokens: 2 } },
      };
    }
  }
  return { ...actual, Agent, Runner };
});

import type { TextGenerationPort } from "@onepix/model-ports";
import { renderStyleAgentCatalogSnapshotSchema } from "@onepix/domain";
import {
  OpenAiAgentsRenderStyleAdapter,
  createOnePixAgentsModelProvider,
} from "@onepix/agent-runtime";

const bundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};
const tokens = {
  accent: "#FF5A36",
  ink: "#171717",
  muted: "#6B6B6B",
  surface: "#FFFFFF",
  title_size_px: 72,
};
const styleId = `render_style_${"b".repeat(26)}`;
const snapshot = renderStyleAgentCatalogSnapshotSchema.parse({
  builtins: [{ bundle, display_name: "杂志", summary: "编辑布局" }],
  managed: [{
    base_bundle: bundle,
    bundle: {
      digest: "c".repeat(64),
      id: `onepix.1080x1920.user-${"b".repeat(26)}`,
      version: "1.0.0",
    },
    created_at: "2026-08-20T00:00:00.000Z",
    description: "",
    display_name: "暖阳",
    render_style_id: styleId,
    revision: 0,
    schema_version: 1 as const,
    tokens,
    updated_at: "2026-08-20T00:00:00.000Z",
  }],
  schema_version: 1 as const,
});

beforeEach(() => {
  sdk.agentConfigs.length = 0;
  sdk.runCalls.length = 0;
  sdk.finalOutput = undefined;
});

function adapter(): OpenAiAgentsRenderStyleAdapter {
  const text: TextGenerationPort = {
    async generate() {
      throw new Error("SDK mock should intercept generation");
    },
  };
  return new OpenAiAgentsRenderStyleAdapter({
    model_id: "fixture-model",
    model_provider: createOnePixAgentsModelProvider({
      max_output_tokens: 4_096,
      model_id: "fixture-model",
      profile_id: "provider_profile_01j00000000000000000000000",
      provider_id: "fixture-provider",
      text_generation: text,
    }),
  });
}

describe("OpenAiAgentsRenderStyleAdapter", () => {
  it("produces a one-turn proposal with all execution authority disabled", async () => {
    sdk.finalOutput = {
      explanation: "增大暖阳标题",
      input: {
        description: "",
        display_name: "暖阳",
        expected_revision: 0,
        render_style_id: styleId,
        tokens: { ...tokens, title_size_px: 90 },
      },
      kind: "update",
    };
    await expect(adapter().propose(
      { instruction: "把暖阳标题调大" },
      snapshot,
      { signal: new AbortController().signal },
    )).resolves.toEqual(sdk.finalOutput);
    expect(sdk.agentConfigs[0]).toMatchObject({
      handoffs: [],
      mcpServers: [],
      name: "onePix render style proposal adapter",
      tools: [],
    });
    expect(sdk.runCalls).toHaveLength(1);
  });

  it("rejects invented or stale managed targets", async () => {
    sdk.finalOutput = {
      explanation: "删除",
      input: { expected_revision: 1, render_style_id: styleId },
      kind: "remove",
    };
    await expect(adapter().propose(
      { instruction: "删除暖阳" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "stale_catalog" });
  });

  it("honors pre-abort and rejects malformed structured output", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(adapter().propose(
      { instruction: "查询" },
      snapshot,
      { signal: controller.signal },
    )).rejects.toMatchObject({ name: "AbortError" });
    sdk.finalOutput = { kind: "query", render_style_ids: ["invented"] };
    await expect(adapter().propose(
      { instruction: "查询" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "invalid_model_output" });
  });
});
