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

const tokens = {
  accent: "#FF5A36",
  ink: "#171717",
  muted: "#6B6B6B",
  surface: "#FFFFFF",
  title_size_px: 72,
};

describe("render style transport contracts", () => {
  it("allowlists strict renderer CRUD and proposal channels", () => {
    expect(ipcChannels.renderStyleList).toBe("render-style:list");
    expect(ipcContract[ipcChannels.renderStyleCreate].request.safeParse({
      base_bundle: bundle,
      description: "",
      display_name: "暖阳",
      tokens,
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
      builtins: [{ bundle, display_name: "杂志", summary: "编辑布局" }],
      managed: [],
      schema_version: 1,
    }).success).toBe(true);
  });

  it("carries a proposal through strict Utility envelopes", () => {
    const snapshot = {
      builtins: [{ bundle, display_name: "杂志", summary: "编辑布局" }],
      managed: [],
      schema_version: 1,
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
          tokens,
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
