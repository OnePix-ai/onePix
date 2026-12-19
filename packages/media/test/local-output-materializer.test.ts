import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import {
  access,
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";

import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectPng } from "../src/node/png-inspection.js";

import type { ArtifactPutRequest, ArtifactStore } from "@onepix/application";

import {
  FfmpegRuntimeResolver,
  MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS,
  TaskMediaWorkspace,
  VerifiedLocalMediaOutputMaterializer,
  VerifiedLocalMediaOutputError,
  type MediaCandidate,
  type MediaProcessResult,
  type MediaProcessRunner,
  type MediaWorkspace,
  type VerifiedFfmpegRuntime,
} from "../src/node/index.js";

const taskId = "task_01j00000000000000000000000";
const otherTaskId = "task_01j00000000000000000000001";
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const auditedRuntimeCache = process.env.ONEPIX_TEST_AUDITED_FFMPEG_CACHE;
const auditedRuntimeRoot = auditedRuntimeCache === undefined
  ? undefined
  : join(auditedRuntimeCache, `${process.platform}-${process.arch}`);
const auditedFfmpegPath = auditedRuntimeRoot === undefined ? "" : join(
  auditedRuntimeRoot,
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
);
const auditedFfprobePath = auditedRuntimeRoot === undefined ? "" : join(
  auditedRuntimeRoot,
  process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
);
const hasAuditedRuntime = auditedRuntimeRoot !== undefined &&
  existsSync(auditedFfmpegPath) &&
  existsSync(auditedFfprobePath);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function videoProbe(durationSeconds: number, width = 640, height = 360): string {
  const duration = durationSeconds.toFixed(3);
  return JSON.stringify({
    format: { duration, format_name: "mov,mp4" },
    streams: [{
      codec_name: "h264",
      codec_type: "video",
      duration,
      height,
      index: 0,
      pix_fmt: "yuv420p",
      r_frame_rate: "30/1",
      width,
    }],
  });
}

async function setup(options: {
  readonly run?: MediaProcessRunner["run"];
  readonly workspaceFactory?: (utilityRoot: string, ownedTaskId: string) => Promise<MediaWorkspace>;
} = {}) {
  const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-local-media-"));
  roots.push(utilityRoot);
  const puts: ArtifactPutRequest[] = [];
  const binaryInputs: Uint8Array[] = [];
  const artifactStore: Pick<ArtifactStore, "put"> = {
    put: vi.fn(async (input: ArtifactPutRequest) => {
      const stored = { ...input, bytes: new Uint8Array(input.bytes) };
      puts.push(stored);
      return {
        created_at: "2026-08-02T00:00:00.000Z",
        kind: stored.kind,
        path: stored.path,
        schema_version: 1 as const,
        sha256: sha256(stored.bytes),
        size: stored.bytes.byteLength,
        task_id: stored.task_id,
      };
    }),
  };
  const run = vi.fn(async (request: Parameters<MediaProcessRunner["run"]>[0]): Promise<MediaProcessResult> => {
    expect(puts).toEqual([]);
    if (request.binaryInput !== undefined) {
      binaryInputs.push(new Uint8Array(request.binaryInput.bytes));
    }
    if (options.run !== undefined) return options.run(request);
    if (request.executable === "ffprobe") {
      return { exitCode: 0, ok: true, stderr: "", stdout: videoProbe(1) };
    }
    return { exitCode: 0, ok: true, stderr: "", stdout: "" };
  });
  const materializer = new VerifiedLocalMediaOutputMaterializer({
    artifactStore,
    resolveRuntime: async () => ({} as VerifiedFfmpegRuntime),
    supervisorFactory: (): MediaProcessRunner => ({ run }),
    utilityRoot,
    ...(options.workspaceFactory === undefined
      ? {}
      : { workspaceFactory: options.workspaceFactory }),
  });
  return { artifactStore, binaryInputs, materializer, puts, run, utilityRoot };
}

