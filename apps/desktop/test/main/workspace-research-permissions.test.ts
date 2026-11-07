import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { FileWorkspaceOwnerStore } from "@onepix/persistence";
import { CreatorResearchImportHost } from "../../src/main/creator-research-import.js";

afterEach(() => vi.restoreAllMocks());

it("refuses a browser import into a workspace subtree denied to Agent writes before native dispatch", async () => {
  const task_id = "task_research_acl", session_id = "task_session_research_acl", output_prefix = `onepix-output/${task_id}`;
  const root_identity = "nfi1:windows:0000000000000001:00000000000000000000000000000002";
  const owner = { task_id, root_id:"root_global", scope: { kind: "global" }, root_identity, root_revision: 0, revoked: false, writable_prefixes: [],
    path_permissions: [{ schema_version: 1, path: `${output_prefix}/research`, write: false }] };
  vi.spyOn(FileWorkspaceOwnerStore.prototype, "get").mockResolvedValue(owner as never);
  const native = { mutate: vi.fn(async () => { throw Error("unexpected_native_dispatch"); }) };
  const host = new CreatorResearchImportHost({ root: "/unused", authority: {} as never, artifacts: {} as never,
    store: { getImport: async () => undefined } as never, native: native as never,
    workspaces: { describe: async () => ({ schema_version: 1, root_id: "root_global", task_id, output_prefix }) },
    files: { workspaceRoot: async () => ({ canonical: "/workspace", root_identity, revision: 0 }), statRelative: async () => ({ node: { kind: "directory" } }) } as never,
    clock: { now: () => new Date("2026-10-18T00:00:00Z") } });
  const observed = { page_id: `page_${"a".repeat(32)}`, snapshot_epoch: 1, viewport_epoch: 1 };
  const bytes = Buffer.from("downloaded public text");
  const source = { kind: "download" as const, source_url: "https://example.com/public.txt", observed, retrieved_at: "2026-10-18T00:00:00Z", content_digest: createHash("sha256").update(bytes).digest("hex"), content_type: "text/plain", rights: "unknown" as const };
  const context = { owner: { task_session_id: session_id, scope: "global", operation_id: "a".repeat(64), request: { command: { id: "browser.download" }, input: { observed } } }, revalidate: async () => undefined, markDispatched() {}, signal: new AbortController().signal };
  await expect(host.commit(context as never, bytes, source)).rejects.toThrow("research_workspace_not_authorized");
  expect(native.mutate).not.toHaveBeenCalled();
});
