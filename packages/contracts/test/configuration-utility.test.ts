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

describe("configuration Utility contracts", () => {
  it("accepts exactly eight bounded request operations in the Utility union", () => {
    const requests = [
      { project_id: `project_${"a".repeat(26)}`, type: "configuration.task-template.list" },
      { input: { description: "", display_name: "T", draft: { goal: "G", kind: "agent" }, project_id: `project_${"a".repeat(26)}`, task_display_title: "T" }, type: "configuration.task-template.create" },
      { input: { description: "", display_name: "T", draft: { goal: "G", kind: "agent" }, expected_revision: 0, task_display_title: "T", task_template_id: `task_template_${"b".repeat(26)}` }, type: "configuration.task-template.update" },
      { input: { expected_revision: 0, task_template_id: `task_template_${"b".repeat(26)}` }, type: "configuration.task-template.remove" },
      { type: "configuration.render-style.list" },
      { input: { base_bundle: { digest: "a".repeat(64), id: "onepix.1080x1920.editorial", version: "1.0.0" }, description: "", display_name: "S", tokens: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF", title_size_px: 72 } }, type: "configuration.render-style.create" },
      { input: { description: "", display_name: "S", expected_revision: 0, render_style_id: `render_style_${"c".repeat(26)}`, tokens: { accent: "#FF5A36", ink: "#171717", muted: "#6B6B6B", surface: "#FFFFFF", title_size_px: 72 } }, type: "configuration.render-style.update" },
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
      error: { code: "TASK_TEMPLATE_CONFLICT", retryable: false },
      operation: "task-template.update",
      type: "configuration.failed",
    };
    expect(utilityEventSchema.parse(failed)).toEqual(failed);
    expect(configurationUtilityEventSchema.safeParse({
      ...failed,
      error: { code: "SECRET_LEAK", retryable: false },
    }).success).toBe(false);
    expect(configurationUtilityEventSchema.safeParse({
      ...metadata,
      templates: Array.from({ length: 501 }, () => ({})),
      type: "configuration.task-template.listed",
    }).success).toBe(false);
  });
});
