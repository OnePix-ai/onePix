import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  MAX_TASK_RESOURCE_BYTES,
  TASK_RESOURCE_CHUNK_BYTES,
  TaskResourceStore,
  type TaskResourceImportHandle,
  type TaskResourceImportSource,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WAV = Buffer.from("RIFF\u0010\u0000\u0000\u0000WAVEfmt ", "binary");
const TASK_A = "task_resource_a";
const TASK_B = "task_resource_b";

interface OpenedSource {
  readonly close: () => Promise<void>;
  readonly source: TaskResourceImportSource;
}

async function openedSource(
  path: string,
  mediaType = "audio/wav",
): Promise<OpenedSource> {
  const before = await lstat(path);
  const handle = await open(
    path,
    constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
  );
  const assertIdentity = async (): Promise<void> => {
    const [opened, current] = await Promise.all([handle.stat(), lstat(path)]);
    if (
      !opened.isFile() ||
      !current.isFile() ||
      opened.nlink !== 1 ||
      current.nlink !== 1 ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    ) {
      throw new Error("source identity changed");
    }
  };
  return {
    close: () => handle.close(),
    source: {
      assertIdentity,
      displayName: basename(path),
      handle,
      mediaType,
    },
  };
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

function expectStorageFailure(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "STORAGE_FAILED",
    message: "Storage operation failed",
    retryable: false,
  });
  for (const value of forbidden) {
    expect(String(error)).not.toContain(value);
    expect(JSON.stringify(error)).not.toContain(value);
  }
}

