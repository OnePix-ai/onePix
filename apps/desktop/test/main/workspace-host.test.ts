import {workspaceMutationReceiptSchema,type WorkspaceMutationReceiptV1} from "@onepix/agent-contracts";
import { workspaceOperationEvidenceFixture } from "../../../../tests/support/workspace-operation-evidence-fixture.js";
import type { TaskResourceStore as TaskResourceStoreType } from "@onepix/persistence";
import { describe, expect, it } from "vitest";
import { WorkspaceHost, type WorkspaceHostBinding } from "../../src/main/workspace-host.js";

const evidence = workspaceOperationEvidenceFixture;
const original = (): WorkspaceHostBinding => ({
  scope: { kind: "global" }, operation_id: "a".repeat(64), lease_id: "project_01k00000000000000000000000",
  grant: { schema_version: 1, grant_id: "grant_abc", root_id: "root_global", root_revision: 0,
    root_identity: `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"a".repeat(32)}`, task_id: "task_01k00000000000000000000000", session_id: "creation_abc",
    readable_prefixes: [""], writable_prefixes: ["onepix-output/task_123"], operations: ["write", "read"],
    expires_at: "2026-09-12T10:00:00.000Z", revision: 1, max_operations: 5, max_bytes: 262144 },
});
const command = { schema_version: 1, root_id: "root_global", operation: "write", path: "onepix-output/task_123/a.txt", text: "hello", expected_sha256: null };
const request = { session_id: "creation_abc", action_id: "action_abc", command };

