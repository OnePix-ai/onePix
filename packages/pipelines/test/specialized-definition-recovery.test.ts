import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  recoverActionTransferInputV1,
  recoverAssetBasedInputV1,
  recoverDigitalHumanInputV1,
  recoverImageToVideoInputV1,
  standardSafeJsonRecordSchema,
  type JsonObject,
} from "@onepix/application";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import {
  createActionTransferDefinition,
  createAssetBasedDefinition,
  createDigitalHumanDefinition,
  createImageToVideoDefinition,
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

interface RecoveryDefinition<Input extends object> {
  readonly contextSchema: { readonly parse: (value: unknown) => JsonObject };
  readonly createContext: (
    input: Input,
    runtime: {
      readonly emitProgress: () => Promise<void>;
      readonly taskId: string;
    },
  ) => Promise<JsonObject>;
  readonly projectCheckpointContext?: (
    context: JsonObject,
    sourceContext: JsonObject | undefined,
  ) => JsonObject;
}

async function verifyRecovery<Input extends object>(
  currentInput: Input,
  legacyInput: JsonObject,
  createDefinition: () => RecoveryDefinition<Input>,
): Promise<void> {
  const definition = createDefinition();
  const currentContext = await definition.createContext(currentInput, {
    emitProgress: async () => undefined,
    taskId: TASK_ID,
  });
  const sourceContext = standardSafeJsonRecordSchema.parse({
    ...currentContext,
    input: legacyInput,
  });
  const before = structuredClone(sourceContext);

  const recovered = definition.contextSchema.parse(sourceContext);

  expect(recovered.input).toEqual(currentInput);
  expect(sourceContext).toEqual(before);
  expect(Object.isFrozen(sourceContext)).toBe(false);

  const projected = definition.projectCheckpointContext?.(
    recovered,
    sourceContext,
  );
  expect(projected?.input).toEqual(legacyInput);
  expect(JSON.stringify(projected?.input)).not.toContain("profile_id");
}

function legacySelection(selection: {
  readonly model_id: string;
  readonly provider_id: string;
  readonly workflow_id?: string | undefined;
}) {
  return {
    model_id: selection.model_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  };
}

function retainedProfile(
  selection: {
    readonly model_id: string;
    readonly profile_id: (typeof CURRENT_INPUTS)["image-to-video"]["selection"]["profile_id"];
    readonly provider_id: string;
  },
  capability: "speech" | "text" | "video" | "vision",
) {
  return {
    enabled: true,
    models: [{
      capabilities: [capability],
      model_id: selection.model_id,
      verified: true,
    }],
    profile_id: selection.profile_id,
    provider_id: selection.provider_id,
  };
}

describe("specialized definition V1 checkpoint recovery", () => {
  it("Digital Human recovers only through a retained callback and preserves V1 checkpoint input", async () => {
    await verifyRecovery(
      CURRENT_INPUTS["digital-human"],
      standardSafeJsonRecordSchema.parse({
        character: CURRENT_INPUTS["digital-human"].character,
        mode: "custom",
        schema_version: 1,
        script: CURRENT_INPUTS["digital-human"].script,
        speech: {
          mode: "local",
          reference_audio: null,
          speed: CURRENT_INPUTS["digital-human"].speech.speed,
          voice_id: CURRENT_INPUTS["digital-human"].speech.voice_id,
        },
        user_direction: CURRENT_INPUTS["digital-human"].user_direction,
        video: {
          parameters: CURRENT_INPUTS["digital-human"].video.parameters,
          selection: legacySelection(
            CURRENT_INPUTS["digital-human"].video.selection,
          ),
        },
      }),
      () => createDigitalHumanDefinition({
        provider_snapshot: PROVIDER_TRACE,
        recover_legacy_input: (value) =>
          recoverDigitalHumanInputV1(value, {
            defaults: {
              speech: CURRENT_INPUTS["digital-human"].speech.selection,
              text: CURRENT_INPUTS["digital-human"].text_selection,
            },
            profiles: [
              retainedProfile(
                CURRENT_INPUTS["digital-human"].speech.selection,
                "speech",
              ),
              retainedProfile(
                CURRENT_INPUTS["digital-human"].text_selection,
                "text",
              ),
              retainedProfile(
                CURRENT_INPUTS["digital-human"].video.selection,
                "video",
              ),
            ],
          }),
      }),
    );
  });

  it("AssetBased recovers only through a retained callback and preserves V1 checkpoint input", async () => {
    await verifyRecovery(
      CURRENT_INPUTS["asset-based"],
      standardSafeJsonRecordSchema.parse({
        analysis: legacySelection(
          CURRENT_INPUTS["asset-based"].analysis_selection,
        ),
        animation: { mode: "none" },
        assets: CURRENT_INPUTS["asset-based"].assets,
        bgm: CURRENT_INPUTS["asset-based"].bgm,
        execution: CURRENT_INPUTS["asset-based"].execution,
        intent: CURRENT_INPUTS["asset-based"].intent,
        schema_version: 1,
        speech: {
          mode: "local",
          reference_audio: null,
          speed: CURRENT_INPUTS["asset-based"].speech!.speed,
          voice_id: CURRENT_INPUTS["asset-based"].speech!.voice_id,
        },
        target_duration_seconds:
          CURRENT_INPUTS["asset-based"].target_duration_seconds,
        template: CURRENT_INPUTS["asset-based"].template,
        template_params: CURRENT_INPUTS["asset-based"].template_params,
        title: CURRENT_INPUTS["asset-based"].title,
        video_fps: CURRENT_INPUTS["asset-based"].video_fps,
      }),
      () => createAssetBasedDefinition({
        provider_snapshot: PROVIDER_TRACE,
        recover_legacy_input: (value) =>
          recoverAssetBasedInputV1(value, {
            defaults: {
              speech: CURRENT_INPUTS["asset-based"].speech!.selection,
              text: CURRENT_INPUTS["asset-based"].text_selection,
            },
            profiles: [
              retainedProfile(
                CURRENT_INPUTS["asset-based"].analysis_selection,
                "vision",
              ),
              retainedProfile(
                CURRENT_INPUTS["asset-based"].speech!.selection,
                "speech",
              ),
              retainedProfile(
                CURRENT_INPUTS["asset-based"].text_selection,
                "text",
              ),
            ],
          }),
      }),
    );
  });

  it("Image-to-Video recovers only through a retained callback and preserves V1 checkpoint input", async () => {
    await verifyRecovery(
      CURRENT_INPUTS["image-to-video"],
      standardSafeJsonRecordSchema.parse({
        ...CURRENT_INPUTS["image-to-video"],
        schema_version: 1,
        selection: legacySelection(CURRENT_INPUTS["image-to-video"].selection),
      }),
      () => createImageToVideoDefinition({
        provider_snapshot: PROVIDER_TRACE,
        recover_legacy_input: (value) =>
          recoverImageToVideoInputV1(value, {
            profiles: [retainedProfile(
              CURRENT_INPUTS["image-to-video"].selection,
              "video",
            )],
          }),
      }),
    );
  });

  it("Action Transfer recovers only through a retained callback and preserves V1 checkpoint input", async () => {
    await verifyRecovery(
      CURRENT_INPUTS["action-transfer"],
      standardSafeJsonRecordSchema.parse({
        ...CURRENT_INPUTS["action-transfer"],
        schema_version: 1,
        selection: legacySelection(CURRENT_INPUTS["action-transfer"].selection),
      }),
      () => createActionTransferDefinition({
        provider_snapshot: PROVIDER_TRACE,
        recover_legacy_input: (value) =>
          recoverActionTransferInputV1(value, {
            profiles: [retainedProfile(
              CURRENT_INPUTS["action-transfer"].selection,
              "video",
            )],
          }),
      }),
    );
  });

  it("requires a retained Provider snapshot whenever V1 recovery is enabled", () => {
    expect(() => createDigitalHumanDefinition({
      recover_legacy_input: () => CURRENT_INPUTS["digital-human"],
    } as never)).toThrow(/retained Provider snapshot/i);
    expect(() => createAssetBasedDefinition({
      recover_legacy_input: () => CURRENT_INPUTS["asset-based"],
    } as never)).toThrow(/retained Provider snapshot/i);
    expect(() => createImageToVideoDefinition({
      recover_legacy_input: () => CURRENT_INPUTS["image-to-video"],
    } as never)).toThrow(/retained Provider snapshot/i);
    expect(() => createActionTransferDefinition({
      recover_legacy_input: () => CURRENT_INPUTS["action-transfer"],
    } as never)).toThrow(/retained Provider snapshot/i);
  });
});
