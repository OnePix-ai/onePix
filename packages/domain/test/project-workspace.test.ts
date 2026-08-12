import { describe, expect, test } from "vitest";

import {
  projectIdSchema,
  taskDisplayTitleSchema,
  taskWorkspaceRecordSchema,
} from "@onepix/domain";

const base = {
  created_at: "2026-08-12T09:00:00.000Z",
  display_title: "春季新品短片",
  output_policy: "global" as const,
  schema_version: 1 as const,
  task_id: "task_01k00000000000000000000000",
  updated_at: "2026-08-12T09:00:00.000Z",
};

describe("TaskWorkspaceRecordV1", () => {
  test("accepts legacy-compatible project-less tasks", () => {
    expect(taskWorkspaceRecordSchema.parse(base)).toEqual(base);
  });

  test("requires a project for project output", () => {
    expect(() => taskWorkspaceRecordSchema.parse({
      ...base,
      output_policy: "project",
    })).toThrow();
  });

  test("accepts a bound project without an absolute path", () => {
    const parsed = taskWorkspaceRecordSchema.parse({
      ...base,
      output_policy: "project",
      project_id: "project_01k00000000000000000000000",
    });
    expect(parsed.project_id).toBe("project_01k00000000000000000000000");
    expect(parsed).not.toHaveProperty("root_path");
  });

  test("rejects invalid opaque project IDs", () => {
    expect(() => projectIdSchema.parse("/Users/person/project")).toThrow();
  });

  test("rejects unknown workspace record keys", () => {
    expect(() => taskWorkspaceRecordSchema.parse({ ...base, root_path: "/tmp/x" })).toThrow();
  });

  test("normalizes a display title at the 256-character limit", () => {
    expect(taskDisplayTitleSchema.parse(` ${"a".repeat(256)} `)).toBe("a".repeat(256));
  });

  test.each([
    "   ",
    "title\u0000",
    "title\u007f",
    "a".repeat(257),
  ])("rejects blank, control-character, or oversized display titles: %j", (title) => {
    expect(() => taskDisplayTitleSchema.parse(title)).toThrow();
  });

  test("rejects a workspace update timestamp before creation", () => {
    expect(() => taskWorkspaceRecordSchema.parse({
      ...base,
      updated_at: "2026-08-12T08:59:59.999Z",
    })).toThrow();
  });
});
