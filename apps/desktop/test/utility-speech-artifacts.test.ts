import { createHash } from "node:crypto";

import type { ArtifactStore } from "@onepix/application";
import type { ArtifactRecord } from "@onepix/domain";
import {
  MAX_SPEECH_AUDIO_BYTES,
  MAX_SPEECH_AUDIO_DURATION_SECONDS,
  type VerifiedSpeechAudioProcessor,
} from "@onepix/media/node";
import type { GenerationArtifactRef } from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilityEdgeSpeechProbe,
  createUtilityWorkflowSpeechFinalizer,
} from
  "../src/utility/speech/artifacts.js";

const TASK_ID = "task_01j00000000000000000000000";
const CORRELATION_ID = "correlation_01j00000000000000000000000";
const SOURCE_BYTES = new Uint8Array([1, 2, 3, 4]);
const SOURCE_DIGEST = createHash("sha256").update(SOURCE_BYTES).digest("hex");
const SOURCE_PATH = "workflow/audio-source.mp3";

const SOURCE_ARTIFACT: GenerationArtifactRef = {
  digest: SOURCE_DIGEST,
  id: "art_01j00000000000000000000000",
  kind: "audio",
  schema_version: 1,
  task_id: TASK_ID,
} as GenerationArtifactRef;

function record(overrides: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return {
    created_at: "2026-08-03T00:00:00.000Z",
    kind: "audio",
    path: SOURCE_PATH,
    schema_version: 1,
    sha256: SOURCE_DIGEST,
    size: SOURCE_BYTES.byteLength,
    task_id: TASK_ID,
    ...overrides,
  };
}

function store(options: {
  readonly bytes?: Uint8Array;
  readonly records?: readonly ArtifactRecord[];
} = {}): ArtifactStore & {
  readonly get: ReturnType<typeof vi.fn>;
  readonly list: ReturnType<typeof vi.fn>;
  readonly put: ReturnType<typeof vi.fn>;
} {
  const get = vi.fn(async () => options.bytes ?? SOURCE_BYTES);
  const list = vi.fn(async () => options.records ?? [record()]);
  const put = vi.fn(async (input: Parameters<ArtifactStore["put"]>[0]) => ({
    created_at: "2026-08-03T00:00:01.000Z",
    kind: input.kind,
    path: input.path,
    schema_version: 1 as const,
    sha256: createHash("sha256").update(input.bytes).digest("hex"),
    size: input.bytes.byteLength,
    task_id: input.task_id,
  }));
  return { get, list, put };
}

function input(overrides: Partial<Parameters<ReturnType<
  typeof createUtilityWorkflowSpeechFinalizer
>["finalize"]>[0]> = {}) {
  return {
    artifact: SOURCE_ARTIFACT,
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav" as const,
    task_id: TASK_ID,
    ...overrides,
  };
}