describe("TaskResourceStore", () => {
  let root = "";
  let sourcePath = "";
  let sequence = 0;
  let store: TaskResourceStore;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-task-resources-")));
    sourcePath = join(root, "voice.wav");
    await writeFile(sourcePath, WAV);
    sequence = 0;
    store = new TaskResourceStore(join(root, "tasks"), {
      nextResourceId: () =>
        `res_${String(sequence++).padStart(26, "0")}`,
    });
  });

  it("materializes exact owned bytes into a distinct destination resource and rechecks publication authority",async()=>{
    const opened=await openedSource(sourcePath);
    try{
      const original=await store.import(TASK_A,opened.source);
      const target=await store.copyInto(TASK_B,original,async()=>{});
      expect(target.task_id).toBe(TASK_B);expect(target.digest).toBe(original.digest);expect(target.id).not.toBe(original.id);
      expect((await store.resolve(target)).bytes).toEqual((await store.resolve(original)).bytes);
      let checks=0;
      await expect(store.copyInto("task_revoked",original,async()=>{if(++checks>=2)throw Error("revoked");})).rejects.toThrow();
      expect(checks).toBeGreaterThanOrEqual(2);
      expect((await store.resolve(original)).bytes).toEqual(new Uint8Array(WAV));
    }finally{await opened.close();}
  });

  it("publishes derived media from owned bytes with physical authority checks",async()=>{
    const reference=await store.putDerivedMedia(TASK_A,{bytes:WAV,mediaType:"audio/wav",displayName:"derived.wav"},async()=>{});
    expect(Buffer.from((await store.resolve(reference)).bytes).equals(WAV)).toBe(true);
    let checks=0;await expect(store.putDerivedMedia(TASK_B,{bytes:WAV,mediaType:"audio/wav",displayName:"denied.wav"},async()=>{if(++checks>=2)throw Error("revoked");})).rejects.toThrow();
  });

  it("retains native font bytes without adding fonts to user media imports", async () => {
    const bytes = Buffer.from("wOFF-font");
    const admit = async () => {};
    const input = { bytes, displayName: "宋体-简", sourceKey: `system-font-${"a".repeat(64)}` };
    const reference = await store.putDerivedFont(TASK_A, input, admit);
    expect(await store.putDerivedFont(TASK_A, input, admit)).toEqual(reference);
    const alias = `system-font-${"b".repeat(64)}`;
    expect(await store.putDerivedFont(TASK_A, { ...input, sourceKey: alias }, admit)).toEqual(reference);
    expect(await store.lookupDerivedFont(TASK_A, input.sourceKey)).toEqual({ reference, displayName: "宋体-简" });
    expect(await store.lookupDerivedFont(TASK_A, alias)).toEqual({ reference, displayName: "宋体-简" });
    expect(await store.lookupDerivedFont(TASK_B, input.sourceKey)).toBeUndefined();
    expect(await store.resolve(reference)).toMatchObject({ bytes: new Uint8Array(bytes), mediaType: "font/woff", displayName: input.displayName });
    const source = await openedSource(sourcePath, "font/woff");
    try {
      await expect(store.import(TASK_A, source.source)).rejects.toThrow();
    } finally { await source.close(); }
  });

  it("imports a bounded document through the document sibling and preserves media limits",async()=>{
    const bytes=Buffer.alloc(17*1024*1024,32);bytes.write("%PDF-1.7");await writeFile(sourcePath,bytes);
    const opened=await openedSource(sourcePath,"application/pdf");
    try{
      await expect(store.import(TASK_A,opened.source)).rejects.toThrow();
      const reference=await store.importDocument(TASK_A,opened.source);
      expect(Buffer.from((await store.resolve(reference)).bytes).equals(bytes)).toBe(true);
      const target=await store.copyInto(TASK_B,reference,async()=>{});expect(target.task_id).toBe(TASK_B);expect(target.digest).toBe(reference.digest);
      await expect(store.importDocument(TASK_A,{...opened.source,mediaType:"audio/wav"})).rejects.toThrow();
    }finally{await opened.close();}
  });

  it("keeps identity checks per chunk while bounding full import admission checks", async () => {
    const bytes = Buffer.alloc(TASK_RESOURCE_CHUNK_BYTES * 5, 0); WAV.copy(bytes); await writeFile(sourcePath, bytes);
    const opened = await openedSource(sourcePath); let admissions = 0, identities = 0;
    try {
      const ref = await store.import(TASK_A, { ...opened.source,
        assertIdentity: async () => { identities++; await opened.source.assertIdentity(); },
        admit: async () => { if (++admissions > 4) throw Error("full authority check budget exhausted"); },
      });
      expect(admissions).toBeGreaterThan(0); expect(identities).toBeGreaterThan(admissions);
      expect((await store.resolve(ref)).bytes).toEqual(new Uint8Array(bytes));
    } finally { await opened.close(); }
  });

  it("rejects an import whose held source digest differs from the original workspace request", async () => {
    const opened = await openedSource(sourcePath);
    try {
      const error = await captureFailure(store.import(TASK_A, { ...opened.source, expectedDigest: "a".repeat(64) }));
      expectStorageFailure(error);
      const good = await store.import(TASK_A, opened.source);
      expect(good.task_id).toBe(TASK_A);
      expect((await store.resolve(good)).bytes).toEqual(new Uint8Array(WAV));
    } finally { await opened.close(); }
  });

  afterEach(async () => {
  });

  it("exports an exact owned resource through bounded verified chunks", async () => {
    const opened = await openedSource(sourcePath);
    try {
      const reference = await store.import(TASK_A, opened.source);
      const bytes = await store.withStream(reference, async source => {
        expect(source.size).toBe(WAV.byteLength);
        expect(source.sha256).toBe(reference.digest);
        const chunks: Uint8Array[] = [];
        for await (const chunk of source.chunks) { expect(chunk.byteLength).toBeLessThanOrEqual(TASK_RESOURCE_CHUNK_BYTES); chunks.push(chunk); }
        return Buffer.concat(chunks);
      });
      expect(bytes).toEqual(WAV);
      await expect(store.withStream({ ...reference, task_id: TASK_B }, async () => "wrong")).rejects.toThrow();
    } finally { await opened.close(); }
  });

  it("imports an already-open no-follow file and resolves exact task/id/digest ownership", async () => {
    const opened = await openedSource(sourcePath);
    try {
      const reference = await store.import(TASK_A, opened.source);
      const resolved = await store.resolve(reference);

      expect(reference).toMatchObject({
        id: "res_00000000000000000000000000",
        schema_version: 1,
        task_id: TASK_A,
      });
      expect(resolved).toEqual({
        bytes: new Uint8Array(WAV),
        displayName: "voice.wav",
        mediaType: "audio/wav",
        reference,
        size: WAV.byteLength,
      });
      await expect(store.resolve({ ...reference, task_id: TASK_B })).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      });
      await expect(store.resolve({ ...reference, id: "res_99999999999999999999999999" }))
        .rejects.toMatchObject({ code: "STORAGE_FAILED" });
      await expect(store.resolve({ ...reference, digest: "f".repeat(64) }))
        .rejects.toMatchObject({ code: "STORAGE_FAILED" });
    } finally {
      await opened.close();
    }
  });

  it("accepts only the bounded native audio, image, and video media types", async () => {
    const mediaTypes = [
      "audio/aac",
      "audio/flac",
      "audio/mp4",
      "audio/mpeg",
      "audio/ogg",
      "audio/wav",
      "audio/webm",
      "image/gif",
      "image/jpeg",
      "image/png",
      "image/webp",
      "video/mp4",
      "video/quicktime",
      "video/webm",
      "video/x-matroska",
      "video/x-msvideo",
    ];
    for (const [index, mediaType] of mediaTypes.entries()) {
      await writeFile(sourcePath, Buffer.from(`fixture-${String(index)}`));
      const opened = await openedSource(sourcePath, mediaType);
      try {
        const reference = await store.import(`task_media_${String(index)}`, opened.source);
        await expect(store.resolve(reference)).resolves.toMatchObject({ mediaType });
      } finally {
        await opened.close();
      }
    }

    const unknown = await openedSource(sourcePath, "application/octet-stream");
    try {
      expectStorageFailure(await captureFailure(store.import(TASK_A, unknown.source)));
    } finally {
      await unknown.close();
    }
  }, 15_000);

  it("uses bounded streaming reads and publishes only an atomic path-free manifest", async () => {
    const payload = Buffer.alloc(TASK_RESOURCE_CHUNK_BYTES * 2 + 17, 7);
    await writeFile(sourcePath, payload);
    const opened = await openedSource(sourcePath);
    const requested: number[] = [];
    const handle = opened.source.handle as FileHandle;
    const auditedHandle: TaskResourceImportHandle = {
      read: async (buffer, offset, length, position) => {
        requested.push(length);
        const result = await handle.read(buffer, offset, length, position);
        return { bytesRead: result.bytesRead };
      },
      stat: () => handle.stat(),
    };
    try {
      const reference = await store.import(TASK_A, {
        ...opened.source,
        handle: auditedHandle,
      });
      expect(requested.length).toBeGreaterThan(2);
      expect(Math.max(...requested)).toBeLessThanOrEqual(TASK_RESOURCE_CHUNK_BYTES);
      const taskDirectory = join(root, "tasks", TASK_A);
      const entries = await import("node:fs/promises").then(({ readdir }) =>
        readdir(taskDirectory, { recursive: true }),
      );
      expect(entries.some((entry) => entry.includes(".tmp"))).toBe(false);
      const manifest = await readFile(join(taskDirectory, "task-resources.json"), "utf8");
      expect(manifest).not.toContain(root);
      expect(manifest).not.toContain(sourcePath);
      expect(JSON.parse(manifest)).toMatchObject({
        resources: [{ digest: reference.digest, id: reference.id, task_id: TASK_A }],
        schema_version: 1,
      });
    } finally {
      await opened.close();
    }
  });

  it("is idempotent for the same content and allocates distinct IDs for distinct imports", async () => {
    const first = await openedSource(sourcePath);
    let firstReference;
    try {
      firstReference = await store.import(TASK_A, first.source);
    } finally {
      await first.close();
    }
    const repeated = await openedSource(sourcePath);
    try {
      await expect(store.import(TASK_A, repeated.source)).resolves.toEqual(firstReference);
    } finally {
      await repeated.close();
    }
    await writeFile(sourcePath, Buffer.concat([WAV, Buffer.from([1])]));
    const distinct = await openedSource(sourcePath);
    try {
      const secondReference = await store.import(TASK_A, distinct.source);
      expect(secondReference.id).not.toBe(firstReference.id);
      expect(secondReference.digest).not.toBe(firstReference.digest);
    } finally {
      await distinct.close();
    }
  });

  it("cancels before publication without leaving a manifest or resource", async () => {
    const opened = await openedSource(sourcePath);
    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));
    try {
      await expect(store.import(TASK_A, opened.source, controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      await expect(readFile(join(root, "tasks", TASK_A, "task-resources.json")))
        .rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await opened.close();
    }
  });

  it("rejects malformed task/resource IDs and oversized files", async () => {
    const opened = await openedSource(sourcePath);
    try {
      expectStorageFailure(await captureFailure(store.import("../task" as never, opened.source)));
    } finally {
      await opened.close();
    }
    await truncate(sourcePath, MAX_TASK_RESOURCE_BYTES + 1);
    const oversized = await openedSource(sourcePath);
    try {
      expectStorageFailure(await captureFailure(store.import(TASK_A, oversized.source)));
    } finally {
      await oversized.close();
    }
  });

  it("rejects symlink, hardlink, directory, and FIFO source identities", async () => {
    const hardlinkPath = join(root, "voice-hard.wav");
    await link(sourcePath, hardlinkPath);
    const hardlinkSource = await open(sourcePath, constants.O_RDONLY);
    try {
      expectStorageFailure(await captureFailure(store.import(TASK_A, {
        assertIdentity: async () => undefined,
        displayName: "voice.wav",
        handle: hardlinkSource,
        mediaType: "audio/wav",
      })));
    } finally {
      await hardlinkSource.close();
    }

    const directoryHandle = await open(root, constants.O_RDONLY);
    try {
      expectStorageFailure(await captureFailure(store.import(TASK_A, {
        assertIdentity: async () => undefined,
        displayName: "directory.wav",
        handle: directoryHandle,
        mediaType: "audio/wav",
      })));
    } finally {
      await directoryHandle.close();
    }

    const alias = join(root, "voice-alias.wav");
    await symlink(sourcePath, alias);
    const rejectedAlias = {
      assertIdentity: async () => {
        throw new Error("symlink source");
      },
      displayName: "voice-alias.wav",
      handle: { read: async () => ({ bytesRead: 0 }), stat: async () => lstat(alias) },
      mediaType: "audio/wav",
    } as TaskResourceImportSource;
    expectStorageFailure(await captureFailure(store.import(TASK_A, rejectedAlias)), alias);

    if (process.platform !== "win32") {
      const { execFile } = await import("node:child_process");
      const fifo = join(root, "voice.fifo");
      await new Promise<void>((resolve, reject) =>
        execFile("mkfifo", [fifo], (error) => error === null ? resolve() : reject(error)),
      );
      const fifoHandle = await open(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        expectStorageFailure(await captureFailure(store.import(TASK_A, {
          assertIdentity: async () => undefined,
          displayName: "voice.fifo",
          handle: fifoHandle,
          mediaType: "audio/wav",
        })));
      } finally {
        await fifoHandle.close();
      }
    }
  });

  it("rejects source replacement during a multi-chunk read", async () => {
    await writeFile(sourcePath, Buffer.alloc(TASK_RESOURCE_CHUNK_BYTES * 2, 9));
    const opened = await openedSource(sourcePath);
    const originalAssert = opened.source.assertIdentity;
    let checks = 0;
    try {
      expectStorageFailure(await captureFailure(store.import(TASK_A, {
        ...opened.source,
        assertIdentity: async () => {
          checks += 1;
          if (checks === 2) {
            await rename(sourcePath, `${sourcePath}.original`);
            await writeFile(sourcePath, "replacement-secret");
          }
          await originalAssert();
        },
      })), "replacement-secret", sourcePath);
      await expect(readFile(join(root, "tasks", TASK_A, "task-resources.json")))
        .rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await opened.close();
    }
  });

  it("fails closed on manifest tampering, resource replacement, and path escape", async () => {
    const opened = await openedSource(sourcePath);
    let reference;
    try {
      reference = await store.import(TASK_A, opened.source);
    } finally {
      await opened.close();
    }
    const taskDirectory = join(root, "tasks", TASK_A);
    const manifestPath = join(taskDirectory, "task-resources.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, source_path: sourcePath }));
    expectStorageFailure(await captureFailure(store.resolve(reference)), sourcePath);

    await writeFile(manifestPath, JSON.stringify(manifest));
    const resourcePath = join(taskDirectory, "resources", `${reference.digest}.bin`);
    await rm(resourcePath);
    await writeFile(resourcePath, "replacement-secret");
    expectStorageFailure(await captureFailure(store.resolve(reference)), "replacement-secret");

    await rm(join(taskDirectory, "resources"), { recursive: true });
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, `${reference.digest}.bin`), WAV);
    await symlink(outside, join(taskDirectory, "resources"), "dir");
    expectStorageFailure(await captureFailure(store.resolve(reference)), outside);
  });

  it("removes only the prepared task resource set", async () => {
    const opened = await openedSource(sourcePath);
    let reference;
    try {
      reference = await store.import(TASK_A, opened.source);
    } finally {
      await opened.close();
    }
    const marker = join(root, "tasks", TASK_A, "unrelated.json");
    await writeFile(marker, "{}\n");

    await store.remove(TASK_A);

    await expect(store.resolve(reference)).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    await expect(readFile(marker, "utf8")).resolves.toBe("{}\n");
  });
});
