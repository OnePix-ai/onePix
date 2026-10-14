import { describe, expect, it } from "vitest";

import {
  renderStyleAgentCatalogSnapshotSchema,
  renderStyleAgentRequestSchema,
} from "../src/index.js";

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

describe("render style transport contracts", () => {
  it("bounds Agent instructions and trusted catalog snapshots", () => {
    expect(renderStyleAgentRequestSchema.safeParse({ instruction: "" }).success).toBe(false);
    expect(renderStyleAgentRequestSchema.safeParse({ instruction: "x".repeat(4_001) }).success).toBe(false);
    expect(renderStyleAgentCatalogSnapshotSchema.safeParse({
      builtins: [system],
      managed: [],
      schema_version: 2,
    }).success).toBe(true);
  });

});
