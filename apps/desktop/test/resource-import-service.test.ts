import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { ResourceRef } from "@onepix/domain";
import { TaskResourceStore } from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResourceImportService } from "../src/main/resource-import-service.js";

const TASK_ID = "task_resource_import";
const RESOURCE: ResourceRef = {
  digest: "a".repeat(64),
  id: "res_00000000000000000000000000",
  schema_version: 1,
  task_id: TASK_ID,
} as ResourceRef;
const SECOND_RESOURCE: ResourceRef = {
  digest: "b".repeat(64),
  id: "res_00000000000000000000000001",
  schema_version: 1,
  task_id: TASK_ID,
} as ResourceRef;

describe("ResourceImportService", () => {
  let root = "";
  let sourcePath = "";
  let selectedPaths: string[];
  let dialogOptions: unknown[];
  const importedSources: unknown[] = [];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-resource-import-")));
    sourcePath = join(root, "voice.wav");
    await writeFile(sourcePath, "RIFF fixture WAVE");
    selectedPaths = [sourcePath];
    dialogOptions = [];
    importedSources.length = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
    vi.restoreAllMocks();
  });

  function service() {
    return new ResourceImportService({
      dialog: {
        showOpenDialog: async (options) => {
          dialogOptions.push(options);
          return {
          canceled: selectedPaths.length === 0,
          filePaths: selectedPaths,
          };
        },
      },
      store: {
        import: async (taskId, source, signal) => {
          const index = importedSources.length;
          importedSources.push({ signal, source, taskId });
          await source.assertIdentity();
          const stat = await source.handle.stat();
          expect(stat.isFile()).toBe(true);
          const buffer = Buffer.alloc(4);
          const read = await source.handle.read(buffer, 0, buffer.byteLength, 0);
          expect(read.bytesRead).toBe(4);
          await source.assertIdentity();
          return index === 0 ? RESOURCE : SECOND_RESOURCE;
        },
        remove: vi.fn(async () => undefined),
      },
    });
  }

  it("keeps the native path and pinned handle in Main and returns only display name plus ResourceRef", async () => {
    const result = await service().select(TASK_ID, "audio");

    expect(result).toEqual({ displayName: "voice.wav", resource: RESOURCE });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(JSON.stringify(result)).not.toContain(sourcePath);
    expect(importedSources).toHaveLength(1);
  });

  it("imports exactly one supported image through the pinned single-resource boundary", async () => {
    const imagePath = join(root, "character.webp");
    await writeFile(imagePath, "WebP fixture");
    selectedPaths = [imagePath];

    await expect(service().select(TASK_ID, "image")).resolves.toEqual({
      displayName: "character.webp",
      resource: RESOURCE,
    });
    expect(importedSources).toMatchObject([{
      source: { displayName: "character.webp", mediaType: "image/webp" },
      taskId: TASK_ID,
    }]);
    expect(dialogOptions).toEqual([{
      filters: [{
        extensions: ["jpg", "jpeg", "png", "webp"],
        name: "Images",
      }],
      properties: ["openFile"],
    }]);

    const videoPath = join(root, "character.mp4");
    await writeFile(videoPath, "MP4 fixture");
    selectedPaths = [videoPath];
    await expect(service().select(TASK_ID, "image")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
  });

  it("imports exactly one supported video through the pinned single-resource boundary", async () => {
    const videoPath = join(root, "movement.MOV");
    await writeFile(videoPath, "MOV fixture");
    selectedPaths = [videoPath];

    const result = await service().select(TASK_ID, "video");

    expect(result).toEqual({ displayName: "movement.MOV", resource: RESOURCE });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(importedSources).toMatchObject([{
      source: { displayName: "movement.MOV", mediaType: "video/quicktime" },
      taskId: TASK_ID,
    }]);
    expect(dialogOptions).toEqual([{
      filters: [{
        extensions: ["mp4", "mov", "avi", "mkv", "webm"],
        name: "Videos",
      }],
      properties: ["openFile"],
    }]);

    const imagePath = join(root, "movement.png");
    await writeFile(imagePath, "PNG fixture");
    selectedPaths = [imagePath];
    await expect(service().select(TASK_ID, "video")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
  });

  it("returns undefined on native-dialog cancellation without opening or importing", async () => {
    selectedPaths = [];

    await expect(service().select(TASK_ID, "audio")).resolves.toBeUndefined();
    expect(importedSources).toEqual([]);
  });

  it("opens one absolute regular no-follow file and rejects links, directories, and multiple selections", async () => {
    const linked = join(root, "linked.wav");
    await symlink(sourcePath, linked);
    selectedPaths = [linked];
    await expect(service().select(TASK_ID, "audio")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });

    const hard = join(root, "hard.wav");
    await link(sourcePath, hard);
    selectedPaths = [sourcePath];
    await expect(service().select(TASK_ID, "audio")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });

    selectedPaths = [root];
    await expect(service().select(TASK_ID, "audio")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });

    selectedPaths = [sourcePath, join(root, "second.wav")];
    await expect(service().select(TASK_ID, "audio")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(importedSources).toEqual([]);
  });

  it("detects replacement after the no-follow handle is pinned", async () => {
    const replacement = join(root, "replacement.wav");
    await writeFile(replacement, "RIFF replacement WAVE");
    const importing = new ResourceImportService({
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [sourcePath] }),
      },
      store: {
        import: async (_taskId, source) => {
          await rename(sourcePath, `${sourcePath}.original`);
          await rename(replacement, sourcePath);
          await source.assertIdentity();
          return RESOURCE;
        },
        remove: vi.fn(async () => undefined),
      },
    });

    const error = await importing.select(TASK_ID, "audio").catch((value) => value);
    expect(error).toMatchObject({ code: "STORAGE_FAILED" });
    expect(String(error)).not.toContain(sourcePath);
    expect(String(error)).not.toContain("replacement");
  });

  it("forwards cancellation and closes the pinned handle after import settles", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(service().select(TASK_ID, "audio", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(importedSources).toEqual([]);
  });

  it("imports an ordered mixed image/video selection without exposing native paths", async () => {
    const imagePath = join(root, "cover.PNG");
    const videoPath = join(root, "clip.mp4");
    await writeFile(imagePath, "PNG fixture");
    await writeFile(videoPath, "MP4 fixture");
    selectedPaths = [imagePath, videoPath];

    const result = await service().selectAssets(TASK_ID);

    expect(result).toEqual([
      { displayName: "cover.PNG", kind: "image", resource: RESOURCE },
      { displayName: "clip.mp4", kind: "video", resource: SECOND_RESOURCE },
    ]);
    expect(JSON.stringify(result)).not.toContain(root);
    expect(importedSources).toHaveLength(2);
    expect(importedSources).toMatchObject([
      { source: { displayName: "cover.PNG", mediaType: "image/png" } },
      { source: { displayName: "clip.mp4", mediaType: "video/mp4" } },
    ]);
    expect(dialogOptions).toEqual([{
      filters: [{
        extensions: ["jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "avi", "mkv", "webm"],
        name: "Images and videos",
      }],
      properties: ["openFile", "multiSelections"],
    }]);
  });

  it("imports an ordered image-only selection through the pinned multi-resource boundary", async () => {
    const firstPath = join(root, "first.PNG");
    const ignoredPath = join(root, "ignored.webp");
    await writeFile(firstPath, "PNG fixture");
    await writeFile(ignoredPath, "WebP fixture");
    selectedPaths = [firstPath, ignoredPath];

    const result = await service().selectImages(TASK_ID);

    expect(result).toEqual([
      { displayName: "first.PNG", resource: RESOURCE },
      { displayName: "ignored.webp", resource: SECOND_RESOURCE },
    ]);
    expect(importedSources).toMatchObject([
      { source: { displayName: "first.PNG", mediaType: "image/png" } },
      { source: { displayName: "ignored.webp", mediaType: "image/webp" } },
    ]);
    expect(dialogOptions).toEqual([{
      filters: [{
        extensions: ["jpg", "jpeg", "png", "webp"],
        name: "Images",
      }],
      properties: ["openFile", "multiSelections"],
    }]);

    const videoPath = join(root, "clip.mp4");
    await writeFile(videoPath, "MP4 fixture");
    selectedPaths = [firstPath, videoPath];
    await expect(service().selectImages(TASK_ID)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
  });

  it("streams a large HappyWan TIFF through a held task import and enforces its media-specific size limit", async () => {
    const tasksRoot = join(root, "tasks");
    const imagePath = join(root, "reference.tiff");
    await mkdir(tasksRoot);
    const length = 16 * 1024 * 1024 + 1;
    await writeFile(imagePath, Buffer.alloc(length, 7));
    const store = new TaskResourceStore(tasksRoot);
    const importing = new ResourceImportService({
      dialog:{showOpenDialog:async () => ({canceled:false,filePaths:[imagePath]})},store,
    });
    const selected = await importing.select(TASK_ID, "image", new AbortController().signal, "happywan");
    expect(selected?.displayName).toBe("reference.tiff");
    await store.withStream(selected!.resource, async source => {
      expect(source.mediaType).toBe("image/tiff");
      let count = 0;
      for await (const bytes of source.chunks) count += bytes.length;
      expect(count).toBe(length);
    });
    const { truncate } = await import("node:fs/promises");
    await truncate(imagePath, 30 * 1024 * 1024 + 1);
    await expect(importing.select(TASK_ID, "image", new AbortController().signal, "happywan")).rejects.toMatchObject({code:"STORAGE_FAILED"});
  });

  it("admits large MP4 and MOV only through the selected Qwen asset-analysis grant", async () => {
    const tasksRoot = join(root, "tasks");
    await mkdir(tasksRoot);
    const store = new TaskResourceStore(tasksRoot);
    const service = new ResourceImportService({
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: selectedPaths }) }, store,
    });
    const signal = new AbortController().signal;
    for (const extension of ["mp4", "mov", "webm", "png"]) {
      const path = join(root, `source.${extension}`);
      await writeFile(path, Buffer.alloc(16 * 1024 * 1024 + 1, extension.charCodeAt(1)));
      selectedPaths = [path];
      await expect(service.selectAssets(TASK_ID, signal)).rejects.toThrow();
      if (["mp4", "mov"].includes(extension)) {
        const [asset] = await service.selectAssets(TASK_ID, signal, "qwen-vision") ?? [];
        expect(asset?.kind).toBe("video");
        await expect(store.resolve(asset!.resource)).rejects.toThrow();
      } else {
        await expect(service.selectAssets(TASK_ID, signal, "qwen-vision")).rejects.toThrow();
      }
    }
  });

  it("imports the exact Electron mixed-media fixtures through the real task store", async () => {
    const repositoryRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../..",
    );
    const tasksRoot = join(root, "tasks");
    await mkdir(tasksRoot);
    const importing = new ResourceImportService({
      dialog: {
        showOpenDialog: async () => ({
          canceled: false,
          filePaths: [
            join(repositoryRoot, "resources/template-sources/images/daylight-portrait-4x5.webp"),
            join(repositoryRoot, "tests/fixtures/media/input.mp4"),
          ],
        }),
      },
      store: new TaskResourceStore(tasksRoot),
    });

    const result = await importing.selectAssets(TASK_ID);

    expect(result?.map(({ displayName, kind }) => ({ displayName, kind }))).toEqual([
      { displayName: "daylight-portrait-4x5.webp", kind: "image" },
      { displayName: "input.mp4", kind: "video" },
    ]);
    expect(result?.every(({ resource }) => resource.task_id === TASK_ID)).toBe(true);
  });

  it("cancels asset selection cleanly and bounds the native result before import", async () => {
    selectedPaths = [];
    await expect(service().selectAssets(TASK_ID)).resolves.toBeUndefined();

    const textPath = join(root, "notes.txt");
    await writeFile(textPath, "not media");
    selectedPaths = [textPath];
    await expect(service().selectAssets(TASK_ID)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });

    selectedPaths = Array.from({ length: 17 }, () => sourcePath);
    await expect(service().selectAssets(TASK_ID)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    });
    expect(importedSources).toEqual([]);
  });
});
