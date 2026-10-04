import {
  audioTranscriptionInputSchema,
} from "@onepix/application";
import {
  audioTranscriptionPipelineStages,
  resourceRefSchema,
  type PipelineEventV1,
} from "@onepix/domain";
import {
  createAudioTranscriptionDefinition,
  PipelineRunner,
  validatePipelineDefinition,
  type AudioTranscriptionServices,
  type CheckpointStore,
  type PipelineCheckpointV1,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_audio_transcription_pipeline";
const AUDIO = resourceRefSchema.parse({
  digest: "a".repeat(64),
  id: `res_${"0".repeat(24)}as`,
  schema_version: 1,
  task_id: TASK_ID,
});
const SELECTION = {
  model_id: "qwen-audio-3.0-asr-flash",
  profile_id: "provider_profile_01j80000000000000000000000",
  provider_id: "aliyun-token-plan",
} as const;
const INPUT = audioTranscriptionInputSchema.parse({
  audio: AUDIO,
  language_hints: ["zh", "en"],
  prompt: "onePix，一素",
  schema_version: 1,
  selection: SELECTION,
});

describe("Audio transcription Pipeline", () => {
  it("declares the exact versioned deterministic lifecycle", () => {
    const definition = createAudioTranscriptionDefinition();
    expect(definition.id).toBe("audio-transcription");
    expect(definition.version).toBe("1.0.0");
    expect(definition.steps.map(({ id }) => id))
      .toEqual(audioTranscriptionPipelineStages);
    expect(() => validatePipelineDefinition(definition)).not.toThrow();
  });

  it("resolves the exact selection, transcribes once, and persists sanitized result", async () => {
    const events: PipelineEventV1[] = [];
    const calls: string[] = [];
    const transcribe = vi.fn(async () => ({ transcript: "你好，onePix。" }));
    const saveMetadata = vi.fn(async () => undefined);
    const services: AudioTranscriptionServices = {
      capabilities: {
        async resolve(request) {
          calls.push("resolve");
          expect(request).toEqual({ selection: SELECTION, task_id: TASK_ID });
          return { selection: SELECTION };
        },
      },
      clock: { now: () => new Date("2026-08-23T06:00:00.000Z") },
      persistence: { saveMetadata },
      transcription: { transcribe },
      workspace: {
        async prepare(taskId) {
          calls.push("prepare");
          expect(taskId).toBe(TASK_ID);
        },
      },
    };
    const runner = pipelineRunner(events);

    await expect(runner.run({
      definition: createAudioTranscriptionDefinition(),
      input: INPUT,
      services,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).resolves.toEqual({
      completed_stages: audioTranscriptionPipelineStages,
      output: {
        audio: AUDIO,
        pipeline: { id: "audio-transcription", version: "1.0.0" },
        schema_version: 1,
        selection: SELECTION,
        task_id: TASK_ID,
        transcript: "你好，onePix。",
      },
      schema_version: 1,
      status: "completed",
      task_id: TASK_ID,
    });
    expect(calls).toEqual(["prepare", "resolve"]);
    expect(transcribe).toHaveBeenCalledExactlyOnceWith({
      audio: AUDIO,
      language_hints: ["zh", "en"],
      prompt: "onePix，一素",
      selection: SELECTION,
      task_id: TASK_ID,
    }, expect.any(AbortSignal), expect.objectContaining({ taskId: TASK_ID }));
    expect(saveMetadata).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(saveMetadata.mock.calls)).not.toContain("request_id");
    expect(events.filter(({ type }) => type === "stage.started")
      .map((event) => "stage" in event ? event.stage : null))
      .toEqual(audioTranscriptionPipelineStages);
  });

  it("rejects foreign task audio and preserves cancellation before provider I/O", async () => {
    expect(() => audioTranscriptionInputSchema.parse({
      ...INPUT,
      audio: { ...AUDIO, task_id: "task_foreign" },
    })).not.toThrow();
    const controller = new AbortController();
    controller.abort();
    const transcribe = vi.fn();

    await expect(pipelineRunner().run({
      definition: createAudioTranscriptionDefinition(),
      input: { ...INPUT, audio: { ...AUDIO, task_id: "task_foreign" } },
      services: servicesFixture(transcribe),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).rejects.toMatchObject({ code: "WORKFLOW_FAILED" });
    await expect(pipelineRunner().run({
      definition: createAudioTranscriptionDefinition(),
      input: INPUT,
      services: servicesFixture(transcribe),
      signal: controller.signal,
      taskId: TASK_ID,
    })).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("retries a safe transient provider failure within the transcription stage", async () => {
    const transcribe = vi.fn()
      .mockRejectedValueOnce({
        code: "PROVIDER_TRANSIENT",
        message: "Audio transcription is temporarily unavailable",
        retryable: true,
      })
      .mockResolvedValueOnce({ transcript: "重试成功。" });

    await expect(pipelineRunner().run({
      definition: createAudioTranscriptionDefinition(),
      input: INPUT,
      services: servicesFixture(transcribe),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).resolves.toMatchObject({ status: "completed" });
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it("resumes after transcription without invoking the provider a second time", async () => {
    let checkpoint: PipelineCheckpointV1 | undefined;
    const checkpointStore: CheckpointStore = {
      async load() { return checkpoint; },
      async remove() { checkpoint = undefined; },
      async save(value) { checkpoint = value; },
    };
    const transcribe = vi.fn(async () => ({ transcript: "恢复时复用转写结果。" }));
    const failingServices = servicesFixture(transcribe, async () => {
      throw {
        code: "STORAGE_FAILED",
        message: "Failed to persist transcription metadata",
        retryable: false,
      };
    });
    const runner = pipelineRunner([], checkpointStore);

    await expect(runner.run({
      definition: createAudioTranscriptionDefinition(),
      input: INPUT,
      services: failingServices,
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).rejects.toMatchObject({ code: "STORAGE_FAILED" });
    expect(checkpoint?.completed_stage).toBe("transcribe_audio");

    await expect(runner.resume({
      definition: createAudioTranscriptionDefinition(),
      input: INPUT,
      services: servicesFixture(transcribe),
      signal: new AbortController().signal,
      taskId: TASK_ID,
    })).resolves.toMatchObject({ status: "completed" });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});

function servicesFixture(
  transcribe: AudioTranscriptionServices["transcription"]["transcribe"],
  saveMetadata: AudioTranscriptionServices["persistence"]["saveMetadata"] =
    async () => undefined,
): AudioTranscriptionServices {
  return {
    capabilities: { async resolve() { return { selection: SELECTION }; } },
    clock: { now: () => new Date("2026-08-23T06:00:00.000Z") },
    persistence: { saveMetadata },
    transcription: { transcribe },
    workspace: { async prepare() {} },
  };
}

function pipelineRunner(
  events: PipelineEventV1[] = [],
  checkpointStore: CheckpointStore = {
    load: async () => undefined,
    remove: async () => undefined,
    save: async () => undefined,
  },
) {
  return new PipelineRunner({
    checkpointStore,
    clock: { now: () => new Date("2026-08-23T06:00:00.000Z") },
    pipelineEventSink: { emit: async (event) => void events.push(event) },
    requestHasher: { hash: async () => "a".repeat(64) },
    sleeper: { sleep: async () => undefined },
    traceSink: { emit: async () => undefined },
  });
}
