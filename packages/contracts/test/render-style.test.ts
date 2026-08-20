import { describe, expect, it } from "vitest";

import {
  ipcChannels,
  ipcContract,
  renderStyleAgentCatalogSnapshotSchema,
  renderStyleAgentRequestSchema,
  utilityCommandSchema,
  utilityEventSchema,
} from "../src/index.js";

const bundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};
const defaultRenderStyleIntent = {
  content_focus: "balanced" as const,
  moods: [],
  use_cases: [],
};
const defaultRenderStyleSpec = {
  colors: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF" },
  composition: { density: "balanced" as const, text_align: "left" as const },
  media: { corner_radius_px: 0, fit: "cover" as const, position: "center" as const },
  typography: {
    body_line_height: 1.5,
    body_size_px: 28,
    letter_spacing_em: 0,
    title_line_height: 1.1,
    title_size_px: 72,
    title_weight: 700,
  },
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

describe("render style transport contracts", () => {
  it("allowlists strict renderer CRUD and proposal channels", () => {
    expect(ipcChannels.renderStyleList).toBe("render-style:list");
    expect(ipcContract[ipcChannels.renderStyleCreate].request.safeParse({
      base_bundle: bundle,
      description: "",
      display_name: "暖阳",
      intent: defaultRenderStyleIntent,
      spec: defaultRenderStyleSpec,
    }).success).toBe(true);
    expect(ipcContract[ipcChannels.renderStyleList].request.safeParse({ extra: true }).success).toBe(false);
    expect(ipcContract[ipcChannels.renderStyleAgentPropose].request.safeParse({
      instruction: "把暖阳标题调大",
    }).success).toBe(true);
  });

  it("bounds Agent instructions and trusted catalog snapshots", () => {
    expect(renderStyleAgentRequestSchema.safeParse({ instruction: "" }).success).toBe(false);
    expect(renderStyleAgentRequestSchema.safeParse({ instruction: "x".repeat(4_001) }).success).toBe(false);
    expect(renderStyleAgentCatalogSnapshotSchema.safeParse({
      builtins: [system],
      managed: [],
      schema_version: 2,
    }).success).toBe(true);
  });

  it("carries a proposal through strict Utility envelopes", () => {
    const snapshot = {
      builtins: [system],
      managed: [],
      schema_version: 2,
    };
    expect(utilityCommandSchema.safeParse({
      request: { instruction: "创建暖色样式" },
      request_id: "style-proposal-1",
      schema_version: 1,
      snapshot,
      timestamp: "2026-08-20T00:00:00.000Z",
      type: "agent.render-style-propose",
    }).success).toBe(true);
    expect(utilityEventSchema.safeParse({
      proposal: {
        explanation: "复制杂志样式",
        input: {
          base_bundle: bundle,
          description: "",
          display_name: "暖阳",
          intent: defaultRenderStyleIntent,
          spec: defaultRenderStyleSpec,
        },
        kind: "create",
      },
      request_id: "style-proposal-1",
      schema_version: 1,
      timestamp: "2026-08-20T00:00:01.000Z",
      type: "agent.render-style-proposed",
    }).success).toBe(true);
  });
});
