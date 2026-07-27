import {
  link,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResourceRef } from "@onepix/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResourceImportService } from "../src/main/resource-import-service.js";

const TASK_ID = "task_resource_import";
const RESOURCE: ResourceRef = {
  digest: "a".repeat(64),
  id: "res_00000000000000000000000000",
  schema_version: 1,
  task_id: TASK_ID,
} as ResourceRef;

describe("ResourceImportService", () => {
  let root = "";
  let sourcePath = "";
  let selectedPaths: string[];
  const importedSources: unknown[] = [];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-resource-import-")));
    sourcePath = join(root, "voice.wav");
    await writeFile(sourcePath, "RIFF fixture WAVE");
    selectedPaths = [sourcePath];
    importedSources.length = 0;
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
    vi.restoreAllMocks();
  });

  function service() {
    return new ResourceImportService({
      dialog: {
        showOpenDialog: async () => ({
          canceled: selectedPaths.length === 0,
          filePaths: selectedPaths,
        }),
      },
      store: {
        import: async (taskId, source, signal) => {
          importedSources.push({ signal, source, taskId });
          await source.assertIdentity();
          const stat = await source.handle.stat();
          expect(stat.isFile()).toBe(true);
          const buffer = Buffer.alloc(4);
          const read = await source.handle.read(buffer, 0, buffer.byteLength, 0);
          expect(read.bytesRead).toBe(4);
          await source.assertIdentity();
          return RESOURCE;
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
});
