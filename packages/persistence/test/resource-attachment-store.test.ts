import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceAccessContext } from "@onepix/application";
import type { ResourceIdentity } from "@onepix/domain";
import type { ResourceAttachmentRef } from "../../domain/src/resource-attachment.js";
import { FileResourceAttachmentStore } from "../src/resource-attachment-store.js";
import * as atomic from "../src/atomic-json.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true
  })));
});
async function newRoot() {
  const root = await mkdtemp(join(tmpdir(), "onepix-resource-attachments-"));
  roots.push(root);
  return root;
}
const owner: ResourceIdentity = {
  kind: "skill",
  id: "skill.storyboard",
  scope: {
    kind: "global"
  }
};
const access: ResourceAccessContext = {
  actor: "agent",
  task_scope: {
    kind: "global"
  },
  allow_global: true, allow_global_write: true
};
const store = (root: string) => new FileResourceAttachmentStore({
  root,
  isSystemId: (_kind: string, id: string) => id === "skill.system"
});
async function readAll(root: string, ref: ResourceAttachmentRef) {
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    const result = await store(root).readRange(access, ref, {
      offset,
      limit: 65_536
    });
    if (result.status !== "ok" || !result.value) throw new Error("Attachment range unavailable");
    expect(result.value.offset).toBe(offset);
    expect(result.value.total_bytes).toBe(ref.byte_length);
    expect(result.value.bytes.length).toBeLessThanOrEqual(65_536);
    parts.push(result.value.bytes);
    if (result.value.next_offset === undefined) break;
    expect(result.value.next_offset).toBeGreaterThan(offset);
    offset = result.value.next_offset;
  }
  return Buffer.concat(parts);
}
describe("immutable owner resource attachment storage", () => {
  it("joins an asynchronous private diagnostic before returning the original storage refusal", async () => {
    const root = await newRoot(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const attachments = new FileResourceAttachmentStore({ root, isSystemId: () => false, hooks: {
      beforeManifest: async () => { throw Error("original storage refusal"); },
      onStorageFailure: async () => { entered.resolve(); await release.promise; },
    } });
    let settled = false;
    const pending = attachments.put(access, owner, { media_type: "text/plain", bytes: Buffer.from("original chunk") }).then(result => { settled = true; return result; });
    try {
      await entered.promise; await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
    } finally { release.resolve(); await pending; }
    expect(await pending).toMatchObject({ status: "error", error: { code: "recovery_required", message: "Resource storage could not be verified" } });
  });

  it.each(["returns", "throws", "rejects"] as const)("observes the original publication failure privately without changing its result (observer %s)", async observerBehavior => {
    const root = await newRoot();
    const original = Object.assign(Error("private attachment storage cause"), { code: "EIO" });
    const observed: unknown[] = [];
    const attachments = new FileResourceAttachmentStore({ root, isSystemId: () => false, hooks: {
      beforeManifest: async () => { throw original; },
      onStorageFailure: error => {
        observed.push(error);
        if (observerBehavior === "throws") throw Error("diagnostic observer failed");
        if (observerBehavior === "rejects") return Promise.reject(Error("asynchronous diagnostic observer failed"));
      },
    } });
    const result = await attachments.put(access, owner, { media_type: "text/plain", bytes: Buffer.from("preserve chunk") });
    expect(observed).toEqual([original]);
    expect(result).toEqual({ status: "error", error: {
      code: "recovery_required", message: "Resource storage could not be verified", conflicts: [], default_conflicts: [],
    } });
    expect(JSON.stringify(result)).not.toContain(original.message);
    expect((await readdir(join(root, "resource-skill-files-v1"))).filter(name => name.endsWith(".json"))).toHaveLength(1);
  });

  it("reads stable published bytes without ensuring directories or syncing them", async () => {
    const root = await newRoot(), source = { media_type: "text/plain", bytes: new TextEncoder().encode("stable bytes") };
    const published = await store(root).put(access, owner, source);
    if (published.status !== "ok") throw new Error("Attachment publication failed");
    const ensureRoot = vi.spyOn(atomic, "ensureTasksRoot"), ensureDirectory = vi.spyOn(atomic, "ensureTaskDirectory"), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
    try {
      expect(await readAll(root, published.value)).toEqual(Buffer.from(source.bytes));
      expect(ensureRoot).not.toHaveBeenCalled(); expect(ensureDirectory).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled();
    } finally { ensureRoot.mockRestore(); ensureDirectory.mockRestore(); sync.mockRestore(); }
  });
  it.each(["root", "namespace"] as const)("refuses %s replacement after lookup without reading the replacement", async boundary => {
    const root = await newRoot();
    const published = await store(root).put(access, owner, { media_type: "text/plain", bytes: new TextEncoder().encode("original bytes") });
    if (published.status !== "ok") throw new Error("Attachment publication failed");
    const replacementPath = boundary === "root" ? root : join(root, "resource-skill-files-v1");
    const savedPath = `${replacementPath}.original`; roots.push(savedPath);
    const replace = async () => { await rename(replacementPath, savedPath); await mkdir(replacementPath); };
    const originalRoot = atomic.getExistingTasksRoot, originalDirectory = atomic.getExistingTaskDirectory;
    const spy = boundary === "root"
      ? vi.spyOn(atomic, "getExistingTasksRoot").mockImplementation(async (...args) => { const result = await originalRoot(...args); await replace(); return result; })
      : vi.spyOn(atomic, "getExistingTaskDirectory").mockImplementation(async (...args) => { const result = await originalDirectory(...args); await replace(); return result; });
    try {
      expect(await store(root).readRange(access, published.value, { offset: 0, limit: 64 })).toMatchObject({ status: "error", error: { code: "recovery_required" } });
      expect(await readdir(replacementPath)).toEqual([]);
      expect((await readdir(savedPath)).length).toBeGreaterThan(0);
    } finally { spy.mockRestore(); }
  });
  it("does not create a missing attachment root or namespace while reading", async () => {
    const source = { media_type: "text/plain", bytes: new TextEncoder().encode("actual immutable reference") };
    const published = await store(await newRoot()).put(access, owner, source);
    if (published.status !== "ok") throw new Error("Attachment publication failed");
    for (const root of [join(await newRoot(), "absent"), await newRoot()]) {
      expect(await store(root).readRange(access, published.value, { offset: 0, limit: 64 })).toEqual({ status: "ok", value: undefined });
      await expect(lstat(join(root, "resource-skill-files-v1"))).rejects.toMatchObject({ code: "ENOENT" });
      if (root.endsWith("absent")) await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await store(root).put(access, owner, source)).toMatchObject({ status: "ok", value: published.value });
      expect(await readAll(root, published.value)).toEqual(Buffer.from(source.bytes));
    }
  });
  it("refuses symlink and non-directory attachment reads without touching their targets", async () => {
    const published = await store(await newRoot()).put(access, owner, { media_type: "text/plain", bytes: new TextEncoder().encode("reference") });
    if (published.status !== "ok") throw new Error("Attachment publication failed");
    const outside = await newRoot();
    const parent = await newRoot();
    const linkedRoot = join(parent, "linked-root");
    await symlink(outside, linkedRoot);
    const linkedNamespace = await newRoot();
    await symlink(outside, join(linkedNamespace, "resource-skill-files-v1"));
    const fileNamespace = await newRoot();
    await writeFile(join(fileNamespace, "resource-skill-files-v1"), "preserve");
    for (const root of [linkedRoot, linkedNamespace, fileNamespace]) expect(await store(root).readRange(access, published.value, { offset: 0, limit: 64 })).toMatchObject({ status: "error", error: { code: "recovery_required" } });
    expect(await readdir(outside)).toEqual([]);
    expect(await readFile(join(fileNamespace, "resource-skill-files-v1"), "utf8")).toBe("preserve");
  });
  it("joins concurrent publication of identical immutable bytes with the same exact reference", async () => {
    const root = await newRoot();
    const source = { media_type: "text/plain", bytes: new TextEncoder().encode("shared bytes".repeat(10_000)) };
    const results = await Promise.all([store(root).put(access, owner, source), store(root).put(access, owner, source)]);
    const first = results[0]!;
    if (first.status !== "ok") throw new Error("Attachment publication failed");
    expect(results[1]).toEqual(first);
    expect(await readAll(root, first.value)).toEqual(Buffer.from(source.bytes));
  });
  it("stores a multi-file reference inventory beyond one MiB and reconstructs exact bytes after restart", async () => {
    const root = await newRoot();
    const texts = ["参考资料🐕\n", "字幕规则🎬\n", "故事结构📷\n", "产品亮点🌟\n", "配音节奏🎵\n", "画面安全🎨\n"].map(text => new TextEncoder().encode(text.repeat(12_000)));
    const refs: ResourceAttachmentRef[] = [];
    for (const bytes of texts) {
      const result = await store(root).put(access, owner, {
        media_type: "text/markdown",
        bytes
      });
      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error("Attachment write failed");
      refs.push(result.value);
      expect(result.value.digest).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(result.value.byte_length).toBe(bytes.length);
    }
    expect(texts.reduce((sum, value) => sum + value.length, 0)).toBeGreaterThan(1_048_576);
    for (const [index, ref] of refs.entries()) expect(await readAll(root, ref)).toEqual(Buffer.from(texts[index]!));
    expect(await store(root).put(access, owner, {
      media_type: "text/markdown",
      bytes: texts[0]!
    })).toMatchObject({
      status: "ok",
      value: refs[0]
    });
    const directory = join(root, "resource-skill-files-v1");
    for (const file of await readdir(directory)) if (file.endsWith(".json")) expect((await readFile(join(directory, file))).length).toBeLessThan(1_048_576);
  });
  it("does not publish partial attachments and retries with the same exact reference", async () => {
    const root = await newRoot();
    let candidate: ResourceAttachmentRef | undefined;
    const failing = new FileResourceAttachmentStore({
      root,
      isSystemId: () => false,
      hooks: {
        beforeManifest: async (ref: ResourceAttachmentRef) => {
          candidate = ref;
          throw new Error("interrupted");
        }
      }
    });
    const source = {
      media_type: "text/plain",
      bytes: new TextEncoder().encode("x".repeat(100_000))
    };
    expect((await failing.put(access, owner, source)).status).toBe("error");
    if (!candidate) throw new Error("publication boundary was not reached");
    expect(await store(root).readRange(access, candidate, {
      offset: 0,
      limit: 64
    })).toEqual({
      status: "ok",
      value: undefined
    });
    expect(await store(root).put(access, owner, source)).toMatchObject({
      status: "ok",
      value: candidate
    });
    expect(await readAll(root, candidate)).toEqual(Buffer.from(source.bytes));
  });
  it("rejects protected owner writes, foreign scope and namespace symlinks", async () => {
    const root = await newRoot();
    const source = {
      media_type: "text/plain",
      bytes: new TextEncoder().encode("reference")
    };
    expect(await store(root).put(access, {
      ...owner,
      id: "skill.system"
    }, source)).toMatchObject({
      status: "error",
      error: {
        code: "protected_resource"
      }
    });
    expect(await store(root).put(access, {
      ...owner,
      scope: {
        kind: "project",
        project_id: `project_${"b".repeat(26)}`
      }
    }, source)).toMatchObject({
      status: "error",
      error: {
        code: "scope_denied"
      }
    });
    const outside = await newRoot();
    await symlink(outside, join(root, "resource-skill-files-v1"));
    expect(await store(root).put(access, owner, source)).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(await readdir(outside)).toEqual([]);
  });
  it("does not report a successful retry over quarantined manifest evidence", async () => {
    const root = await newRoot();
    const source = {
      media_type: "text/plain",
      bytes: new TextEncoder().encode("reference")
    };
    const result = await store(root).put(access, owner, source);
    if (result.status !== "ok") throw new Error("Attachment write failed");
    const directory = join(root, "resource-skill-files-v1");
    const files = await readdir(directory);
    let manifestPath: string | undefined;
    for (const name of files) if (name.endsWith(".json") && "chunks" in JSON.parse(await readFile(join(directory, name), "utf8"))) manifestPath = join(directory, name);
    if (!manifestPath) throw new Error("No published manifest");
    await rename(manifestPath, `${manifestPath}.test.bad`);
    expect(await store(root).put(access, owner, source)).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(await store(root).readRange(access, result.value, {
      offset: 0,
      limit: 64
    })).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    await expect(readFile(manifestPath)).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("verifies the actual requested chunk and keeps corrupt bytes intact for recovery", async () => {
    const root = await newRoot();
    const source = {
      media_type: "text/plain",
      bytes: new TextEncoder().encode("a".repeat(100_000))
    };
    const result = await store(root).put(access, owner, source);
    if (result.status !== "ok") throw new Error("Attachment write failed");
    const directory = join(root, "resource-skill-files-v1");
    let corruptedPath: string | undefined;
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".json")) continue;
      const path = join(directory, name);
      const record = JSON.parse(await readFile(path, "utf8"));
      if (record.index !== 0) continue;
      const bytes = Buffer.from(record.data, "base64");
      bytes[0] = 98;
      record.data = bytes.toString("base64");
      await writeFile(path, JSON.stringify(record));
      corruptedPath = path;
      break;
    }
    if (!corruptedPath) throw new Error("No data chunk");
    expect(await store(root).readRange(access, result.value, {
      offset: 0,
      limit: 64
    })).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(await store(root).put(access, owner, source)).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(Buffer.from(JSON.parse(await readFile(corruptedPath, "utf8")).data, "base64")[0]).toBe(98);
  });
  it("captures source bytes before awaits and isolates the publication hook reference", async () => {
    const root = await newRoot();
    const source = {
      media_type: "text/plain",
      bytes: new TextEncoder().encode("original")
    };
    let announce!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>(resolve => {
      announce = resolve;
    });
    const gate = new Promise<void>(resolve => {
      resume = resolve;
    });
    const repository = new FileResourceAttachmentStore({
      root,
      isSystemId: () => false,
      hooks: {
        beforeManifest: async (ref: ResourceAttachmentRef) => {
          ref.media_type = "application/json";
          ref.owner.id = "skill.changed";
          announce();
          await gate;
        }
      }
    });
    const pending = repository.put(access, owner, source);
    await paused;
    source.bytes.fill(120);
    source.media_type = "application/json";
    resume();
    const result = await pending;
    expect(result).toMatchObject({
      status: "ok",
      value: {
        owner,
        media_type: "text/plain",
        byte_length: 8
      }
    });
    if (result.status !== "ok") throw new Error("Attachment write failed");
    expect((await readAll(root, result.value)).toString("utf8")).toBe("original");
  });
});
