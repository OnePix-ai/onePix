import {
  createDigitalHumanInput,
  type PipelineStepRuntime,
} from "@onepix/application";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import {
  composeDigitalHumanPresenter,
  createDigitalHumanIntendedArtifacts,
  digitalHumanAssetStateFailure,
  synthesizeDigitalHumanSpeech,
  type DigitalHumanServices,
} from "@onepix/pipelines";
import { describe, expect, it, vi } from "vitest";

const TASK_ID = "task_digital_human_assets";
const CHARACTER = resource(1);
const PRODUCT = resource(2);
const REFERENCE_AUDIO = resource(3);
const intended = createDigitalHumanIntendedArtifacts(TASK_ID);
const TEXT_SELECTION = {
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "fixture",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "fixture",
} as const;
const VIDEO_SELECTION = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
} as const;

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: TASK_ID,
  });
}

function artifact(
  id: string,
  kind: "audio" | "image" | "video",
  digest: string,
  taskId = TASK_ID,
) {
  return artifactRefSchema.parse({
    digest: digest.repeat(64),
    id,
    kind,
    schema_version: 1,
    task_id: taskId,
  });
}

const PRESENTER = {
  artifact: artifact(intended.presenter.artifact.id, "image", "4"),
  path: intended.presenter.path,
  size: 1_024,
};
const AUDIO_PROBE = {
  format: { duration: 3, format_name: "mp3" },
  streams: [{
    channels: 1,
    codec_name: "mp3",
    codec_type: "audio" as const,
    sample_rate: 48_000,
  }],
};
const NARRATION = {
  artifact: artifact(intended.narration.artifact.id, "audio", "5"),
  path: intended.narration.path,
  probe: AUDIO_PROBE,
  size: 2_048,
};

function input(options: {
  mode?: "custom" | "product";
  workflowSpeech?: boolean;
} = {}) {
  const speech = options.workflowSpeech ? {
    mode: "workflow" as const,
    reference_audio: REFERENCE_AUDIO,
    selection: {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000004",
      provider_id: "runninghub",
      workflow_id: "tts-index2",
    },
    speed: 0.9,
    voice_id: "reference",
  } : {
    mode: "direct" as const,
    selection: SPEECH_SELECTION,
  };
  return createDigitalHumanInput(options.mode === "product" ? {
    character: CHARACTER,
    mode: "product",
    presenter: {
      parameters: { prompt_extend: false },
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "runninghub",
        workflow_id: "digital-customize",
      },
    },
    product: PRODUCT,
    product_name: "OnePix Camera",
    schema_version: 2,
    script: "Product narration.",
    speech,
    text_selection: TEXT_SELECTION,
    user_direction: "Face the camera.",
    video: { selection: VIDEO_SELECTION },
  } : {
    character: CHARACTER,
    mode: "custom",
    schema_version: 2,
    script: "Custom narration.",
    speech,
    text_selection: TEXT_SELECTION,
    video: { selection: VIDEO_SELECTION },
  });
}

function scripted(inputValue = input()) {
  return {
    final_probe: null,
    input: inputValue,
    intended,
    narration: null,
    presenter: null,
    progress: { completed_work: 25, total_work: 100 },
    provider_snapshot: null,
    resolved_script: inputValue.script,
    schema_version: 1 as const,
    task_id: TASK_ID,
    video: null,
    warnings: [],
    workspace_path: `workspaces/${TASK_ID}`,
  };
}

function presented(inputValue = input()) {
  return {
    ...scripted(inputValue),
    presenter: PRESENTER,
    progress: { completed_work: 50, total_work: 100 },
  };
}

function runtime(): PipelineStepRuntime {
  return {
    emitProgress: vi.fn(async () => undefined),
    externalTaskRef: vi.fn(() => undefined),
    registerExternalTaskRef: vi.fn(async () => undefined),
    taskId: TASK_ID,
  };
}

function assetServices(overrides: Partial<DigitalHumanServices["assets"]> = {}) {
  return {
    capabilities: { validateVideo: vi.fn(async () => {}) },
    assets: {
      composePresenter: vi.fn(async () => PRESENTER),
      generateTalkingVideo: vi.fn(async () => { throw new Error("unused"); }),
      materializeCharacter: vi.fn(async () => PRESENTER),
      synthesizeSpeech: vi.fn(async () => NARRATION),
      ...overrides,
    },
  };
}

