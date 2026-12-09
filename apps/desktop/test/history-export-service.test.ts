import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  storyboardSchema,
  taskEventRecordSchema,
  taskMetadataSchema,
  taskRunSchema,
  type TaskId,
} from "@onepix/domain";
import {
  FsArtifactStore,
  FsHistoryRepository,
  FsTaskStore,
  MAX_ARTIFACT_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  HistoryExportService,
  MAX_HISTORY_EXPORT_BYTES,
} from "../src/utility/history/export-service.js";

import { projectHistoryBundle } from "../src/utility/history/project-history.js";
import { imageToVideoOutputSchema } from "@onepix/pipelines";

const TASK_ID = "task_history_export" as TaskId;
const CREATED_AT = "2026-08-04T08:00:00.000Z";
const SIGNAL = new AbortController().signal;

interface ParsedZipEntry {
  readonly bytes: Buffer;
  readonly mode: number;
  readonly name: string;
  readonly time: number;
  readonly date: number;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseStoredZip(bytes: Buffer): ParsedZipEntry[] {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("ZIP end record missing");
  const count = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  const entries: ParsedZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("ZIP central entry missing");
    }
    const compression = bytes.readUInt16LE(offset + 10);
    const time = bytes.readUInt16LE(offset + 12);
    const date = bytes.readUInt16LE(offset + 14);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const mode = bytes.readUInt32LE(offset + 38) >>> 16;
    const localOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (compression !== 0 || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error("ZIP entry is not stored");
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({
      bytes: bytes.subarray(dataOffset, dataOffset + compressedSize),
      date,
      mode,
      name,
      time,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function grant(
  destinationPath: string,
  replace = false,
  taskId: TaskId = TASK_ID,
) {
  return {
    destination_path: destinationPath,
    expires_at: "2026-08-04T08:05:00.000Z",
    grant_id: `history_grant_${"a".repeat(32)}` as const,
    replace,
    schema_version: 1 as const,
    task_id: taskId,
  };
}

async function createCurrentTask(tasksRoot: string): Promise<void> {
  const store = new FsTaskStore(tasksRoot);
  await store.saveRun(taskRunSchema.parse({
    created_at: CREATED_AT,
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status: "completed",
    task_id: TASK_ID,
    updated_at: "2026-08-04T08:01:00.000Z",
  }));
  await store.saveMetadata(TASK_ID, taskMetadataSchema.parse({
    completed_at: "2026-08-04T08:01:00.000Z",
    created_at: CREATED_AT,
    input: {
      external_task_ref: "external-private-id",
      source_path: "/Users/example/private.mov",
      title: "Export fixture",
    },
    result: {
      signed_url: "https://example.test/final.mp4",
    },
    status: "completed",
    task_id: TASK_ID,
  }));
  await store.saveStoryboard(TASK_ID, storyboardSchema.parse({
    config: { media_height: 1080, media_width: 1920, task_id: TASK_ID },
    frames: [{ image_prompt: null, index: 0, narration: "Frame" }],
    title: "Export fixture",
  }));
  const artifacts = new FsArtifactStore(tasksRoot, {
    now: () => new Date(CREATED_AT),
  });
  await artifacts.put({
    bytes: Buffer.from("final-video"),
    kind: "video",
    path: "final/video.mp4",
    task_id: TASK_ID,
  });
  await artifacts.put({
    bytes: Buffer.from("frame-image"),
    kind: "image",
    path: "frames/000.png",
    task_id: TASK_ID,
  });
  const taskRoot = join(tasksRoot, TASK_ID);
  await writeFile(join(taskRoot, "events.ndjson"), "");
  await writeFile(join(taskRoot, "checkpoint.json"), "external-private-id\n");
  await writeFile(join(taskRoot, "provider.snapshot.json"), "provider-secret\n");
  await writeFile(join(taskRoot, ".render.tmp"), "signed-url\n");
}

async function createMetadataOnlyTask(tasksRoot: string, taskId: TaskId): Promise<string> {
  const store = new FsTaskStore(tasksRoot);
  await store.saveRun(taskRunSchema.parse({
    created_at: CREATED_AT,
    pipeline_id: "custom.pipeline",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status: "completed",
    task_id: taskId,
    updated_at: CREATED_AT,
  }));
  await store.saveMetadata(taskId, taskMetadataSchema.parse({
    created_at: CREATED_AT,
    input: { title: "Unknown pipeline export" },
    status: "completed",
    task_id: taskId,
  }));
  return join(tasksRoot, taskId);
}

describe("HistoryExportService", () => {
  let sandbox = "";
  let tasksRoot = "";
  let exportsRoot = "";

  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), "onepix-history-export-")));
    tasksRoot = join(sandbox, "tasks");
    exportsRoot = join(sandbox, "exports");
    await mkdir(tasksRoot);
    await mkdir(exportsRoot);
  });

  afterEach(async () => {
    await rm(sandbox, { force: true, recursive: true });
  });

  it("writes byte-identical sorted archives with a complete stable manifest", async () => {
    await createCurrentTask(tasksRoot);
    const repository = new FsHistoryRepository(tasksRoot);
    await repository.reconcile(SIGNAL);
    const service = new HistoryExportService(tasksRoot, repository);
    const first = join(exportsRoot, "first.zip");
    const second = join(exportsRoot, "second.zip");

    await expect(service.export(grant(first), SIGNAL)).resolves.toEqual({
      display_name: "first.zip",
      schema_version: 1,
      status: "exported",
    });
    await service.export({ ...grant(second), grant_id: `history_grant_${"b".repeat(32)}` }, SIGNAL);
    const firstBytes = await readFile(first);
    const secondBytes = await readFile(second);
    expect(firstBytes.equals(secondBytes)).toBe(true);

    const entries = parseStoredZip(firstBytes);
    expect(entries.map(({ name }) => name)).toEqual([
      "artifacts.json",
      "final.mp4",
      "frames/000.png",
      "metadata.json",
      "onepix-export.json",
      "run.json",
      "storyboard.json",
    ]);
    expect(entries.every(({ date, mode, time }) =>
      date === 33 && mode === 0o100600 && time === 0
    )).toBe(true);

    const byName = new Map(entries.map((entry) => [entry.name, entry.bytes]));
    const manifest = JSON.parse(byName.get("onepix-export.json")!.toString("utf8"));
    expect(manifest).toEqual({
      created_at: CREATED_AT,
      files: entries.filter(({ name }) => name !== "onepix-export.json").map(
        ({ bytes, name }) => ({ path: name, sha256: sha256(bytes), size: bytes.length }),
      ),
      schema_version: 1,
      task_id: TASK_ID,
    });
    const exportedJson = entries
      .filter(({ name }) => name.endsWith(".json"))
      .map(({ bytes }) => bytes.toString("utf8"))
      .join("\n");
    expect(exportedJson).not.toMatch(
      /provider-secret|external-private-id|signed_url|\/Users\/example/iu,
    );
    expect(entries.map(({ name }) => name).join("\n")).not.toMatch(
      /events|checkpoint|provider|credential|external|\.tmp/iu,
    );
  });

  it("previews and archives only the JPEG returned with this completed HappyWan MOV", async () => {
    await createCurrentTask(tasksRoot);
    const frames = new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) });
    const video = Buffer.from("published-mov");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
    const frameId = `art_${"f".repeat(26)}`;
    const path = `media/${frameId}.jpg`;
    await frames.put({ task_id: TASK_ID, kind: "image", path, bytes: jpeg });
    await frames.put({ task_id: TASK_ID, kind: "video", path: "video/final.mov", bytes: video });
    const output = imageToVideoOutputSchema.parse({
      schema_version: 1, task_id: TASK_ID, pipeline: { id: "image-to-video", version: "1.0.0" },
      selection: { provider_id: "dashscope", model_id: "happywan", profile_id: "provider_profile_01j00000000000000000000001" },
      first_image: null, media_roles: [], ignored_image_count: 0, selected_image_count: 0, prompt: "A bird in flight", warnings: [],
      final_video: { artifact: { schema_version: 1, task_id: TASK_ID, id: `art_${"0".repeat(24)}vi`, kind: "video", digest: sha256(video) },
        path: "video/final.mov", size: video.length,
        probe: { format: { duration: 4, format_name: "mov" }, streams: [{ codec_name: "h264", codec_type: "video", height: 720, width: 1280, pixel_format: "yuv420p", r_frame_rate: "30/1" }] } },
      last_frame: { schema_version: 1, task_id: TASK_ID, id: frameId, kind: "image", digest: sha256(jpeg) },
    });
    const base = await new FsHistoryRepository(tasksRoot).load(TASK_ID);
    if (!base) throw new Error("missing fixture");
    for (const [index, result] of [output,
      { ...output, last_frame: { ...output.last_frame!, digest: "0".repeat(64) } },
      { ...output, final_video: { ...output.final_video, artifact: { ...output.final_video.artifact, digest: "0".repeat(64) } } },
      output,
    ].entries()) {
      const bundle = { ...base, run: { ...base.run, pipeline_id: "image-to-video" },
        events: [taskEventRecordSchema.parse({ schema_version: 1, task_id: index === 3 ? "task_other" : TASK_ID, journal_sequence: 0, kind: "pipeline",
          event: { schema_version: 1, sequence: 0, timestamp: CREATED_AT, type: "pipeline.completed", output: result } })] };
      const detail = projectHistoryBundle(bundle);
      const destination = join(exportsRoot, `happywan-${index}.zip`);
      await new HistoryExportService(tasksRoot, { load: async () => bundle }).export(grant(destination), SIGNAL);
      const entries = parseStoredZip(await readFile(destination));
      expect(detail.last_frame).toEqual(index === 0
        ? { digest: sha256(jpeg), media_type: "image/jpeg", path, purpose: "frame_preview", schema_version: 1, size: jpeg.length, task_id: TASK_ID }
        : undefined);
      expect(entries.find(entry => entry.name === "last-frame.jpg")?.bytes).toEqual(index === 0 ? jpeg : undefined);
      if (index === 0) expect(entries.find(entry => entry.name === "final.mov")?.bytes).toEqual(video);
    }
  });

  it("archives the exact creation output and never an unrelated final video", async () => {
    await createCurrentTask(tasksRoot);
    const repository = new FsHistoryRepository(tasksRoot);
    const taskId = TASK_ID;
    const finalId = `art_${"v".repeat(26)}`;
  const output = {
    schema_version: 1,
    task_id: taskId,
    pipeline: { id: "creation.compose", version: "1.0.0" },
    final_video: { schema_version: 1, task_id: taskId, id: finalId, digest: sha256(Buffer.from("new-creation-video")), kind: "video" },
    thumbnail: { schema_version: 1, task_id: taskId, id: `art_${"i".repeat(26)}`, digest: "d".repeat(64), kind: "image" },
    receipt_ref: { schema_version: 1, task_id: taskId, id: `res_${"r".repeat(26)}`, digest: "f".repeat(64) },
    work: { id: "authored", revision: 17, digest: "e".repeat(64) },
    variant: { id: "authored", revision: 0, purpose: "preview", policy_version: "composition-v1" },
    probe: { format: { duration: 3, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, pixel_format: "yuv420p", r_frame_rate: "30/1" }] },
    evidence: { schema_version: 1, work: { id: "authored", revision: 17 }, video: { width: 1080, height: 1920, frames: 90, fps: { numerator: 30, denominator: 1 } }, audio: null, motion: [], sources: [], rasters: [] },
  };
    await new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) }).put({ task_id: taskId, kind: "video",
      path: `media/${finalId}.mp4`, bytes: Buffer.from("new-creation-video") });
    const base = await repository.load(taskId);
    if (base === undefined) throw new Error("missing fixture");
    const makeBundle = (value: typeof output) => ({ ...base,
      run: { ...base.run, pipeline_id: "creation.compose" },
      events: [{ schema_version: 1 as const, task_id: taskId, journal_sequence: 0,
        kind: "pipeline" as const, event: { schema_version: 1 as const, sequence: 0,
          timestamp: CREATED_AT, type: "pipeline.completed" as const, output: value } }],
    });
    for (const [index, value] of [output,
      { ...output, task_id: "task_wrong" },
      { ...output, final_video: { ...output.final_video, digest: "b".repeat(64) } },
      { ...output, evidence: { ...output.evidence, work: { id: "wrong", revision: 17 } } },
    ].entries()) {
      const service = new HistoryExportService(tasksRoot, { load: async () => makeBundle(value) });
      const destination = join(exportsRoot, `creation-${index}.zip`);
      await service.export(grant(destination), SIGNAL);
      const final = parseStoredZip(await readFile(destination)).find(entry => entry.name === "final.mp4");
      if (index === 0) expect(final?.bytes.toString()).toBe("new-creation-video");
      else expect(final).toBeUndefined();
    }
  });

  it("exports indexed media exactly once", async () => {
    const taskId = "task_export_indexed_media" as TaskId;
    await createMetadataOnlyTask(tasksRoot, taskId);
    const artifacts = new FsArtifactStore(tasksRoot, {
      now: () => new Date(CREATED_AT),
    });
    await artifacts.put({
      bytes: Buffer.from("indexed-final"),
      kind: "video",
      path: "final.mp4",
      task_id: taskId,
    });
    await artifacts.put({
      bytes: Buffer.from("indexed-frame"),
      kind: "image",
      path: "frames/001.png",
      task_id: taskId,
    });
    const destination = join(exportsRoot, "indexed-media.zip");
    const repository = new FsHistoryRepository(tasksRoot);

    await expect(new HistoryExportService(tasksRoot, repository).export(
      grant(destination, false, taskId),
      SIGNAL,
    )).resolves.toMatchObject({ status: "exported" });

    const names = parseStoredZip(await readFile(destination)).map(({ name }) => name);
    expect(names.filter((name) => name === "final.mp4")).toHaveLength(1);
    expect(names.filter((name) => name === "frames/001.png")).toHaveLength(1);
  });

  it("never overwrites without replace approval and replaces only a regular file", async () => {
    await createCurrentTask(tasksRoot);
    const repository = new FsHistoryRepository(tasksRoot);
    await repository.reconcile(SIGNAL);
    const service = new HistoryExportService(tasksRoot, repository);
    const destination = join(exportsRoot, "existing.zip");
    await writeFile(destination, "keep-me");

    await expect(service.export(grant(destination), SIGNAL)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(await readFile(destination, "utf8")).toBe("keep-me");
    await expect(service.export(grant(destination, true), SIGNAL)).resolves.toMatchObject({
      status: "exported",
    });
    expect((await readFile(destination)).subarray(0, 4)).toEqual(
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );

    const directoryDestination = join(exportsRoot, "directory.zip");
    await mkdir(directoryDestination);
    await expect(service.export(grant(directoryDestination, true), SIGNAL))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("rejects symlink, hard-link, oversized, and case-colliding indexed media", async () => {
    const repository = new FsHistoryRepository(tasksRoot);
    const service = new HistoryExportService(tasksRoot, repository);
    const outside = join(sandbox, "outside.mp4");
    await writeFile(outside, "outside");

    const symlinkId = "task_export_symlink" as TaskId;
    const symlinkRoot = await createMetadataOnlyTask(tasksRoot, symlinkId);
    await new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) }).put({ task_id: symlinkId, kind: "video", path: "final.mp4", bytes: Buffer.from("outside") });
    await unlink(join(symlinkRoot, "final.mp4"));
    await symlink(outside, join(symlinkRoot, "final.mp4"));
    await expect(service.export(
      grant(join(exportsRoot, "symlink.zip"), false, symlinkId),
      SIGNAL,
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });

    const hardlinkId = "task_export_hardlink" as TaskId;
    const hardlinkRoot = await createMetadataOnlyTask(tasksRoot, hardlinkId);
    await new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) }).put({ task_id: hardlinkId, kind: "video", path: "final.mp4", bytes: Buffer.from("outside") });
    await unlink(join(hardlinkRoot, "final.mp4"));
    await link(outside, join(hardlinkRoot, "final.mp4"));
    await expect(service.export(
      grant(join(exportsRoot, "hardlink.zip"), false, hardlinkId),
      SIGNAL,
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });

    const oversizedId = "task_export_oversized" as TaskId;
    const oversizedRoot = await createMetadataOnlyTask(tasksRoot, oversizedId);
    await new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) }).put({ task_id: oversizedId, kind: "video", path: "final.mp4", bytes: Buffer.from("bounded") });
    const oversized = await open(join(oversizedRoot, "final.mp4"), "w", 0o600);
    await oversized.truncate(MAX_ARTIFACT_BYTES + 1);
    await oversized.close();
    await expect(service.export(
      grant(join(exportsRoot, "oversized.zip"), false, oversizedId),
      SIGNAL,
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });

    const duplicateId = "task_export_duplicate" as TaskId;
    const duplicateRoot = await createMetadataOnlyTask(tasksRoot, duplicateId);
    await mkdir(join(duplicateRoot, "frames"));
    await writeFile(join(duplicateRoot, "frames", "A.png"), "one");
    await writeFile(join(duplicateRoot, "frames", "a.png"), "two");
    if ((await readdir(join(duplicateRoot, "frames"))).length === 2) {
      await writeFile(join(duplicateRoot, "artifacts.json"), JSON.stringify({ schema_version: 1, artifacts: ["A.png", "a.png"].map((name, index) => ({ schema_version: 1, task_id: duplicateId, kind: "image", path: `frames/${name}`, created_at: CREATED_AT, size: 3, sha256: sha256(Buffer.from(index ? "two" : "one")) })) }));
      await expect(service.export(
        grant(join(exportsRoot, "duplicate.zip"), false, duplicateId),
        SIGNAL,
      )).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    }

    const traversalId = "task_export_traversal" as TaskId;
    const traversalRoot = await createMetadataOnlyTask(tasksRoot, traversalId);
    await writeFile(join(traversalRoot, "artifacts.json"), JSON.stringify({
      artifacts: [{
        created_at: CREATED_AT,
        kind: "video",
        path: "../outside.mp4",
        schema_version: 1,
        sha256: "a".repeat(64),
        size: 1,
        task_id: traversalId,
      }],
      schema_version: 1,
    }));
    await expect(service.export(
      grant(join(exportsRoot, "traversal.zip"), false, traversalId),
      SIGNAL,
    )).rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("cancels streaming work and removes every private temporary archive", async () => {
    const taskId = "task_export_cancel" as TaskId;
    const taskRoot = await createMetadataOnlyTask(tasksRoot, taskId);
    await new FsArtifactStore(tasksRoot, { now: () => new Date(CREATED_AT) }).put({ task_id: taskId, kind: "video", path: "final.mp4", bytes: Buffer.alloc(Math.min(64 * 1_024 * 1_024, MAX_HISTORY_EXPORT_BYTES)) });
    const media = await open(join(taskRoot, "final.mp4"), "r");
    const handlePrototype = Object.getPrototypeOf(media) as {
      read: (...args: readonly unknown[]) => Promise<unknown>;
    };
    const originalRead = handlePrototype.read;
    await media.close();
    const repository = new FsHistoryRepository(tasksRoot);
    const service = new HistoryExportService(tasksRoot, repository);
    const destination = join(exportsRoot, "cancelled.zip");
    const controller = new AbortController();
    let blockNextRead = false;
    let blockedRead = false;
    let releaseRead!: () => void;
    const readReleased = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    Object.defineProperty(handlePrototype, "read", {
      configurable: true,
      value: async function (this: FileHandle, ...args: readonly unknown[]) {
        if (blockNextRead && !blockedRead) {
          blockedRead = true;
          await readReleased;
        }
        return Reflect.apply(originalRead, this, args);
      },
    });
    try {
      const exporting = service.export(
        grant(destination, false, taskId),
        controller.signal,
      );
      const rejected = expect(exporting).rejects.toMatchObject({ name: "AbortError" });
      let temporarySeen = false;
      for (let attempt = 0; attempt < 10_000; attempt += 1) {
        if ((await readdir(exportsRoot)).some((name) => name.includes(".onepix-"))) {
          temporarySeen = true;
          break;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(temporarySeen).toBe(true);
      blockNextRead = true;
      for (let attempt = 0; attempt < 10_000 && !blockedRead; attempt += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(blockedRead).toBe(true);
      controller.abort();
      releaseRead();

      await rejected;
      expect(await readdir(exportsRoot)).toEqual([]);
    } finally {
      releaseRead();
      Object.defineProperty(handlePrototype, "read", {
        configurable: true,
        value: originalRead,
      });
    }
  });
});
