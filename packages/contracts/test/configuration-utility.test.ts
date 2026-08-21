import { describe, expect, it } from "vitest";

import {
  configurationUtilityCommandSchema,
  configurationUtilityEventSchema,
  utilityCommandSchema,
  utilityEventSchema,
} from "../src/index.js";

const metadata = {
  request_id: `configuration_request_${"a".repeat(26)}`,
  schema_version: 1 as const,
  timestamp: "2026-08-20T00:00:00.000Z",
};
const baseBundle = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.editorial",
  version: "1.0.0",
};
const spec = {
  colors: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF" },
  composition: { density: "balanced", text_align: "left" },
  media: { corner_radius_px: 0, fit: "cover", position: "center" },
  typography: {
    body_line_height: 1.5,
    body_size_px: 28,
    letter_spacing_em: 0,
    title_line_height: 1.1,
    title_size_px: 72,
    title_weight: 700,
  },
};
const intent = { content_focus: "balanced", moods: ["editorial"], use_cases: ["review"] };

describe("configuration Utility contracts", () => {
  it("accepts exactly four bounded render-style operations in the Utility union", () => {
    const requests = [
      { type: "configuration.render-style.list" },
      { input: { base_bundle: baseBundle, description: "", display_name: "S", intent, spec }, type: "configuration.render-style.create" },
      { input: { description: "", display_name: "S", expected_revision: 0, intent, render_style_id: `render_style_${"c".repeat(26)}`, spec }, type: "configuration.render-style.update" },
      { input: { expected_revision: 0, render_style_id: `render_style_${"c".repeat(26)}` }, type: "configuration.render-style.remove" },
    ];
    expect(requests.map((request) => utilityCommandSchema.parse({ ...metadata, ...request }).type))
      .toEqual(requests.map(({ type }) => type));
    expect(configurationUtilityCommandSchema.safeParse({ ...metadata, extra: true, type: "configuration.render-style.list" }).success).toBe(false);
    expect(configurationUtilityCommandSchema.safeParse({ ...metadata, request_id: "configuration_request_short", type: "configuration.render-style.list" }).success).toBe(false);
  });

  it("bounds success payloads and closes failures to configuration codes", () => {
    const failed = {
      ...metadata,
      error: { code: "RENDER_STYLE_CONFLICT", retryable: false },
      operation: "render-style.update",
      type: "configuration.failed",
    };
    expect(utilityEventSchema.parse(failed)).toEqual(failed);
    expect(configurationUtilityEventSchema.safeParse({
      ...failed,
      error: { code: "SECRET_LEAK", retryable: false },
    }).success).toBe(false);
    expect(configurationUtilityEventSchema.safeParse({
      ...metadata,
      styles: {
        builtins: [],
        managed: Array.from({ length: 501 }, () => ({
          base_bundle: baseBundle,
          bundle: baseBundle,
          created_at: metadata.timestamp,
          description: "",
          display_name: "S",
          intent,
          render_style_id: `render_style_${"c".repeat(26)}`,
          revision: 0,
          schema_version: 2,
          spec,
          updated_at: metadata.timestamp,
        })),
      },
      type: "configuration.render-style.listed",
    }).success).toBe(false);
  });
});