describe("WorkspaceHost trusted admission", () => {
  it.each([
    ["workspace_time_binding_mismatch", "workspace_time_binding_mismatch"],
    ["workspace_not_authorized", "workspace_not_authorized"],
    ["workspace_time_expired", "workspace_operation_timeout"],
    ["workspace_time_expired /private/path", "workspace_authority_changed"],
  ])("fails closed if a read loses authority after file access (%s)", async (failure, code) => {
    const owner = original();
    let reads = 0;
    const host = new WorkspaceHost({
      evidence: evidence(), now: () => Date.parse("2026-09-12T09:00:00Z"),
      authenticate: async (_request, phase) => {
        if (phase === "commit") throw Error(failure);
        return owner;
      },
      files: {
        workspaceRoot: async () => ({canonical:"/actual/global", root_identity:owner.grant.root_identity, revision:0}),
        readRelativeText: async () => { reads++; return {text:"unconfirmed"}; },
      } as never,
      native: {} as never,
    });
    const read = {schema_version:1, root_id:"root_global", operation:"read", path:"brief.md", offset:0, length:16};
    await expect(host.execute({...request,command:read},new AbortController().signal)).rejects.toMatchObject({message:code});
    expect(reads).toBe(1);
  });
  it("rejects ordinary mutations of managed output and its directories before native dispatch", async () => {
    const owner = original();
    owner.grant.writable_prefixes = [""];
    const parent = "onepix-output/task_other", media = `${parent}/media/video.mp4`, notes = `${parent}/notes.txt`;
    owner.grant.path_permissions = [{ schema_version: 1, path: parent, write: true }, { schema_version: 1, path: media, write: true }];
    owner.grant.operations.push("patch", "mkdir", "copy", "move", "trash", "restore", "export");
    const digest = "b".repeat(64), source = { schema_version: 1, root_id: "root_global", path: media, expected_sha256: digest };
    const directory = { ...source, source_kind: "directory", path: parent };
    let nativeCalls = 0;
    const deny = async () => { nativeCalls++; throw Error("unexpected_native_dispatch"); };
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: owner.grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined } as never,
      native: { lookup: deny, mutate: deny, reconcile: deny, digest: deny } });
    for (const command of [
      { ...source, operation: "write", text: "edited" },
      { ...source, operation: "patch", edits: [{ start: 0, end: 0, text: "edited" }] },
      { schema_version: 1, root_id: "root_global", operation: "mkdir", path: `${parent}/media/new` },
      { ...source, operation: "copy", path: notes, destination: media },
      { ...source, operation: "move", destination: notes },
      { ...source, operation: "trash" },
      { ...source, operation: "restore", trash_operation_id: digest },
      { ...directory, operation: "move", destination: "archive" },
      { ...directory, operation: "copy", path: "archive", destination: parent },
      { ...directory, operation: "trash", path: "onepix-output" },
      { ...directory, operation: "restore", trash_operation_id: digest },
      { schema_version: 1, root_id: "root_global", operation: "export", path: media, resource: { schema_version: 1, task_id: owner.grant.task_id, id: `res_${"a".repeat(26)}`, digest } },
    ]) {
      await expect(host.execute({ ...request, command }, new AbortController().signal), command.operation).rejects.toThrow("workspace_not_authorized");
    }
    expect(nativeCalls).toBe(0);
  });
  it("checks exact mutation destination spelling without requiring a saved path rule", async () => {
    const owner = original();
    owner.grant.writable_prefixes = [""];
    owner.grant.operations.push("copy");
    const alias = "ONEPIX~1/TASK_OTHER/media/copied.txt";
    let mutations = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: owner.grant.root_identity, revision: 0 }),
        assertPermissionPathSpelling: async (_scope: unknown, path: string) => { if (path === alias) throw Error("workspace_path_spelling_mismatch"); } } as never,
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => missing(input), mutate: async () => { mutations++; throw Error("unexpected mutation"); } } as never });
    await expect(host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "copy", path: "notes.txt", destination: alias, expected_sha256: "a".repeat(64) } }, new AbortController().signal)).rejects.toThrow("workspace_path_spelling_mismatch");
    expect(mutations).toBe(0);
  });
  it.each(["patch", "move", "trash", "restore"] as const)("refuses unreadable write-only %s sources before content reads or native dispatch", async operation => {
    const owner = original(); owner.grant.operations.push(operation); owner.grant.path_permissions = [{ schema_version: 1, path: "secret.txt", read: false, write: true }];
    const base = { schema_version: 1, root_id: "root_global", path: "secret.txt", expected_sha256: "a".repeat(64) };
    const command = operation === "patch" ? { ...base, operation, edits: [{ start: 0, end: 0, text: "prefix" }] }
      : operation === "move" ? { ...base, operation, source_kind: "file", destination: "onepix-output/task_123/public.txt" }
      : { ...base, operation, source_kind: "file", ...(operation === "restore" ? { trash_operation_id: "b".repeat(64) } : {}) };
    let contentReads = 0, nativeCalls = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: owner.grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined,
        readRelativeText: async () => { contentReads++; throw Error("unexpected_content_read"); } } as never,
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => { nativeCalls++; return missing(input); }, mutate: async () => { nativeCalls++; throw Error("unexpected_native_dispatch"); } } as never });
    await expect(host.execute({ ...request, command }, new AbortController().signal)).rejects.toThrow("workspace_not_authorized");
    expect(contentReads).toBe(0); expect(nativeCalls).toBe(0);
  });
  it("rejects an existing filesystem alias before a literal path rule can be bypassed", async () => {
    const owner = original(); owner.grant.writable_prefixes = [""]; owner.grant.path_permissions = [{ schema_version: 1, path: "CaseTarget.txt", write: false }];
    let mutations = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: owner.grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => { throw Error("workspace_path_spelling_mismatch"); } } as never,
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => missing(input), mutate: async () => { mutations++; throw Error("unexpected mutation"); } } as never });
    await expect(host.execute({ ...request, command: { ...command, path: "casetarget.txt" } }, new AbortController().signal)).rejects.toThrow("workspace_path_spelling_mismatch");
    expect(mutations).toBe(0);
  });
  it("rechecks a path-specific denial immediately before commit", async () => {
    let current = original(), commits = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => current, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: current.grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined } as never,
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => missing(input), mutate: async (_input: unknown, admit: () => Promise<void>) => {
        current = { ...current, grant: { ...current.grant, revision: 2, path_permissions: [{ schema_version: 1, path: command.path, write: false }] } };
        await admit(); commits++; throw Error("unexpected commit");
      } } as never });
    await expect(host.execute(request, new AbortController().signal)).rejects.toThrow("workspace_authority_changed"); expect(commits).toBe(0);
  });
  it("does not digest a directory containing a denied read descendant", async () => {
    const owner = original(); owner.grant.operations.push("stat"); owner.grant.path_permissions = [{ schema_version: 1, path: "sources/private", read: false }];
    let digests = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: owner.grant.root_identity, revision: 0 }), statRelative: async () => ({ node: { kind: "directory" }, sha256: null }) } as never,
      native: { digest: async () => { digests++; return { sha256: "a".repeat(64), byte_count: 9 }; } } as never });
    await expect(host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "stat", path: "sources" } }, new AbortController().signal)).rejects.toThrow("workspace_not_authorized");
    expect(digests).toBe(0);
  });
  it("rechecks current grants immediately before native commit and rejects revocation", async () => {
    let current = original();
    let commits = 0;
    const host = new WorkspaceHost({ evidence: evidence(),
      authenticate: async () => current,
      now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined } as never,
      native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => missing(input), mutate: async (_input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { current = { ...current, grant: { ...current.grant, revision: 2, writable_prefixes: [] } }; await admit(); commits++; throw Error("unexpected commit"); } } as never,
    });
    await expect(host.execute(request, new AbortController().signal)).rejects.toThrow("workspace_authority_changed");
    expect(commits).toBe(0);
  });

  it("rejects prefix lookalikes and rebound task/root before native dispatch", async () => {
    let dispatched = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => original(), now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }) } as never,
      native: { mutate: async () => { dispatched++; throw Error("unexpected"); } } as never });
    await expect(host.execute({ ...request, command: { ...command, path: "onepix-output/task_1234/a.txt" } }, new AbortController().signal)).rejects.toThrow("workspace_not_authorized");
    await expect(host.execute({ ...request, session_id: "creation_other" }, new AbortController().signal)).rejects.toThrow("workspace_not_authorized");
    expect(dispatched).toBe(0);
  });

  it("reconciles an original receipt read-only and invalidates the actual panel scope on commit", async () => {
    let invalidations = 0;
    let mutations = 0;
    let saved: unknown;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => original(), now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined, invalidatePaths: (_scope: unknown, paths: string[]) => { expect(paths).toEqual([command.path]); invalidations++; } } as never,
      native: { mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { await admit(); mutations++; saved = { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: "b".repeat(64), byte_count: 5 }; return saved; }, lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => saved ?? missing(input) } as never });
    const receipt = await host.execute(request, new AbortController().signal);
    expect(invalidations).toBe(1);
    expect(await host.lookup(request, new AbortController().signal)).toEqual(receipt);
    expect(mutations).toBe(1);
  });
});

