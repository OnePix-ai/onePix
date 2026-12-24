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

describe("default output directory permissions", () => {
  const owner = { output_prefix: "onepix-output/task_current", writable_prefixes: [] };
  it("grants ordinary output writes and keeps managed media readable", () => {
    const policy = workspace.workspaceGrantPathPolicy(owner);
    for (const path of ["onepix-output", "onepix-output/task_current", "onepix-output/task_previous/notes.txt", "onepix-output/task_current/media-copy/video.mp4", "onepix-output/task_current/notes/media/document.txt"]) {
      expect(workspace.workspacePathAllows(policy, path, "read"), path).toBe(true);
      expect(workspace.workspacePathAllows(policy, path, "write"), path).toBe(true);
    }
    for (const path of ["onepix-output/task_current/media", "onepix-output/task_previous/media/video.mp4", "onepix-output/20261004_120000_abc/media/asset-manifest.v1.json"]) {
      expect(workspace.workspacePathAllows(policy, path, "read"), path).toBe(true);
      expect(workspace.workspacePathAllows(policy, path, "write"), path).toBe(false);
    }
    for (const path of ["", "sources", "sources/notes.txt", "onepix-output-old/notes.txt"]) {
      expect(workspace.workspacePathAllows(policy, path, "read"), path).toBe(true);
      expect(workspace.workspacePathAllows(policy, path, "write"), path).toBe(false);
    }
  });
  it("keeps protected media read-only even with an explicit filesystem root, parent and file write grant", () => {
    const path = "ONEPIX-OUTPUT/TASK_PREVIOUS/MeDiA/manifest.json";
    const policy = workspace.workspaceGrantPathPolicy({ ...owner, writable_prefixes: ["", path], path_permissions: [
      { schema_version: 1, path: "onepix-output", write: true },
      { schema_version: 1, path, write: true },
    ] });
    expect(workspace.workspacePathAllows(policy, path, "read")).toBe(true);
    expect(workspace.workspacePathAllows(policy, path, "write")).toBe(false);
    for (const parent of ["", "onepix-output", "onepix-output/task_previous", "ONEPIX-OUTPUT/TASK_PREVIOUS"]) {
      expect(workspace.workspaceSubtreeAllows(policy, parent, "read"), parent).toBe(true);
      expect(workspace.workspaceSubtreeAllows(policy, parent, "write"), parent).toBe(false);
    }
    expect(workspace.workspaceSubtreeAllows(policy, "onepix-output/task_previous/notes", "write")).toBe(true);
  });
  it("reserves managed names through Unicode case aliases", () => {
    const policy = workspace.workspaceGrantPathPolicy({ ...owner, writable_prefixes: [""] });
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_previous/medıa/video.mp4", "write")).toBe(false);
  });
  it("allows referencing managed media and copying media out to ordinary output", () => {
    const grant = workspace.workspaceDirectoryGrantSchema.parse({ schema_version: 1, grant_id: "grant_copy", root_id: "root_global", root_revision: 0,
      root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", task_id: "task_current", session_id: "creation_copy",
      ...workspace.workspaceGrantPathPolicy(owner), operations: ["import", "copy"], expires_at: "2026-09-12T10:00:00.000Z", revision: 0, max_operations: 8, max_bytes: 1024 });
    const source = { schema_version: 1 as const, root_id: "root_global", path: "onepix-output/task_previous/media/video.mp4", expected_sha256: "a".repeat(64) };
    const now = Date.parse("2026-09-12T09:00:00.000Z");
    expect(workspace.workspaceGrantAllows(grant, { ...source, operation: "import" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(grant, { ...source, operation: "copy", source_kind: "file", destination: "onepix-output/task_current/preview.mp4" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(grant, { ...source, operation: "copy", source_kind: "directory", path: "onepix-output/task_previous/media", destination: "onepix-output/task_current/media-copy" }, now)).toBe(true);
  });
  it("preserves explicit parent opt-outs and more specific child choices for both dimensions", () => {
    const policy = workspace.workspaceGrantPathPolicy({ ...owner, path_permissions: [
      { schema_version: 1, path: "onepix-output", read: false, write: false },
      { schema_version: 1, path: "onepix-output/task_previous/allowed", read: true, write: true },
      { schema_version: 1, path: "onepix-output/task_previous/allowed/private.txt", write: false },
    ] });
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_current/media/video.mp4", "read")).toBe(false);
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_current/media/video.mp4", "write")).toBe(false);
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_previous/allowed/notes.txt", "read")).toBe(true);
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_previous/allowed/notes.txt", "write")).toBe(true);
    expect(workspace.workspacePathAllows(policy, "onepix-output/task_previous/allowed/private.txt", "write")).toBe(false);
    expect(workspace.workspaceSubtreeAllows(policy, "onepix-output", "write")).toBe(false);
    expect(workspace.workspacePathAllows(workspace.workspaceGrantPathPolicy({ ...owner, source_read_revoked: true }), "onepix-output/task_current/notes.txt", "read")).toBe(false);
  });
});

describe("inherited workspace path permissions", () => {
  const now = Date.parse("2026-09-12T09:00:00.000Z");
  function grant(path_permissions: unknown[]) {
    return workspace.workspaceDirectoryGrantSchema.parse({ schema_version: 1, grant_id: "grant_acl", root_id: "root_global", root_revision: 0,
      root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", task_id: "task_acl", session_id: "creation_acl",
      readable_prefixes: [""], writable_prefixes: ["output"], protected_prefixes: ["output/media"], path_permissions,
      operations: ["read", "write", "patch", "stat", "copy", "move", "trash", "restore"], expires_at: "2026-09-12T10:00:00.000Z", revision: 1, max_operations: 8, max_bytes: 1024 });
  }
  it("inherits the nearest rule independently for read and write without matching sibling names", () => {
    const owner = grant([{ schema_version: 1, path: "sources", read: false, write: true }, { schema_version: 1, path: "sources/public", read: true }, { schema_version: 1, path: "sources/public/final.txt", write: false }]);
    const read = { schema_version: 1 as const, root_id: "root_global", operation: "read" as const, offset: 0, length: 5 };
    const write = { schema_version: 1 as const, root_id: "root_global", operation: "write" as const, text: "hello", expected_sha256: null };
    expect(workspace.workspaceGrantAllows(owner, { ...read, path: "sources/private.txt" }, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { ...read, path: "sources/public/final.txt" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(owner, { ...read, path: "sources-old/private.txt" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(owner, { ...write, path: "sources/private.txt" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(owner, { ...write, path: "sources/public/final.txt" }, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { ...write, path: "sources-old/private.txt" }, now)).toBe(false);
  });
  it("rejects directory aggregation and explicit write overrides across protected paths", () => {
    const owner = grant([{ schema_version: 1, path: "output/private", read: false, write: false }, { schema_version: 1, path: "output/media/video.mp4", write: true }]);
    expect(workspace.workspaceGrantAllows(owner, { schema_version: 1, root_id: "root_global", operation: "trash", path: "output", source_kind: "directory", expected_sha256: "a".repeat(64) }, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { schema_version: 1, root_id: "root_global", operation: "copy", path: "output", destination: "output/copy", source_kind: "directory", expected_sha256: "a".repeat(64) }, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { schema_version: 1, root_id: "root_global", operation: "write", path: "output/media/video.mp4", expected_sha256: null, text: "edited" }, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { schema_version: 1, root_id: "root_global", operation: "write", path: "output/media/other.mp4", expected_sha256: null, text: "edited" }, now)).toBe(false);
  });
  it.each(["patch", "move", "trash", "restore"] as const)("requires source read and write for %s while preserving write-only replacement operations", operation => {
    const owner = grant([{ schema_version: 1, path: "sources", read: false, write: true }]);
    owner.operations.push("mkdir", "export");
    const base = { schema_version: 1 as const, root_id: "root_global", path: "sources/secret.txt", expected_sha256: "a".repeat(64) };
    const command = workspace.workspaceCommandSchema.parse(operation === "patch" ? { ...base, operation, edits: [{ start: 0, end: 0, text: "prefix" }] }
      : operation === "move" ? { ...base, operation, source_kind: "file", destination: "output/public.txt" }
      : { ...base, operation, source_kind: "file", ...(operation === "restore" ? { trash_operation_id: "b".repeat(64) } : {}) });
    expect(workspace.workspaceGrantAllows(owner, command, now)).toBe(false);
    expect(workspace.workspaceGrantAllows(owner, { ...base, operation: "write", text: "replacement" }, now)).toBe(true);
    expect(workspace.workspaceGrantAllows(owner, { schema_version: 1, root_id: "root_global", operation: "mkdir", path: "sources/new-directory" }, now)).toBe(true);
    const exportCommand = workspace.workspaceCommandSchema.parse({ schema_version: 1, root_id: "root_global", operation: "export", path: "sources/new-resource.txt", resource: { schema_version: 1, task_id: "task_acl", id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) } });
    expect(workspace.workspaceGrantAllows(owner, exportCommand, now)).toBe(true);
    const allowed = { ...owner, path_permissions: [{ schema_version: 1 as const, path: "sources", read: true, write: true }] };
    expect(workspace.workspaceGrantAllows(allowed, command, now)).toBe(true);
  });
  it.each(["move", "trash", "restore"] as const)("rejects directory %s across a readable parent with an unreadable writable descendant", operation => {
    const owner = grant([{ schema_version: 1, path: "sources", write: true }, { schema_version: 1, path: "sources/secret.txt", read: false }]);
    const command = workspace.workspaceCommandSchema.parse({ schema_version: 1, root_id: "root_global", operation, path: "sources", source_kind: "directory", expected_sha256: "a".repeat(64),
      ...(operation === "move" ? { destination: "output/public" } : {}), ...(operation === "restore" ? { trash_operation_id: "b".repeat(64) } : {}) });
    expect(workspace.workspaceGrantAllows(owner, command, now)).toBe(false);
  });
  it("overwrites only the chosen dimension throughout the subtree, including unloaded descendants", () => {
    const rules = [{ schema_version: 1 as const, path: "sources/hidden", read: true, write: true }, { schema_version: 1 as const, path: "sources/hidden/deep.txt", read: false }, { schema_version: 1 as const, path: "sibling", read: false }];
    expect(workspace.updateWorkspacePathPermission(rules, "sources", "read", false)).toEqual([
      { schema_version: 1, path: "sibling", read: false }, { schema_version: 1, path: "sources", read: false }, { schema_version: 1, path: "sources/hidden", write: true },
    ]);
  });
  it("permits search traversal only along ancestors of explicitly readable exceptions without allowing their own reads", () => {
    const owner = grant([{ schema_version: 1, path: "private", read: false }, { schema_version: 1, path: "private/allowed/document.txt", read: true }]);
    expect(workspace.workspacePathCanTraverse(owner, "private")).toBe(true);
    expect(workspace.workspacePathCanTraverse(owner, "private/allowed")).toBe(true);
    expect(workspace.workspacePathCanTraverse(owner, "private/hidden")).toBe(false);
    expect(workspace.workspacePathAllows(owner, "private", "read")).toBe(false);
    expect(workspace.workspacePathAllows(owner, "private/allowed", "read")).toBe(false);
  });
});

it("limits editable paths by session mode and preserves explicit denials and managed files", () => {
  const original = {output_prefix:"onepix-output/task_a",writable_prefixes:[],path_permissions:[
    {schema_version:1 as const,path:"blocked",write:false,read:false},
    {schema_version:1 as const,path:"old",write:true},
  ]};
  const policy = (mode: "read-only"|"workspace-write"|"auto"|"full-access") => workspace.workspaceGrantPathPolicy(original, mode);
  const write = (mode: Parameters<typeof policy>[0], path:string) => workspace.workspacePathAllows(policy(mode),path,"write");
  expect(write("read-only", "onepix-output/new.txt")).toBe(false);
  expect(write("read-only", "old/new.txt")).toBe(false);
  expect(write("workspace-write", "new.txt")).toBe(false);
  expect(write("workspace-write","onepix-output/new.txt")).toBe(true);
  expect(write("full-access", "new.txt")).toBe(true);
  expect(write("full-access", "blocked/new.txt")).toBe(false);
  expect(workspace.workspacePathAllows(policy("full-access"),"blocked/new.txt","read")).toBe(false);
  expect(write("auto", "new.txt")).toBe(false);
});

it("fits the session root into a full grant even when the owner already has 32 write paths",()=>{
  const owner = { output_prefix:"onepix-output/task_a",writable_prefixes:Array.from({length:32},(_,i)=>"project-"+i) };
  const policy=workspace.workspaceGrantPathPolicy(owner,"full-access");
  expect(workspace.workspaceDirectoryGrantSchema.shape.writable_prefixes.safeParse(policy.writable_prefixes).success).toBe(true);
  expect(workspace.workspacePathAllows(policy,"new/document.md","write")).toBe(true);
});
