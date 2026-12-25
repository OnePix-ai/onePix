import { describe, expect, test } from "vitest";

import {
  historyListQuerySchema,
  projectFileNodeSchema,
  projectFilePageSchema,
  projectFilePreviewSchema,
  projectFolderSelectionSchema,
  projectResourceValueSchema,
  rendererProjectSummarySchema,
  taskWorkspaceSelectionSchema,
  workspaceFileScopeSchema,
} from "@onepix/contracts";

const PROJECT_ID = "project_01k00000000000000000000000";
const NODE_ID = "project_node_01k00000000000000000000000";

describe("project Renderer contracts", () => {
  test("allows a bounded HTML preview only for HTML files, without filesystem handles", () => {
    const view = { schema_version: 1, kind: "html", label: "审片.HTM", node_id: NODE_ID, html: "<h1>审片</h1>" };
    expect(projectFilePreviewSchema.parse(view)).toEqual(view);
    for (const extra of [{ label: "审片.txt" }, { path: "/project/a" }, { html: "a".repeat(1_000_001) }]) {
      expect(projectFilePreviewSchema.safeParse({ ...view, ...extra }).success).toBe(false);
    }
  });

  test("contains no project root path", () => {
    const value = rendererProjectSummarySchema.parse({
      availability: "available",
      display_name: "春季新品",
      project_id: PROJECT_ID,
      revision: 3,
      schema_version: 1,
    });
    expect(value).not.toHaveProperty("root_path");
    expect(() => rendererProjectSummarySchema.parse({
      ...value,
      root_path: "/Users/person/project",
    })).toThrow();
  });

  test("uses opaque file IDs and confined relative paths", () => {
    expect(projectFileNodeSchema.parse({
      expandable: true,
      kind: "directory",
      label: "素材",
      node_id: NODE_ID,
      relative_path: "素材",
      schema_version: 1,
    })).toBeDefined();

    for (const relative_path of [
      "/Users/person/secret.txt",
      "C:/Users/person/secret.txt",
      "C:\\Users\\person\\secret.txt",
      "素材//secret.txt",
      "素材/./secret.txt",
      "素材/../secret.txt",
    ]) {
      expect(() => projectFileNodeSchema.parse({
        expandable: false,
        kind: "file",
        label: "secret.txt",
        node_id: NODE_ID,
        relative_path,
        schema_version: 1,
      })).toThrow();
    }

    expect(() => projectFileNodeSchema.parse({
      expandable: false,
      kind: "file",
      label: "/Users/person/secret.txt",
      node_id: NODE_ID,
      relative_path: "secret.txt",
      schema_version: 1,
    })).toThrow();
  });

  test("represents project and Other history groups explicitly", () => {
    expect(historyListQuerySchema.parse({
      group: { kind: "other" },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    }).group).toEqual({ kind: "other" });
    expect(historyListQuerySchema.parse({
      group: { kind: "project", project_id: PROJECT_ID },
      schema_version: 1,
    }).group).toEqual({ kind: "project", project_id: PROJECT_ID });
  });

  test("does not allow project output without a project", () => {
    expect(() => taskWorkspaceSelectionSchema.parse({
      display_title: "新任务",
      output_policy: "project",
    })).toThrow();
    expect(taskWorkspaceSelectionSchema.parse({
      display_title: " 新任务 ",
      output_policy: "project",
      project_id: PROJECT_ID,
    })).toEqual({
      display_title: "新任务",
      output_policy: "project",
      project_id: PROJECT_ID,
    });
  });

  test("keeps folder grants, pages, and previews bounded and opaque", () => {
    expect(projectFolderSelectionSchema.safeParse({
      derived_display_name: "春季新品",
      expires_at: "2026-08-12T10:05:00.000+08:00",
      selection_id: "project_selection_01k00000000000000000000000",
    }).success).toBe(true);
    expect(workspaceFileScopeSchema.safeParse({
      kind: "project",
      project_id: PROJECT_ID,
      root_path: "/private/project",
    }).success).toBe(false);
    expect(projectFilePageSchema.safeParse({
      cursor: null,
      items: [],
      scope: { kind: "global" },
      scope_revision: 0,
      schema_version: 1,
    }).success).toBe(true);
    expect(projectFilePreviewSchema.safeParse({
      kind: "text",
      label: "notes.txt",
      node_id: NODE_ID,
      schema_version: 1,
      text: "safe text",
    }).success).toBe(true);
    expect(projectFilePreviewSchema.safeParse({
      digest: "a".repeat(64),
      expires_at: "2026-08-12T10:05:00.000+08:00",
      kind: "media",
      label: "cover.png",
      media_type: "image/png",
      node_id: NODE_ID,
      preview_id: "project_preview_01k00000000000000000000000",
      schema_version: 1,
      size: 128,
      url: `onepix-project://project_preview_01k00000000000000000000001/${"a".repeat(64)}.mp4`,
    }).success).toBe(false);
    expect(projectFilePreviewSchema.safeParse({
      digest: "a".repeat(64),
      expires_at: "2026-08-12T10:05:00.000+08:00",
      kind: "media",
      label: "cover.png",
      media_type: "image/png",
      node_id: NODE_ID,
      preview_id: "project_preview_01k00000000000000000000000",
      schema_version: 1,
      size: 128,
      url: `onepix-project://project_preview_01k00000000000000000000000/${"a".repeat(64)}.png`,
    }).success).toBe(true);
    expect(projectFilePreviewSchema.safeParse({
      kind: "text",
      label: "notes.txt",
      node_id: NODE_ID,
      path: "/private/notes.txt",
      schema_version: 1,
      text: "safe text",
    }).success).toBe(false);
    expect(projectResourceValueSchema.safeParse({
      display_name: "/private/secret.txt",
      resource: {
        digest: "b".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: "task_01k00000000000000000000000",
      },
    }).success).toBe(false);
  });
});
