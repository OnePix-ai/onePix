import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileWorkspaceOwnerStore } from "../src/workspace-owner-store.js";

describe("workspace original owner evidence", () => {
  it("persists one original task owner and rejects changed intent after restart", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-workspace-owner-")));
    try {
      const input = { schema_version: 2, session_id: "task_session_01k00000000000000000000000", original_sha256: "a".repeat(64),
        source: "initialization", source_operation_id: "initialize_abc", task_id: "task_01k00000000000000000000000",
        root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0, scope: { kind: "global" },
        created_at: "2026-09-12T09:00:00.000Z", writable_prefixes: ["onepix-output/task_01k00000000000000000000000"], revision: 0, revoked: false };
      const first = await new FileWorkspaceOwnerStore(root).create(input);
      expect(await new FileWorkspaceOwnerStore(root).create(input)).toEqual(first);
      await expect(new FileWorkspaceOwnerStore(root).create({ ...input, task_id: "task_01k00000000000000000000001" })).rejects.toThrow("workspace_owner_conflict");
      const revoked = await new FileWorkspaceOwnerStore(root).updateGrant(input.session_id, 0, { writable_prefixes: [], revoked: true });
      expect(revoked.revision).toBe(1);
      expect((await new FileWorkspaceOwnerStore(root).get(input.session_id))?.revoked).toBe(true);
      await expect(new FileWorkspaceOwnerStore(root).updateGrant(input.session_id, 0, { writable_prefixes: [""], revoked: false })).rejects.toThrow("workspace_grant_conflict");
    } finally { /* Original fixtures remain in the trial output. */ }
  });
});

it("retains import intent across restart and binds the resource result to its original operation", async () => {
  const { FileWorkspaceOperationStore } = await import("../src/workspace-owner-store.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-workspace-import-evidence-")));
  try {
    const operation_id = "a".repeat(64), binding_sha256 = "b".repeat(64), task_id = "task_01k00000000000000000000000";
    const store = new FileWorkspaceOperationStore(root);
    await store.create({ schema_version: 2, operation_id, binding_sha256, task_id, session_id: "task_session_01k00000000000000000000000", action_id: "action_original", command_sha256: "c".repeat(64), root_id: "root_global", root_identity: "nfi1:windows:0000000000000001:00000000000000000000000000000002", root_revision: 0 });
    expect(await store.reserveImport(operation_id)).toBe(true);
    const restarted = new FileWorkspaceOperationStore(root);
    expect(await restarted.reserveImport(operation_id)).toBe(false);
    expect(await restarted.getImport(operation_id)).toBeUndefined();
    const receipt = { schema_version: 1, operation_id, binding_sha256, status: "committed", sha256: "d".repeat(64), byte_count: 5,
      resource: { schema_version: 1, task_id, id: `res_${"a".repeat(26)}`, digest: "d".repeat(64) }, display_name: "voice.wav" };
    await restarted.finishImport(operation_id, receipt);
    expect(await new FileWorkspaceOperationStore(root).getImport(operation_id)).toEqual(receipt);
    await expect(restarted.finishImport(operation_id, { ...receipt, binding_sha256: "e".repeat(64) })).rejects.toThrow("workspace_import_conflict");
  } finally { /* Original fixtures remain in the trial output. */ }
});