it("exports owned resource bytes as a native stream with the grant byte budget", async () => {
  const owner = original(); owner.grant.operations.push("export");
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined, invalidatePaths() {} } as never,
    resources: { withStream: async (_ref: unknown, consume: (source: unknown) => Promise<unknown>) => consume({ size: 5, sha256: "b".repeat(64), chunks: (async function* () { yield Buffer.from("hello"); })() }) } as never,
    native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => ({ schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "missing", sha256: null, byte_count: 0 }), mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => {
      expect(input.text).toBeUndefined(); expect(input.max_bytes).toBe(owner.grant.max_bytes);
      const parts: Uint8Array[] = []; for await (const chunk of input.content!.chunks()) parts.push(chunk);
      expect(Buffer.concat(parts).toString()).toBe("hello"); await admit();
      return { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: "b".repeat(64), byte_count: 5 };
    } } as never });
  expect(await host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "export", path: "onepix-output/task_123/voice.wav", resource: { schema_version: 1, task_id: owner.grant.task_id, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) } } }, new AbortController().signal)).toMatchObject({ status: "committed" });
});

it("looks up immutable original operation binding after grant revocation and rejects altered input", async () => {
  let owner = original(); let saved: unknown; let effects = 0;
  const records = evidence();
  const host = new WorkspaceHost({ evidence: records, authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined, invalidatePaths() {} } as never,
    native: { mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { await admit(); effects++; saved = { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: "b".repeat(64), byte_count: 5 }; return saved; }, lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => { if (!saved) return missing(input); expect(input.binding_sha256).toBe((saved as { binding_sha256: string }).binding_sha256); return saved; } } as never });
  const result = await host.execute(request, new AbortController().signal);
  owner = { ...owner, grant: { ...owner.grant, revision: 4, writable_prefixes: [], expires_at: "2026-09-12T08:00:00.000Z" } };
  expect(await host.lookup(request, new AbortController().signal)).toEqual(result);
  await expect(host.lookup({ ...request, command: { ...command, text: "changed" } }, new AbortController().signal)).rejects.toThrow("workspace_operation_conflict");
  expect(effects).toBe(1);
});

it("retains an interrupted original import and reconciles its exact saved resource without importing again", async () => {
  const owner = original(); owner.grant.operations.push("import");
  let imported = 0; let result: unknown; let reserved = false;
  const records = { ...evidence(), getImport: async () => result,
    reserveImport: async () => { if (reserved) return false; reserved = true; return true; },
    finishImport: async (_id: string, value: unknown) => { result = value; } };
  const resource = { schema_version: 1, task_id: owner.grant.task_id, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) };
  const host = new WorkspaceHost({ evidence: records as never, authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }),
      statRelative: async () => ({ node: { node_id: "node_original", kind: "file", size: 5 }, sha256: resource.digest }),
      reference: async () => { imported++; return { display_name: "voice.wav", resource }; } } as never,
    native: { lookup: async () => { throw Error("import is not a native operation"); } } as never });
  const input = { ...request, command: { schema_version: 1, root_id: "root_global", operation: "import", path: "voice.wav", expected_sha256: resource.digest } };
  const first = await host.execute(input, new AbortController().signal);
  expect(first).toMatchObject({ status: "committed", resource });
  expect(await host.lookup(input, new AbortController().signal)).toEqual(first);
  expect(await host.execute(input, new AbortController().signal)).toEqual(first);
  expect(imported).toBe(1);
  result = undefined;
  expect(await host.execute(input, new AbortController().signal)).toMatchObject({ status: "retained" });
  expect(imported).toBe(1);
});

