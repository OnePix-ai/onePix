import { createHash } from "node:crypto";

import type { ArtifactStore } from "@onepix/application";
import {
  MediaExecutionError,
  mediaDiagnostic,
  type VerifiedSpeechAudioProcessor,
} from "@onepix/media/node";
import { describe, expect, it, vi } from "vitest";

import { createUtilityDirectSpeechFinalizer } from
  "../src/utility/speech/direct-finalizer.js";

const TASK_ID = "task_01j00000000000000000000000";
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const SOURCE_BYTES = new Uint8Array([1, 2, 3, 4]);
const VERIFIED_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00,
  0x57, 0x41, 0x56, 0x45, 0x01, 0x02, 0x03, 0x04,
]);

function store(): ArtifactStore & { readonly put: ReturnType<typeof vi.fn> } {
  const put = vi.fn(async (input: Parameters<ArtifactStore["put"]>[0]) => ({
    created_at: "2026-08-19T00:00:00.000Z",
    kind: input.kind,
    path: input.path,
    schema_version: 1 as const,
    sha256: createHash("sha256").update(input.bytes).digest("hex"),
    size: input.bytes.byteLength,
    task_id: input.task_id,
  }));
  return { get: vi.fn(), list: vi.fn(), put };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    bytes: SOURCE_BYTES,
    correlation_id: CORRELATION_ID,
    requested_format: "wav" as const,
    source_audio_format: "pcm-s16le-24000-mono" as const,
    task_id: TASK_ID,
    ...overrides,
  };
}

describe("Utility direct Speech audio finalizer", () => {
  it("normalizes owned provider bytes and publishes only verified task audio", async () => {
    const artifactStore = store();
    let processorBytes: Uint8Array | undefined;
    const normalized = new Uint8Array(VERIFIED_BYTES);
    const process = vi.fn(async (
      request: Parameters<VerifiedSpeechAudioProcessor["process"]>[0],
    ) => {
      processorBytes = request.bytes;
      expect(request).toMatchObject({
        budget: { max_bytes: 64 * 1024 * 1024, max_duration_seconds: 30 },
        correlation_id: CORRELATION_ID,
        format: "wav",
        input_format: "pcm-s16le-24000-mono",
        task_id: TASK_ID,
      });
      expect(request.bytes).not.toBe(SOURCE_BYTES);
      expect(request.bytes).toEqual(SOURCE_BYTES);
      return {
        bytes: normalized,
        channels: 1,
        duration_seconds: 1.25,
        format: "wav" as const,
        sample_rate: 24_000,
      };
    });
    const finalizer = createUtilityDirectSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: () => "art_01j00000000000000000000001" },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });

    const result = await finalizer.finalize(input(), new AbortController().signal);
    const digest = createHash("sha256").update(VERIFIED_BYTES).digest("hex");

    expect(result).toEqual({
      artifact: {
        digest,
        id: "art_01j00000000000000000000001",
        kind: "audio",
        schema_version: 1,
        task_id: TASK_ID,
      },
      channels: 1,
      duration_seconds: 1.25,
      format: "wav",
      sample_rate: 24_000,
    });
    expect(artifactStore.put).toHaveBeenCalledWith({
      bytes: VERIFIED_BYTES,
      kind: "audio",
      path: "speech/art_01j00000000000000000000001.wav",
      task_id: TASK_ID,
    });
    expect(processorBytes).toEqual(new Uint8Array(SOURCE_BYTES.byteLength));
    expect(normalized).toEqual(new Uint8Array(VERIFIED_BYTES.byteLength));
    expect(SOURCE_BYTES).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("publishes nothing after cancellation or invalid verified metadata", async () => {
    const artifactStore = store();
    const process = vi.fn(async () => ({
      bytes: new Uint8Array(VERIFIED_BYTES),
      channels: 2,
      duration_seconds: 1,
      format: "wav" as const,
      sample_rate: 24_000,
    }));
    const finalizer = createUtilityDirectSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });
    const cancelled = new AbortController();
    cancelled.abort(new DOMException("cancelled", "AbortError"));

    await expect(finalizer.finalize(input(), cancelled.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(process).not.toHaveBeenCalled();
    await expect(finalizer.finalize(input(), new AbortController().signal))
      .rejects.toThrow("Direct Speech audio finalization failed");
    expect(artifactStore.put).not.toHaveBeenCalled();
  });

  it("classifies a processor output failure without exposing its detail", async () => {
    const artifactStore = store();
    const process = vi.fn(async () => {
      throw new MediaExecutionError(mediaDiagnostic(
        CORRELATION_ID,
        "MEDIA_OUTPUT_INVALID",
        "Speech audio output is invalid:duration",
      ));
    });
    const finalizer = createUtilityDirectSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });

    await expect(finalizer.finalize(input(), new AbortController().signal))
      .rejects.toMatchObject({
        kind: "output-duration-invalid",
        name: "DirectSpeechAudioFinalizationError",
      });
    expect(artifactStore.put).not.toHaveBeenCalled();
  });

  it("rejects hostile source input without reading accessors", async () => {
    const artifactStore = store();
    const process = vi.fn();
    const finalizer = createUtilityDirectSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });
    let getterReads = 0;
    const hostile = input();
    Object.defineProperty(hostile, "bytes", {
      enumerable: true,
      get() {
        getterReads += 1;
        return SOURCE_BYTES;
      },
    });

    await expect(finalizer.finalize(hostile, new AbortController().signal))
      .rejects.toThrow("Direct Speech audio finalization failed");
    expect(getterReads).toBe(0);
    expect(process).not.toHaveBeenCalled();
    expect(artifactStore.put).not.toHaveBeenCalled();
  });
});
