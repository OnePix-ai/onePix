import { describe, expect, it } from "vitest";

import {
  assetBasedDraftInputSchema,
  assetBasedInputSchema,
  capabilitySelectionSchema,
  createAssetBasedInput,
  recoverAssetBasedInputV1,
} from "@onepix/application";
import {
  providerProfileIdSchema,
  resourceRefSchema,
  templateBundleRefSchema,
} from "@onepix/domain";

const taskId = "task_asset_based";
const analysisSelection = {
  model_id: "qwen-vl-max",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "dashscope",
};
const textSelection = {
  model_id: "qwen-max",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
};
const speechSelection = {
  model_id: "speech-runtime",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "speech-provider",
};
const animationSelection = {
  model_id: "wan2.2-i2v-plus",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
};
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});

function resource(index: number, owner = taskId) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: owner,
  });
}

function asset(index: number, kind: "image" | "video" = "image") {
  return {
    display_name: `${index}.${kind === "image" ? "png" : "mp4"}`,
    kind,
    resource: resource(index),
  } as const;
}

function exactDraft() {
  return {
    analysis_selection: analysisSelection,
    assets: [asset(1)],
    schema_version: 2 as const,
    speech: { mode: "direct" as const, selection: speechSelection },
    text_selection: textSelection,
  };
}

