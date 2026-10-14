import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { TaskId } from "@onepix/domain";
import {
  VerifiedSpeechAudioProcessor,
  type MediaCandidate,
  type MediaProcessResult,
  type MediaProcessRunRequest,
  type MediaProcessRunner,
  type MediaProcessSuccess,
  type MediaWorkspace,
  type SpeechAudioProcessRequest,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";

const TASK_ID = "task_01j00000000000000000000000" as TaskId;
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const MAX_SPEECH_BYTES = 64 * 1024 * 1024;
const RUNTIME = {
  ffmpegPath: "/verified/ffmpeg",
  ffprobePath: "/verified/ffprobe",
} as VerifiedFfmpegRuntime;
const WAV_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00,
  0x57, 0x41, 0x56, 0x45, 0x01, 0x02, 0x03, 0x04,
]);
const MP3_BYTES = new Uint8Array([
  0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x04, 0xff, 0xfb, 0x90, 0x64,
]);

class FakeWorkspace implements MediaWorkspace {
  readonly inputs: string;
  readonly root: string;
  readonly temporary: string;
  readonly work: string;
  candidate: MediaCandidate | undefined;
  readonly candidates: MediaCandidate[] = [];
  cleanupCalls = 0;
  cleanupError: Error | undefined;
  preserveCalls = 0;

  private constructor(root: string) {
    this.root = root;
    this.inputs = join(root, "inputs");
    this.temporary = join(root, ".tmp");
    this.work = join(root, "work");
  }

  static async create(utilityRoot: string): Promise<FakeWorkspace> {
    const root = await mkdtemp(join(utilityRoot, "media-task-fixture-"));
    const workspace = new FakeWorkspace(root);
    await Promise.all([
      mkdir(workspace.inputs, { mode: 0o700 }),
      mkdir(workspace.temporary, { mode: 0o700 }),
      mkdir(workspace.work, { mode: 0o700 }),
    ]);
    return workspace;
  }

  async cleanup(): Promise<void> {
    this.cleanupCalls += 1;
    if (this.cleanupError !== undefined) throw this.cleanupError;
    await rm(this.root, { force: true, recursive: true });
  }

  async createCandidate(extension: string): Promise<MediaCandidate> {
    const root = join(this.root, `candidate-fixture-${this.candidates.length}`);
    await mkdir(root, { mode: 0o700 });
    const candidate = Object.freeze({
      path: join(root, `output.${extension}`),
      root,
    });
    this.candidates.push(candidate);
    this.candidate ??= candidate;
    return candidate;
  }

  async preserveForDeferredRecovery(): Promise<void> {
    this.preserveCalls += 1;
  }
}

class FakeRunner implements MediaProcessRunner {
  readonly calls: MediaProcessRunRequest[] = [];
  originalInput: Uint8Array | undefined;
  outputBytes = WAV_BYTES;
  processFailure: MediaProcessResult | undefined;
  probeFailure: MediaProcessResult | undefined;
  probe: unknown = rawProbe("wav", "pcm_s16le", 1.25);
  measuredDuration = 1.25;
  symlinkCandidate = false;
  sourceWasCopied = false;

  async run(request: MediaProcessRunRequest): Promise<MediaProcessResult> {
    this.calls.push({
      ...request,
      argv: [...request.argv],
      ...(request.binaryInput === undefined
        ? {}
        : {
            binaryInput: {
              bytes: new Uint8Array(request.binaryInput.bytes),
              maxBytes: request.binaryInput.maxBytes,
            },
          }),
    });
    if (request.executable === "ffmpeg") {
      this.sourceWasCopied = request.binaryInput?.bytes !== this.originalInput;
      if (this.processFailure !== undefined) return this.processFailure;
      const candidate = request.candidatePaths?.[0];
      if (candidate === undefined) {
        return {
          ...success(),
          stdout: `out_time_us=${Math.round(this.measuredDuration * 1_000_000)}\nprogress=end\n`,
        };
      }
      if (this.symlinkCandidate) {
        const outside = join(request.cwd, "outside.wav");
        await writeFile(outside, this.outputBytes);
        await symlink(outside, candidate, "file");
      } else {
        await writeFile(candidate, this.outputBytes);
      }
      return success();
    }
    return this.probeFailure ?? { ...success(), stdout: JSON.stringify(this.probe) };
  }
}

