import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRef,
  type ArtifactRecord,
  type ResourceRef,
} from "@onepix/domain";
import {
  normalizeProbe,
  isCanonicalNarrationAudioProbe,
  planAudioConcat,
  planBgm,
  planConcat,
  planExtractFrame,
  planSegment,
  type IntendedArtifact,
  type NormalizedProbe,
} from "../src/index.js";
import {
  FfmpegMediaExecutor,
  MediaExecutionError,
  type MediaInputBytesPort,
} from "../src/node/media-executor.js";
import { FfmpegProbeAdapter } from "../src/node/probe-adapter.js";
import {
  MediaProcessSupervisor,
  type MediaProcessSpawnOptions,
  type SupervisedChild,
} from "../src/node/process-supervisor.js";
import { FfmpegRuntimeResolver } from "../src/node/runtime-resolver.js";
import type { VerifiedFfmpegRuntime } from "../src/node/runtime-verifier.js";
import {
  TaskMediaWorkspace,
  type MediaWorkspace,
} from "../src/node/workspace.js";

const repositoryRoot = new URL("../../..", import.meta.url).pathname;
const fixtureRoot = join(repositoryRoot, "tests", "fixtures", "media");
const taskId = "task_01k00000000000000000000000" as const;
const otherTaskId = "task_01k00000000000000000000001" as const;
const correlationId = "correlation_01k00000000000000000000000";
const roots: string[] = [];
const execFileAsync = promisify(execFile);

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  bytes: Uint8Array,
): ArtifactRef {
  return artifactRefSchema.parse({
    digest: sha256(bytes),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

function resource(id: string, bytes: Uint8Array): ResourceRef {
  return resourceRefSchema.parse({
    digest: sha256(bytes),
    id,
    schema_version: 1,
    task_id: taskId,
  });
}

function output(
  id = "art_01k00000000000000000000001",
  kind: "audio" | "image" | "video" = "video",
): IntendedArtifact {
  return { id, kind, schema_version: 1, task_id: taskId };
}

function canonicalProbe(duration = 0.5, channels: 1 | 2 = 1): NormalizedProbe {
  return normalizeProbe({
    format: { duration: String(duration), format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    streams: [
      { channels, codec_name: "aac", codec_type: "audio", index: 1, sample_rate: "48000" },
      {
        codec_name: "h264",
        codec_type: "video",
        height: 360,
        index: 0,
        pix_fmt: "yuv420p",
        r_frame_rate: "30/1",
        width: 640,
      },
    ],
  });
}

async function utilityRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-media-executor-"));
  roots.push(root);
  return root;
}

async function developmentRuntime(): Promise<VerifiedFfmpegRuntime | undefined> {
  const target = `${process.platform}-${process.arch}`;
  const cacheRoot = join(repositoryRoot, ".cache", "ffmpeg", target);
  const suffix = process.platform === "win32" ? ".exe" : "";
  try {
    await Promise.all([
      access(join(cacheRoot, `ffmpeg${suffix}`)),
      access(join(cacheRoot, `ffprobe${suffix}`)),
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  return new FfmpegRuntimeResolver().resolve({
    isPackaged: false,
    repositoryRoot,
  });
}

const realRuntime = await developmentRuntime();

function requiredRuntime(): VerifiedFfmpegRuntime {
  if (realRuntime === undefined) {
    throw new Error("Manifest-provisioned runtime is unavailable");
  }
  return realRuntime;
}

function memoryPorts(entries: readonly [ArtifactRef | ResourceRef, Uint8Array][]) {
  const values = new Map(entries.map(([ref, bytes]) => [ref.digest, bytes]));
  const records: ArtifactRecord[] = [];
  const published = new Map<string, Uint8Array>();
  const inputs: MediaInputBytesPort = {
    resolve: async (ref) => values.get(ref.digest),
  };
  const artifacts: ArtifactStore = {
    get: async () => undefined,
    list: async () => records,
    put: vi.fn(async (request) => {
      const record: ArtifactRecord = {
        created_at: "2026-07-18T00:00:00.000Z",
        kind: request.kind,
        path: request.path,
        schema_version: 1,
        sha256: sha256(request.bytes),
        size: request.bytes.byteLength,
        task_id: request.task_id,
      };
      records.push(record);
      published.set(record.sha256, new Uint8Array(request.bytes));
      return record;
    }),
  };
  return {
    add(ref: ArtifactRef | ResourceRef, bytes: Uint8Array) {
      values.set(ref.digest, bytes);
    },
    artifacts,
    inputs,
    published,
    records,
  };
}

function pngBytes(): Uint8Array {
  const png = new PNG({ height: 360, width: 640 });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 0x22;
    png.data[index + 1] = 0x88;
    png.data[index + 2] = 0xaa;
    png.data[index + 3] = 0xff;
  }
  return PNG.sync.write(png);
}

async function writeEvidence(bytes: Uint8Array, extension = "mp4"): Promise<string> {
  const root = await utilityRoot();
  const path = join(root, `evidence.${extension}`);
  await writeFile(path, bytes);
  return path;
}

interface RawEvidence {
  readonly format: { readonly duration: string; readonly format_name: string };
  readonly streams: readonly {
    readonly channels?: number;
    readonly codec_name: string;
    readonly codec_type: "audio" | "video";
    readonly duration?: string;
    readonly height?: number;
    readonly width?: number;
    readonly pix_fmt?: string;
    readonly r_frame_rate?: string;
    readonly sample_rate?: string;
  }[];
}

async function rawProbe(bytes: Uint8Array, extension = "mp4"): Promise<RawEvidence> {
  if (realRuntime === undefined) throw new Error("Runtime is unavailable");
  const path = await writeEvidence(bytes, extension);
  const { stdout } = await execFileAsync(realRuntime.ffprobePath, [
    "-v", "error",
    "-show_entries",
    "format=duration,format_name:stream=codec_type,codec_name,pix_fmt,r_frame_rate,sample_rate,channels,duration,width,height",
    "-of", "json",
    path,
  ], { maxBuffer: 1024 * 1024, timeout: 10_000 });
  return JSON.parse(stdout) as RawEvidence;
}

async function noAudioVideoBytes(): Promise<Uint8Array> {
  const runtime = requiredRuntime();
  const path = join(await utilityRoot(), "no-audio.mp4");
  await execFileAsync(runtime.ffmpegPath, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=640x360:r=30:d=0.5",
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-r",
    "30",
    "-y",
    path,
  ], { maxBuffer: 1024 * 1024, timeout: 10_000 });
  return readFile(path);
}

async function shortAudioVideoBytes(): Promise<Uint8Array> {
  const runtime = requiredRuntime();
  const path = join(await utilityRoot(), "short-audio.mp4");
  await execFileAsync(runtime.ffmpegPath, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=640x360:r=30:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.2",
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-r",
    "30",
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-ac",
    "1",
    "-y",
    path,
  ], { maxBuffer: 1024 * 1024, timeout: 10_000 });
  return readFile(path);
}

function rawCanonicalProbe(
  duration = 1,
  audioDuration = duration,
  videoDuration = duration,
): object {
  return {
    format: {
      duration: duration.toFixed(6),
      format_name: "mov,mp4,m4a,3gp,3g2,mj2",
    },
    streams: [
      {
        channels: 1,
        codec_name: "aac",
        codec_type: "audio",
        duration: audioDuration.toFixed(6),
        index: 1,
        sample_rate: "48000",
      },
      {
        codec_name: "h264",
        codec_type: "video",
        duration: videoDuration.toFixed(6),
        height: 360,
        index: 0,
        pix_fmt: "yuv420p",
        r_frame_rate: "30/1",
        width: 640,
      },
    ],
  };
}

function expectCanonical(
  evidence: RawEvidence,
  channels: 1 | 2,
  durationSeconds: number,
): void {
  expect(evidence.format.format_name.split(",")).toContain("mp4");
  expect(Math.abs(Number(evidence.format.duration) - durationSeconds)).toBeLessThanOrEqual(0.2);
  const video = evidence.streams.find((stream) => stream.codec_type === "video");
  const audio = evidence.streams.find((stream) => stream.codec_type === "audio");
  expect(video).toMatchObject({
    codec_name: "h264",
    pix_fmt: "yuv420p",
    r_frame_rate: "30/1",
  });
  expect(audio).toMatchObject({
    channels,
    codec_name: "aac",
    sample_rate: "48000",
  });
  const streamDelta = Math.abs(Number(video?.duration) - Number(audio?.duration));
  expect(streamDelta).toBeLessThanOrEqual(0.1);
}

async function meanVolume(bytes: Uint8Array, start: number): Promise<number> {
  if (realRuntime === undefined) throw new Error("Runtime is unavailable");
  const path = await writeEvidence(bytes);
  let stderr: string;
  try {
    const result = await execFileAsync(realRuntime.ffmpegPath, [
      "-hide_banner", "-ss", String(start), "-t", "0.15", "-i", path,
      "-vn", "-af", "volumedetect", "-f", "null", "-",
    ], { maxBuffer: 1024 * 1024, timeout: 10_000 });
    stderr = result.stderr;
  } catch (error) {
    stderr = String((error as { stderr?: string }).stderr ?? "");
    if (stderr.length === 0) throw error;
  }
  const match = /mean_volume:\s*(-?(?:inf|[0-9.]+)) dB/iu.exec(stderr);
  if (match === null) throw new Error("FFmpeg did not report decoded volume evidence");
  return match[1]!.toLowerCase() === "-inf" ? Number.NEGATIVE_INFINITY : Number(match[1]);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("TaskMediaWorkspace", () => {
  it("binds a private owned workspace marker to task and nonce", async () => {
    const workspace = await TaskMediaWorkspace.create(await utilityRoot(), taskId);
    const candidate = await workspace.createCandidate("mp4");
    const marker = JSON.parse(
      await readFile(join(workspace.root, ".onepix-media-workspace.json"), "utf8"),
    ) as { nonce: string; task_id: string };

    if (process.platform !== "win32") {
      expect((await stat(workspace.root)).mode & 0o777).toBe(0o700);
    }
    expect(marker).toMatchObject({
      task_id: taskId,
    });
    expect(marker.nonce).toMatch(/^[a-f0-9-]{36}$/u);
    expect(workspace.root.endsWith(marker.nonce)).toBe(true);
    expect(await readdir(workspace.root)).toEqual(
      expect.arrayContaining([".onepix-media-workspace.json", ".tmp", "inputs", "work"]),
    );
    expect(relative(workspace.root, candidate.root)).not.toContain(sep);
    expect(relative(workspace.root, candidate.root)).toMatch(/^candidate-/u);
    expect(candidate.path).toBe(join(candidate.root, "output.mp4"));

    await workspace.cleanup();
    await workspace.cleanup();
    await expect(access(workspace.root)).rejects.toThrow();
  });

  it("does not remove a live workspace after stable termination failure", async () => {
    const workspace = await TaskMediaWorkspace.create(await utilityRoot(), taskId);
    await workspace.preserveForDeferredRecovery();
    await workspace.cleanup();
    await expect(access(workspace.root)).resolves.toBeUndefined();
    expect(await readFile(join(workspace.root, ".onepix-media-workspace.json"), "utf8"))
      .toContain("onepix-media-workspace");
  });

  it("rejects symlink roots, escape extensions, and cleanup alias attacks", async () => {
    const ownedRoot = await utilityRoot();
    const outside = await utilityRoot();
    const alias = join(await utilityRoot(), "utility-alias");
    await symlink(ownedRoot, alias, "dir");
    await expect(TaskMediaWorkspace.create(alias, taskId)).rejects.toThrow(/root|symlink/iu);

    const workspace = await TaskMediaWorkspace.create(ownedRoot, taskId);
    await expect(workspace.createCandidate("../escape")).rejects.toThrow(/extension/iu);
    const original = `${workspace.root}.owned`;
    await rename(workspace.root, original);
    await symlink(outside, workspace.root, "dir");
    await writeFile(join(outside, "sentinel"), "outside");

    await expect(workspace.cleanup()).rejects.toThrow(/workspace|ownership|symlink/iu);
    expect(await readFile(join(outside, "sentinel"), "utf8")).toBe("outside");
    expect((await lstat(workspace.root)).isSymbolicLink()).toBe(true);

    await rm(workspace.root);
    await rename(original, workspace.root);
    await workspace.cleanup();
  });
});

describe("FfmpegMediaExecutor", () => {
  it("rejects invalid jobs before workspace side effects", async () => {
    const root = await utilityRoot();
    const ports = memoryPorts([]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      utilityRoot: root,
    });

    await expect(executor.execute({ kind: "concat" } as never, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({ diagnostic: { code: "MEDIA_INPUT_INVALID" } });
    expect(await readdir(root)).toEqual([]);
  });

  it("rejects missing and digest-mismatched input bytes without publication", async () => {
    const bytes = Buffer.from("expected");
    const ref = artifact("art_01k00000000000000000000002", "video", bytes);
    for (const resolved of [undefined, Buffer.from("changed")]) {
      const ports = memoryPorts(resolved === undefined ? [] : [[ref, resolved]]);
      const executor = new FfmpegMediaExecutor({
        artifactStore: ports.artifacts,
        inputBytes: ports.inputs,
        runtime: {} as VerifiedFfmpegRuntime,
        utilityRoot: await utilityRoot(),
      });
      await expect(executor.execute({
        kind: "probe",
        media: ref,
        operation: "collect_stable_probe",
      }, {
        correlationId,
        signal: new AbortController().signal,
        taskId,
      })).rejects.toMatchObject({ diagnostic: { code: "MEDIA_INPUT_INVALID" } });
      expect(ports.artifacts.put).not.toHaveBeenCalled();
    }
  });

  it.runIf(realRuntime !== undefined)(
    "maps digest-valid but undecodable media to stable input invalid",
    async () => {
    const bytes = Buffer.from("not-media");
    const ref = artifact("art_01k00000000000000000000025", "video", bytes);
    const ports = memoryPorts([[ref, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });

    await expect(executor.execute({
      kind: "probe",
      media: ref,
      operation: "collect_stable_probe",
    }, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({
      diagnostic: {
        code: "MEDIA_INPUT_INVALID",
        detail: "Media input probe is invalid",
      },
    });
    expect(ports.artifacts.put).not.toHaveBeenCalled();
  });

  it.runIf(realRuntime !== undefined)(
    "rejects digest-valid media whose actual streams do not match the ref role",
    async () => {
    const [audioOnly, videoOnly] = await Promise.all([
      readFile(join(fixtureRoot, "bgm.wav")),
      noAudioVideoBytes(),
    ]);
    const visual = artifact(
      "art_01k00000000000000000000043",
      "video",
      audioOnly,
    );
    const speech = artifact(
      "art_01k00000000000000000000044",
      "audio",
      videoOnly,
    );
    const ports = memoryPorts([[visual, audioOnly], [speech, videoOnly]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };

    for (const job of [
      planSegment({
        duration: 0.4,
        output: output("art_01k00000000000000000000045"),
        visual,
      }),
      planSegment({
        duration: 0.4,
        output: output("art_01k00000000000000000000046"),
        speech,
      }),
    ]) {
      await expect(executor.execute(job, context)).rejects.toMatchObject({
        diagnostic: { code: "MEDIA_INPUT_INVALID" },
      });
    }
    expect(ports.artifacts.put).not.toHaveBeenCalled();
  }, 120_000);

  it("allows 4K only when measuring provider video output, without relaxing ordinary probes", async () => {
    const bytes = Buffer.from("probeable");
    const media = artifact("art_01k00000000000000000000003", "video", bytes);
    const ports = memoryPorts([[media, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts, inputBytes: ports.inputs, runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: () => ({ run: async () => ({
        exitCode: 0, ok: true, stderr: "", stdout: JSON.stringify({
          format: { duration: "5", format_name: "mov,mp4" },
          streams: [{ index: 0, codec_type: "video", codec_name: "hevc", pix_fmt: "yuv420p10le", width: 4096, height: 2160 }],
        }),
      }) }),
      utilityRoot: await utilityRoot(),
    });
    const job = { kind: "probe", operation: "collect_stable_probe", media } as const;
    const context = { correlationId, taskId, signal: new AbortController().signal };
    await expect(executor.execute(job, context)).rejects.toMatchObject({ diagnostic: { code: "MEDIA_INPUT_INVALID" } });
    await expect(executor.execute({ ...job, inspection: "provider-output" }, context)).resolves.toMatchObject({
      kind: "probe", probe: { streams: [{ codec_name: "hevc", width: 4096, height: 2160 }] },
    });
  });

  it("uses a direct-child candidate root for every supervised process", async () => {
    const root = await utilityRoot();
    const bytes = Buffer.from("not-media");
    const ref = artifact("art_01k00000000000000000000003", "video", bytes);
    const ports = memoryPorts([[ref, bytes]]);
    const calls: unknown[] = [];
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: (workspaceRoot) => ({
        run: vi.fn(async (request) => {
          calls.push(request);
          expect(relative(workspaceRoot, request.candidateRoot!)).not.toContain(sep);
          return {
            diagnostic: {
              code: "MEDIA_PROCESS_FAILED" as const,
              correlation_id: correlationId,
              detail: "Media process failed",
              retryable: false,
              stage: "media" as const,
            },
            ok: false as const,
          };
        }),
      }),
      utilityRoot: root,
    });

    await expect(executor.execute({
      kind: "probe",
      media: ref,
      operation: "collect_stable_probe",
    }, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toBeInstanceOf(MediaExecutionError);
    expect(calls).toHaveLength(1);
  });

  it("preserves the workspace when termination fails before close", async () => {
    const root = await utilityRoot();
    const bytes = Buffer.from("not-media");
    const ref = artifact("art_01k00000000000000000000004", "video", bytes);
    const ports = memoryPorts([[ref, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: () => ({
        run: vi.fn(async () => ({
          diagnostic: {
            code: "MEDIA_PROCESS_FAILED" as const,
            correlation_id: correlationId,
            detail: "Media process termination failed",
            retryable: false,
            stage: "media" as const,
          },
          ok: false as const,
        })),
      }),
      utilityRoot: root,
    });

    await expect(executor.execute({
      kind: "probe",
      media: ref,
      operation: "collect_stable_probe",
    }, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({
      diagnostic: { detail: "Media process termination failed" },
    });
    const workspaces = await readdir(root);
    expect(workspaces).toHaveLength(1);
    expect(await readdir(join(root, workspaces[0]!))).toContain(".onepix-media-workspace.json");
  });

  it("does not let cleanup failure replace the original stable diagnostic", async () => {
    const bytes = Buffer.from("not-media");
    const ref = artifact("art_01k00000000000000000000032", "video", bytes);
    const ports = memoryPorts([[ref, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: () => ({
        run: vi.fn(async () => ({
          diagnostic: {
            code: "MEDIA_PROCESS_FAILED" as const,
            correlation_id: correlationId,
            detail: "Media process failed",
            retryable: false,
            stage: "media" as const,
          },
          ok: false as const,
        })),
      }),
      utilityRoot: await utilityRoot(),
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        return {
          ...workspace,
          cleanup: async () => {
            await workspace.cleanup();
            throw new Error("private cleanup path");
          },
          createCandidate: (extension) => workspace.createCandidate(extension),
          preserveForDeferredRecovery: () => workspace.preserveForDeferredRecovery(),
        };
      },
    });

    await expect(executor.execute({
      kind: "probe",
      media: ref,
      operation: "collect_stable_probe",
    }, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({
      diagnostic: {
        code: "MEDIA_INPUT_INVALID",
        detail: "Media input probe is invalid",
      },
    });
  });

  it("maps cleanup failure after successful execution to a stable diagnostic", async () => {
    const bytes = Buffer.from("probeable");
    const ref = artifact("art_01k00000000000000000000033", "video", bytes);
    const ports = memoryPorts([[ref, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: () => ({
        run: vi.fn(async () => ({
          exitCode: 0 as const,
          ok: true as const,
          stderr: "",
          stdout: JSON.stringify({
            format: { duration: "1.000", format_name: "mov,mp4" },
            streams: [{
              codec_name: "h264",
              codec_type: "video",
              height: 360,
              index: 0,
              pix_fmt: "yuv420p",
              r_frame_rate: "30/1",
              width: 640,
            }],
          }),
        })),
      }),
      utilityRoot: await utilityRoot(),
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        return {
          ...workspace,
          cleanup: async () => {
            await workspace.cleanup();
            throw new Error("private cleanup path");
          },
          createCandidate: (extension) => workspace.createCandidate(extension),
          preserveForDeferredRecovery: () => workspace.preserveForDeferredRecovery(),
        };
      },
    });

    await expect(executor.execute({
      kind: "probe",
      media: ref,
      operation: "collect_stable_probe",
    }, {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        detail: "Media workspace cleanup failed",
      },
    });
  });

  it.runIf(realRuntime !== undefined)(
    "reprobes and concatenates ordered narration audio into canonical MP3",
    async () => {
      const runtime = requiredRuntime();
      const audioBytes = await readFile(join(fixtureRoot, "bgm.wav"));
      const first = artifact("art_01k00000000000000000000020", "audio", audioBytes);
      const second = artifact("art_01k00000000000000000000021", "audio", audioBytes);
      const ports = memoryPorts([[first, audioBytes], [second, audioBytes]]);
      const executor = new FfmpegMediaExecutor({
        artifactStore: ports.artifacts,
        inputBytes: ports.inputs,
        runtime,
        utilityRoot: await utilityRoot(),
      });
      const context = {
        correlationId,
        signal: new AbortController().signal,
        taskId,
      };
      const firstResult = await executor.execute({
        kind: "probe",
        media: first,
        operation: "collect_stable_probe",
      }, context);
      const secondResult = await executor.execute({
        kind: "probe",
        media: second,
        operation: "collect_stable_probe",
      }, context);
      if (firstResult.kind !== "probe" || secondResult.kind !== "probe") {
        throw new Error("Expected audio probes");
      }
      const result = await executor.execute(planAudioConcat({
        inputs: [
          { artifact: first, probe: firstResult.probe },
          { artifact: second, probe: secondResult.probe },
        ],
        output: output("art_01k00000000000000000000022", "audio"),
      }), context);
      if (result.kind !== "artifact") throw new Error("Expected audio artifact");

      expect(result.artifact.kind).toBe("audio");
      expect(ports.records.at(-1)).toMatchObject({
        kind: "audio",
        path: "media/art_01k00000000000000000000022.mp3",
      });
      expect(isCanonicalNarrationAudioProbe(result.probe, {
        duration_ms: Math.round(
          (firstResult.probe.format.duration + secondResult.probe.format.duration) * 1_000,
        ),
      })).toBe(true);
      const bytes = ports.published.get(result.artifact.digest)!;
      expect((await rawProbe(bytes, "mp3")).format.format_name).toContain("mp3");
    },
  );

  it.runIf(realRuntime !== undefined)(
    "extracts and verifies the final video frame as a PNG artifact",
    async () => {
      const bytes = await readFile(join(fixtureRoot, "input.mp4"));
      const input = artifact("art_01k00000000000000000000024", "video", bytes);
      const ports = memoryPorts([[input, bytes]]);
      const executor = new FfmpegMediaExecutor({
        artifactStore: ports.artifacts,
        inputBytes: ports.inputs,
        runtime: requiredRuntime(),
        utilityRoot: await utilityRoot(),
      });
      const result = await executor.execute(planExtractFrame({
        output: output("art_01k00000000000000000000025", "image"),
        video: input,
      }), {
        correlationId,
        signal: new AbortController().signal,
        taskId,
      });

      expect(result.kind).toBe("image-artifact");
      if (result.kind !== "image-artifact") throw new Error("Expected image artifact");
      expect(ports.records.at(-1)).toMatchObject({
        kind: "image",
        path: "media/art_01k00000000000000000000025.png",
      });
      const png = PNG.sync.read(Buffer.from(ports.published.get(result.artifact.digest)!));
      expect(png.width).toBeGreaterThan(0);
      expect(png.height).toBeGreaterThan(0);
    },
    120_000,
  );

  it.runIf(realRuntime !== undefined)(
    "runs probe, canonical byte-copy, verified concat, and candidate replacement",
    async () => {
    const runtime = requiredRuntime();
    const [inputBytes, segment1Bytes, segment2Bytes, bgmBytes] =
      await Promise.all([
        readFile(join(fixtureRoot, "input.mp4")),
        readFile(join(fixtureRoot, "segment-1.mp4")),
        readFile(join(fixtureRoot, "segment-2.mp4")),
        readFile(join(fixtureRoot, "bgm.wav")),
      ]);
    const input = artifact("art_01k00000000000000000000005", "video", inputBytes);
    const segment1 = artifact("art_01k00000000000000000000006", "video", segment1Bytes);
    const segment2 = artifact("art_01k00000000000000000000007", "video", segment2Bytes);
    const bgm = artifact("art_01k00000000000000000000008", "audio", bgmBytes);
    const ports = memoryPorts([
      [input, inputBytes],
      [segment1, segment1Bytes],
      [segment2, segment2Bytes],
      [bgm, bgmBytes],
    ]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime,
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: input,
      operation: "collect_stable_probe",
    }, context);
    expect(probe.kind).toBe("probe");
    if (probe.kind !== "probe") throw new Error("Expected probe result");
    expect(probe.probe.format.duration).toBeCloseTo(1, 1);

    const copied = await executor.execute(planConcat({
      output: output("art_01k00000000000000000000009"),
      segments: [{ artifact: input, probe: probe.probe }],
    }), context);
    if (copied.kind !== "artifact") throw new Error("Expected artifact");
    expect(ports.records.at(-1)?.sha256).toBe(sha256(inputBytes));
    expect(Buffer.from(ports.published.get(copied.artifact.digest)!)).toEqual(inputBytes);

    const firstProbeResult = await executor.execute({
      kind: "probe",
      media: segment1,
      operation: "collect_stable_probe",
    }, context);
    const secondProbeResult = await executor.execute({
      kind: "probe",
      media: segment2,
      operation: "collect_stable_probe",
    }, context);
    if (firstProbeResult.kind !== "probe" || secondProbeResult.kind !== "probe") {
      throw new Error("Expected segment probes");
    }
    const concatenated = await executor.execute(planConcat({
      output: output("art_01k00000000000000000000010"),
      segments: [
        { artifact: segment1, probe: firstProbeResult.probe },
        { artifact: segment2, probe: secondProbeResult.probe },
      ],
    }), context);
    if (concatenated.kind !== "artifact") throw new Error("Expected artifact");
    const concatBytes = ports.published.get(concatenated.artifact.digest)!;
    expectCanonical(await rawProbe(concatBytes), 1, 1);

    const mismatch = planConcat({
      output: output("art_01k00000000000000000000011"),
      segments: [{ artifact: segment1, probe: canonicalProbe(0.6) }],
    });
    await expect(executor.execute(mismatch, context)).rejects.toMatchObject({
      diagnostic: { code: "MEDIA_INPUT_INVALID" },
    });

    let seeded = false;
    const replacementPorts = memoryPorts([[segment1, segment1Bytes]]);
    const replacementExecutor = new FfmpegMediaExecutor({
      artifactStore: replacementPorts.artifacts,
      inputBytes: replacementPorts.inputs,
      runtime,
      utilityRoot: await utilityRoot(),
      workspaceFactory: async (root, ownedTaskId) => {
        const workspace = await TaskMediaWorkspace.create(root, ownedTaskId);
        const adapter: MediaWorkspace = {
          inputs: workspace.inputs,
          root: workspace.root,
          temporary: workspace.temporary,
          work: workspace.work,
          cleanup: () => workspace.cleanup(),
          preserveForDeferredRecovery: () => workspace.preserveForDeferredRecovery(),
          createCandidate: async (extension) => {
            const candidate = await workspace.createCandidate(extension);
            await writeFile(candidate.path, "stale-existing-candidate");
            seeded = true;
            return candidate;
          },
        };
        return adapter;
      },
    });
    const replaced = await replacementExecutor.execute(planConcat({
      output: output("art_01k00000000000000000000012"),
      segments: [{ artifact: segment1, probe: firstProbeResult.probe }],
    }), context);
    if (replaced.kind !== "artifact") throw new Error("Expected artifact");
    expect(seeded).toBe(true);
    expect(Buffer.from(replacementPorts.published.get(replaced.artifact.digest)!))
      .toEqual(segment1Bytes);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "resolves a repeated ref once and binds every use to that byte snapshot",
    async () => {
    const runtime = requiredRuntime();
    const bytes = await readFile(join(fixtureRoot, "input.mp4"));
    const input = artifact("art_01k00000000000000000000026", "video", bytes);
    let resolutions = 0;
    const records: ArtifactRecord[] = [];
    const artifacts: ArtifactStore = {
      get: async () => undefined,
      list: async () => records,
      put: vi.fn(async (request) => {
        const record: ArtifactRecord = {
          created_at: "2026-07-18T00:00:00.000Z",
          kind: request.kind,
          path: request.path,
          schema_version: 1,
          sha256: sha256(request.bytes),
          size: request.bytes.byteLength,
          task_id: request.task_id,
        };
        records.push(record);
        return record;
      }),
    };
    const executor = new FfmpegMediaExecutor({
      artifactStore: artifacts,
      inputBytes: {
        resolve: async () => {
          resolutions += 1;
          return resolutions === 1 ? bytes : Buffer.from("second-read-poison");
        },
      },
      runtime,
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: input,
      operation: "collect_stable_probe",
    }, context);
    if (probe.kind !== "probe") throw new Error("Expected probe");
    resolutions = 0;

    const result = await executor.execute(planConcat({
      output: output("art_01k00000000000000000000027"),
      segments: [
        { artifact: input, probe: probe.probe },
        { artifact: input, probe: probe.probe },
      ],
    }), context);
    expect(result.kind).toBe("artifact");
    expect(resolutions).toBe(1);
    expect(records).toHaveLength(1);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "injects bounded silence when a planned concat member has no audio stream",
    async () => {
    const bytes = await noAudioVideoBytes();
    const musicBytes = await readFile(join(fixtureRoot, "bgm.wav"));
    const input = artifact("art_01k00000000000000000000028", "video", bytes);
    const music = artifact(
      "art_01k00000000000000000000030",
      "audio",
      musicBytes,
    );
    const ports = memoryPorts([[input, bytes], [music, musicBytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: input,
      operation: "collect_stable_probe",
    }, context);
    if (probe.kind !== "probe") throw new Error("Expected probe");
    expect(probe.probe.streams.every((stream) => stream.codec_type !== "audio")).toBe(true);

    const result = await executor.execute(planConcat({
      output: output("art_01k00000000000000000000029"),
      segments: [
        { artifact: input, probe: probe.probe },
        { artifact: input, probe: probe.probe },
      ],
    }), context);
    if (result.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(result.artifact.digest)!), 1, 1);

    const mixed = await executor.execute(planBgm({
      mode: "loop",
      music,
      musicVolume: 0.2,
      output: output("art_01k00000000000000000000031"),
      video: input,
      videoProbe: probe.probe,
    }), context);
    if (mixed.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(mixed.artifact.digest)!), 2, 0.5);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "pads short concat audio to each authoritative segment timeline",
    async () => {
    const bytes = await shortAudioVideoBytes();
    const input = artifact("art_01k00000000000000000000034", "video", bytes);
    const ports = memoryPorts([[input, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: input,
      operation: "collect_stable_probe",
    }, context);
    if (probe.kind !== "probe") throw new Error("Expected probe");

    const result = await executor.execute(planConcat({
      output: output("art_01k00000000000000000000035"),
      segments: [
        { artifact: input, probe: probe.probe },
        { artifact: input, probe: probe.probe },
      ],
    }), context);
    if (result.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(result.artifact.digest)!), 1, 2);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "pads short source audio to the authoritative BGM timeline",
    async () => {
    const videoBytes = await shortAudioVideoBytes();
    const musicBytes = await readFile(join(fixtureRoot, "bgm.wav"));
    const video = artifact("art_01k00000000000000000000036", "video", videoBytes);
    const music = artifact("art_01k00000000000000000000037", "audio", musicBytes);
    const ports = memoryPorts([[video, videoBytes], [music, musicBytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: video,
      operation: "collect_stable_probe",
    }, context);
    if (probe.kind !== "probe") throw new Error("Expected probe");

    const result = await executor.execute(planBgm({
      mode: "truncate",
      music,
      musicVolume: 0.2,
      output: output("art_01k00000000000000000000038"),
      video,
      videoProbe: probe.probe,
    }), context);
    if (result.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(result.artifact.digest)!), 2, 1);
  }, 120_000);

  it("rejects canonical candidates whose audio and video timelines diverge", async () => {
    const bytes = Buffer.from("candidate-bytes");
    const input = artifact("art_01k00000000000000000000039", "video", bytes);
    const ports = memoryPorts([[input, bytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: {} as VerifiedFfmpegRuntime,
      supervisorFactory: () => ({
        run: vi.fn(async () => ({
          exitCode: 0 as const,
          ok: true as const,
          stderr: "",
          stdout: JSON.stringify(rawCanonicalProbe(1, 0.2, 1)),
        })),
      }),
      utilityRoot: await utilityRoot(),
    });

    await expect(executor.execute(planConcat({
      output: output("art_01k00000000000000000000040"),
      segments: [{ artifact: input, probe: canonicalProbe(1) }],
    }), {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    })).rejects.toMatchObject({
      diagnostic: { code: "MEDIA_OUTPUT_INVALID" },
    });
    expect(ports.artifacts.put).not.toHaveBeenCalled();
  });

  it.runIf(realRuntime !== undefined).each([
    [24, 0.5, "24/1", 1],
    [1, 1.5, "1/1", 4],
  ] as const)(
    "preserves configured frame rate %s and portrait canvas through segment, concat and BGM",
    async (frameRate, duration, expectedRate, expectedDuration) => {
      const ports = memoryPorts([]);
      const executor = new FfmpegMediaExecutor({
        artifactStore: ports.artifacts, inputBytes: ports.inputs,
        runtime: requiredRuntime(), utilityRoot: await utilityRoot(),
      });
      const context = { correlationId, signal: new AbortController().signal, taskId };
      const segment = await executor.execute(planSegment({ duration, frameRate,
        height: 640, width: 360, output: output("art_01k00000000000000000000080") }), context);
      if (segment.kind !== "artifact" || segment.probe === null) throw new Error("Expected measured segment");
      ports.add(segment.artifact, ports.published.get(segment.artifact.digest)!);
      const concat = await executor.execute(planConcat({ frameRate,
        output: output("art_01k00000000000000000000081"),
        segments: [{ artifact: segment.artifact, probe: segment.probe },
          { artifact: segment.artifact, probe: segment.probe }],
      }), context);
      if (concat.kind !== "artifact" || concat.probe === null) throw new Error("Expected measured concat");
      ports.add(concat.artifact, ports.published.get(concat.artifact.digest)!);
      const final = await executor.execute(planBgm({ mode: "none", musicVolume: 0,
        output: output("art_01k00000000000000000000082"),
        video: concat.artifact, videoProbe: concat.probe,
      }), context);
      if (final.kind !== "artifact") throw new Error("Expected final video");
      const probe = await rawProbe(ports.published.get(final.artifact.digest)!);
      expect(probe.streams.find((stream) => stream.codec_type === "video")).toMatchObject({
        height: 640, width: 360, r_frame_rate: expectedRate,
      });
      expect(Number(probe.format.duration)).toBeCloseTo(expectedDuration, 1);
    }, 120_000,
  );

  it.runIf(realRuntime !== undefined)(
    "generates canonical PNG plus audio and speech-only mono segments",
    async () => {
    const runtime = requiredRuntime();
    const bgmBytes = await readFile(join(fixtureRoot, "bgm.wav"));
    const imageBytes = pngBytes();
    const webpBytes = await readFile(join(
      repositoryRoot,
      "resources/templates/blobs/sha256/58/58fcb33390272b55bff59ae7b8dc09cf13127eebf60f504fe3c11045450b81af",
    ));
    const image = resource("res_01k00000000000000000000013", imageBytes);
    const webp = artifact("art_01k00000000000000000000041", "image", webpBytes);
    const speech = artifact("art_01k00000000000000000000014", "audio", bgmBytes);
    const ports = memoryPorts([[image, imageBytes], [webp, webpBytes], [speech, bgmBytes]]);
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime,
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };

    const pngSpeech = await executor.execute(planSegment({
      duration: 0.4,
      output: output("art_01k00000000000000000000015"),
      speech,
      visual: image,
    }), context);
    if (pngSpeech.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(pngSpeech.artifact.digest)!), 1, 0.4);

    const webpSpeech = await executor.execute(planSegment({
      duration: 0.4,
      output: output("art_01k00000000000000000000042"),
      speech,
      visual: webp,
    }), context);
    if (webpSpeech.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(webpSpeech.artifact.digest)!), 1, 0.4);

    const speechOnly = await executor.execute(planSegment({
      duration: 0.4,
      output: output("art_01k00000000000000000000016"),
      speech,
    }), context);
    if (speechOnly.kind !== "artifact") throw new Error("Expected artifact");
    expectCanonical(await rawProbe(ports.published.get(speechOnly.artifact.digest)!), 1, 0.4);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "keeps BGM none mono, mixes stereo, and decodes truncate versus loop evidence",
    async () => {
    const runtime = requiredRuntime();
    const bgmBytes = await readFile(join(fixtureRoot, "bgm.wav"));
    const music = artifact("art_01k00000000000000000000017", "audio", bgmBytes);
    const ports = memoryPorts([[music, bgmBytes]]);
    const ffmpegRequests: Parameters<MediaProcessSupervisor["run"]>[0][] = [];
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime,
      supervisorFactory: (workspaceRoot) => {
        const supervisor = new MediaProcessSupervisor({ runtime, workspaceRoot });
        return {
          run: async (request) => {
            if (request.executable === "ffmpeg") {
              ffmpegRequests.push(request);
            }
            return supervisor.run(request);
          },
        };
      },
      utilityRoot: await utilityRoot(),
    });
    const context = {
      correlationId,
      signal: new AbortController().signal,
      taskId,
    };
    const silent = await executor.execute(planSegment({
      duration: 1,
      output: output("art_01k00000000000000000000018"),
    }), context);
    if (silent.kind !== "artifact") throw new Error("Expected artifact");
    const silentBytes = ports.published.get(silent.artifact.digest)!;
    ports.add(silent.artifact, silentBytes);
    const silentProbeResult = await executor.execute({
      kind: "probe",
      media: silent.artifact,
      operation: "collect_stable_probe",
    }, context);
    if (silentProbeResult.kind !== "probe") throw new Error("Expected probe");

    const outputs: Partial<Record<"loop" | "none" | "truncate", Uint8Array>> = {};
    for (const [mode, id] of [
      ["none", "art_01k00000000000000000000019"],
      ["truncate", "art_01k00000000000000000000020"],
      ["loop", "art_01k00000000000000000000021"],
    ] as const) {
      const result = await executor.execute(planBgm({
        mode,
        ...(mode === "none" ? {} : { music }),
        musicVolume: mode === "none" ? 0 : 0.375,
        output: output(id),
        video: silent.artifact,
        videoProbe: silentProbeResult.probe,
      }), context);
      if (result.kind !== "artifact") throw new Error("Expected artifact");
      outputs[mode] = ports.published.get(result.artifact.digest)!;
      expectCanonical(await rawProbe(outputs[mode]!), mode === "none" ? 1 : 2, 1);
    }

    expect(await meanVolume(outputs.truncate!, 0.75)).toBeLessThan(-70);
    expect(await meanVolume(outputs.loop!, 0.75)).toBeGreaterThan(-45);
    const filters = ffmpegRequests
      .map((request) => request.argv?.[request.argv.indexOf("-filter_complex") + 1])
      .filter((value): value is string =>
        typeof value === "string" && value.includes("amix=")
      );
    expect(filters).toHaveLength(2);
    expect(filters.every((filter) =>
      filter.includes("volume=0.375[music];[base][music]amix=")
    )).toBe(true);
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "cancels a running FFmpeg child without publication, workspace, or live PID",
    async () => {
    const runtime = requiredRuntime();
    const ports = memoryPorts([]);
    const root = await utilityRoot();
    let started!: () => void;
    const childStarted = new Promise<void>((resolve) => { started = resolve; });
    const pids: number[] = [];
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime,
      utilityRoot: root,
      supervisorFactory: (workspaceRoot) => new MediaProcessSupervisor(
        { runtime, workspaceRoot },
        {
          spawn: (executable, argv, options: MediaProcessSpawnOptions) => {
            const child = spawn(executable, [...argv], {
              ...options,
              env: { ...options.env },
              stdio: ["ignore", "pipe", "pipe"],
            }) as SupervisedChild;
            if (child.pid !== undefined) pids.push(child.pid);
            started();
            return child;
          },
        },
      ),
    });
    const controller = new AbortController();
    const execution = executor.execute(planSegment({
      duration: 600,
      output: output("art_01k00000000000000000000022"),
    }), {
      correlationId,
      signal: controller.signal,
      taskId,
    });
    await childStarted;
    expect(pids.some(processExists)).toBe(true);
    controller.abort();
    await expect(execution).rejects.toMatchObject({
      diagnostic: { code: "MEDIA_CANCELLED" },
    });
    expect(ports.artifacts.put).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
    expect(pids.every((pid) => !processExists(pid))).toBe(true);
  }, 30_000);

  it.runIf(realRuntime !== undefined)(
    "rejects inconsistent ArtifactStore publication records",
    async () => {
    const runtime = requiredRuntime();
    const bytes = await readFile(join(fixtureRoot, "input.mp4"));
    const input = artifact("art_01k00000000000000000000023", "video", bytes);
    const planned = planConcat({
      output: output("art_01k00000000000000000000024"),
      segments: [{ artifact: input, probe: canonicalProbe(1) }],
    });
    const mutations = [
      (record: ArtifactRecord) => ({ ...record, sha256: "f".repeat(64) }),
      (record: ArtifactRecord) => ({ ...record, kind: "audio" }),
      (record: ArtifactRecord) => ({ ...record, path: "media/other.mp4" }),
      (record: ArtifactRecord) => ({ ...record, task_id: otherTaskId }),
    ];
    for (const mutate of mutations) {
      const ports = memoryPorts([[input, bytes]]);
      const originalPut = ports.artifacts.put.bind(ports.artifacts);
      ports.artifacts.put = vi.fn(async (request) =>
        mutate(await originalPut(request)) as ArtifactRecord);
      const executor = new FfmpegMediaExecutor({
        artifactStore: ports.artifacts,
        inputBytes: ports.inputs,
        runtime,
        utilityRoot: await utilityRoot(),
      });
      await expect(executor.execute(planned, {
        correlationId,
        signal: new AbortController().signal,
        taskId,
      })).rejects.toMatchObject({ diagnostic: { code: "MEDIA_OUTPUT_INVALID" } });
    }
  }, 120_000);

  it.runIf(realRuntime !== undefined)(
    "treats ArtifactStore put as the full-artifact cancellation commit point",
    async () => {
    const bytes = await readFile(join(fixtureRoot, "input.mp4"));
    const input = artifact("art_01k00000000000000000000041", "video", bytes);
    const ports = memoryPorts([[input, bytes]]);
    const originalPut = ports.artifacts.put.bind(ports.artifacts);
    let releasePut!: () => void;
    let reportPutStarted!: () => void;
    const putStarted = new Promise<void>((resolve) => {
      reportPutStarted = resolve;
    });
    const putReleased = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    ports.artifacts.put = vi.fn(async (request) => {
      reportPutStarted();
      await putReleased;
      return originalPut(request);
    });
    const executor = new FfmpegMediaExecutor({
      artifactStore: ports.artifacts,
      inputBytes: ports.inputs,
      runtime: requiredRuntime(),
      utilityRoot: await utilityRoot(),
    });
    const controller = new AbortController();
    const context = {
      correlationId,
      signal: controller.signal,
      taskId,
    };
    const probe = await executor.execute({
      kind: "probe",
      media: input,
      operation: "collect_stable_probe",
    }, context);
    if (probe.kind !== "probe") throw new Error("Expected probe");
    const execution = executor.execute(planConcat({
      output: output("art_01k00000000000000000000042"),
      segments: [{ artifact: input, probe: probe.probe }],
    }), context);

    await putStarted;
    controller.abort();
    releasePut();

    await expect(execution).resolves.toMatchObject({ kind: "artifact" });
    expect(ports.artifacts.put).toHaveBeenCalledTimes(1);
    expect(ports.records).toHaveLength(1);
  }, 120_000);
});

describe("FfmpegProbeAdapter", () => {
  it("normalizes bounded ffprobe JSON and rejects malformed output", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({
        exitCode: 0,
        ok: true,
        stderr: "",
        stdout: JSON.stringify({
          format: { duration: "1.000", format_name: "mov,mp4" },
          streams: [{
            codec_name: "h264",
            codec_type: "video",
            height: 360,
            index: 0,
            pix_fmt: "yuv420p",
            r_frame_rate: "30/1",
            width: 640,
          }],
        }),
      })
      .mockResolvedValueOnce({ exitCode: 0, ok: true, stderr: "", stdout: "{" });
    const adapter = new FfmpegProbeAdapter({ run });
    await expect(adapter.probe("/owned/input.mp4", {
      correlationId,
      cwd: "/owned/work",
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ format: { duration: 1 } });
    await expect(adapter.probe("/owned/input.mp4", {
      correlationId,
      cwd: "/owned/work",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ diagnostic: { code: "MEDIA_INPUT_INVALID" } });
  });

  it("extracts private stream timing evidence without changing normalized probes", async () => {
    const adapter = new FfmpegProbeAdapter({
      run: vi.fn(async () => ({
        exitCode: 0 as const,
        ok: true as const,
        stderr: "",
        stdout: JSON.stringify(rawCanonicalProbe(1, 0.2, 1)),
      })),
    });

    await expect(adapter.inspect("/owned/input.mp4", {
      correlationId,
      cwd: "/owned/work",
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      probe: canonicalProbe(1),
      timing: {
        audioDuration: 0.2,
        videoDuration: 1,
      },
    });
  });

  it("uses a measured duration fallback only when pipe probing omits duration", async () => {
    const run = vi.fn(async () => ({
      exitCode: 0 as const,
      ok: true as const,
      stderr: "",
      stdout: JSON.stringify({
        format: { format_name: "wav" },
        streams: [{
          channels: 1,
          codec_name: "pcm_s16le",
          codec_type: "audio",
          index: 0,
          sample_rate: "24000",
        }],
      }),
    }));
    const adapter = new FfmpegProbeAdapter({ run });

    await expect(adapter.probe("pipe:0", {
      binaryInput: { bytes: new Uint8Array([1, 2, 3]), maxBytes: 3 },
      correlationId,
      cwd: "/owned/work",
      durationFallbackSeconds: 0.4,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      format: { duration: 0.4, format_name: "wav" },
    });
  });
});