describe("AssetBased application contracts", () => {
  it("creates only V2 tasks with exact analysis, text, and speech selections", () => {
    const input = createAssetBasedInput(exactDraft(), {
      defaultTemplate: template,
    });

    expect(input).toMatchObject({
      analysis_selection: analysisSelection,
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
    });
  });

  it("normalizes the minimal exact request with non-provider defaults", () => {
    const input = createAssetBasedInput(exactDraft(), {
      defaultTemplate: template,
    });

    expect(input).toEqual({
      production_phase: {schema_version:1,policy_version:"production-phase-v1",storyboard_proxy:true,assessment:{mode:"local"},final_generation:true,automatic_repair:{max_attempts_per_input:1,remedies:["text","source-selection","trim","timing","mix"],target_selector:{kind:"original-canonical-shot-set"}},regeneration:[]},
      authoring: { schema_version: 1, narration: true, visual_kind: "image" },
      analysis_selection: analysisSelection,
      animation: { mode: "none" },
      assets: [asset(1)],
      bgm: { mode: "none", music: null, volume: 0 },
      execution: { runninghub_concurrency: 1 },
      intent: "",
      schema_version: 2,
      speech: {
        mode: "direct",
        reference_audio: null,
        selection: speechSelection,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      target_duration_seconds: 30,
      template,
      template_params: null,
      text_selection: textSelection,
      title: "",
      video_fps: 30,
    });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.assets)).toBe(true);
    expect(assetBasedInputSchema.parse(input)).toBe(input);
  });

  it("accepts exact provider animation, workflow speech, BGM, and safe parameters", () => {
    const workflowSpeech = {
      model_id: "voice-clone",
      profile_id: "provider_profile_01j00000000000000000000004",
      provider_id: "runninghub",
      workflow_id: "runninghub/voice-clone.json",
    };
    const input = createAssetBasedInput({
      ...exactDraft(),
      animation: {
        mode: "provider",
        parameters: {
          duration: 5,
          use_narration_audio_as_driving_audio: true,
        },
        selection: animationSelection,
      },
      assets: [asset(1), asset(2, "video")],
      bgm: { mode: "truncate", music: resource(3), volume: 0.35 },
      execution: { runninghub_concurrency: 8 },
      intent: "Introduce the collection",
      speech: {
        mode: "workflow",
        reference_audio: resource(4),
        selection: workflowSpeech,
        speed: 0.5,
        voice_id: "custom",
      },
      target_duration_seconds: 120,
      template,
      template_params: { accent: "#ff6644", title_visible: false },
      title: "Collection",
      video_fps: 30,
    }, { defaultTemplate: template });

    expect(assetBasedInputSchema.parse(input)).toEqual(input);
    expect(input.animation).toMatchObject({
      mode: "provider",
      parameters: { duration: 5 },
      selection: animationSelection,
    });
    expect(input.speech).toMatchObject({ selection: workflowSpeech });
  });

  it("rejects V1, missing exact selections, and mixed selection shapes", () => {
    const base = exactDraft();
    for (const value of [
      { ...base, schema_version: 1 },
      { ...base, analysis_selection: undefined },
      { ...base, text_selection: undefined },
      {
        ...base,
        analysis_selection: {
          model_id: analysisSelection.model_id,
          provider_id: analysisSelection.provider_id,
        },
      },
      {
        ...base,
        speech: {
          mode: "local",
          reference_audio: null,
          speed: 1.2,
          voice_id: "legacy",
        },
      },
      {
        ...base,
        animation: {
          mode: "provider",
          selection: {
            model_id: animationSelection.model_id,
            provider_id: animationSelection.provider_id,
          },
        },
      },
    ]) {
      expect(assetBasedDraftInputSchema.safeParse(value).success).toBe(false);
    }
  });

  it("requires speech when normalizing a narrated draft but allows an explicit silent draft", () => {
    const draft = { ...exactDraft(), speech: undefined };
    expect(() => createAssetBasedInput(draft, { defaultTemplate: template })).toThrow();
    expect(createAssetBasedInput({ ...draft, authoring: { schema_version: 1, narration: false, visual_kind: "image" } }, { defaultTemplate: template }).speech).toBeNull();
  });

  it("rejects non-canonical output frame rates before provider work", () => {
    expect(() => assetBasedDraftInputSchema.parse({
      ...exactDraft(),
      video_fps: 60,
    })).toThrow();
  });

  it("rejects workflow-tagged analysis because Vision is direct-only", () => {
    expect(() => assetBasedDraftInputSchema.parse({
      ...exactDraft(),
      analysis_selection: {
        ...analysisSelection,
        workflow_id: "vision-workflow",
      },
    })).toThrow();
  });

  it("rejects invalid lists, ambiguous names, duplicate resources, and raw paths", () => {
    const valid = exactDraft();
    const invalid = [
      { ...valid, assets: [] },
      { ...valid, assets: Array.from({ length: 17 }, (_, index) => asset(index + 1)) },
      { ...valid, assets: [{ ...asset(1), display_name: "../cover.png" }] },
      { ...valid, assets: [{ ...asset(1), display_name: "folder/cover.png" }] },
      { ...valid, assets: [asset(1), { ...asset(2), display_name: "1.PNG" }] },
      { ...valid, assets: [asset(1), { ...asset(2), resource: resource(1) }] },
      { ...valid, output_path: "/tmp/final.mp4" },
    ];

    for (const value of invalid) {
      expect(() => assetBasedDraftInputSchema.parse(value)).toThrow();
    }
  });

  it("requires every optional media resource to share the asset task", () => {
    const foreign = resource(9, "task_foreign");
    const base = createAssetBasedInput(exactDraft(), { defaultTemplate: template });

    for (const value of [
      { ...base, assets: [asset(1), { ...asset(2), resource: foreign }] },
      { ...base, bgm: { mode: "loop", music: foreign, volume: 0.2 } },
      { ...base, speech: { ...base.speech, reference_audio: foreign } },
    ]) {
      expect(() => assetBasedInputSchema.parse(value)).toThrow();
    }
  });

  it("copies and deeply freezes normalized input while rejecting unsafe parameters", () => {
    const draft = {
      ...exactDraft(),
      analysis_selection: { ...analysisSelection },
      animation: {
        mode: "provider" as const,
        parameters: { strength: 0.75 },
        selection: { ...animationSelection },
      },
      assets: [{ ...asset(1), resource: { ...resource(1) } }],
      text_selection: { ...textSelection },
      title: "Original",
    };
    const input = createAssetBasedInput(draft, { defaultTemplate: template });
    draft.title = "Mutated";
    draft.assets[0]!.display_name = "9.png";
    draft.analysis_selection.model_id = "mutated";
    draft.animation.parameters.strength = 0.1;

    expect(input.title).toBe("Original");
    expect(input.assets[0]?.display_name).toBe("1.png");
    expect(input.analysis_selection).toEqual(analysisSelection);
    expect(input.animation).toMatchObject({ parameters: { strength: 0.75 } });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.analysis_selection)).toBe(true);
    expect(Object.isFrozen(input.assets[0]?.resource)).toBe(true);
    expect(Object.isFrozen(input.animation)).toBe(true);
    expect(Object.isFrozen(input.speech!.selection)).toBe(true);
    expect(Object.isFrozen(input.text_selection)).toBe(true);

    expect(() => assetBasedDraftInputSchema.parse({
      ...draft,
      animation: {
        ...draft.animation,
        parameters: { api_key: "must-not-cross" },
      },
    })).toThrow();
  });
});

