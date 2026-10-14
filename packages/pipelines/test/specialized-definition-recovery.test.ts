import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,


  standardSafeJsonRecordSchema,

} from "@onepix/application";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import {

  createAssetBasedDefinition,


} from "@onepix/pipelines";
import { describe, expect, it } from "vitest";

const TASK_ID = "task_specialized_recovery";
const PROVIDER_TRACE = {
  provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const,
  provider_snapshot_sha256: "a".repeat(64),
};
const TEXT_SELECTION = {
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000001" as const,
  provider_id: "shared-provider",
};
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000002" as const,
  provider_id: "shared-provider",
};
const VIDEO_SELECTION = {
  model_id: "video-model",
  profile_id: "provider_profile_01j00000000000000000000004" as const,
  provider_id: "shared-provider",
};
const VISION_SELECTION = {
  model_id: "vision-model",
  profile_id: "provider_profile_01j00000000000000000000005" as const,
  provider_id: "shared-provider",
};

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

const CURRENT_INPUTS = {
  "action-transfer": createActionTransferInput({
    character_image: resource(3),
    prompt: "Wave once",
    reference_video: resource(4),
    schema_version: 2,
    selection: VIDEO_SELECTION,
  }),
  "asset-based": createAssetBasedInput({
    analysis_selection: VISION_SELECTION,
    assets: [{ display_name: "source.png", kind: "image", resource: resource(2) }],
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
  }, {
    defaultTemplate: templateBundleRefSchema.parse({
      digest: "b".repeat(64),
      id: "onepix.1080x1920.specialized-recovery",
      version: "1.0.0",
    }),
  }),
  "digital-human": createDigitalHumanInput({
    character: resource(1),
    mode: "custom",
    schema_version: 2,
    script: "Recovered narration.",
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    video: { selection: VIDEO_SELECTION },
  }),
  "image-to-video": createImageToVideoInput({
    images: [resource(5)],
    prompt: "Slow camera push-in",
    schema_version: 2,
    selection: VIDEO_SELECTION,
  }),
} as const;


describe("specialized definition V1 checkpoint recovery", () => {


  it("AssetBased preserves current authoring and phase checkpoints and refuses unadmitted V1 input", async () => {
    const definition = createAssetBasedDefinition({ provider_snapshot: PROVIDER_TRACE });
    const currentInput = CURRENT_INPUTS["asset-based"];
    const sourceContext = standardSafeJsonRecordSchema.parse(await definition.createContext(currentInput, {
      emitProgress: async () => undefined,
      taskId: TASK_ID,
    }));
    const original = structuredClone(sourceContext);
    const recovered = definition.contextSchema.parse(sourceContext);
    expect(recovered.input).toEqual(currentInput);
    expect(sourceContext).toEqual(original);
    expect(Object.isFrozen(sourceContext)).toBe(false);
    expect(recovered.input.authoring).toEqual(currentInput.authoring);
    expect(recovered.input.production_phase).toEqual(currentInput.production_phase);
    const unadmitted = standardSafeJsonRecordSchema.parse({
      ...sourceContext,
      input: {
        analysis: { model_id: currentInput.analysis_selection.model_id, provider_id: currentInput.analysis_selection.provider_id },
        animation: { mode: "none" },
        assets: currentInput.assets,
        bgm: currentInput.bgm,
        execution: currentInput.execution,
        intent: currentInput.intent,
        schema_version: 1,
        speech: { mode: "local", reference_audio: null, speed: currentInput.speech!.speed, voice_id: currentInput.speech!.voice_id },
        target_duration_seconds: currentInput.target_duration_seconds,
        template: currentInput.template,
        template_params: currentInput.template_params,
        title: currentInput.title,
        video_fps: currentInput.video_fps,
      },
    });
    const retained = structuredClone(unadmitted);
    expect(() => definition.contextSchema.parse(unadmitted)).toThrow();
    expect(unadmitted).toEqual(retained);
  });


});
