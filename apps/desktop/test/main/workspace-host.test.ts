import type { TaskResourceStore as TaskResourceStoreType } from "@onepix/persistence";
import { describe, expect, it } from "vitest";
import { WorkspaceHost, type WorkspaceHostBinding } from "../../src/main/workspace-host.js";

const evidence = () => { const records = new Map<string, import("@onepix/persistence").WorkspaceOperationEvidence>(); return {
  get: async (id: string) => records.get(id), create: async (record: import("@onepix/persistence").WorkspaceOperationEvidence) => { const previous = records.get(record.operation_id); if (previous) return previous; records.set(record.operation_id, record); return record; },
}; };
const original = (): WorkspaceHostBinding => ({
  scope: { kind: "global" }, operation_id: "a".repeat(64), lease_id: "project_01k00000000000000000000000",
  grant: { schema_version: 1, grant_id: "grant_abc", root_id: "root_global", root_revision: 0,
    root_identity: "1:2", task_id: "task_01k00000000000000000000000", session_id: "creation_abc",
    readable_prefixes: [""], writable_prefixes: ["onepix-output/task_123"], operations: ["write", "read"],
    expires_at: "2026-09-12T10:00:00.000Z", revision: 1, max_operations: 5, max_bytes: 262144 },
});
const command = { schema_version: 1, root_id: "root_global", operation: "write", path: "onepix-output/task_123/a.txt", text: "hello", expected_sha256: null };
const request = { session_id: "creation_abc", action_id: "action_abc", command };

describe("WorkspaceHost trusted admission", () => {
  it("rechecks current grants immediately before native commit and rejects revocation", async () => {
    let current = original();
    let commits = 0;
    const host = new WorkspaceHost({ evidence: evidence(),
      authenticate: async () => current,
      now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }) } as never,
      native: { mutate: async (_input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { current = { ...current, grant: { ...current.grant, revision: 2, writable_prefixes: [] } }; await admit(); commits++; throw Error("unexpected commit"); } } as never,
    });
    await expect(host.execute(request, new AbortController().signal)).rejects.toThrow("workspace_authority_changed");
    expect(commits).toBe(0);
  });

  it("rejects prefix lookalikes and rebound task/root before native dispatch", async () => {
    let dispatched = 0;
    const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => original(), now: () => Date.parse("2026-09-12T09:00:00.000Z"),
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }) } as never,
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
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }), invalidatePaths: (_scope: unknown, paths: string[]) => { expect(paths).toEqual([command.path]); invalidations++; } } as never,
      native: { mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { await admit(); mutations++; saved = { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: "b".repeat(64), byte_count: 5 }; return saved; }, lookup: async () => saved } as never });
    const receipt = await host.execute(request, new AbortController().signal);
    expect(invalidations).toBe(1);
    expect(await host.lookup(request, new AbortController().signal)).toEqual(receipt);
    expect(mutations).toBe(1);
  });
});

it("exports owned resource bytes as a native stream with the grant byte budget", async () => {
  const owner = original(); owner.grant.operations.push("export");
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }), invalidatePaths() {} } as never,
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
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }), invalidatePaths() {} } as never,
    native: { mutate: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceMutation, admit: () => Promise<void>) => { await admit(); effects++; saved = { schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status: "committed", sha256: "b".repeat(64), byte_count: 5 }; return saved; }, lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => { expect(input.binding_sha256).toBe((saved as { binding_sha256: string }).binding_sha256); return saved; } } as never });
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
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }),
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
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }),
      statRelative: async () => ({ node: { node_id: "node_original", kind: "file", size: 5 }, sha256: "b".repeat(64) }),
      reference: async (_request: unknown, boundary: { expectedSha256: string; maxBytes: number; admit(): Promise<void> }) => {
        expect(boundary.expectedSha256).toBe("b".repeat(64)); expect(boundary.maxBytes).toBe(owner.grant.max_bytes);
        owner.grant.revision++; await boundary.admit(); checked = true; throw Error("unexpected publication");
      } } as never, native: {} as never });
  await expect(host.execute({ ...request, command: { schema_version: 1, root_id: "root_global", operation: "import", path: "voice.wav", expected_sha256: "b".repeat(64) } }, new AbortController().signal)).rejects.toThrow("workspace_authority_changed");
  expect(checked).toBe(false);
});