describe("AssetBased V1 retained-snapshot recovery", () => {
  function retainedProfile(
    profileId: string,
    providerId: string,
    modelId: string,
    capability: "speech" | "text" | "video" | "vision" | "workflow",
  ) {
    return {
      enabled: true,
      models: [{ capabilities: [capability], model_id: modelId, verified: true }],
      profile_id: providerProfileIdSchema.parse(profileId),
      provider_id: providerId,
    };
  }

  const legacyInput = {
    analysis: {
      model_id: analysisSelection.model_id,
      provider_id: analysisSelection.provider_id,
    },
    animation: {
      mode: "provider" as const,
      parameters: { duration: 5 },
      selection: {
        model_id: animationSelection.model_id,
        provider_id: animationSelection.provider_id,
      },
    },
    assets: [asset(1)],
    bgm: { mode: "none" as const, music: null, volume: 0 },
    execution: { runninghub_concurrency: 1 },
    intent: "Introduce it",
    schema_version: 1 as const,
    speech: {
      mode: "local" as const,
      reference_audio: null,
      speed: 1.2,
      voice_id: "voice",
    },
    target_duration_seconds: 30,
    template,
    template_params: null,
    title: "Collection",
    video_fps: 30 as const,
  };

  function retainedSnapshot() {
    return {
      defaults: {
        speech: capabilitySelectionSchema.parse(speechSelection),
        text: capabilitySelectionSchema.parse(textSelection),
      },
      profiles: [
        retainedProfile(analysisSelection.profile_id, analysisSelection.provider_id, analysisSelection.model_id, "vision"),
        retainedProfile(textSelection.profile_id, textSelection.provider_id, textSelection.model_id, "text"),
        retainedProfile(speechSelection.profile_id, speechSelection.provider_id, speechSelection.model_id, "speech"),
        retainedProfile(animationSelection.profile_id, animationSelection.provider_id, animationSelection.model_id, "video"),
      ],
    };
  }

  it("recovers all consumed capabilities into an isolated deeply frozen V2 view", () => {
    const source = structuredClone(legacyInput);
    const before = structuredClone(source);

    const recovered = recoverAssetBasedInputV1(source, retainedSnapshot());

    expect(recovered).toMatchObject({
      analysis_selection: analysisSelection,
      animation: { mode: "provider", selection: animationSelection },
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
    });
    expect(source).toEqual(before);
    expect(Object.isFrozen(source)).toBe(false);
    expect(Object.isFrozen(source.assets)).toBe(false);
    expect(Object.isFrozen(recovered)).toBe(true);
    expect(Object.isFrozen(recovered.analysis_selection)).toBe(true);
    expect(Object.isFrozen(recovered.animation)).toBe(true);
  });

  it("fails safely when retained analysis has zero or multiple exact matches", () => {
    const snapshot = retainedSnapshot();
    expect(() => recoverAssetBasedInputV1(legacyInput, {
      ...snapshot,
      profiles: snapshot.profiles.filter((profile) =>
        profile.profile_id !== analysisSelection.profile_id
      ),
    })).toThrow("UNRESOLVED_LEGACY_SELECTION");
    expect(() => recoverAssetBasedInputV1(legacyInput, {
      ...snapshot,
      profiles: [
        ...snapshot.profiles,
        retainedProfile(
          "provider_profile_01j00000000000000000000005",
          analysisSelection.provider_id,
          analysisSelection.model_id,
          "vision",
        ),
      ],
    })).toThrow("AMBIGUOUS_LEGACY_SELECTION");
  });

  it("does not use a retained local-Speech default profile ID to resolve ambiguity", () => {
    const snapshot = retainedSnapshot();
    expect(() => recoverAssetBasedInputV1(legacyInput, {
      ...snapshot,
      profiles: [
        ...snapshot.profiles,
        retainedProfile(
          "provider_profile_01j00000000000000000000006",
          speechSelection.provider_id,
          speechSelection.model_id,
          "speech",
        ),
      ],
    })).toThrow("AMBIGUOUS_LEGACY_SELECTION");
  });

  it("recovers a legacy workflow Speech tuple to its exact retained profile", () => {
    const workflowSelection = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000007",
      provider_id: "runninghub",
      workflow_id: "speech-clone",
    };
    const snapshot = retainedSnapshot();
    const recovered = recoverAssetBasedInputV1({
      ...legacyInput,
      speech: {
        mode: "workflow",
        reference_audio: null,
        selection: {
          model_id: workflowSelection.model_id,
          provider_id: workflowSelection.provider_id,
          workflow_id: workflowSelection.workflow_id,
        },
        speed: 1,
        voice_id: "reference",
      },
    }, {
      ...snapshot,
      profiles: [
        ...snapshot.profiles,
        retainedProfile(
          workflowSelection.profile_id,
          workflowSelection.provider_id,
          workflowSelection.model_id,
          "workflow",
        ),
      ],
    });

    expect(recovered.speech).toMatchObject({
      mode: "workflow",
      selection: workflowSelection,
    });
  });

  it("keeps the V1 reader strict and separate from current V2 creation", () => {
    const snapshot = retainedSnapshot();
    expect(() => recoverAssetBasedInputV1(
      { ...legacyInput, unexpected: true },
      snapshot,
    )).toThrow();
    expect(() => recoverAssetBasedInputV1(
      createAssetBasedInput(exactDraft(), { defaultTemplate: template }),
      snapshot,
    )).toThrow();
  });
});

it("pins original production phase before dynamic asset scene selection", () => {
 const input=createAssetBasedInput(exactDraft(),{defaultTemplate:template});
 expect(input).toHaveProperty("production_phase.automatic_repair.target_selector.kind","original-canonical-shot-set");
 expect(input).toHaveProperty("production_phase.automatic_repair.max_attempts_per_input",1);
 expect(input).toHaveProperty("production_phase.regeneration",[]);
});
