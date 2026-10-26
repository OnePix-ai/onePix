import { describe, expect, it } from "vitest";

import {
  createStandardInput,
  defaultProductionPhasePolicy,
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
it.each([
 "视频字幕安全区 / A cinematic frame with a disciplined caption-safe zone.",
 "Title / Caption / Credits",
 "Landscape \n / \n Portrait",
])("preserves an isolated slash separator inside ordinary nonempty prose: %s",value=>{
 expect(standardSafeJsonRecordSchema.safeParse({summary:value}).success).toBe(true);
});
it.each([
 "/"," / ","/ private"," / private","Title /","/ Caption","'/ private'",
 "open /private/input.json","cache:/private/input.json","Title / Caption /private/input.json",
 "Title / Caption '/private/input.json'","Title / C:\\private\\input.json","Title / \\\\server\\share\\input.json",
 "Title / api_key=sk-private-value","Title / https://example.com/?token=private",
])("still rejects actual paths, roots and secrets around prose separators: %s",value=>{
 expect(standardSafeJsonRecordSchema.safeParse({summary:value}).success).toBe(false);
});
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

  it.each([visualSelection, { mode: "none" }])("defaults omitted visual bounds only in normalized input: %j", (visual) => {
    const draft = standardDraftInputSchema.parse({
      schema_version: 2,
      mode: "fixed",
      text: "A brief story.",
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      visual,
    });
    expect(draft.visual).not.toHaveProperty("min_prompt_words");
    expect(draft.visual).not.toHaveProperty("max_prompt_words");
    const normalized = createStandardInput(draft, { defaultTemplate: reviewedImageDefaultRef });

    expect(standardInputSchema.parse({ ...normalized, visual }).visual).toEqual({
      ...visual,
      min_prompt_words: 30,
      max_prompt_words: 60,
    });
  });

  it.each([visualSelection, { mode: "none" }])("preserves explicit normalized visual bounds and their validation: %j", (visual) => {
    const input = createStandardInput(v2Draft({ mode: "fixed", text: "A brief story." }), {
      defaultTemplate: reviewedImageDefaultRef,
    });
    for (const [bounds, expected] of [
      [{ min_prompt_words: 0, max_prompt_words: 0 }, { min_prompt_words: 0, max_prompt_words: 0 }],
      [{ min_prompt_words: 2, max_prompt_words: 4 }, { min_prompt_words: 2, max_prompt_words: 4 }],
      [{ min_prompt_words: 0 }, { min_prompt_words: 0, max_prompt_words: 60 }],
      [{ max_prompt_words: 90 }, { min_prompt_words: 30, max_prompt_words: 90 }],
    ]) {
      expect(standardInputSchema.parse({ ...input, visual: { ...visual, ...bounds } }).visual).toEqual({
        ...visual,
        ...expected,
      });
    }
    for (const bounds of [
      { min_prompt_words: -1 },
      { max_prompt_words: 10_001 },
      { min_prompt_words: 5, max_prompt_words: 4 },
      { min_prompt_words: 61 },
      { max_prompt_words: 29 },
      { extra: true },
    ]) {
      expect(standardInputSchema.safeParse({ ...input, visual: { ...visual, ...bounds } }).success).toBe(false);
    }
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


it.each(["fixed", "generate"] as const)("normalizes an omitted production phase in direct %s input before execution", mode => {
  const expected = createStandardInput(v2Draft({ mode, text: "A brief original scene." }), { defaultTemplate: reviewedImageDefaultRef });
  const { production_phase: _policy, ...request } = expected;
  const parsed = standardInputSchema.parse(request);

  expect(parsed.production_phase).toEqual(defaultProductionPhasePolicy());
  expect(parsed).toEqual(expected);
  expect(standardInputSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  expect(request).not.toHaveProperty("production_phase");
  expect(standardDraftInputSchema.parse(v2Draft({ mode, text: "A brief original scene." }))).not.toHaveProperty("production_phase");
});

it("preserves explicit production policy and refuses invalid direct Standard policies", () => {
  const input = createStandardInput(v2Draft({ mode: "fixed", text: "An explicit phase policy." }), { defaultTemplate: reviewedImageDefaultRef });
  const policy = { ...defaultProductionPhasePolicy(), automatic_repair: { ...defaultProductionPhasePolicy().automatic_repair, max_attempts_per_input: 0, remedies: [] } };
  expect(standardInputSchema.parse({ ...input, production_phase: policy }).production_phase).toEqual(policy);
  for (const production_phase of [null, {}, { ...policy, storyboard_proxy: false }]) {
    expect(standardInputSchema.safeParse({ ...input, production_phase }).success).toBe(false);
  }
});

it("accepts canonical Standard null template overrides through the same draft normalization without changing the input",()=>{
 const canonical=createStandardInput(v2Draft({mode:"generate",text:"A precise scene",template:reviewedImageDefaultRef}),{defaultTemplate:reviewedImageDefaultRef});
 expect(canonical.template_params).toBeNull();expect(standardDraftInputSchema.safeParse(canonical).success).toBe(true);
 expect(createStandardInput(canonical,{defaultTemplate:reviewedImageDefaultRef})).toEqual(canonical);
});
