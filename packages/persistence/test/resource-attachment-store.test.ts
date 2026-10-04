import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ResourceAccessContext } from "@onepix/application";
import type { ResourceIdentity } from "@onepix/domain";
import type { ResourceAttachmentRef } from "../../domain/src/resource-attachment.js";
import { FileResourceAttachmentStore } from "../src/resource-attachment-store.js";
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
  allow_global: true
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