it("passes original import digest and budget into the owned handle admission boundary", async () => {
  const owner = original(); owner.grant.operations.push("import"); let checked = false;
  const records = { ...evidence(), getImport: async () => undefined, reserveImport: async () => true, finishImport: async () => undefined };
  const host = new WorkspaceHost({ evidence: records, authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }),
      statRelative: async () => ({ node: { node_id: "node_original", kind: "file", size: 5 }, sha256: "b".repeat(64) }),
      reference: async (_request: unknown, boundary: { expectedSha256: string; maxBytes: number; admit(): Promise<void> }) => {
        expect(boundary.expectedSha256).toBe("b".repeat(64)); expect(boundary.maxBytes).toBe(owner.grant.max_bytes);
        owner.grant.revision++; await boundary.admit(); checked = true; throw Error("unexpected publication");
      } } as never, native: {} as never });
  await expect(host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "import", path: "voice.wav", expected_sha256: "b".repeat(64) } }, new AbortController().signal)).rejects.toThrow("workspace_authority_changed");
  expect(checked).toBe(false);
});

it.each(["committed", "retained"] as const)("returns original %s export evidence on execute replay without opening unused streams", async status => {
  const owner = original(); owner.grant.operations.push("export"); let streams = 0, invalidations = 0;
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined, invalidatePaths: () => { invalidations++; } } as never,
    resources: { withStream: async () => { streams++; throw Error("unused stream cannot complete"); } } as never,
    native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => ({ schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: status === "committed" ? "exact-effect-proof" : status, sha256: "b".repeat(64), byte_count: 5 }), reconcile: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding, admit: () => Promise<void>) => { await admit(); return {schema_version:1,operation_id:input.operation_id,binding_sha256:input.binding_sha256,status,sha256:"b".repeat(64),byte_count:5}; } } as never });
  const input = { ...request, command: { schema_version: 1, root_id: "root_global", operation: "export", path: "onepix-output/task_123/voice.wav", resource: { schema_version: 1, task_id: owner.grant.task_id, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) } } };
  expect(await host.execute(input, new AbortController().signal)).toMatchObject({ status });
  expect(await host.execute(input, new AbortController().signal)).toMatchObject({ status });
  expect(streams).toBe(0); expect(invalidations).toBe(status === "committed" ? 2 : 0);
});

it("passes the original whole-source digest budget and cancellation to stat and range reads", async () => {
  const owner = original(); owner.grant.operations.push("stat"); owner.grant.max_bytes = 4;
  const signal = new AbortController().signal;
  const check = async (input: { max_bytes: number; signal: AbortSignal }) => { expect(input.max_bytes).toBe(4); expect(input.signal).toBe(signal); throw Error("bounded_source_rejected"); };
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"), files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), statRelative: check, readRelativeText: check } as never, native: {} as never });
  await expect(host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "stat", path: "brief.txt" } }, signal)).rejects.toThrow("bounded_source_rejected");
});

