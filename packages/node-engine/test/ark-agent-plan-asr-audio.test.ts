import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generationResourceRefSchema } from "@onepix/model-ports";
import { FfmpegRuntimeResolver, type MediaProcessRunRequest, type VerifiedFfmpegRuntime } from "@onepix/media/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { createUtilityArkAgentPlanAsrAudioSource } from "../src/internal/utility/provider/ark-agent-plan-asr-audio.js";

const request = { audio: generationResourceRefSchema.parse({ id: "res_01j80000000000000000000000", task_id: "task_01j80000000000000000000000", digest: "a".repeat(64), schema_version: 1 }), task_id: "task_01j80000000000000000000000", correlation_id: "correlation_01j80000000000000000000000", deadline_at_ms: Date.now() + 60_000 } as const;
const clock = { now: () => Date.now(), setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
const boundary = createProviderMediaHttpBoundary();
const source = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
const resources = { async resolve() { return { size: source.byteLength, content_type: "audio/wav", filename: "source.wav", grant: boundary.grantIssuer.issue({ byte_length: source.byteLength, content_type: "audio/wav", filename: "source.wav", kind: "audio", async *open() { yield source; } }) }; } };

describe("controlled ASR canonical audio source", () => {
  let utilityRoot: string;
  beforeEach(async () => { utilityRoot = await mkdtemp(join(tmpdir(), "onepix-asr-audio-")); });
  afterEach(async () => { await rm(utilityRoot, { recursive: true, force: true }); });
  function setup(output = new Uint8Array([1, 0, 2, 0]), useSymlink = false) {
    const calls: MediaProcessRunRequest[] = [];
    const audio = createUtilityArkAgentPlanAsrAudioSource({ resources, clock, utilityRoot, resolveRuntime: async () => ({ ffmpegPath: "/verified/ffmpeg" }) as VerifiedFfmpegRuntime, supervisorFactory: () => ({ async run(input) {
      calls.push({ ...input, ...(input.binaryInput === undefined ? {} : { binaryInput: { ...input.binaryInput, bytes: input.binaryInput.bytes.slice() } }) });
      const path = input.candidatePaths![0]!;
      if (useSymlink) { const outside = join(utilityRoot, "outside.pcm"); await writeFile(outside, output); await symlink(outside, path); }
      else await writeFile(path, output);
      return { ok: true as const, exitCode: 0, stdout: "", stderr: "", durationMs: 1, progress: [] };
    } }) });
    return { audio, calls };
  }
  it("reads a guarded task resource and converts bytes through supervised pipe-only FFmpeg", async () => {
    const { audio, calls } = setup();
    await expect(audio.prepare(request, new AbortController().signal)).resolves.toEqual(new Uint8Array([1, 0, 2, 0]));
    expect(calls[0]?.binaryInput?.bytes).toEqual(source);
    expect(calls[0]?.argv).toEqual(expect.arrayContaining(["-protocol_whitelist", "pipe", "-f", "wav", "-i", "pipe:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "s16le"]));
    expect(await readdir(utilityRoot)).toEqual([]);
    expect(source).toEqual(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]));
  });
  it("converts actual stereo WAV bytes through the verified runtime and default supervisor", async () => {
    // The production runtime resolver verifies the manifest-provisioned pair, as
    // in the existing media fixture tests. Vitest installs the real native guard.
    const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
    const frames = 8000, wav = Buffer.alloc(44 + frames * 4);
    wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(frames * 4, 40);
    for (let index = 0; index < frames; index++) { wav.writeInt16LE(1000, 44 + index * 4); wav.writeInt16LE(3000, 46 + index * 4); }
    const original = Buffer.from(wav);
    const actualResources = { async resolve() { return { size: wav.byteLength, content_type: "audio/wav", filename: "stereo.wav", grant: boundary.grantIssuer.issue({ byte_length: wav.byteLength, content_type: "audio/wav", filename: "stereo.wav", kind: "audio", async *open() { yield new Uint8Array(wav); } }) }; } };
    const audio = createUtilityArkAgentPlanAsrAudioSource({ resources: actualResources, clock, utilityRoot, resolveRuntime: async () => runtime });
    const pcm = await audio.prepare({ ...request, deadline_at_ms: Date.now() + 30_000 }, new AbortController().signal);
    expect(pcm.byteLength).toBe(32000); // 1 second × 16 kHz × mono × 2 bytes.
    const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    expect(Array.from({ length: 100 }, (_, index) => samples.getInt16(2000 + index * 2, true))).toEqual(Array(100).fill(2000));
    expect(wav).toEqual(original);
    expect(await readdir(utilityRoot)).toEqual([]);
  });
  it("rejects odd-length PCM and symlink outputs while cleaning owned workspaces", async () => {
    await expect(setup(new Uint8Array([1])).audio.prepare(request, new AbortController().signal)).rejects.toThrow();
    expect(await readdir(utilityRoot)).toEqual([]);
    await expect(setup(new Uint8Array([1, 0]), true).audio.prepare(request, new AbortController().signal)).rejects.toThrow();
    expect(await readdir(utilityRoot)).toEqual(["outside.pcm"]);
  });
});
