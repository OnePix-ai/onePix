import { describe, expect, it } from "vitest";

import {
  createStandardInput,
  selectStandardDefaultTemplate,
  standardDraftInputSchema,
  standardGenerateConfigurationSchema,
  standardInputSchema,
  standardSafeJsonRecordSchema,
  standardSafeJsonValueSchema,
} from "@onepix/application";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";

const taskId = "task_standard";
const digest = "a".repeat(64);
const reviewedImageDefaultRef = templateBundleRefSchema.parse({
  digest,
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const musicRef = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_0123456789abcdefghijklmnop",
  schema_version: 1,
  task_id: taskId,
});
const textSelection = {
  model_id: "text-shared",
  profile_id: "provider_profile_01k00000000000000000000001",
  provider_id: "shared-provider",
} as const;
const speechSelection = {
  model_id: "speech-shared",
  profile_id: "provider_profile_01k00000000000000000000002",
  provider_id: "shared-provider",
} as const;
const visualSelection = {
  model_id: "visual-shared",
  profile_id: "provider_profile_01k00000000000000000000003",
  provider_id: "shared-provider",
} as const;

function v2Draft(overrides: Record<string, unknown>): Record<string, unknown> {
  const visual = overrides.visual;
  const { visual: _visual, ...rest } = overrides;
  return {
    schema_version: 2,
    speech: { mode: "direct", selection: speechSelection },
    text_selection: textSelection,
    visual: {
      ...visualSelection,
      ...(visual !== null && typeof visual === "object" ? visual : {}),
    },
    ...rest,
  };
}

function v2Configuration(overrides: Record<string, unknown>) {
  return {
    speech: { mode: "direct", selection: speechSelection },
    text_selection: textSelection,
    visual: visualSelection,
    ...overrides,
  };
}

