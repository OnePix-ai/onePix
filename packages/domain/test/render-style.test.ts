import { describe, expect, it } from "vitest";

import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleAgentCatalogSnapshotSchema,
  renderStyleAgentProposalSchema,
  renderStyleCreateInputSchema,
  renderStyleIntentSchema,
  renderStyleRecordSchema,
  renderStyleRemoveInputSchema,
  renderStyleSpecSchema,
  renderStyleUpdateInputSchema,
} from "../src/index.js";

const baseBundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};

const spec = {
  colors: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF" },
  composition: { density: "balanced" as const, text_align: "left" as const },
  media: { corner_radius_px: 18, fit: "contain" as const, position: "top" as const },
  typography: {
    body_line_height: 1.5,
    body_size_px: 28,
    letter_spacing_em: 0.02,
    title_line_height: 1.12,
    title_size_px: 72,
    title_weight: 750,
  },
};
const intent = {
  content_focus: "visual" as const,
  moods: ["warm", "premium"] as const,
  use_cases: ["product-launch", "social"],
};

const createInput = {
  base_bundle: baseBundle,
  description: "暖色标题风格",
  display_name: "暖阳",
  intent,
  spec,
};

describe("render style domain", () => {
  it("accepts strict, bounded create, update, remove, and record values", () => {
    expect(renderStyleCreateInputSchema.parse(createInput)).toEqual(createInput);
    expect(renderStyleUpdateInputSchema.safeParse({
      description: createInput.description,
      display_name: createInput.display_name,
      expected_revision: 2,
      intent,
      render_style_id: `render_style_${"b".repeat(26)}`,
      spec,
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
      schema_version: 2,
      updated_at: "2026-08-20T00:00:00.000Z",
    }).success).toBe(true);
  });

  it("accepts complete bounded V2 specifications and intent metadata", () => {
    expect(renderStyleSpecSchema.parse(spec)).toEqual(spec);
    expect(renderStyleIntentSchema.parse(intent)).toEqual(intent);
    expect(defaultRenderStyleSpec.typography.title_weight).toBe(700);
    expect(defaultRenderStyleIntent).toEqual({
      content_focus: "balanced",
      moods: [],
      use_cases: [],
    });
  });

  it("rejects arbitrary CSS, invalid bounds, duplicate semantics, and unsafe names", () => {
    expect(renderStyleSpecSchema.safeParse({ ...spec, css: "body{}" }).success).toBe(false);
    expect(renderStyleSpecSchema.safeParse({
      ...spec,
      colors: { ...spec.colors, accent: "red" },
    }).success).toBe(false);
    expect(renderStyleSpecSchema.safeParse({
      ...spec,
      typography: { ...spec.typography, title_weight: 725 },
    }).success).toBe(false);
    expect(renderStyleSpecSchema.safeParse({
      ...spec,
      media: { ...spec.media, fit: "fill" },
    }).success).toBe(false);
    expect(renderStyleIntentSchema.safeParse({
      content_focus: "balanced",
      moods: ["warm", "warm"],
      use_cases: [],
    }).success).toBe(false);
    expect(renderStyleIntentSchema.safeParse({
      content_focus: "balanced",
      moods: [],
      use_cases: ["launch", "LAUNCH"],
    }).success).toBe(false);
    expect(renderStyleCreateInputSchema.safeParse({
      ...createInput,
      display_name: "bad/name",
    }).success).toBe(false);
    expect(renderStyleCreateInputSchema.safeParse({
      ...createInput,
      raw_css: ".onepix-canvas{display:none}",
    }).success).toBe(false);
  });

  it("defines revision-aware Agent proposals without executable authority", () => {
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "更新暖阳的标题色",
      input: {
        description: createInput.description,
        display_name: createInput.display_name,
        expected_revision: 2,
        render_style_id: `render_style_${"b".repeat(26)}`,
        intent,
        spec,
      },
      kind: "update",
    }).success).toBe(true);
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "匹配暖色样式",
      kind: "query",
      matches: [{
        kind: "custom",
        render_style_id: `render_style_${"b".repeat(26)}`,
      }],
    }).success).toBe(true);
    expect(renderStyleAgentProposalSchema.safeParse({
      explanation: "bad",
      input: createInput,
      kind: "create",
      tool: "filesystem.write",
    }).success).toBe(false);
  });

  it("accepts the punctuation used by production bundle metadata in Agent snapshots", () => {
    expect(renderStyleAgentCatalogSnapshotSchema.safeParse({
      builtins: [{
        bundle: baseBundle,
        canvas: { dpr: 1, height: 1920, width: 1080 },
        category: "image",
        compatible_inputs: ["image"],
        display_name: "Cartoon",
        summary: "Graphic story panels",
        tags: ["composition:graphic-story-panels", "accent:#e85d4a"],
        visual_traits: ["palette:warm/high-contrast", "ink & paper"],
      }],
      managed: [],
      schema_version: 2,
    }).success).toBe(true);
  });
});