describe("Utility Workflow Speech artifact finalizer", () => {
  it("adapts the verified processor to a bounded Edge media probe", async () => {
    const bytes = new Uint8Array([82, 73, 70, 70]);
    const process = vi.fn(async (request: Parameters<VerifiedSpeechAudioProcessor["process"]>[0]) => {
      expect(request).toMatchObject({
        budget: {
          max_bytes: MAX_SPEECH_AUDIO_BYTES,
          max_duration_seconds: MAX_SPEECH_AUDIO_DURATION_SECONDS,
        },
        correlation_id: "correlation_00000000000000000000000000",
        format: "wav",
        task_id: "task_00000000000000000000000000",
      });
      expect(request.bytes).not.toBe(bytes);
      return {
        bytes: new Uint8Array(request.bytes),
        channels: 1,
        duration_seconds: 0.5,
        format: "wav" as const,
        sample_rate: 24_000,
      };
    });
    const probe = createUtilityEdgeSpeechProbe(
      { process } as unknown as VerifiedSpeechAudioProcessor,
    );

    await expect(probe(bytes, "wav", new AbortController().signal)).resolves.toEqual({
      channels: 1,
      duration_seconds: 0.5,
      sample_rate: 24_000,
    });
    expect(bytes).toEqual(new Uint8Array([82, 73, 70, 70]));
  });

  it("correlates one source, owns bytes, processes bounded audio, and publishes the final artifact", async () => {
    const artifactStore = store();
    const verified = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
    let processorBytes: Uint8Array | undefined;
    const process = vi.fn(async (request: Parameters<VerifiedSpeechAudioProcessor["process"]>[0]) => {
      processorBytes = request.bytes;
      expect(request).toMatchObject({
        budget: {
          max_bytes: MAX_SPEECH_AUDIO_BYTES,
          max_duration_seconds: 30,
        },
        correlation_id: CORRELATION_ID,
        format: "wav",
        task_id: TASK_ID,
      });
      expect(request.bytes).not.toBe(SOURCE_BYTES);
      expect(request.bytes).toEqual(SOURCE_BYTES);
      return {
        bytes: verified,
        channels: 1,
        duration_seconds: 1.25,
        format: "wav" as const,
        sample_rate: 24_000,
      };
    });
    const finalizer = createUtilityWorkflowSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: () => "art_01j00000000000000000000001" },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });

    const result = await finalizer.finalize(input(), new AbortController().signal);
    const digest = createHash("sha256").update(verified).digest("hex");

    expect(artifactStore.list).toHaveBeenCalledWith(TASK_ID);
    expect(artifactStore.get).toHaveBeenCalledWith(TASK_ID, SOURCE_PATH);
    expect(artifactStore.put).toHaveBeenCalledWith({
      bytes: verified,
      kind: "audio",
      path: `speech/${digest}.wav`,
      task_id: TASK_ID,
    });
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
    expect(processorBytes).toBeDefined();
    expect(SOURCE_BYTES).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it.each([
    ["missing", []],
    ["duplicate", [record(), record({ path: "workflow/duplicate.mp3" })]],
  ] as const)("rejects a %s exact source record", async (_label, records) => {
    const artifactStore = store({ records });
    const process = vi.fn();
    const finalizer = createUtilityWorkflowSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });

    await expect(finalizer.finalize(input(), new AbortController().signal))
      .rejects.toThrow("Workflow Speech artifact finalization failed");
    expect(artifactStore.get).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();
    expect(artifactStore.put).not.toHaveBeenCalled();
  });

  it("rejects source digest mismatch and task ownership drift", async () => {
    const artifactStore = store({ bytes: new Uint8Array([9, 9, 9]) });
    const process = vi.fn();
    const finalizer = createUtilityWorkflowSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });

    await expect(finalizer.finalize(input(), new AbortController().signal))
      .rejects.toThrow("Workflow Speech artifact finalization failed");
    await expect(finalizer.finalize(input({
      artifact: { ...SOURCE_ARTIFACT, task_id: "task_01j00000000000000000000001" },
    }), new AbortController().signal)).rejects.toThrow(
      "Workflow Speech artifact finalization failed",
    );
    expect(process).not.toHaveBeenCalled();
    expect(artifactStore.put).not.toHaveBeenCalled();
  });

  it("honors cancellation and never publishes after processing failure", async () => {
    const artifactStore = store();
    const process = vi.fn(async () => { throw new Error("private ffmpeg failure"); });
    const finalizer = createUtilityWorkflowSpeechFinalizer({
      artifactStore,
      ids: { nextArtifactId: vi.fn() },
      processor: { process } as unknown as VerifiedSpeechAudioProcessor,
    });
    const cancelled = new AbortController();
    cancelled.abort(new DOMException("cancelled", "AbortError"));

    await expect(finalizer.finalize(input(), cancelled.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(artifactStore.list).not.toHaveBeenCalled();
    await expect(finalizer.finalize(input(), new AbortController().signal))
      .rejects.toThrow("Workflow Speech artifact finalization failed");
    expect(artifactStore.put).not.toHaveBeenCalled();
  });
});