it("revalidates talking-video support before resumed presenter and speech work", async () => {
  const services = assetServices();
  const failure = { code: "CONFIG_MISSING", message: "Audio-driven video unavailable", retryable: false };
  services.capabilities.validateVideo.mockRejectedValue(failure);
  const signal = new AbortController().signal;
  await expect(composeDigitalHumanPresenter(scripted(input({ mode: "product" })), services, signal, runtime())).rejects.toBe(failure);
  await expect(synthesizeDigitalHumanSpeech(presented(), services, signal, runtime())).rejects.toBe(failure);
  expect(services.assets.composePresenter).not.toHaveBeenCalled();
  expect(services.assets.synthesizeSpeech).not.toHaveBeenCalled();
});

describe("Digital Human presenter composition", () => {
  it("materializes only the character for custom narration", async () => {
    const services = assetServices();
    const stepRuntime = runtime();
    const result = await composeDigitalHumanPresenter(
      scripted(), services, new AbortController().signal, stepRuntime,
    );

    expect(services.assets.materializeCharacter).toHaveBeenCalledWith({
      character: CHARACTER,
      output: intended.presenter,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(services.assets.composePresenter).not.toHaveBeenCalled();
    expect(result.presenter).toEqual(PRESENTER);
    expect(result.progress.completed_work).toBe(50);
    expect(Object.isFrozen(result.presenter)).toBe(true);
  });

  it("composes ordered character and product roles with exact provider input", async () => {
    const inputValue = input({ mode: "product" });
    const services = assetServices();
    const stepRuntime = runtime();
    await composeDigitalHumanPresenter(
      scripted(inputValue), services, new AbortController().signal, stepRuntime,
    );

    expect(services.assets.composePresenter).toHaveBeenCalledWith({
      character: CHARACTER,
      output: intended.presenter,
      parameters: { prompt_extend: false },
      product: PRODUCT,
      script: "Product narration.",
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000004",
        provider_id: "runninghub",
        workflow_id: "digital-customize",
      },
      task_id: TASK_ID,
      user_direction: "Face the camera.",
    }, expect.any(AbortSignal), stepRuntime);
    expect(services.assets.materializeCharacter).not.toHaveBeenCalled();
  });

  it.each([
    ["kind", { ...PRESENTER, artifact: artifact(intended.presenter.artifact.id, "video", "6") }],
    ["task", { ...PRESENTER, artifact: artifact(intended.presenter.artifact.id, "image", "6", "task_foreign") }],
    ["path", { ...PRESENTER, path: "images/other.png" }],
  ])("rejects a presenter with the wrong %s", async (_label, publication) => {
    const services = assetServices({
      materializeCharacter: async () => publication as never,
    });
    await expect(composeDigitalHumanPresenter(
      scripted(), services, new AbortController().signal, runtime(),
    )).rejects.toEqual(digitalHumanAssetStateFailure);
  });
});

describe("Digital Human speech synthesis", () => {
  it.each([
    ["local", input()],
    ["workflow", input({ workflowSpeech: true })],
  ])("passes exact %s speech settings and stores one measured narration", async (_label, inputValue) => {
    const services = assetServices();
    const stepRuntime = runtime();
    const result = await synthesizeDigitalHumanSpeech(
      presented(inputValue), services, new AbortController().signal, stepRuntime,
    );

    expect(services.assets.synthesizeSpeech).toHaveBeenCalledWith({
      output: intended.narration,
      script: inputValue.script,
      speech: inputValue.speech,
      task_id: TASK_ID,
    }, expect.any(AbortSignal), stepRuntime);
    expect(result.narration).toEqual(NARRATION);
    expect(result.progress.completed_work).toBe(70);
  });

  it.each([
    ["probe", { artifact: NARRATION.artifact, path: NARRATION.path, size: 1 }],
    ["kind", { ...NARRATION, artifact: artifact(intended.narration.artifact.id, "video", "7") }],
    ["path", { ...NARRATION, path: "audio/other.wav" }],
  ])("rejects narration with invalid %s", async (_label, publication) => {
    const services = assetServices({
      synthesizeSpeech: async () => publication as never,
    });
    await expect(synthesizeDigitalHumanSpeech(
      presented(), services, new AbortController().signal, runtime(),
    )).rejects.toEqual(digitalHumanAssetStateFailure);
  });

  it("preserves cancellation from presenter and speech providers", async () => {
    for (const operation of ["presenter", "speech"] as const) {
      const controller = new AbortController();
      const cancelled = async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      };
      const services = operation === "presenter"
        ? assetServices({ materializeCharacter: cancelled })
        : assetServices({ synthesizeSpeech: cancelled });
      const pending = operation === "presenter"
        ? composeDigitalHumanPresenter(scripted(), services, controller.signal, runtime())
        : synthesizeDigitalHumanSpeech(presented(), services, controller.signal, runtime());
      await expect(pending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    }
  });
});