describe("VerifiedLocalMediaOutputMaterializer", () => {
  it("keeps a 4K JPEG last frame when FFprobe reports no still-image duration", async () => {
    const fixture = await setup({ run: async request => ({
      exitCode: 0, ok: true, stderr: "", stdout: request.executable === "ffmpeg" ? "" : JSON.stringify({
        format: { format_name: "jpeg_pipe" },
        streams: [{ index: 0, codec_name: "mjpeg", codec_type: "video", width: 4096, height: 2160, pix_fmt: "yuvj420p" }],
      }),
    }) });
    const output = await fixture.materializer.materialize({
      bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
      output: { id: "art_01j00000000000000000000000", kind: "image", schema_version: 1, task_id: taskId },
    }, { correlationId: "correlation_01j00000000000000000000000", signal: new AbortController().signal });
    expect(output).toMatchObject({ kind: "image", mimeType: "image/jpeg", width: 4096, height: 2160 });
    expect(output).not.toHaveProperty("durationSeconds");
    expect(fixture.run.mock.calls.map(([request]) => request.executable)).toEqual(["ffmpeg", "ffprobe"]);
  });

  it("accepts provider PNGs up to 2048 square without changing the rendering canvas", async () => {
    const fixture = await setup();
    const width = 2048, height = 2048;
    const png = PNG.sync.write(new PNG({ width, height, fill: true }));
    expect(() => inspectPng(png, { width, height, maxBytes: png.byteLength })).toThrow();
    await expect(fixture.materializer.materialize({
      bytes: new Uint8Array(png),
      output: { id: "art_01j00000000000000000000000", kind: "image", schema_version: 1, task_id: taskId },
    }, { correlationId: "correlation_01j00000000000000000000000", signal: new AbortController().signal }))
      .resolves.toMatchObject({ kind: "image", width, height });
    expect(fixture.puts).toHaveLength(1);
  });

  it.each([[4096, 2160, true], [4410, 1890, true], [4096, 2161, false]] as const)(
    "bounds provider HEVC output at the 4K pixel budget (%i x %i)", async (width, height, valid) => {
      const fixture = await setup({ run: async () => ({
        exitCode: 0, ok: true, stderr: "",
        stdout: videoProbe(2, width, height).replace("h264", "hevc").replace("yuv420p", "yuv420p10le"),
      }) });
      const output = fixture.materializer.materialize({
        bytes: new Uint8Array(await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url))),
        output: { id: "art_01j00000000000000000000000", kind: "video", schema_version: 1, task_id: taskId },
      }, { correlationId: "correlation_01j00000000000000000000000", signal: new AbortController().signal });
      if (valid) await expect(output).resolves.toMatchObject({ kind: "video", width, height });
      else await expect(output).rejects.toBeInstanceOf(VerifiedLocalMediaOutputError);
      expect(fixture.puts).toHaveLength(valid ? 1 : 0);
    },
  );
  it("completes image verification before publishing and removes its staging workspace", async () => {
    const fixture = await setup();

    const result = await fixture.materializer.materialize({
      bytes: new Uint8Array(tinyPng),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ height: 1, kind: "image", mimeType: "image/png", width: 1 });
    expect(fixture.artifactStore.put).toHaveBeenCalledTimes(1);
    expect(fixture.puts).toHaveLength(1);
    const request = fixture.run.mock.calls[0]?.[0];
    expect(request?.candidatePaths).toEqual([
      join(request?.candidateRoot ?? "", "output.png"),
    ]);
    expect(request?.argv).toEqual([
      "-v", "error", "-i", request?.candidatePaths?.[0], "-f", "null", "-",
    ]);
    expect(fixture.binaryInputs).toEqual([]);
    expect(request?.binaryInput).toBeUndefined();
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });

  it("rejects truncated PNG bytes before invoking a decoder or publishing", async () => {
    const fixture = await setup();

    const error = await fixture.materializer.materialize({
      bytes: new Uint8Array(tinyPng.subarray(0, -4)),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VerifiedLocalMediaOutputError);
    expect(error).toMatchObject({ kind: "content-invalid" });
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });

  it("classifies a failed image decoder without exposing process output", async () => {
    const fixture = await setup({
      run: async () => ({
        diagnostic: {
          code: "MEDIA_PROCESS_FAILED",
          correlation_id: "correlation_01j00000000000000000000000",
          detail: "private decoder output",
          retryable: false,
          stage: "media",
        },
        ok: false,
      }),
    });

    const error = await fixture.materializer.materialize({
      bytes: new Uint8Array(tinyPng),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    }).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(VerifiedLocalMediaOutputError);
    expect(error).toMatchObject({ kind: "decode-failed" });
    expect(String(error)).not.toContain("private decoder output");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
  });

  it("enforces the direct image byte limit before staging or publication", async () => {
    const fixture = await setup();
    const oversized = new Uint8Array(20 * 1024 * 1024 + 1);
    oversized.set(tinyPng);

    await expect(fixture.materializer.materialize({
      bytes: oversized,
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).rejects.toThrow("Direct media output materialization is invalid");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    expect(await readdir(fixture.utilityRoot)).toEqual([]);
  });

  it("rejects a candidate replaced after probing instead of publishing stale bytes with new metadata", async () => {
    const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
    const replacement = Buffer.from(source);
    replacement[replacement.byteLength - 1] = replacement[replacement.byteLength - 1]! ^ 0xff;
    const fixture = await setup({
      run: async (request) => {
        if (request.executable !== "ffprobe") {
          throw new Error("Expected ffprobe");
        }
        const candidatePath = request.candidatePaths?.[0];
        if (candidatePath === undefined) throw new Error("Expected candidate path");
        const replacementPath = join(dirname(candidatePath), "replacement.mp4");
        await writeFile(replacementPath, replacement);
        await rename(replacementPath, candidatePath);
        return {
          exitCode: 0,
          ok: true,
          stderr: "",
          stdout: videoProbe(2, 1_920, 1_080),
        };
      },
    });

    await expect(fixture.materializer.materialize({
      bytes: new Uint8Array(source),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).rejects.toThrow("Direct media output materialization is invalid");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
  });

  it("binds swap-in and swap-back probe evidence to the persisted bytes", async () => {
    const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
    const replacement = Buffer.from(source);
    replacement[replacement.byteLength - 1] = replacement[replacement.byteLength - 1]! ^ 0xff;
    let observedInput: Buffer | undefined;
    let observedPathBytes: Buffer | undefined;
    let observedArgv: readonly string[] | undefined;
    const fixture = await setup({
      run: async (request) => {
        if (request.executable !== "ffprobe") throw new Error("Expected ffprobe");
        const candidatePath = request.candidatePaths?.[0];
        if (candidatePath === undefined) throw new Error("Expected candidate path");
        const originalPath = join(dirname(candidatePath), "original.mp4");
        await rename(candidatePath, originalPath);
        await writeFile(candidatePath, replacement);
        try {
          observedPathBytes = await readFile(candidatePath);
          observedInput = request.binaryInput === undefined
            ? undefined
            : Buffer.from(request.binaryInput.bytes);
          observedArgv = request.argv;
          const boundToSource = observedInput?.equals(source) === true;
          return {
            exitCode: 0,
            ok: true,
            stderr: "",
            stdout: boundToSource
              ? videoProbe(2, 1_920, 1_080)
              : videoProbe(9, 17, 19),
          };
        } finally {
          await rm(candidatePath, { force: true });
          await rename(originalPath, candidatePath);
        }
      },
    });

    const result = await fixture.materializer.materialize({
      bytes: new Uint8Array(source),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    });

    expect(observedPathBytes).toEqual(replacement);
    expect(observedInput).toEqual(source);
    expect(observedArgv?.at(-1)).toBe("pipe:0");
    expect(observedArgv).toContain("-count_packets");
    expect(observedArgv).not.toContain("-count_frames");
    expect(result).toMatchObject({
      durationSeconds: 2,
      height: 1_080,
      kind: "video",
      width: 1_920,
    });
    expect(fixture.puts[0]?.bytes).toEqual(new Uint8Array(source));
  });

  it("rejects same-inode growth after reading at most expected size plus one", async () => {
    let candidatePath: string | undefined;
    const fixture = await setup({
      workspaceFactory: async (utilityRoot, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(utilityRoot, ownedTaskId as never);
        const createCandidate = workspace.createCandidate.bind(workspace);
        Object.defineProperty(workspace, "createCandidate", {
          configurable: true,
          value: async (extension: string): Promise<MediaCandidate> => {
            const candidate = await createCandidate(extension);
            candidatePath = candidate.path;
            return candidate;
          },
        });
        return workspace;
      },
    });
    const prototypePath = join(fixture.utilityRoot, "file-handle-prototype");
    const prototypeHandle = await open(prototypePath, "w+");
    const fileHandlePrototype = Object.getPrototypeOf(prototypeHandle) as {
      read(this: unknown, ...args: unknown[]): Promise<unknown>;
    };
    const originalRead = fileHandlePrototype.read;
    const capturedBuffers: Uint8Array[] = [];
    let bytesRead = 0;
    let maxBufferBytes = 0;
    let maxRequestedBytes = 0;
    let raced = false;
    let retainedInode = false;
    await prototypeHandle.close();
    await rm(prototypePath);
    fileHandlePrototype.read = async function (
      this: unknown,
      ...args: unknown[]
    ): Promise<unknown> {
      const target = args[0];
      const requested = args[2];
      if (target instanceof Uint8Array) {
        capturedBuffers.push(target);
        maxBufferBytes = Math.max(maxBufferBytes, target.byteLength);
      }
      if (typeof requested === "number") {
        maxRequestedBytes = Math.max(maxRequestedBytes, requested);
      }
      const result = await Reflect.apply(originalRead, this, args) as {
        readonly bytesRead: number;
      };
      bytesRead += result.bytesRead;
      if (!raced && result.bytesRead > 0 && candidatePath !== undefined) {
        const before = await lstat(candidatePath);
        await truncate(candidatePath, tinyPng.byteLength + 4_096);
        const after = await lstat(candidatePath);
        retainedInode = before.dev === after.dev && before.ino === after.ino;
        raced = true;
      }
      return result;
    };

    try {
      await expect(fixture.materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      })).rejects.toThrow("Direct media output materialization is invalid");
      expect(raced).toBe(true);
      expect(retainedInode).toBe(true);
      expect(bytesRead).toBeLessThanOrEqual(tinyPng.byteLength + 1);
      expect(maxRequestedBytes).toBeLessThanOrEqual(tinyPng.byteLength + 1);
      expect(maxBufferBytes).toBeLessThanOrEqual(tinyPng.byteLength + 1);
      expect(maxBufferBytes).toBeLessThanOrEqual(20 * 1024 * 1024 + 1);
      expect(capturedBuffers.length).toBeGreaterThan(0);
      for (const buffer of capturedBuffers) {
        expect([...buffer]).toEqual(new Array(buffer.byteLength).fill(0));
      }
      expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    } finally {
      fileHandlePrototype.read = originalRead;
    }
  });

  it("assembles partial candidate reads through exact EOF and zeroes their storage", async () => {
    const fixture = await setup();
    const prototypePath = join(fixture.utilityRoot, "partial-read-prototype");
    const prototypeHandle = await open(prototypePath, "w+");
    const fileHandlePrototype = Object.getPrototypeOf(prototypeHandle) as {
      read(this: unknown, ...args: unknown[]): Promise<unknown>;
    };
    const originalRead = fileHandlePrototype.read;
    const capturedBuffers: Uint8Array[] = [];
    let readCalls = 0;
    await prototypeHandle.close();
    await rm(prototypePath);
    fileHandlePrototype.read = async function (
      this: unknown,
      ...args: unknown[]
    ): Promise<unknown> {
      const target = args[0];
      if (target instanceof Uint8Array) capturedBuffers.push(target);
      if (typeof args[2] === "number") args[2] = Math.min(args[2], 7);
      readCalls += 1;
      return Reflect.apply(originalRead, this, args);
    };

    try {
      await expect(fixture.materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      })).resolves.toMatchObject({ height: 1, kind: "image", width: 1 });
      expect(readCalls).toBeGreaterThan(2);
      expect(capturedBuffers.length).toBeGreaterThan(0);
      for (const buffer of capturedBuffers) {
        expect([...buffer]).toEqual(new Array(buffer.byteLength).fill(0));
      }
    } finally {
      fileHandlePrototype.read = originalRead;
    }
  });

  it("rejects oversized owned bytes before allocating a private request copy", async () => {
    const fixture = await setup();
    const OriginalUint8Array = globalThis.Uint8Array;
    const oversized = new OriginalUint8Array(20 * 1024 * 1024 + 1);
    oversized.set(tinyPng);
    let allocations = 0;
    const InstrumentedUint8Array = new Proxy(OriginalUint8Array, {
      construct(target, argumentsList, newTarget) {
        allocations += 1;
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });
    Object.defineProperty(globalThis, "Uint8Array", {
      configurable: true,
      value: InstrumentedUint8Array,
      writable: true,
    });

    try {
      await expect(fixture.materializer.materialize({
        bytes: oversized,
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      })).rejects.toThrow("Direct media output materialization is invalid");
      expect(allocations).toBe(0);
      expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, "Uint8Array", {
        configurable: true,
        value: OriginalUint8Array,
        writable: true,
      });
    }
  });

  it.runIf(typeof SharedArrayBuffer === "function")(
    "rejects SharedArrayBuffer-backed request bytes before copying or staging",
    async () => {
      const fixture = await setup();
      const shared = new SharedArrayBuffer(tinyPng.byteLength);
      const bytes = new Uint8Array(shared);
      bytes.set(tinyPng);

      await expect(fixture.materializer.materialize({
        bytes,
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      })).rejects.toThrow("Direct media output materialization is invalid");
      expect(fixture.artifactStore.put).not.toHaveBeenCalled();
      expect(await readdir(fixture.utilityRoot)).toEqual([]);
    },
  );

  it("rejects an authentic workspace owned by another task without using or deleting it", async () => {
    let foreignWorkspace: TaskMediaWorkspace | undefined;
    const fixture = await setup({
      workspaceFactory: async (utilityRoot) => {
        foreignWorkspace = await TaskMediaWorkspace.create(utilityRoot, otherTaskId as never);
        return foreignWorkspace;
      },
    });

    try {
      await expect(fixture.materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      })).rejects.toThrow("Direct media output materialization is invalid");
      if (foreignWorkspace === undefined) throw new Error("Expected foreign workspace");
      await expect(access(foreignWorkspace.root)).resolves.toBeUndefined();
      expect((await readdir(foreignWorkspace.root)).filter((entry) => entry.startsWith("candidate-")))
        .toEqual([]);
      expect(fixture.artifactStore.put).not.toHaveBeenCalled();
    } finally {
      await foreignWorkspace?.cleanup();
    }
  });

  it("reports a generic failure when cleanup still fails after one bounded retry", async () => {
    let workspace: TaskMediaWorkspace | undefined;
    let cleanupWorkspace: (() => Promise<void>) | undefined;
    const cleanup = vi.fn(async () => {
      throw new Error("private cleanup failure");
    });
    const fixture = await setup({
      workspaceFactory: async (utilityRoot, ownedTaskId) => {
        workspace = await TaskMediaWorkspace.create(utilityRoot, ownedTaskId as never);
        cleanupWorkspace = workspace.cleanup.bind(workspace);
        Object.defineProperty(workspace, "cleanup", {
          configurable: true,
          value: cleanup,
        });
        return workspace;
      },
    });

    try {
      const error = await fixture.materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      }).catch((reason: unknown) => reason);

      expect(String(error)).toBe("TypeError: Direct media output materialization is invalid");
      expect(String(error)).not.toContain("private cleanup failure");
      expect(cleanup).toHaveBeenCalledTimes(2);
      expect(fixture.artifactStore.put).toHaveBeenCalledTimes(1);
    } finally {
      await cleanupWorkspace?.();
    }
  });

  it("consumes synchronous and rejected late-workspace cleanup failures without an unhandled rejection", async () => {
    let releaseWorkspace: (() => void) | undefined;
    let cleanupWorkspace: (() => Promise<void>) | undefined;
    let workspaceStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { workspaceStarted = resolve; });
    const cleanup = vi.fn((): Promise<void> => {
      if (cleanup.mock.calls.length === 1) {
        throw new Error("late synchronous cleanup failure");
      }
      return Promise.reject(new Error("late rejected cleanup failure"));
    });
    const fixture = await setup({
      workspaceFactory: async (utilityRoot, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(utilityRoot, ownedTaskId as never);
        cleanupWorkspace = workspace.cleanup.bind(workspace);
        Object.defineProperty(workspace, "cleanup", {
          configurable: true,
          value: cleanup,
        });
        workspaceStarted?.();
        await new Promise<void>((resolve) => { releaseWorkspace = resolve; });
        return workspace;
      },
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);

    try {
      const controller = new AbortController();
      const operation = fixture.materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: controller.signal,
      });
      await started;
      controller.abort(new DOMException("stop", "AbortError"));
      await expect(operation).rejects.toThrow("stop");
      releaseWorkspace?.();
      await vi.waitFor(() => { expect(cleanup).toHaveBeenCalledTimes(2); });
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      releaseWorkspace?.();
      await cleanupWorkspace?.();
    }
  });

  it("builds candidate output paths with host-neutral and Windows path joining", async () => {
    type CandidatePathBuilder = (
      root: string,
      extension: string,
      pathJoin?: (...paths: string[]) => string,
    ) => string;
    const module = await import("../src/node/local-output-materializer.js") as unknown as {
      readonly buildCandidateOutputPath?: CandidatePathBuilder;
    };
    const buildCandidateOutputPath = module.buildCandidateOutputPath;

    expect(buildCandidateOutputPath).toBeTypeOf("function");
    if (buildCandidateOutputPath === undefined) return;
    expect(buildCandidateOutputPath("/private/candidate", "png")).toBe(
      join("/private/candidate", "output.png"),
    );
    expect(buildCandidateOutputPath(String.raw`C:\private\candidate`, "mp4", win32.join)).toBe(
      String.raw`C:\private\candidate\output.mp4`,
    );
  });

  it("accepts a direct-media video at the two-hour operational duration boundary", async () => {
    const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
    const fixture = await setup({
      run: async () => ({
        exitCode: 0,
        ok: true,
        stderr: "",
        stdout: videoProbe(MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS),
      }),
    });

    expect(MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS).toBe(2 * 60 * 60);
    await expect(fixture.materializer.materialize({
      bytes: new Uint8Array(source),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      durationSeconds: MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS,
      kind: "video",
    });
    expect(fixture.artifactStore.put).toHaveBeenCalledTimes(1);
  });

  it("rejects a direct-media video above two hours before publication", async () => {
    const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
    const fixture = await setup({
      run: async () => ({
        exitCode: 0,
        ok: true,
        stderr: "",
        stdout: videoProbe(MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS + 0.001),
      }),
    });

    await expect(fixture.materializer.materialize({
      bytes: new Uint8Array(source),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    })).rejects.toThrow("Direct media output materialization is invalid");
    expect(fixture.artifactStore.put).not.toHaveBeenCalled();
  });

  it("zeroes the publication buffer after a successful ArtifactStore put", async () => {
    const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-local-media-zero-"));
    roots.push(utilityRoot);
    let publicationBytes: Uint8Array | undefined;
    let storedBytes: Uint8Array | undefined;
    const artifactStore: Pick<ArtifactStore, "put"> = {
      put: vi.fn((input: ArtifactPutRequest) => {
        publicationBytes = input.bytes as Uint8Array;
        storedBytes = new Uint8Array(input.bytes);
        return Promise.resolve({
          created_at: "2026-08-02T00:00:00.000Z",
          kind: input.kind,
          path: input.path,
          schema_version: 1 as const,
          sha256: sha256(storedBytes),
          size: storedBytes.byteLength,
          task_id: input.task_id,
        });
      }),
    };
    const materializer = new VerifiedLocalMediaOutputMaterializer({
      artifactStore,
      resolveRuntime: async () => ({} as VerifiedFfmpegRuntime),
      supervisorFactory: () => ({
        run: async () => ({ exitCode: 0, ok: true, stderr: "", stdout: "" }),
      }),
      utilityRoot,
    });

    await materializer.materialize({
      bytes: new Uint8Array(tinyPng),
      output: {
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: taskId,
      },
    }, {
      correlationId: "correlation_01j00000000000000000000000",
      signal: new AbortController().signal,
    });

    expect(storedBytes).toEqual(new Uint8Array(tinyPng));
    expect(publicationBytes).toBeDefined();
    expect(publicationBytes === undefined ? [] : [...publicationBytes]).toEqual(
      new Array(tinyPng.byteLength).fill(0),
    );
  });

  it.runIf(hasAuditedRuntime).each([true, false])(
    "publishes the verified bytes of a large MP4 with faststart=%s",
    async (faststart) => {
      const { artifactStore, puts, utilityRoot } = await setup();
      const runtime = await new FfmpegRuntimeResolver().resolve({
        env: {
          ONEPIX_DEV_FFMPEG: auditedFfmpegPath,
          ONEPIX_DEV_FFPROBE: auditedFfprobePath,
        },
        isPackaged: false,
        repositoryRoot: process.cwd(),
      });
      const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-mp4-fixture-"));
      roots.push(fixtureRoot);
      const path = join(fixtureRoot, "large.mp4");
      await promisify(execFile)(runtime.ffmpegPath, [
        "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=5",
        "-c:v", "libx264", "-preset", "ultrafast", "-g", "1", "-crf", "12",
        ...(faststart ? ["-movflags", "+faststart"] : []), path,
      ]);
      const bytes = await readFile(path);
      expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
      expect(bytes.indexOf("moov") < bytes.indexOf("mdat")).toBe(faststart);
      const materializer = new VerifiedLocalMediaOutputMaterializer({
        artifactStore,
        resolveRuntime: async () => runtime,
        utilityRoot,
      });
      const result = await materializer.materialize({
        bytes: new Uint8Array(bytes),
        expectedMime: "video/mp4",
        output: {
          id: "art_01j00000000000000000000001",
          kind: "video",
          schema_version: 1,
          task_id: taskId,
        },
      }, {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      });
      expect(result).toMatchObject({ durationSeconds: 5, height: 360, kind: "video", width: 640 });
      expect(puts).toHaveLength(1);
      expect(sha256(puts[0]!.bytes)).toBe(sha256(bytes));
      expect(await readdir(utilityRoot)).toEqual([]);
    },
    30_000,
  );

  it.runIf(hasAuditedRuntime)(
    "materializes real PNG, MP4 and QuickTime MOV with the audited runtime and default supervisor",
    async () => {
      const utilityRoot = await mkdtemp(join(tmpdir(), "onepix-local-media-real-"));
      roots.push(utilityRoot);
      const stored: Uint8Array[] = [];
      const artifactStore: Pick<ArtifactStore, "put"> = {
        put: async (input: ArtifactPutRequest) => {
          const bytes = new Uint8Array(input.bytes);
          stored.push(bytes);
          return {
            created_at: "2026-08-02T00:00:00.000Z",
            kind: input.kind,
            path: input.path,
            schema_version: 1 as const,
            sha256: sha256(bytes),
            size: bytes.byteLength,
            task_id: input.task_id,
          };
        },
      };
      const runtimePromise = new FfmpegRuntimeResolver().resolve({
        env: {
          ONEPIX_DEV_FFMPEG: auditedFfmpegPath,
          ONEPIX_DEV_FFPROBE: auditedFfprobePath,
        },
        isPackaged: false,
        repositoryRoot: process.cwd(),
      });
      const materializer = new VerifiedLocalMediaOutputMaterializer({
        artifactStore,
        resolveRuntime: () => runtimePromise,
        utilityRoot,
      });
      const context = {
        correlationId: "correlation_01j00000000000000000000000",
        signal: new AbortController().signal,
      };
      const mp4 = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));

      const image = await materializer.materialize({
        bytes: new Uint8Array(tinyPng),
        output: {
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: taskId,
        },
      }, context);
      const video = await materializer.materialize({
        bytes: new Uint8Array(mp4),
        output: {
          id: "art_01j00000000000000000000001",
          kind: "video",
          schema_version: 1,
          task_id: taskId,
        },
      }, context);
      const runtime = await runtimePromise;
      const fixtureRoot = await mkdtemp(join(tmpdir(), "onepix-quicktime-fixture-"));
      roots.push(fixtureRoot);
      const movPath = join(fixtureRoot, "reference.mov");
      const inputPath = fileURLToPath(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
      await promisify(execFile)(runtime.ffmpegPath, ["-nostdin", "-v", "error", "-i", inputPath, "-c", "copy", movPath]);
      const movBytes = new Uint8Array(await readFile(movPath));
      const mov = await materializer.materialize({
        bytes: movBytes, expectedMime: "video/quicktime",
        output: {id:"art_01j00000000000000000000002",kind:"video",schema_version:1,task_id:taskId},
      },context);
      expect(mov.mimeType).toBe("video/quicktime");
      expect(mov.durationSeconds).toBeCloseTo(video.durationSeconds!, 1);
      expect(stored[2]).toEqual(movBytes);

      expect(image).toMatchObject({ height: 1, kind: "image", width: 1 });
      expect(video).toMatchObject({ kind: "video" });
      expect(video.durationSeconds).toBeGreaterThan(0);
      expect(stored).toHaveLength(3);
      expect(runtime).toMatchObject({
        ffmpegPath: auditedFfmpegPath,
        ffprobePath: auditedFfprobePath,
        metadata: {
          ffmpegVersion: "8.0.1",
          ffprobeVersion: "8.0.1",
          target: `${process.platform}-${process.arch}`,
        },
      });
      expect(await readdir(utilityRoot)).toEqual([]);
    },
    30_000,
  );
});

it("stores a verified QuickTime container as MOV", async () => {
  const fixture = await setup({ run: async () => ({ exitCode: 0, ok: true, stderr: "", stdout: videoProbe(4) }) });
  const source = await readFile(new URL("../../../tests/fixtures/media/input.mp4", import.meta.url));
  source.write("qt  ", 8, "ascii");
  const result = await fixture.materializer.materialize({
    bytes: new Uint8Array(source),
    expectedMime: "video/quicktime",
    output: { id: "art_01j00000000000000000000000", kind: "video", schema_version: 1, task_id: taskId },
  }, { correlationId: "correlation_01j00000000000000000000000", signal: new AbortController().signal });
  expect(result).toMatchObject({ mimeType: "video/quicktime", durationSeconds: 4 });
  expect(fixture.puts[0]?.path).toMatch(/\.mov$/);
});
