import { describe, expect, it } from "vitest";
import * as workspace from "../src/workspace.js";

describe("workspace command boundary", () => {
  it("accepts bounded relative intents and rejects caller authority and unsafe paths", () => {
    const parse = workspace.workspaceCommandSchema;
    expect(parse.safeParse({ schema_version: 1, root_id: "root_project", operation: "write", path: "onepix-output/task_123/notes.txt", text: "hello", expected_sha256: null }).success).toBe(true);
    for (const path of ["../outside", "onepix-output/../secret", "/tmp/out", "a\\b", ".env", ".onepix/settings.json", "a/.git/config", "a//b"]) {
      expect(parse.safeParse({ schema_version: 1, root_id: "root_project", operation: "write", path, text: "hello", expected_sha256: null }).success).toBe(false);
    }
    expect(parse.safeParse({ schema_version: 1, root_id: "root_project", operation: "write", path: "notes.txt", text: "hello", expected_sha256: null, grant: "all" }).success).toBe(false);
    expect(parse.safeParse({ schema_version: 1, root_id: "root_project", operation: "read", path: "notes.txt", offset: 0, length: 262145 }).success).toBe(false);
  });

  it("requires mutation preconditions and enforces prefix component and operation grants", () => {
    const grant = workspace.workspaceDirectoryGrantSchema.parse({ schema_version: 1,
      grant_id: "grant_abc", root_id: "root_project", root_revision: 4, root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002",
      task_id: "task_01k00000000000000000000000", session_id: "creation_abc",
      readable_prefixes: [""], writable_prefixes: ["onepix-output/task_123"],
      operations: ["read", "write", "copy"], expires_at: "2026-09-12T10:00:00.000Z",
      revision: 1, max_operations: 5, max_bytes: 262144,
    });
    const command = { schema_version: 1 as const, root_id: "root_project", operation: "write" as const, path: "onepix-output/task_123/a.txt", text: "hello", expected_sha256: null };
    expect(workspace.workspaceGrantAllows(grant, command, Date.parse("2026-09-12T09:00:00.000Z"))).toBe(true);
    for (const path of ["onepix-output/task_1234/a.txt", "original.txt"]) {
      expect(workspace.workspaceGrantAllows(grant, { ...command, path }, Date.parse("2026-09-12T09:00:00.000Z"))).toBe(false);
    }
    expect(workspace.workspaceGrantAllows(grant, command, Date.parse(grant.expires_at))).toBe(false);
    expect(workspace.workspaceCommandSchema.safeParse({ schema_version: 1, root_id: "root_project", operation: "trash", path: "original.txt" }).success).toBe(false);
    expect(workspace.workspaceGrantAllows(grant, { schema_version: 1, root_id: "root_project", operation: "copy", source_kind: "file", path: "original.txt", destination: "onepix-output/task_123/copy.txt", expected_sha256: "a".repeat(64) }, Date.parse("2026-09-12T09:00:00.000Z"))).toBe(true);
  });
});

it("the new host policy explicitly admits workspace writes", async () => {
  const { defaultCreationLocalToolPolicy } = await import("../src/creation-local-tools.js");
  expect(defaultCreationLocalToolPolicy.workspace_mutations?.map(ref => ref.id)).toContain("workspace.write");
});

it("protects kernel media and its destructive ancestors while preserving ordinary output writes", () => {
  const grant = { schema_version: 1 as const, grant_id: "grant_abc", root_id: "root_global", root_revision: 0, root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", task_id: "task_01k00000000000000000000000", session_id: "task_session_01k00000000000000000000000", readable_prefixes: [""], writable_prefixes: ["onepix-output/task_abc"], protected_prefixes: ["onepix-output/task_abc/media"], operations: ["write", "trash"] as ("write" | "trash")[], expires_at: "2026-09-12T10:00:00.000Z", revision: 0, max_operations: 5, max_bytes: 1024 };
  const now = Date.parse("2026-09-12T09:00:00.000Z");
  expect(workspace.workspaceGrantAllows(grant, { schema_version: 1, root_id: "root_global", operation: "write", path: "onepix-output/task_abc/notes.txt", text: "hello", expected_sha256: null }, now)).toBe(true);
  for (const path of ["onepix-output/task_abc/media/video.mp4", "onepix-output/task_abc"]) expect(workspace.workspaceGrantAllows(grant, { schema_version: 1, root_id: "root_global", operation: "trash", path, expected_sha256: "a".repeat(64), source_kind: "directory" }, now)).toBe(false);
});

it("validates the exact persisted output owner reference used by kernel admissions", () => {
  expect(workspace.workspaceOutputOwnerRefSchema.safeParse({ schema_version: 1, task_session_id: "task_session_01k00000000000000000000000", task_id: "task_01k00000000000000000000000", original_sha256: "a".repeat(64) }).success).toBe(true);
  expect(workspace.workspaceOutputOwnerRefSchema.safeParse({ schema_version: 1, task_session_id: "task_session_01k00000000000000000000000", task_id: "task_01k00000000000000000000000", original_sha256: "not-a-digest" }).success).toBe(false);
});