it.each(["committed", "retained"] as const)("returns original %s export evidence on execute replay without opening unused streams", async status => {
  const owner = original(); owner.grant.operations.push("export"); let streams = 0;
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"),
    files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }) } as never,
    resources: { withStream: async () => { streams++; throw Error("unused stream cannot complete"); } } as never,
    native: { lookup: async (input: import("../../src/main/workspace-host.js").NativeWorkspaceBinding) => ({ schema_version: 1, operation_id: input.operation_id, binding_sha256: input.binding_sha256, status, sha256: "b".repeat(64), byte_count: 5 }) } as never });
  const input = { ...request, command: { schema_version: 1, root_id: "root_global", operation: "export", path: "onepix-output/task_123/voice.wav", resource: { schema_version: 1, task_id: owner.grant.task_id, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) } } };
  expect(await host.execute(input, new AbortController().signal)).toMatchObject({ status });
  expect(await host.execute(input, new AbortController().signal)).toMatchObject({ status });
  expect(streams).toBe(0);
});

it("passes the original whole-source digest budget and cancellation to stat and range reads", async () => {
  const owner = original(); owner.grant.operations.push("stat"); owner.grant.max_bytes = 4;
  const signal = new AbortController().signal;
  const check = async (input: { max_bytes: number; signal: AbortSignal }) => { expect(input.max_bytes).toBe(4); expect(input.signal).toBe(signal); throw Error("bounded_source_rejected"); };
  const host = new WorkspaceHost({ evidence: evidence(), authenticate: async () => owner, now: () => Date.parse("2026-09-12T09:00:00.000Z"), files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }), statRelative: check, readRelativeText: check } as never, native: {} as never });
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
      files: { workspaceRoot: async () => ({ canonical: "/actual/global", dev: "1", ino: "2", revision: 0 }), invalidatePaths() {} } as never,
      resources: { withStream: async (...args: Parameters<TaskResourceStoreType["withStream"]>) => { streams++; return resources.withStream(...args); } } as Pick<TaskResourceStoreType, "withStream">,
      native: {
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
 const host=new WorkspaceHost({evidence:evidence(),authenticate:async(_request,phase)=>{phases.push(phase);return original();},now:()=>Date.parse("2026-09-12T09:00:00.000Z"),files:{workspaceRoot:async()=>({canonical:"/actual/global",dev:"1",ino:"2",revision:0}),invalidatePaths:()=>{}} as never,native:{mutate:async(input:import("../../src/main/workspace-host.js").NativeWorkspaceMutation,admit:()=>Promise<void>)=>{await admit();return {schema_version:1,operation_id:input.operation_id,binding_sha256:input.binding_sha256,status:"committed",sha256:"b".repeat(64),byte_count:5};},lookup:async()=>{nativeLookups++;throw Error("Native lease already held");}} as never});
 const receipt=await host.execute(request,new AbortController().signal) as {operation_id:string;binding_sha256:string};
 const binding=await host.readOriginalMutationBinding(request,new AbortController().signal);
 expect(binding).toEqual({operation_id:receipt.operation_id,binding_sha256:receipt.binding_sha256});expect(nativeLookups).toBe(0);expect(phases.at(-1)).toBe("lookup");
 await expect(host.readOriginalMutationBinding({...request,command:{...command,text:"Substituted original input"}},new AbortController().signal)).rejects.toThrow("workspace_operation_conflict");expect(nativeLookups).toBe(0);
});