it("replays an export backed by the real owned resource stream without consuming it twice", async () => {
  const { mkdtemp, realpath, rm, open, writeFile } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { TaskResourceStore } = await import("@onepix/persistence");
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-export-replay-")));
  try {
    const owner = original(); owner.grant.operations.push("export"); const resources = new TaskResourceStore(root);
    const sourcePath = join(root, "voice.wav"); await writeFile(sourcePath, Buffer.from("RIFF\u0010\u0000\u0000\u0000WAVEfmt ", "binary"));
    const handle = await open(sourcePath, "r");
    const ref = await resources.import(owner.grant.task_id, { handle, displayName: "voice.wav", mediaType: "audio/wav", assertIdentity: async () => { expect((await handle.stat()).isFile()).toBe(true); } }).finally(() => handle.close());
    let streams = 0, result: import("@onepix/agent-contracts").WorkspaceMutationReceiptV1 | undefined;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", root_identity: original().grant.root_identity, revision: 0 }), assertPermissionPathSpelling: async () => undefined, invalidatePaths() {} } as never,
      resources: { withStream: async (...args: Parameters<TaskResourceStoreType["withStream"]>) => { streams++; return resources.withStream(...args); } } as Pick<TaskResourceStoreType, "withStream">,
      native: {
        reconcile: async (_input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding, admit: () => Promise<void>) => { await admit(); if(!result) throw Error("original_native_receipt_missing"); return result; },
        lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => result ?? { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "missing", sha256: null, byte_count: 0 },
        mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { for await (const _chunk of input.content!.chunks()) { /* actual owned reader validates hash/identity */ } await admit(); return result = { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: input.content!.sha256, byte_count: input.content!.byte_count }; },
      } as never });
    const input = { ...request, command: { schema_version: 1, root_id: "root_global", operation: "export", path: "onepix-output/task_123/data.json", resource: ref } };
    const first = await host.execute(input, new AbortController().signal);
    expect(await host.execute(input, new AbortController().signal)).toEqual(first);
    result = { ...result!, status: "retained" };
    expect(await host.execute(input, new AbortController().signal)).toEqual(result);
    expect(streams).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("reads the original mutation binding at commit without entering the native lease",async()=>{
 const phases:string[]=[];let nativeLookups=0;
 const host=new WorkspaceHost({evidence:evidence(),authenticate:async(_request,phase)=>{phases.push(phase);return original();},now:()=>Date.parse("2026-09-12T09:00:00.000Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:original().grant.root_identity,revision:0}),assertPermissionPathSpelling:async()=>undefined,invalidatePaths:()=>{}} as never,native:{mutate:async(input:import("../../src/main/workspace-host.js").NativeWorkspaceMutation,admit:()=>Promise<void>)=>{await admit();return {schema_version:1,operation_id:input.operation_id,binding_sha256:input.binding_sha256,status:"committed",sha256:"b".repeat(64),byte_count:5};},lookup:async(input:import("../../src/main/workspace-host.js").NativeWorkspaceBinding)=>{nativeLookups++;return missing(input);}} as never});
 const receipt=await host.execute(request,new AbortController().signal) as {operation_id:string;binding_sha256:string};
 const binding=await host.readOriginalMutationBinding(request,new AbortController().signal);
 expect(binding).toEqual({operation_id:receipt.operation_id,binding_sha256:receipt.binding_sha256});expect(nativeLookups).toBe(1);expect(phases.at(-1)).toBe("lookup");
 await expect(host.readOriginalMutationBinding({...request,command:{...command,text:"Substituted original input"}},new AbortController().signal)).rejects.toThrow("workspace_operation_conflict");expect(nativeLookups).toBe(1);
});

function missing(input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) { return {schema_version:1 as const,operation_id:input.operation_id,binding_sha256:input.binding_sha256,status:"missing" as const,sha256:null,byte_count:0}; }


it.each(["matching","missing-completion","missing-witness","wrong-native-owner","wrong-native-receipt","wrong-native-object-witness","completion-changed"] as const)("joins original Main native custody with %s evidence without replay",async variant=>{
 const owner=original();owner.grant.operations.push("move");owner.grant.writable_prefixes=[""];
 const command={schema_version:1 as const,root_id:"root_global",operation:"move" as const,source_kind:"file" as const,path:"a.txt",destination:"b.txt",expected_sha256:"c".repeat(64)};
 const request={session_id:owner.grant.session_id,action_id:"action_original_move",command};const records=evidence();
 const {canonicalCreationValue}=await import("@onepix/application"),{createHash}=await import("node:crypto");const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
 const operation_id=owner.operation_id,binding_sha256=hash({original:owner,command});
 const originalRecord={schema_version:2 as const,operation_id,binding_sha256,task_id:owner.grant.task_id,session_id:request.session_id,action_id:request.action_id,command_sha256:hash(command),root_id:owner.grant.root_id,root_identity:owner.grant.root_identity,root_revision:owner.grant.root_revision};await records.create(originalRecord);
 const witness={schema_version:1 as const,custody_root_identity:owner.grant.root_identity,custody_namespace_identity:owner.grant.root_identity,record_identity:owner.grant.root_identity,record_sha256:"e".repeat(64),operation_id,binding_sha256};
 const receipt={schema_version:1 as const,operation_id,binding_sha256,status:"committed" as const,sha256:command.expected_sha256,byte_count:8};
 const completion={schema_version:2 as const,id:operation_id+":completion",original:originalRecord,receipt,history_witness:witness};let reads=0,effects=0,historyCalls=0;
 const deny=async()=>{effects++;throw Error("No mutation or live lookup fallback");};
 const host=new WorkspaceHost({evidence:{...records,getCompletionRecord:async()=>{reads++;if(variant==="missing-completion")return undefined;if(variant==="missing-witness")return {...completion,history_witness:undefined};return variant==="completion-changed"&&reads>1?{...completion,history_witness:{...witness,record_sha256:"f".repeat(64)}}:completion;}},authenticate:async()=>owner,now:()=>Date.parse("2026-09-12T09:00:00.000Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:owner.grant.root_identity,revision:0})} as never,native:{mutate:deny,lookup:deny,reconcile:deny,digest:deny,history:async input=>{
   historyCalls++;expect(input.entries).toHaveLength(1);expect(input.entries[0]?.witness).toEqual(witness);
   const proof:import("../../src/main/workspace-host.js").NativeWorkspaceHistoryProof={operation_id,binding_sha256,owner:{session_id:request.session_id,task_id:owner.grant.task_id,action_id:request.action_id,command_sha256:hash(command)},source_identity:owner.grant.root_identity,target_identity:owner.grant.root_identity,operation:"move",path:"a.txt",destination:"b.txt",trash_operation_id:null,receipt:{...receipt},witness:{...witness},current_trash:false};
   if(variant==="wrong-native-owner")proof.owner.action_id="foreign";
   if(variant==="wrong-native-receipt")proof.receipt.byte_count=9;
   if(variant==="wrong-native-object-witness")proof.witness={...witness,record_sha256:"f".repeat(64)};
   return [proof];
 }}});
 if(variant==="matching")expect(await host.observeOriginalMutations([request],undefined,new AbortController().signal)).toHaveLength(1);
 else await expect(host.observeOriginalMutations([request],undefined,new AbortController().signal)).rejects.toThrow();
 expect(effects).toBe(0);expect(historyCalls).toBe(variant==="missing-completion"||variant==="missing-witness"?0:1);
});
it("never accepts a committed file transition without original native custody",async()=>{
 const owner=original();owner.grant.operations.push("move");owner.grant.writable_prefixes=[""];let completed=0;
 const records=evidence(),host=new WorkspaceHost({evidence:{...records,finishCompletion:async()=>{completed++;}},authenticate:async()=>owner,now:()=>Date.parse("2026-09-12T09:00:00.000Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:owner.grant.root_identity,revision:0}),assertPermissionPathSpelling:async()=>undefined} as never,native:{lookup:async input=>missing(input),mutate:async(input,admit)=>{await admit();return {schema_version:1,operation_id:input.operation_id,binding_sha256:input.binding_sha256,status:"committed",sha256:"c".repeat(64),byte_count:8};},reconcile:async()=>{throw Error("no replay");},digest:async()=>{throw Error("no digest");}}});
 await expect(host.execute({session_id:owner.grant.session_id,action_id:"move_original",command:{schema_version:1,root_id:"root_global",operation:"move",source_kind:"file",path:"a.txt",destination:"b.txt",expected_sha256:"c".repeat(64)}},new AbortController().signal)).rejects.toThrow("workspace_native_outcome_unknown");expect(completed).toBe(0);
});

// Main unit ports: proof values below do not claim real Native execution.
it.each(["matching","missing-completion","missing-witness","ordinary","foreign-owner","foreign-witness","foreign-receipt","changed-completion"] as const)("joins separate original trial setup custody with %s Main evidence",async variant=>{
 const {canonicalCreationValue}=await import("@onepix/application"),{createHash}=await import("node:crypto");const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
 const base=original(),command={schema_version:1 as const,root_id:base.grant.root_id,operation:"mkdir" as const,path:"scratch"},request={session_id:base.grant.session_id,action_id:"setup-original",command};
 const trial_setup:import("../../src/main/workspace-host.js").NativeWorkspaceSetupDescriptor={schema_version:1,kind:"trial-directory-setup",owner:{session_id:request.session_id,task_id:base.grant.task_id,action_id:request.action_id,command_sha256:hash(command)},trial_id:"trial",original_owner_digest:"d".repeat(64),trial_action_id:"trial-action",trial_operation_id:"trial-operation",candidate_sha256:"e".repeat(64),page_sha256:"f".repeat(64),path:"scratch"};
 const owner={...base,...(variant==="ordinary"?{}:{trial_setup})},records=evidence(),operation_id=owner.operation_id,binding_sha256=hash({original:owner,command}),identity=owner.grant.root_identity;
 const operation={schema_version:2 as const,operation_id,binding_sha256,task_id:owner.grant.task_id,session_id:request.session_id,action_id:request.action_id,command_sha256:hash(command),root_id:owner.grant.root_id,root_identity:identity,root_revision:owner.grant.root_revision,...(variant==="ordinary"?{}:{trial_setup})};await records.create(operation);
 const witness:import("../../src/main/workspace-host.js").NativeWorkspaceSetupWitness={schema_version:1,kind:"directory-setup-witness",custody:{schema_version:1,custody_root_identity:identity,custody_namespace_identity:identity,record_identity:identity,record_sha256:"e".repeat(64),operation_id,binding_sha256},root_identity:identity,path:"scratch",target_identity:identity,parents:[],parent_identity:identity};
 const receipt={schema_version:1 as const,operation_id,binding_sha256,status:"committed" as const,sha256:null,byte_count:0};const completion={schema_version:2 as const,id:operation_id+":completion",original:operation,receipt,...(variant==="missing-witness"?{}:{setup_witness:witness})};let reads=0,nativeReads=0,effects=0;
 const deny=async()=>{effects++;throw Error("No native mutation/live lookup/repair in setup proof");};
 const host=new WorkspaceHost({evidence:{...records,getCompletionRecord:async()=>{reads++;return variant==="missing-completion"?undefined:variant==="changed-completion"&&reads>1?{...completion,receipt:{...receipt,byte_count:1}}:completion;}},authenticate:async()=>owner,now:()=>Date.parse("2026-09-12T09:00:00.000Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:identity,revision:0})} as never,native:{mutate:deny,lookup:deny,reconcile:deny,digest:deny,trialSetup:async input=>{
  nativeReads++;const proof:import("../../src/main/workspace-host.js").NativeWorkspaceSetupProof={schema_version:1,kind:"historical-directory-setup-proof",guard:structuredClone(input.guard),receipt:{...receipt,byte_count:0}};
  if(variant==="foreign-owner")proof.guard.setup.owner.action_id="foreign";if(variant==="foreign-witness")proof.guard.witness.custody.record_sha256="f".repeat(64);if(variant==="foreign-receipt")proof.receipt.binding_sha256="f".repeat(64);return proof;
 }}});
 if(variant==="matching"){
  const saved=await host.readOriginalTrialSetup(request,new AbortController().signal);expect(nativeReads).toBe(0);expect(saved.guard.witness).toEqual(witness);
  expect(await host.observeOriginalTrialSetup(request,new AbortController().signal)).toEqual(saved);expect(nativeReads).toBe(1);
 }else await expect(host.observeOriginalTrialSetup(request,new AbortController().signal)).rejects.toThrow();
 expect(effects).toBe(0);
});
it("imports canonical JSON through the bounded native facet and replays its original receipt without copying again",async()=>{
 const owner=original();owner.grant.operations.push("import");let copies=0;let saved:WorkspaceMutationReceiptV1|undefined;const resource={schema_version:1,task_id:owner.grant.task_id,id:`res_${"c".repeat(26)}`,digest:"b".repeat(64)},records={...evidence(),getImport:async()=>saved,reserveImport:async()=>true,finishImport:async(_id:string,value:unknown)=>{saved=workspaceMutationReceiptSchema.parse(value);}};
 const host=new WorkspaceHost({evidence:records,authenticate:async()=>owner,now:()=>Date.parse("2026-09-12T09:00:00Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:owner.grant.root_identity,revision:0}),statRelative:async()=>({node:{node_id:"canonical_script",kind:"file",size:719},sha256:resource.digest}),reference:async()=>{throw Error("JSON must not use unrestricted media import");},referenceJson:async(_request:unknown,boundary:{expectedSha256:string;maxBytes:number;admit():Promise<void>})=>{expect(boundary.expectedSha256).toBe(resource.digest);expect(boundary.maxBytes).toBe(owner.grant.max_bytes);await boundary.admit();copies++;return{display_name:"episode.json",resource};}} as never,native:{} as never});
 const input={...request,command:{schema_version:1,root_id:"root_global",operation:"import",path:"episode.json",expected_sha256:resource.digest}},signal=new AbortController().signal,first=await host.execute(input,signal);expect(first).toMatchObject({status:"committed",sha256:resource.digest,byte_count:719,resource});expect(await host.lookup(input,signal)).toEqual(first);expect(await host.execute(input,signal)).toEqual(first);expect(copies).toBe(1);
});

it("[agent-perf] records a digest conflict before import and replays it only for the original request", async () => {
  const { mkdtemp, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { FileWorkspaceOperationStore } = await import("@onepix/persistence");
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-import-conflict-")));
  try {
    const owner = original();
    owner.grant.operations.push("import");
    owner.grant.session_id = "task_session_01k00000000000000000000000";
    const input = { ...request, session_id: owner.grant.session_id,
      command: { schema_version: 1, root_id: owner.grant.root_id, operation: "import", path: "voice.wav", expected_sha256: "b".repeat(64) } };
    const signal = new AbortController().signal;
    let reads = 0, copies = 0, grantValid = true;
    const build = () => new WorkspaceHost({
      evidence: new FileWorkspaceOperationStore(root), now: () => Date.parse("2026-09-12T09:00:00Z"),
      authenticate: async (_request, phase) => {
        if (phase === "commit" && !grantValid) throw Error("revoked");
        return owner;
      },
      files: {
        workspaceRoot: async () => ({ canonical: root, root_identity: owner.grant.root_identity, revision: 0 }),
        statRelative: async () => {
          reads++;
          return { node: { node_id: "voice", kind: "file", size: 5 }, sha256: "c".repeat(64) };
        },
        reference: async () => { copies++; throw Error("unexpected import"); },
      } as never, native: {} as never,
    });
    grantValid = false;
    await expect(build().execute(input, signal)).rejects.toThrow("workspace_authority_changed");
    await expect(build().lookup(input, signal)).resolves.toMatchObject({ status: "retained" });
    grantValid = true;
    const result = await build().execute(input, signal);
    expect(result).toMatchObject({ operation_id: owner.operation_id, status: "conflict", sha256: null, byte_count: 0 });
    await expect(build().lookup(input, signal)).resolves.toEqual(result);
    await expect(build().execute({ ...input, reconcile_import: true }, signal)).resolves.toEqual(result);
    await expect(build().execute(input, signal)).resolves.toEqual(result);
    await expect(build().lookup({ ...input, command: { ...input.command, path: "other.wav" } }, signal))
      .rejects.toThrow("workspace_operation_conflict");
    expect({ reads, copies }).toEqual({ reads: 2, copies: 0 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("recovers only the exact authorized pending import and keeps lookup read-only",async()=>{
 const owner=original();owner.grant.operations.push("import");
 const digest="b".repeat(64), resource={schema_version:1,id:`res_${"b".repeat(26)}`,task_id:owner.grant.task_id,digest};
 const input={...request,command:{schema_version:1,root_id:owner.grant.root_id,operation:"import",path:"voice.wav",expected_sha256:digest}};
 let pending=false, receipt:WorkspaceMutationReceiptV1|undefined, copies=0, actualDigest=digest, granted=true,failFirst=true;
 const signal=new AbortController().signal;
 const records={...evidence(),getImport:async()=>receipt,hasPendingImport:async()=>pending&&!receipt,reserveImport:async()=>{if(pending)return false;pending=true;return true;},finishImport:async(_id:string,value:unknown)=>{receipt=workspaceMutationReceiptSchema.parse(value);}};
 const host=new WorkspaceHost({evidence:records,authenticate:async(_request,phase)=>{if(!granted && phase!=="lookup")throw Error("revoked");return owner;},now:()=>Date.parse("2026-09-12T09:00:00Z"),native:{} as never,files:{
  workspaceRoot:async()=>({canonical:"/actual/global",root_identity:owner.grant.root_identity,revision:0}),
  statRelative:async()=>({node:{node_id:"node_original",kind:"file",size:5},sha256:actualDigest}),
  reference:async(_request:unknown,boundary:{admit():Promise<void>})=>{await boundary.admit();if(failFirst){failFirst=false;throw Error("local import capacity exceeded");}copies++;return{display_name:"voice.wav",resource};}
 } as never});
 await expect(host.execute(input,signal)).rejects.toThrow("local import capacity exceeded");
 await expect(host.lookup(input,signal)).resolves.toHaveProperty("status","retained");
 const recovery={...input,reconcile_import:true as const};
 granted=false;await expect(host.execute(recovery,signal)).rejects.toThrow();granted=true;
 actualDigest="c".repeat(64);await expect(host.execute(recovery,signal)).rejects.toThrow("workspace_digest_conflict");expect(copies).toBe(0);
 actualDigest=digest;await expect(host.execute(recovery,signal)).resolves.toMatchObject({status:"committed",resource});
 await expect(host.lookup(input,signal)).resolves.toEqual(receipt);await expect(host.execute(recovery,signal)).resolves.toEqual(receipt);expect(copies).toBe(1);
});

it("settles an expired pending import from the original binding without opening or publishing files", async()=>{
 const owner=original();owner.grant.operations.push("import");
 let stored:WorkspaceMutationReceiptV1|undefined,now=Date.parse("2026-09-12T09:00:00Z"),pending=false;
 const host=new WorkspaceHost({authenticate:async()=>owner,now:()=>now,evidence:{...evidence(),getImport:async()=>stored,hasPendingImport:async()=>pending,
  reserveImport:async()=>{pending=true;return true;},finishImport:async()=>{throw Error("unexpected new publication");},
  denyPendingImport:async(operation_id:string,binding_sha256:string)=>stored={schema_version:1,operation_id,binding_sha256,status:"denied",sha256:null,byte_count:0}},
  files:{workspaceRoot:async()=>({canonical:"/actual/global",root_identity:owner.grant.root_identity,revision:0}),statRelative:async()=>({node:{node_id:"n",kind:"file",size:5},sha256:"b".repeat(64)}),reference:async()=>{throw Error("original interruption");}} as never,native:{} as never});
 const input={...request,command:{schema_version:1,root_id:owner.grant.root_id,operation:"import",path:"voice.wav",expected_sha256:"b".repeat(64)}},signal=new AbortController().signal;
 await expect(host.execute(input,signal)).rejects.toThrow("original interruption");
 now=Date.parse(owner.grant.expires_at);
 await expect(host.execute({...input,reconcile_import:true},signal)).resolves.toHaveProperty("status","denied");
 await expect(host.lookup(input,signal)).resolves.toEqual(stored);
});
