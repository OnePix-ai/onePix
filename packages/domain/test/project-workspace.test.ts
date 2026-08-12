import { describe, expect, test } from "vitest";

import {
  projectIdSchema,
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

  test("rejects unknown keys and invalid opaque IDs", () => {
    expect(() => projectIdSchema.parse("/Users/person/project")).toThrow();
    expect(() => taskWorkspaceRecordSchema.parse({ ...base, root_path: "/tmp/x" })).toThrow();
  });
});
