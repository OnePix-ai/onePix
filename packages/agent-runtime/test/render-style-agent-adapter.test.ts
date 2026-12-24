import { beforeEach, describe, expect, it } from "vitest";

import { captureProposals } from "./proposal-fixture.js";
const proposals = captureProposals();

import type { TextGenerationPort } from "@onepix/model-ports";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleAgentCatalogSnapshotSchema,
} from "@onepix/domain";
import {
  OpenAiAgentsRenderStyleAdapter,
  createOnePixAgentsModelProvider,
} from "@onepix/agent-runtime";

const bundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};
const system = {
  bundle,
  canvas: { dpr: 1 as const, height: 1920, width: 1080 },
  category: "image" as const,
  compatible_inputs: ["image"] as const,
  display_name: "杂志",
  summary: "编辑布局",
  tags: ["editorial"],
  visual_traits: ["warm"],
};
const styleId = `render_style_${"b".repeat(26)}`;
const snapshot = renderStyleAgentCatalogSnapshotSchema.parse({
  builtins: [system],
  managed: [{ base: system, record: {
    base_bundle: bundle,
    bundle: {
      digest: "c".repeat(64),
      id: `onepix.1080x1920.user-${"b".repeat(26)}`,
      version: "1.0.0",
    },
    created_at: "2026-08-20T00:00:00.000Z",
    description: "",
    display_name: "暖阳",
    intent: defaultRenderStyleIntent,
    render_style_id: styleId,
    revision: 0,
    schema_version: 2 as const,
    spec: defaultRenderStyleSpec,
    updated_at: "2026-08-20T00:00:00.000Z",
  } }],
  schema_version: 2 as const,
});

beforeEach(() => {
  proposals.finalOutput = undefined;
});

function adapter(): OpenAiAgentsRenderStyleAdapter {
  const text: TextGenerationPort = {
    async generate() {
      throw new Error("proposal fixture should intercept generation");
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
    const updateInput = {
      description: "",
      display_name: "暖阳",
      expected_revision: 0,
      intent: { content_focus: "visual" as const, moods: ["warm" as const], use_cases: ["launch"] },
      render_style_id: styleId,
      spec: {
        ...defaultRenderStyleSpec,
        typography: { ...defaultRenderStyleSpec.typography, title_size_px: 90 },
      },
    };
    proposals.finalOutput = {
      explanation: "增大暖阳标题",
      input: updateInput,
      kind: "update",
      matches: [],
    };
    const expected = {
      explanation: "增大暖阳标题",
      input: updateInput,
      kind: "update",
    };
    await expect(adapter().propose(
      { instruction: "把暖阳标题调大" },
      snapshot,
      { signal: new AbortController().signal },
    )).resolves.toEqual(expected);
    expect(Object.keys(proposals.calls[0]!).sort()).toEqual(["input","model","outputType","signal","systemInstructions"]);
    expect(proposals.calls[0]).toMatchObject({
      outputType: {
        schema: {
          additionalProperties: false,
          properties: expect.objectContaining({
            input: expect.objectContaining({ anyOf: expect.arrayContaining([
              expect.objectContaining({
                properties: expect.objectContaining({
                  expected_revision: { minimum: 0, type: "integer" },
                  render_style_id: expect.objectContaining({ type: "string" }),
                  spec: expect.objectContaining({ type: "object" }),
                }),
              }),
              { type: "null" },
            ]) }),
            kind: expect.objectContaining({ type: "string" }),
            matches: expect.objectContaining({ type: "array" }),
          }),
          required: ["explanation", "input", "kind", "matches"],
          type: "object",
        },
        strict: true,
        type: "json_schema",
      },
    });
    expect(proposals.calls).toHaveLength(1);
  });

  it("rejects invented or stale managed targets", async () => {
    proposals.finalOutput = {
      explanation: "删除",
      input: { expected_revision: 1, render_style_id: styleId },
      kind: "remove",
      matches: [],
    };
    await expect(adapter().propose(
      { instruction: "删除暖阳" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "stale_catalog" });
  });

  it("returns only exact trusted system and custom query matches", async () => {
    const matches = [
      { bundle, kind: "system" as const },
      { kind: "custom" as const, render_style_id: styleId },
    ];
    proposals.finalOutput = {
      explanation: "匹配系统和自定义样式",
      input: null,
      kind: "query",
      matches,
    };
    await expect(adapter().propose(
      { instruction: "查询暖色样式" },
      snapshot,
      { signal: new AbortController().signal },
    )).resolves.toEqual({
      explanation: "匹配系统和自定义样式",
      kind: "query",
      matches,
    });

    proposals.finalOutput = {
      explanation: "伪造系统样式",
      input: null,
      kind: "query",
      matches: [{ bundle: { ...bundle, digest: "f".repeat(64) }, kind: "system" }],
    };
    await expect(adapter().propose(
      { instruction: "查询暖色样式" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "stale_catalog" });
  });

  it("rejects a strict envelope whose unused payload is populated", async () => {
    proposals.finalOutput = {
      explanation: "查询",
      input: {
        base_bundle: bundle,
        description: "",
        display_name: "不应执行",
        intent: defaultRenderStyleIntent,
        spec: defaultRenderStyleSpec,
      },
      kind: "query",
      matches: [],
    };
    await expect(adapter().propose(
      { instruction: "查询" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "invalid_model_output" });
  });

  it("honors pre-abort and rejects malformed structured output", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(adapter().propose(
      { instruction: "查询" },
      snapshot,
      { signal: controller.signal },
    )).rejects.toMatchObject({ name: "AbortError" });
    proposals.finalOutput = { kind: "query", matches: [{ kind: "custom", render_style_id: "invented" }] };
    await expect(adapter().propose(
      { instruction: "查询" },
      snapshot,
      { signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "invalid_model_output" });
  });
});
