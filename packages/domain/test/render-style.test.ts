import { describe, expect, it } from "vitest";

import {
  renderStyleAgentProposalSchema,
  renderStyleCreateInputSchema,
  renderStyleRecordSchema,
  renderStyleRemoveInputSchema,
  renderStyleTokensSchema,
  renderStyleUpdateInputSchema,
} from "../src/index.js";

const baseBundle = {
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

const createInput = {
  base_bundle: baseBundle,
  description: "暖色标题风格",
  display_name: "暖阳",
  tokens,
};

describe("render style domain", () => {
  it("accepts strict, bounded create, update, remove, and record values", () => {
    expect(renderStyleCreateInputSchema.parse(createInput)).toEqual(createInput);
    expect(renderStyleUpdateInputSchema.safeParse({
      description: createInput.description,
      display_name: createInput.display_name,
      expected_revision: 2,
      render_style_id: `render_style_${"b".repeat(26)}`,
      tokens,
    }).success).toBe(true);
    expect(renderStyleRemoveInputSchema.safeParse({
      expected_revision: 2,
      render_style_id: `render_style_${"b".repeat(26)}`,
    }).success).toBe(true);
    expect(renderStyleRecordSchema.safeParse({
      ...createInput,
      bundle: {
        ...baseBundle,
        digest: "c".repeat(64),
        id: `onepix.1080x1920.user-${"b".repeat(26)}`,
      },
      created_at: "2026-08-20T00:00:00.000Z",
      render_style_id: `render_style_${"b".repeat(26)}`,
      revision: 0,
      schema_version: 1,
      updated_at: "2026-08-20T00:00:00.000Z",
    }).success).toBe(true);
  });

  it("rejects arbitrary CSS, shorthand colors, unknown tokens, and unsafe names", () => {
    expect(renderStyleTokensSchema.safeParse({ ...tokens, accent: "red" }).success).toBe(false);
    expect(renderStyleTokensSchema.safeParse({ ...tokens, accent: "#fff" }).success).toBe(false);
    expect(renderStyleTokensSchema.safeParse({ ...tokens, css: "body{}" }).success).toBe(false);
    expect(renderStyleCreateInputSchema.safeParse({
      ...createInput,
      display_name: "bad/name",
    }).success).toBe(false);
    expect(renderStyleTokensSchema.safeParse({ ...tokens, title_size_px: 500 }).success).toBe(false);
  });

  it("defines revision-aware Agent proposals without executable authority", () => {
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "更新暖阳的标题色",
      input: {
        description: createInput.description,
        display_name: createInput.display_name,
        expected_revision: 2,
        render_style_id: `render_style_${"b".repeat(26)}`,
        tokens,
      },
      kind: "update",
    }).success).toBe(true);
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "匹配暖色样式",
      kind: "query",
      render_style_ids: [`render_style_${"b".repeat(26)}`],
    }).success).toBe(true);
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "bad",
      input: createInput,
      kind: "create",
      tool: "filesystem.write",
    }).success).toBe(false);
  });
});