describe("Standard Application contracts", () => {
  it("selects the latest canonical default template independently of catalog order", () => {
    expect(selectStandardDefaultTemplate([
      {
        digest: "c".repeat(64),
        id: "onepix.1080x1920.image-editorial",
        version: "9.0.0",
      },
      {
        digest: "b".repeat(64),
        id: "onepix.1080x1920.image-default",
        version: "1.1.0-beta.1",
      },
      {
        digest: "d".repeat(64),
        id: "onepix.1080x1920.image-default",
        version: "1.1.0",
      },
      reviewedImageDefaultRef,
    ])).toEqual({
      digest: "d".repeat(64),
      id: "onepix.1080x1920.image-default",
      version: "1.1.0",
    });
  });

  it("recovers a frozen in-memory V2 view from only one retained V1 snapshot match", async () => {
    const { recoverStandardInputV1 } = await import(
      "../src/standard/compatibility.js"
    );
    const legacy = {
      bgm: { mode: "none" as const, music: null, volume: 0 },
      execution: { runninghub_concurrency: 1 },
      mode: "generate" as const,
      n_scenes: 2,
      narration_max_words: 20,
      narration_min_words: 5,
      schema_version: 1 as const,
      speech: {
        mode: "local" as const,
        reference_audio: null,
        speed: 1,
        voice_id: "voice-a",
      },
      template: reviewedImageDefaultRef,
      template_params: null,
      text: "Frozen V1 artifact.",
      video_fps: 30,
      visual: {
        max_prompt_words: 60,
        min_prompt_words: 30,
        model_id: "visual-shared",
        provider_id: "shared-provider",
      },
    };
    const before = structuredClone(legacy);
    const profile = (
      profile_id: string,
      model_id: string,
      capability: "image" | "speech" | "text" | "video",
    ) => ({
      enabled: true,
      models: [{ capabilities: [capability], model_id, verified: true }],
      profile_id,
      provider_id: "shared-provider",
    });
    const snapshot = {
      defaults: {
        image: visualSelection,
        speech: speechSelection,
        text: textSelection,
      },
      profiles: [
        profile(textSelection.profile_id, textSelection.model_id, "text"),
        profile(speechSelection.profile_id, speechSelection.model_id, "speech"),
        profile(visualSelection.profile_id, visualSelection.model_id, "image"),
      ],
    };

    const recovered = recoverStandardInputV1(legacy, snapshot);

    expect(recovered).toMatchObject({
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      visual: visualSelection,
    });
    expect(legacy).toEqual(before);
    expect(Object.isFrozen(legacy)).toBe(false);
    expect(Object.isFrozen(recovered)).toBe(true);
    expect(Object.isFrozen(recovered.speech!.selection)).toBe(true);

    const ambiguous = {
      ...snapshot,
      profiles: [
        ...snapshot.profiles,
        profile(
          "provider_profile_01k00000000000000000000009",
          textSelection.model_id,
          "text",
        ),
      ],
    };
    expect(() => recoverStandardInputV1(legacy, ambiguous)).toThrow(
      "AMBIGUOUS_LEGACY_SELECTION",
    );
    expect(() => recoverStandardInputV1(legacy, {
      ...snapshot,
      profiles: snapshot.profiles.filter(
        ({ profile_id }) => profile_id !== visualSelection.profile_id,
      ),
    })).toThrow("UNRESOLVED_LEGACY_SELECTION");

    const videoSelection = {
      model_id: "video-shared",
      profile_id: "provider_profile_01k00000000000000000000008",
      provider_id: "shared-provider",
    };
    const videoSnapshot = {
      defaults: {
        ...snapshot.defaults,
        video: videoSelection,
      },
      profiles: [
        ...snapshot.profiles,
        profile(videoSelection.profile_id, videoSelection.model_id, "video"),
      ],
    };
    expect(recoverStandardInputV1({
      ...legacy,
      visual: {
        max_prompt_words: 60,
        min_prompt_words: 30,
        model_id: videoSelection.model_id,
        provider_id: videoSelection.provider_id,
      },
    }, videoSnapshot).visual).toMatchObject(videoSelection);
    const workflowSelection = {
      model_id: "workflow-visual",
      profile_id: "provider_profile_01k00000000000000000000007",
      provider_id: "workflow-provider",
      workflow_id: "workflow.image.default",
    };
    const workflowSnapshot = {
      ...snapshot,
      profiles: [
        ...snapshot.profiles,
        {
          enabled: true,
          models: [{
            capabilities: ["workflow"],
            model_id: workflowSelection.model_id,
            verified: true,
          }],
          profile_id: workflowSelection.profile_id,
          provider_id: workflowSelection.provider_id,
        },
      ],
    };
    const promptOnly = {
      ...legacy,
      visual: { max_prompt_words: 60, min_prompt_words: 30 },
    };
    const workflowContext = {
      category: "image" as const,
      media_workflow: workflowSelection.workflow_id,
      workflow_catalog: [{
        profile_id: workflowSelection.profile_id,
        workflow: {
          capabilities: ["image"],
          model_id: workflowSelection.model_id,
          provider_id: workflowSelection.provider_id,
          workflow_id: workflowSelection.workflow_id,
        },
      }],
    };
    expect(recoverStandardInputV1(
      promptOnly,
      workflowSnapshot,
      workflowContext,
    ).visual).toMatchObject(workflowSelection);
    expect(() => recoverStandardInputV1(
      promptOnly,
      workflowSnapshot,
      { ...workflowContext, workflow_catalog: [] },
    )).toThrow("UNRESOLVED_LEGACY_SELECTION");
    expect(recoverStandardInputV1(
      promptOnly,
      {
        ...workflowSnapshot,
        defaults: {
          speech: snapshot.defaults.speech,
          text: snapshot.defaults.text,
        },
      },
      {
        category: "static" as const,
        media_workflow: null,
        workflow_catalog: [],
      },
    ).visual).toEqual({
      max_prompt_words: 60,
      min_prompt_words: 30,
      mode: "none",
    });
  });

  it("creates only strict V2 inputs with exact Text, direct Speech, and visual selections", () => {
    const input = createStandardInput({
      mode: "generate",
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: speechSelection,
        speed: 1,
        voice_id: "voice-a",
      },
      text: "Exact task input.",
      text_selection: textSelection,
      visual: visualSelection,
    }, { defaultTemplate: reviewedImageDefaultRef });

    expect(input).toMatchObject({
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      visual: visualSelection,
    });
    expect(Object.isFrozen(input.text_selection)).toBe(true);
    expect(Object.isFrozen(input.speech!.selection)).toBe(true);
    expect(Object.isFrozen(input.visual)).toBe(true);
  });

  it("rejects missing profile IDs, mixed V1/V2 shapes, and invalid Speech workflow identity", () => {
    const valid = {
      mode: "generate",
      schema_version: 2,
      speech: {
        mode: "workflow",
        selection: { ...speechSelection, workflow_id: "workflow.speech.a" },
      },
      text: "Strict exact task.",
      text_selection: textSelection,
      visual: visualSelection,
    };
    expect(standardDraftInputSchema.safeParse(valid).success).toBe(true);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      text_selection: {
        model_id: textSelection.model_id,
        provider_id: textSelection.provider_id,
      },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      text_selection: {
        ...textSelection,
        workflow_id: "workflow.text.invalid",
      },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      speech: { mode: "direct" },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      speech: {
        mode: "direct",
        selection: { ...speechSelection, workflow_id: "workflow.speech.a" },
      },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      speech: { mode: "workflow", selection: speechSelection },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      speech: {
        mode: "workflow",
        selection: { ...speechSelection, workflow_id: "workflow.speech.a" },
        workflow_id: "workflow.speech.b",
      },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      speech: { mode: "local" },
    }).success).toBe(false);
    expect(standardDraftInputSchema.safeParse({
      ...valid,
      schema_version: 1,
    }).success).toBe(false);
  });

  it("normalizes fixed defaults without accepting blank text or raw paths", () => {
    const input = createStandardInput(v2Draft({
      mode: "fixed",
      text: "First.\nSecond.",
    }), {
      defaultTemplate: reviewedImageDefaultRef,
    });

    expect(input).toMatchObject({
      mode: "fixed",
      split_mode: "paragraph",
      speech: {
        mode: "direct",
        selection: speechSelection,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      template: reviewedImageDefaultRef,
      execution: { runninghub_concurrency: 1 },
      video_fps: 30,
    });
    expect(() => createStandardInput({
      ...input,
      text: " \n ",
    }, { defaultTemplate: reviewedImageDefaultRef })).toThrow();
    expect(() => standardInputSchema.parse({
      ...input,
      output_path: "/tmp/final.mp4",
    })).toThrow();
  });

  it("enforces Unicode, numeric, scene, and prompt boundaries", () => {
    const exactText = "a".repeat(99_999) + "\u{1F600}";
    expect(standardDraftInputSchema.parse(v2Draft({
      mode: "generate",
      text: exactText,
      title: "t".repeat(200),
      n_scenes: 100,
      speech: { mode: "direct", selection: speechSelection, speed: 0.5 },
      visual: {
        model_id: "flux-1-dev",
        provider_id: "runninghub",
        min_prompt_words: 30,
        max_prompt_words: 30,
      },
      execution: { runninghub_concurrency: 8 },
      video_fps: 120,
    }))).toMatchObject({ text: exactText, title: "t".repeat(200) });

    for (const invalid of [
      { ...standardDraftInputSchema.parse(v2Draft({ mode: "fixed", text: "x" })), text: exactText + "b" },
      v2Draft({ mode: "generate", text: "x", title: "t".repeat(201) }),
      v2Draft({ mode: "generate", text: "x", speech: { mode: "direct", selection: speechSelection, speed: 0.49 } }),
      v2Draft({ mode: "generate", text: "x", speech: { mode: "direct", selection: speechSelection, speed: 2.01 } }),
      v2Draft({ mode: "generate", text: "x", video_fps: 0 }),
      v2Draft({ mode: "generate", text: "x", video_fps: 121 }),
      v2Draft({ mode: "generate", text: "x", execution: { runninghub_concurrency: 0 } }),
      v2Draft({ mode: "generate", text: "x", execution: { runninghub_concurrency: 9 } }),
      v2Draft({ mode: "generate", text: "x", n_scenes: 0 }),
      v2Draft({ mode: "generate", text: "x", n_scenes: 101 }),
      v2Draft({
        mode: "generate",
        text: "x",
        visual: {
          model_id: "flux-1-dev",
          provider_id: "runninghub",
          min_prompt_words: 61,
          max_prompt_words: 60,
        },
      }),
    ]) {
      expect(() => standardDraftInputSchema.parse(invalid)).toThrow();
    }
  });

  it("uses exact BGM defaults and snapshots deeply frozen normalized input", () => {
    const draft = v2Draft({
      mode: "generate" as const,
      text: "A brief story.",
      bgm: { music: { ...musicRef } },
    });
    const normalized = createStandardInput(draft, { defaultTemplate: reviewedImageDefaultRef });
    draft.text = "Mutated after normalization.";
    (draft.bgm as { music: { id: string } }).music.id =
      "res_zzzzzzzzzzzzzzzzzzzzzzzzzz";

    expect(normalized).toMatchObject({
      bgm: { mode: "loop", music: musicRef, volume: 0.2 },
      n_scenes: 5,
      visual: { max_prompt_words: 60, min_prompt_words: 30 },
    });
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.template)).toBe(true);
    expect(Object.isFrozen(normalized.bgm)).toBe(true);
    expect(Object.isFrozen(normalized.bgm.music)).toBe(true);
    expect(Object.isFrozen(normalized.visual)).toBe(true);
    expect(normalized.text).toBe("A brief story.");
    expect(normalized.bgm.music?.id).toBe(musicRef.id);

    const noMusic = createStandardInput(v2Draft({
      mode: "fixed",
      text: "No music.",
    }), { defaultTemplate: reviewedImageDefaultRef });
    expect(noMusic.bgm).toEqual({ mode: "none", music: null, volume: 0 });
  });

  it("exports a strict generate configuration for Batch", () => {
    expect(standardGenerateConfigurationSchema.parse(v2Configuration({
      n_scenes: 1,
      narration_max_words: 20,
      narration_min_words: 5,
      visual: {
        ...visualSelection,
        model_id: "flux-1-dev",
        provider_id: "runninghub",
        min_prompt_words: 30,
        max_prompt_words: 60,
      },
    }))).toMatchObject({ n_scenes: 1 });
    expect(() => standardGenerateConfigurationSchema.parse(v2Configuration({
      n_scenes: 1,
      narration_max_words: 4,
      narration_min_words: 5,
    }))).toThrow();
    expect(() => standardGenerateConfigurationSchema.parse(v2Configuration({
      text_selection: {
        ...textSelection,
        workflow_id: "workflow.text.invalid",
      },
    }))).toThrow();
  });

  it("preserves finite nested Standard-safe JSON parameters", () => {
    const templateParams = {
      canvas: { height: 1920, width: 1080 },
      enabled: true,
      endpoints: ["https://example.test/render?page=1", "wss://example.test/events"],
      model_id: "flux-1-dev",
      output: "frames/000/composed.png",
      phrases: ["Basic introduction", "bearer instrument"],
      resource_id: musicRef.id,
    };

    expect(standardSafeJsonRecordSchema.parse(templateParams)).toEqual(templateParams);
    expect(createStandardInput(v2Draft({
      mode: "fixed",
      text: "Safe parameters.",
      template_params: templateParams,
    }), { defaultTemplate: reviewedImageDefaultRef }).template_params).toEqual(templateParams);
  });

  it("preserves JSON cloning and rejection boundaries in Standard-safe values", () => {
    const accepted = Object.assign(Object.create(null), { nested: { value: 1 } });
    Object.defineProperty(accepted, "hidden", { value: "ignored" });
    const parsed = standardSafeJsonRecordSchema.parse(accepted);
    expect(parsed).toEqual({ nested: { value: 1 } });
    expect(parsed).not.toBe(accepted);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);

    const arrayWithExtra = [1] as number[] & { extra?: number };
    arrayWithExtra.extra = 2;
    expect(standardSafeJsonValueSchema.parse(arrayWithExtra)).toEqual([1]);

    const symbolValue = { value: 1, [Symbol("hidden")]: 2 };
    for (const value of [
      new Date(0),
      new (class Invalid { readonly value = 1; })(),
      { value: undefined },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Array(2),
      symbolValue,
    ]) {
      expect(standardSafeJsonValueSchema.safeParse(value).success).toBe(false);
    }
  });

  it.each([
    ["credential key", { render: { api_key: "must-not-cross" } }],
    ["Bearer value", { detail: "prefix Bearer embedded-token suffix" }],
    ["Basic value", { detail: "Basic dXNlcjpwYXNzd29yZA==" }],
    ["credential assignment", { detail: "safe api_key=must-not-cross" }],
    ["provider credential", { detail: "sk-proj-1234567890abcdefghijkl" }],
    ["compact JWT", { detail: "abcdefgh.ijklmnop.qrstuvwx" }],
    ["signed URL", { source: "https://example.test/file?X-Amz-Signature=signed-value" }],
    ["userinfo URL", { source: "https://user:password@example.test/file" }],
    ["embedded POSIX path", { source: "cache:/private/output.png" }],
    ["embedded Windows path", { source: "open C:\\private\\output.png" }],
    ["UNC path", { source: "\\\\server\\share\\output.png" }],
  ])("rejects nested Standard-unsafe template parameters: %s", (_label, templateParams) => {
    expect(() => standardDraftInputSchema.parse(v2Draft({
      mode: "fixed",
      text: "Unsafe parameters.",
      template_params: templateParams,
    }))).toThrow();
    const normalized = createStandardInput(v2Draft({
      mode: "fixed",
      text: "Unsafe normalized parameters.",
    }), { defaultTemplate: reviewedImageDefaultRef });
    expect(() => standardInputSchema.parse({
      ...normalized,
      template_params: templateParams,
    })).toThrow();
  });
});

it("pins original production phase and bounded canonical local remedies before approval", () => {
 const input=createStandardInput(v2Draft({mode:"fixed",text:"First.\nSecond."}),{defaultTemplate:reviewedImageDefaultRef});
 expect(input).toHaveProperty("production_phase",{schema_version:1,policy_version:"production-phase-v1",storyboard_proxy:true,assessment:{mode:"local"},final_generation:true,automatic_repair:{max_attempts_per_input:1,remedies:["text","source-selection","trim","timing","mix"],target_selector:{kind:"original-canonical-shot-set"}},regeneration:[]});
});