function rawProbe(
  format: "mp3" | "wav",
  codec: "mp3" | "pcm_s16le",
  duration: number,
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    format: { duration: String(duration), format_name: format },
    streams: [{
      channels: 1,
      codec_name: codec,
      codec_type: "audio",
      duration: String(duration),
      index: 0,
      sample_rate: "24000",
      ...overrides,
    }],
  };
}

function success(): MediaProcessSuccess {
  return { exitCode: 0, ok: true, stderr: "", stdout: "" };
}

function request(
  format: "mp3" | "wav" = "wav",
  overrides: Partial<SpeechAudioProcessRequest> = {},
): SpeechAudioProcessRequest {
  return {
    budget: { max_bytes: 1_024, max_duration_seconds: 2 },
    bytes: new Uint8Array([1, 2, 3, 4]),
    correlation_id: CORRELATION_ID,
    format,
    input_format: "auto",
    task_id: TASK_ID,
    ...overrides,
  };
}

describe("VerifiedSpeechAudioProcessor", () => {
  let utilityRoot = "";

  beforeEach(async () => {
    utilityRoot = await mkdtemp(join(tmpdir(), "onepix-speech-audio-"));
  });

  afterEach(async () => {
    await rm(utilityRoot, { force: true, recursive: true });
  });

  async function fixture(format: "mp3" | "wav" = "wav") {
    const workspace = await FakeWorkspace.create(utilityRoot);
    const runner = new FakeRunner();
    if (format === "mp3") {
      runner.outputBytes = MP3_BYTES;
      runner.probe = rawProbe("mp3", "mp3", 1.25);
    }
    const processor = new VerifiedSpeechAudioProcessor({
      resolveRuntime: async () => RUNTIME,
      supervisorFactory: () => runner,
      utilityRoot,
      workspaceFactory: async () => workspace,
    });
    return { processor, runner, workspace };
  }

  it.each([
    [
      "wav" as const,
      ["-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"],
      WAV_BYTES,
    ],
    [
      "mp3" as const,
      ["-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "96k"],
      MP3_BYTES,
    ],
  ])("runs the closed %s command and returns verified copied bytes", async (
    format,
    codecArgs,
    expectedBytes,
  ) => {
    const { processor, runner, workspace } = await fixture(format);
    const source = new Uint8Array([1, 2, 3, 4]);
    runner.originalInput = source;

    const signal = new AbortController().signal;
    const pending = processor.process(
      request(format, { bytes: source }),
      signal,
    );
    source.fill(9);
    const result = await pending;

    expect(runner.calls[0]).toMatchObject({
      argv: [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
        ...codecArgs,
        workspace.candidate!.path,
      ],
      binaryInput: { bytes: new Uint8Array([1, 2, 3, 4]), maxBytes: 1_024 },
      candidatePaths: [workspace.candidate!.path],
      candidateRoot: workspace.candidate!.root,
      correlationId: CORRELATION_ID,
      cwd: workspace.work,
      executable: "ffmpeg",
      signal: expect.any(AbortSignal),
    });
    expect(runner.calls[1]).toMatchObject({
      argv: [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", "pipe:0", "-map", "0:a:0", "-f", "null", "-",
        "-progress", "pipe:1", "-nostats",
      ],
      binaryInput: { bytes: expectedBytes, maxBytes: 1_024 },
      executable: "ffmpeg",
    });
    expect(runner.calls[2]).toStrictEqual({
      argv: [
        "-v", "error", "-show_entries",
        "format=duration,format_name:stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration,time_base,start_pts,duration_ts,nb_read_frames",
        "-of", "json", workspace.candidate!.path,
      ],
      candidatePaths: [workspace.candidates[1]!.path],
      candidateRoot: workspace.candidates[1]!.root,
      correlationId: CORRELATION_ID,
      cwd: workspace.work,
      executable: "ffprobe",
      logBudgetBytes: 262_144,
      signal,
      timeoutMs: 15_000,
    } satisfies MediaProcessRunRequest);
    expect(runner.calls[2]?.signal).toBe(signal);
    expect(runner.calls[2]?.binaryInput).toBeUndefined();
    expect(workspace.candidates).toHaveLength(2);
    expect(runner.sourceWasCopied).toBe(true);
    expect(result).toEqual({
      bytes: expectedBytes,
      channels: 1,
      duration_seconds: 1.25,
      format,
      sample_rate: 24_000,
    });
    expect(result.bytes).not.toBe(expectedBytes);
    expect(Object.isFrozen(result)).toBe(true);
    expect(workspace.cleanupCalls).toBe(1);
  });

  it("pins raw PCM input arguments before provider-controlled bytes", async () => {
    const { processor, runner, workspace } = await fixture("wav");

    await processor.process(request("wav", {
      input_format: "pcm-s16le-24000-mono",
    }), new AbortController().signal);

    expect(runner.calls[0]?.argv).toEqual([
      "-nostdin", "-hide_banner", "-loglevel", "error",
      "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:0",
      "-map_metadata", "-1", "-vn", "-sn", "-dn",
      "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
      workspace.candidate!.path,
    ]);
  });

  it("rejects invalid bounds before allocating a workspace", async () => {
    let workspaceCalls = 0;
    const processor = new VerifiedSpeechAudioProcessor({
      resolveRuntime: async () => RUNTIME,
      utilityRoot,
      workspaceFactory: async () => {
        workspaceCalls += 1;
        return FakeWorkspace.create(utilityRoot);
      },
    });

    for (const candidate of [
      request("wav", { budget: { max_bytes: MAX_SPEECH_BYTES + 1, max_duration_seconds: 2 } }),
      request("wav", { budget: { max_bytes: 4, max_duration_seconds: 3_601 } }),
      request("wav", { budget: { max_bytes: 3, max_duration_seconds: 2 } }),
      request("wav", { bytes: new Uint8Array() }),
    ]) {
      await expect(processor.process(candidate, new AbortController().signal))
        .rejects.toMatchObject({
          diagnostic: {
            code: "MEDIA_INPUT_INVALID",
            correlation_id: CORRELATION_ID,
            detail: "Speech audio input is invalid",
            stage: "speech",
          },
        });
    }
    expect(workspaceCalls).toBe(0);
  });

  it("normalizes cancellation and process failure without leaking diagnostics", async () => {
    const cancelledFixture = await fixture();
    const controller = new AbortController();
    controller.abort(new Error("/private/source secret-token"));
    await expect(cancelledFixture.processor.process(request(), controller.signal))
      .rejects.toMatchObject({
        diagnostic: {
          code: "MEDIA_CANCELLED",
          detail: "Speech audio processing cancelled",
        },
      });
    expect(cancelledFixture.workspace.cleanupCalls).toBe(0);

    const failed = await fixture();
    failed.runner.processFailure = {
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        correlation_id: CORRELATION_ID,
        detail: "/private/candidate.wav Bearer provider-secret",
        retryable: false,
        stage: "media",
        stderr_tail: "https://secret.example?token=provider-secret",
      },
      ok: false,
    };
    let error: unknown;
    try {
      await failed.processor.process(request(), new AbortController().signal);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        detail: "Speech audio process failed",
        stage: "speech",
      },
    });
    expect(JSON.stringify(error)).not.toMatch(
      /private|provider-secret|secret\.example|candidate\.wav/,
    );
    expect(failed.workspace.cleanupCalls).toBe(1);
  });

  it.each([
    ["empty candidate", new Uint8Array(), rawProbe("wav", "pcm_s16le", 1), "candidate"],
    ["wrong magic", new Uint8Array([1, 2, 3, 4]), rawProbe("wav", "pcm_s16le", 1), "candidate"],
    ["wrong codec", WAV_BYTES, rawProbe("wav", "mp3", 1), "spec"],
    ["wrong channels", WAV_BYTES, rawProbe("wav", "pcm_s16le", 1, { channels: 2 }), "spec"],
    ["wrong sample rate", WAV_BYTES, rawProbe("wav", "pcm_s16le", 1, { sample_rate: "48000" }), "spec"],
    ["duration overflow", WAV_BYTES, rawProbe("wav", "pcm_s16le", 2.001), "duration"],
    ["malformed probe", WAV_BYTES, { path: "/private/output.wav", token: "secret" }, "probe-output"],
  ])("rejects %s as a safe output failure", async (_name, bytes, probe, failureClass) => {
    const { processor, runner, workspace } = await fixture();
    runner.outputBytes = bytes;
    runner.probe = probe;

    await expect(processor.process(request(), new AbortController().signal))
      .rejects.toMatchObject({
        diagnostic: {
          code: "MEDIA_OUTPUT_INVALID",
          detail: `Speech audio output is invalid:${failureClass}`,
          stage: "speech",
        },
      });
    expect(workspace.cleanupCalls).toBe(1);
  });

  it("classifies invalid FFmpeg duration progress", async () => {
    const { processor, runner } = await fixture();
    runner.measuredDuration = Number.NaN;

    await expect(processor.process(request(), new AbortController().signal))
      .rejects.toMatchObject({
        diagnostic: {
          code: "MEDIA_OUTPUT_INVALID",
          detail: "Speech audio output is invalid:duration",
        },
      });
  });

  it("classifies an FFprobe process failure", async () => {
    const { processor, runner } = await fixture();
    runner.probeFailure = {
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        correlation_id: CORRELATION_ID,
        detail: "Media process failed",
        retryable: false,
        stage: "media",
      },
      ok: false,
    };

    await expect(processor.process(request(), new AbortController().signal))
      .rejects.toMatchObject({
        diagnostic: {
          code: "MEDIA_OUTPUT_INVALID",
          detail: "Speech audio output is invalid:probe-process",
        },
      });
  });

  it("rejects oversized and symlinked candidates", async () => {
    for (const symlinked of [false, true]) {
      const { processor, runner, workspace } = await fixture();
      runner.outputBytes = symlinked ? WAV_BYTES : new Uint8Array(17).fill(1);
      runner.symlinkCandidate = symlinked;

      await expect(processor.process(
        request("wav", { budget: { max_bytes: 16, max_duration_seconds: 2 } }),
        new AbortController().signal,
      )).rejects.toMatchObject({
        diagnostic: { code: "MEDIA_OUTPUT_INVALID" },
      });
      expect(workspace.cleanupCalls).toBe(1);
    }
  });

  it("preserves only a workspace whose process tree could not terminate", async () => {
    const { processor, runner, workspace } = await fixture();
    runner.processFailure = {
      diagnostic: {
        code: "MEDIA_PROCESS_FAILED",
        correlation_id: CORRELATION_ID,
        detail: "Media process termination failed",
        retryable: false,
        stage: "media",
      },
      ok: false,
    };

    await expect(processor.process(request(), new AbortController().signal))
      .rejects.toMatchObject({
        diagnostic: { code: "MEDIA_PROCESS_FAILED" },
      });
    expect(workspace.preserveCalls).toBe(1);
    expect(workspace.cleanupCalls).toBe(0);
  });

  it("fails closed when successful processing cannot clean its workspace", async () => {
    const { processor, workspace } = await fixture();
    workspace.cleanupError = new Error("/private/workspace secret");

    await expect(processor.process(request(), new AbortController().signal))
      .rejects.toMatchObject({
        diagnostic: {
          code: "MEDIA_PROCESS_FAILED",
          detail: "Speech audio workspace cleanup failed",
        },
      });
    expect(workspace.cleanupCalls).toBe(1);
  });
});
