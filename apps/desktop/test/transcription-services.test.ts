import {
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import {
  audioTranscriptionResultSchema,
  type ProviderRegistryLease,
} from "@onepix/model-ports";
import { resourceRefSchema } from "@onepix/domain";
import {
  createUtilityAudioTranscriptionTaskServiceFactory,
} from "../src/utility/transcription/services.js";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_audio_transcription_services";
const PROFILE_ID = "provider_profile_01j80000000000000000000000" as const;
const SELECTION = {
  model_id: "qwen-audio-3.0-asr-flash",
  profile_id: PROFILE_ID,
  provider_id: "aliyun-token-plan",
} as const;
const AUDIO = resourceRefSchema.parse({
  digest: "a".repeat(64),
  id: `res_${"0".repeat(24)}as`,
  schema_version: 1 as const,
  task_id: TASK_ID,
});

describe("Utility audio transcription services", () => {
  it("binds the exact Agent lease selection and maps only sanitized transcript", async () => {
    const transcribe = vi.fn(async () => audioTranscriptionResultSchema.parse({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      transcript: "你好，onePix。",
    }));
    const snapshot = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [],
      revision: 1,
      schema_version: 6,
    });
    const lease = {
      catalog: [{
        alias: "Token Plan",
        model: {
          adapter: { id: "aliyun-token-plan", version: "1.0.0" },
          capabilities: ["transcription"],
          input_modalities: ["audio"],
          model_id: SELECTION.model_id,
          output_modalities: ["text"],
          parameter_schema: {
            additionalProperties: false,
            properties: {},
            type: "object",
          },
          provider_id: SELECTION.provider_id,
          verified: true,
          version: "2026-08-23",
        },
        profile_id: PROFILE_ID,
      }],
      resolveTranscription: () => ({ transcribe }),
      snapshot,
      snapshot_id: snapshot.snapshot_id,
    } as unknown as ProviderRegistryLease;
    const saveMetadata = vi.fn(async () => undefined);
    const factory = createUtilityAudioTranscriptionTaskServiceFactory({
      taskRuns: { loadRun: async () => undefined },
      standardTaskServices: {
        create: () => ({
          definition: {},
          lease,
          services: {
            clock: { now: () => new Date("2026-08-23T06:00:00.000Z") },
            persistence: { saveMetadata },
            workspace: { async prepare() {} },
          },
          snapshot,
        }) as never,
      },
    });
    const task = factory.create(lease);

    await expect(task.services.capabilities.resolve({
      selection: SELECTION,
      task_id: TASK_ID,
    }, new AbortController().signal)).resolves.toEqual({
      selection: SELECTION,
    });
    await expect(task.services.transcription.transcribe({
      audio: AUDIO,
      language_hints: ["zh"],
      prompt: "onePix",
      selection: SELECTION,
      task_id: TASK_ID,
    }, new AbortController().signal, {
      emitProgress: async () => undefined,
      externalTaskRef: () => undefined,
      registerExternalTaskRef: async () => undefined,
      taskId: TASK_ID,
    })).resolves.toEqual({ transcript: "你好，onePix。" });
    expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({
      audio: AUDIO,
      correlation_id: expect.stringMatching(/^correlation_[a-f0-9]{26}$/u),
      selection: SELECTION,
      task_id: TASK_ID,
    }), expect.any(AbortSignal));
    expect(JSON.stringify(task.services)).not.toContain("request_id");
  });
});
