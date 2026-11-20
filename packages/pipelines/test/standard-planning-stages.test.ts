import { describe, expect, expectTypeOf, it } from "vitest";

import { createStandardInput, type Clock } from "@onepix/application";
import {
  resourceRefSchema,
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";

import {
  determineTitle,
  generateContent,
  initializeStoryboard,
  parseStandardCapabilityDescriptor,
  parseStandardCapabilityResolution,
  parseStandardCapabilityResolveRequest,
  planVisuals,
  setupEnvironment,
  standardContextSchema,
  type StandardAssetPort,
  type StandardCapabilityPort,
  type StandardCapabilityResolveRequest,
  type StandardContentPort,
  type StandardMediaPort,
  type StandardPlanningRuntime,
  type StandardPersistencePort,
  type StandardServices,
  type StandardTemplatePort,
  type StandardWorkspacePort,
} from "../src/index.js";

const taskId = "task_standard";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const alternateTemplate = templateBundleRefSchema.parse({
  digest: "c".repeat(64),
  id: "onepix.1080x1920.video-default",
  version: "1.0.0",
});
const referenceAudio = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_0123456789abcdefghijklmnop",
  schema_version: 1,
  task_id: taskId,
});
const fixedClock: Clock = { now: () => new Date("2026-07-26T09:10:11.000Z") };
const signal = new AbortController().signal;
const textSelection = Object.freeze({
  model_id: "text-reviewed",
  profile_id: "provider_profile_01k00000000000000000000001",
  provider_id: "deterministic",
});
const speechSelection = Object.freeze({
  model_id: "voice-reviewed",
  profile_id: "provider_profile_01k00000000000000000000002",
  provider_id: "deterministic",
});
const visualSelection = Object.freeze({
  model_id: "image-reviewed",
  profile_id: "provider_profile_01k00000000000000000000003",
  provider_id: "replicate",
});
const runningHubWorkflowDescriptor = {
  adapter: { id: "runninghub", version: "1.0.0" },
  execution: "workflow",
  media_kind: "video",
  registry_identity: "workflow.video.reviewed",
  runninghub_eligible: true,
  selection: {
    model_id: "video-reviewed",
    profile_id: "provider_profile_01k00000000000000000000004",
    provider_id: "runninghub",
    workflow_id: "workflow.video.reviewed",
  },
  supports_cancel: true,
} as const;
const nonRunningHubWorkflowDescriptor = {
  ...runningHubWorkflowDescriptor,
  adapter: { id: "replicate", version: "1.0.0" },
  runninghub_eligible: false,
  selection: {
    ...runningHubWorkflowDescriptor.selection,
    provider_id: "replicate",
  },
} as const;
const localDirectDescriptor = {
  adapter: { id: "onepix-local", version: "1.0.0" },
  execution: "direct",
  media_kind: "audio",
  registry_identity: null,
  runninghub_eligible: false,
  selection: null,
  supports_cancel: false,
} as const;
const providerDirectDescriptor = {
  adapter: { id: "replicate", version: "1.0.0" },
  execution: "direct",
  media_kind: "image",
  registry_identity: null,
  runninghub_eligible: false,
  selection: {
    model_id: "image-reviewed",
    profile_id: "provider_profile_01k00000000000000000000005",
    provider_id: "replicate",
  },
  supports_cancel: false,
} as const;

type FixtureOverrides = {
  readonly mode?: "fixed" | "generate";
  readonly n_scenes?: number;
  readonly split_mode?: "paragraph" | "line" | "sentence";
  readonly template_category?: "static" | "image" | "video";
  readonly text?: string;
  readonly title?: string;
  readonly visual_prefix?: string;
  readonly generatedNarrations?: unknown;
  readonly generatedTitle?: unknown;
  readonly generatedVisualPrompts?: unknown;
  readonly speech_mode?: "direct" | "workflow";
  readonly speech_workflow_id?: string;
};

function planningFixture(overrides: FixtureOverrides = {}) {
  const calls: {
    narrations: unknown[];
    title: unknown[];
    visualPrompts: unknown[];
    workspace: string[];
    template: TemplateBundleRef[];
  } = { narrations: [], title: [], visualPrompts: [], workspace: [], template: [] };
  const category = overrides.template_category ?? "image";
  const speech = overrides.speech_mode === "workflow"
    ? {
      mode: "workflow" as const,
      reference_audio: referenceAudio,
      selection: {
        model_id: "voice-reviewed",
        profile_id: speechSelection.profile_id,
        provider_id: "runninghub",
        ...(overrides.speech_workflow_id === undefined
          ? {}
          : { workflow_id: overrides.speech_workflow_id }),
      },
    }
    : {
      mode: "direct" as const,
      reference_audio: referenceAudio,
      selection: speechSelection,
    };
  const input = createStandardInput(
    overrides.mode === "fixed"
      ? {
        schema_version: 2 as const,
        authoring: { schema_version: 1, narration: true, visual_kind: category === "static" ? "graphic" : category },
        mode: "fixed" as const,
        split_mode: overrides.split_mode ?? "paragraph",
        text: overrides.text ?? "First.\n\nSecond.",
        ...(overrides.title === undefined ? {} : { title: overrides.title }),
        speech,
        text_selection: textSelection,
        visual: category === "static"
          ? { mode: "none" as const }
          : visualSelection,
      }
      : {
        schema_version: 2 as const,
        authoring: { schema_version: 1, narration: true, visual_kind: category === "static" ? "graphic" : category },
        mode: "generate" as const,
        n_scenes: overrides.n_scenes ?? 2,
        text: overrides.text ?? "A short source.",
        ...(overrides.title === undefined ? {} : { title: overrides.title }),
        text_selection: textSelection,
        visual: category === "static"
          ? {
            max_prompt_words: 4,
            min_prompt_words: 2,
            mode: "none" as const,
          }
          : {
            ...visualSelection,
            max_prompt_words: 4,
            min_prompt_words: 2,
          },
        speech,
      },
    { defaultTemplate: template },
  );
  const unused = async (): Promise<never> => {
    throw new Error("Unexpected future-stage service call");
  };
  const assets: StandardAssetPort = {
    cancelWorkflow: async () => undefined,
    collectWorkflow: unused,
    generateImage: unused,
    generateVideo: unused,
    publishStatic: unused,
    render: unused,
    submitWorkflow: unused,
    synthesizeSpeech: unused,
  };
  const capabilities: StandardCapabilityPort = { resolve: unused };
  const content: StandardContentPort = {
    async narrations(request) {
      calls.narrations.push(request);
      return overrides.generatedNarrations === undefined
        ? ["Generated first.", "Generated second.", "Ignored extra."]
        : overrides.generatedNarrations;
    },
    async title(request) {
      calls.title.push(request);
      return overrides.generatedTitle === undefined
        ? " Generated title "
        : overrides.generatedTitle;
    },
    async visualPrompts(request) {
      calls.visualPrompts.push(request);
      return overrides.generatedVisualPrompts === undefined
        ? ["first visual", "second visual"]
        : overrides.generatedVisualPrompts;
    },
  };
  const media: StandardMediaPort = {
    concat: unused,
    mixBgm: unused,
    probe: unused,
    segment: unused,
  };
  const persistence: StandardPersistencePort = {
    saveMetadata: async () => undefined,
    saveStoryboard: async () => undefined,
  };
  const templates: StandardTemplatePort = {
    async describe(bundle) {
      calls.template.push(bundle);
      return {
        bundle,
        canvas: { height: 1920, width: 1080 },
        category,
        compatible_resource_fields: ["reference_audio"],
        default_parameters: { overlay: "frames/overlay.png" },
        frame_template: "template.1080x1920.default",
        media_workflow: category === "static" ? null : `workflow.${category}.default`,
        visual_prompt_prefix: overrides.visual_prefix ?? "Cinematic: ",
      };
    },
  };
  const workspace: StandardWorkspacePort = {
    async prepare(id) {
      calls.workspace.push(id);
    },
  };
  const services: StandardServices = {
    assets,
    capabilities,
    clock: fixedClock,
    content,
    media,
    persistence,
    templates,
    workspace,
  };
  const runtime: StandardPlanningRuntime = { clock: fixedClock, taskId };
  return { calls, input, runtime, services };
}

async function runPlanningStages(fixture: ReturnType<typeof planningFixture>) {
  let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
  context = await generateContent(context, fixture.services, signal);
  context = await determineTitle(context, fixture.services, signal);
  context = await planVisuals(context, fixture.services, signal);
  return initializeStoryboard(context, fixture.runtime);
}

async function expectFrozenWorkflowFailure(
  execution: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await execution;
    throw new Error("Expected a frozen workflow failure");
  } catch (error) {
    expect(error).toEqual({
      code: "WORKFLOW_FAILED",
      message,
      retryable: false,
    });
    expect(Object.isFrozen(error)).toBe(true);
  }
}

describe("Standard planning stages", () => {
  it.each([
    ["paragraph", " first \n\n second ", [" first ", " second "]],
    ["line", " first \n\n second ", ["first", "second"]],
    ["sentence", "First.  第二句！ Last", ["First.", "第二句！", "Last"]],
  ] as const)("builds fixed %s narrations without text generation", async (splitMode, text, expected) => {
    const fixture = planningFixture({ mode: "fixed", split_mode: splitMode, template_category: "static", text });
    const context = await runPlanningStages(fixture);
    expect(context.narrations).toEqual(expected);
    expect(fixture.calls.narrations).toEqual([]);
  });

  it("uses supplied title, skips static visual generation, and builds indexed frames", async () => {
    const fixture = planningFixture({
      n_scenes: 2,
      title: "Supplied title",
      template_category: "static",
    });
    const context = await runPlanningStages(fixture);
    expect(fixture.calls.title).toEqual([]);
    expect(fixture.calls.visualPrompts).toEqual([]);
    expect(context.visual_prompts).toEqual([null, null]);
    expect(context.storyboard?.frames.map(({ index }) => index)).toEqual([0, 1]);
  });

  it("does not use template category to change an explicitly authored graphic shot", async () => {
    const fixture=planningFixture({template_category:"image"});
    const context=await setupEnvironment({...fixture.input,visual:{mode:"none"},authoring:{schema_version:1,narration:true,visual_kind:"graphic"}},fixture.services,signal,fixture.runtime);
    expect(context.input.authoring?.visual_kind).toBe("graphic");expect(context.template_category).toBe("image");
  });

  it("selects exactly n_scenes generated narrations in source order", async () => {
    const fixture = planningFixture({ n_scenes: 2, generatedNarrations: ["One.", "Two.", "Three."] });
    const context = await runPlanningStages(fixture);
    expect(context.narrations).toEqual(["One.", "Two."]);
    expect(fixture.calls.narrations).toEqual([{
      task_id: taskId,
      max_words: 20,
      min_words: 5,
      n_scenes: 2,
      selection: textSelection,
      source_text: "A short source.",
    }]);
  });

  it("rejects too few or blank generated narrations as a stable frozen workflow failure", async () => {
    for (const generatedNarrations of [["Only one."], ["One.", " \n "]] as const) {
      const fixture = planningFixture({ n_scenes: 2, generatedNarrations });
      const setup = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
      await expectFrozenWorkflowFailure(
        generateContent(setup, fixture.services, signal),
        "Narration planning failed",
      );
    }
  });

  it("uses characterized and automatic title strategies and limits generated Unicode titles", async () => {
    const fixed = planningFixture({ mode: "fixed", template_category: "static", generatedTitle: "  " + "😀".repeat(16) + "  " });
    const fixedContext = await runPlanningStages(fixed);
    expect(fixed.calls.title).toEqual([{
      task_id: taskId,
      narrations: ["First.", "Second."],
      selection: textSelection,
      source_text: "First.\n\nSecond.",
      strategy: "characterized-llm",
    }]);
    expect(fixedContext.title).toBe("😀".repeat(15));

    const generated = planningFixture({ generatedTitle: "Automatic title" });
    await runPlanningStages(generated);
    expect(generated.calls.title).toEqual([{
      task_id: taskId,
      narrations: ["Generated first.", "Generated second."],
      selection: textSelection,
      source_text: "A short source.",
      strategy: "automatic",
    }]);
  });

  it.each(["image", "video"] as const)("plans exactly one ordered %s prompt per narration", async (template_category) => {
    const fixture = planningFixture({ template_category, n_scenes: 2 });
    const context = await runPlanningStages(fixture);
    expect(fixture.calls.visualPrompts).toEqual([{
      task_id: taskId,
      category: template_category,
      max_words: 4,
      min_words: 2,
      narrations: ["Generated first.", "Generated second."],
      selection: textSelection,
      source_text: "A short source.",
    }]);
    expect(context.visual_prompts).toEqual(["first visual", "second visual"]);
  });

  it("plans a video with default prompt bounds when the normalized request omits them", async () => {
    const prompt = "A cartoon dancer in a bright studio moves left and right with smooth full body steps while the steady camera shows the entire clean stage under soft lighting with clear colors and continuous motion";
    const fixture = planningFixture({
      template_category: "video",
      n_scenes: 1,
      generatedNarrations: ["A dancer moves."],
      generatedVisualPrompts: [prompt],
    });
    let context = await setupEnvironment({
      ...fixture.input,
      authoring: { schema_version: 1, narration: false, visual_kind: "video" },
      speech: null,
      visual: { ...visualSelection, model_id: "video-reviewed" },
    }, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    context = await determineTitle(context, fixture.services, signal);
    context = await planVisuals(context, fixture.services, signal);

    expect(context.visual_prompts).toEqual([prompt]);
    expect(fixture.calls.visualPrompts).toEqual([{
      task_id: taskId,
      category: "video",
      max_words: 60,
      min_words: 30,
      narrations: [""],
      selection: textSelection,
      source_text: "A short source.",
    }]);
  });

  it("keeps authored visual intent aligned with generated shot IDs while preserving spoken narration",async()=>{
    const fixture=planningFixture({n_scenes:4,generatedNarrations:["Spoken first.","Spoken second.","Spoken third.","Spoken fourth."]});
    const requests:Parameters<StandardContentPort["visualPrompts"]>[0][]=[];
    const services:StandardServices={...fixture.services,content:{...fixture.services.content,visualPrompts:async request=>{requests.push(request);return request.narrations.map(()=>"A clear visual");}}};
    const input=createStandardInput({...fixture.input,authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[
      {id:"windmill",visual_kind:"video",visual_intent:"A red windmill turns clockwise as the camera follows its blades."},
      {id:"pond",visual_kind:"image",visual_intent:"A still pond reflects the red windmill."},
      {id:"hills",visual_kind:"video"},
      {id:"retained",visual_kind:"image",source:referenceAudio,visual_intent:"Keep the retained image unchanged."},
    ]}},{defaultTemplate:template});
    const original=structuredClone(input);
    let context=await setupEnvironment(input,services,signal,fixture.runtime);
    context=await generateContent(context,services,signal);context=await determineTitle(context,services,signal);
    const narrations=[...context.narrations];context=await planVisuals(context,services,signal);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({category:"image",narrations:["Spoken second."],visual_intents:[{shot_id:"pond",intent:"A still pond reflects the red windmill."}]});
    expect(requests[1]).toMatchObject({category:"video",narrations:["Spoken first.","Spoken third."],visual_intents:[{shot_id:"windmill",intent:"A red windmill turns clockwise as the camera follows its blades."},{shot_id:"hills",intent:""}]});
    expect(context.narrations).toEqual(narrations);expect(context.visual_prompts).toEqual(["A clear visual","A clear visual","A clear visual",null]);expect(input).toEqual(original);
  });

  it("keeps obsolete template prefixes out of authored provider prompts", async () => {
    const prefixed = planningFixture({ visual_prefix: "Immutable: " });
    const unprefixed = planningFixture({ visual_prefix: "Clean: " });
    expect((await runPlanningStages(prefixed)).visual_prompts).toEqual(["first visual", "second visual"]);
    expect((await runPlanningStages(unprefixed)).visual_prompts).toEqual(["first visual", "second visual"]);
  });

  it("uses the injected timestamp and keeps Storyboard fields task-owned", async () => {
    const fixture = planningFixture({ n_scenes: 2, template_category: "video" });
    const context = await runPlanningStages(fixture);
    expect(context.storyboard).toMatchObject({
      config: {
        api_video_params: { overlay: "frames/overlay.png" },
        media_height: 1920,
        media_width: 1080,
        media_workflow: "workflow.video.default",
        ref_audio: referenceAudio.id,
        task_id: taskId,
      },
      total_duration: 0,
    });
    expect(context.storyboard?.frames[0]).toEqual({
      audio_path: null,
      composed_image_path: null,
      created_at: "2026-07-26T09:10:11.000Z",
      duration: 0,
      image_path: null,
      image_prompt: "first visual",
      index: 0,
      media_type: "video",
      narration: "Generated first.",
      video_path: null,
      video_segment_path: null,
    });
    expect(fixture.calls.workspace).toEqual([taskId]);
    expect(fixture.calls.template).toEqual([template]);
  });

  it("rejects descriptor leakage and re-parses the frozen input with exact template identity", async () => {
    const fixture = planningFixture();
    const setup = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    expect(setup.template).toMatchObject({ bundle: template, category: "image" });
    await expect(setupEnvironment(fixture.input, {
      ...fixture.services,
      templates: {
        async describe() {
          return {
            bundle: template,
            canvas: { height: 1920, width: 1080 },
            category: "image" as const,
            compatible_resource_fields: [],
            default_parameters: { callback: () => undefined },
            frame_template: "template.default",
            media_workflow: "/private/workflow.json",
            visual_prompt_prefix: "prefix",
          };
        },
      } as unknown as StandardServices["templates"],
    }, signal, fixture.runtime)).rejects.toThrow();
  });

  it.each([
    ["credential", { api_key: "must-not-cross" }, "workflow.image.default"],
    ["class instance", { generated_at: new Date() }, "workflow.image.default"],
    ["function", { callback: () => undefined }, "workflow.image.default"],
    ["absolute path", {}, "/private/workflow.json"],
  ])("rejects %s from the Standard template descriptor", async (_label, default_parameters, media_workflow) => {
    const fixture = planningFixture();
    await expect(setupEnvironment(fixture.input, {
      ...fixture.services,
      templates: {
        async describe() {
          return {
            bundle: template,
            canvas: { height: 1920, width: 1080 },
            category: "image" as const,
            compatible_resource_fields: [],
            default_parameters,
            frame_template: "template.default",
            media_workflow,
            visual_prompt_prefix: "prefix",
          };
        },
      } as unknown as StandardServices["templates"],
    }, signal, fixture.runtime)).rejects.toThrow();
  });

  it("correlates the setup descriptor and category with the exact input template", async () => {
    const fixture = planningFixture();
    const setup = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    const descriptor = setup.template!;

    expect(() => standardContextSchema.parse({
      ...setup,
      template: { ...descriptor, bundle: alternateTemplate },
    })).toThrow();
    expect(() => standardContextSchema.parse({
      ...setup,
      template_category: "video",
    })).toThrow();
    expect(() => standardContextSchema.parse({
      ...setup,
      template: null,
      template_category: "image",
    })).toThrow();

    await expectFrozenWorkflowFailure(
      setupEnvironment(fixture.input, {
        ...fixture.services,
        templates: {
          async describe() {
            return { ...descriptor, bundle: alternateTemplate };
          },
        },
      }, signal, fixture.runtime),
      "Standard planning state is invalid",
    );
  });

  it("rejects every post-setup transition resumed without its descriptor", async () => {
    const fixture = planningFixture({ template_category: "static" });
    const completed = await runPlanningStages(fixture);
    const missing = standardContextSchema.parse({
      ...completed,
      template: null,
      template_category: null,
    });

    await expectFrozenWorkflowFailure(
      generateContent(missing, fixture.services, signal),
      "Standard planning state is invalid",
    );
    await expectFrozenWorkflowFailure(
      determineTitle(missing, fixture.services, signal),
      "Standard planning state is invalid",
    );
    await expectFrozenWorkflowFailure(
      planVisuals(missing, fixture.services, signal),
      "Standard planning state is invalid",
    );
    await expectFrozenWorkflowFailure(
      initializeStoryboard(missing, fixture.runtime),
      "Standard planning state is invalid",
    );

    const { template: _omitted, ...legacyCheckpoint } = completed;
    await expectFrozenWorkflowFailure(
      generateContent(
        legacyCheckpoint as Parameters<typeof generateContent>[0],
        fixture.services,
        signal,
      ),
      "Standard planning state is invalid",
    );
  });

  it.each([
    ["non-array", null],
    ["non-string member", ["One.", 2]],
    ["wrong count", ["Only one."]],
    ["blank", ["One.", " \n "]],
    ["over-bound", ["One.", "x".repeat(100_001)]],
    ["credential", ["One.", "token=must-not-cross"]],
    ["absolute path", ["One.", "open /private/narration.txt"]],
  ])("maps malformed or unsafe narration output to the fixed failure: %s", async (_label, generatedNarrations) => {
    const fixture = planningFixture({ generatedNarrations });
    const setup = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    await expectFrozenWorkflowFailure(
      generateContent(setup, fixture.services, signal),
      "Narration planning failed",
    );
  });

  it.each([
    ["non-string", 42],
    ["blank", " \n "],
    ["over-bound", "x".repeat(201)],
    ["credential", "token=must-not-cross"],
    ["absolute path", "open /private/title.txt"],
  ])("maps malformed or unsafe title output to the fixed failure: %s", async (_label, generatedTitle) => {
    const fixture = planningFixture({ generatedTitle, template_category: "static" });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    await expectFrozenWorkflowFailure(
      determineTitle(context, fixture.services, signal),
      "Title planning failed",
    );
  });

  it("rejects an unsafe supplied title at the title checkpoint", async () => {
    const fixture = planningFixture({
      title: "open /private/supplied-title.txt",
      template_category: "static",
    });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    await expectFrozenWorkflowFailure(
      determineTitle(context, fixture.services, signal),
      "Title planning failed",
    );
  });

  it.each([
    ["non-array", null],
    ["non-string member", ["first visual", 2]],
    ["too few", ["first visual"]],
    ["too many", ["first visual", "second visual", "third visual"]],
    ["blank", ["first visual", " \n "]],
    ["below word bound", ["first visual", "single"]],
    ["over character bound", ["first visual", "x".repeat(20_001)]],
    ["credential", ["first visual", "token=must-not-cross prompt"]],
    ["absolute path", ["first visual", "open /private/prompt.txt"]],
  ])("maps malformed or unsafe visual output to the fixed failure: %s", async (_label, generatedVisualPrompts) => {
    const fixture = planningFixture({ generatedVisualPrompts });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    context = await determineTitle(context, fixture.services, signal);
    await expectFrozenWorkflowFailure(
      planVisuals(context, fixture.services, signal),
      "Visual prompt planning failed",
    );
  });

  it("counts CJK characters as lexical units for visual prompt bounds", async () => {
    const fixture = planningFixture({
      generatedVisualPrompts: ["白兔闻花", "抱着萝卜"],
    });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    context = await determineTitle(context, fixture.services, signal);
    context = await planVisuals(context, fixture.services, signal);

    expect(context.visual_prompts).toEqual([
      "白兔闻花",
      "抱着萝卜",
    ]);
  });

  it("clips overlong generated visual prompts to the configured lexical bound", async () => {
    const fixture = planningFixture({
      generatedVisualPrompts: [
        "白兔闻花，快乐奔跑",
        "抱着萝卜，穿过草地",
      ],
    });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    context = await determineTitle(context, fixture.services, signal);
    context = await planVisuals(context, fixture.services, signal);

    expect(context.visual_prompts).toEqual([
      "白兔闻花",
      "抱着萝卜",
    ]);
  });

  it("preserves ordinary Basic/Bearer prose and ordinary web URLs at every checkpoint", async () => {
    const fixture = planningFixture({
      generatedNarrations: ["Basic introduction", "Bearer instrument"],
      generatedTitle: "Basic Bearer prose",
      generatedVisualPrompts: [
        "visit https://example.test",
        "watch wss://example.test",
      ],
    });
    let context = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
    context = await generateContent(context, fixture.services, signal);
    expect(context.narrations).toEqual(["Basic introduction", "Bearer instrument"]);
    context = await determineTitle(context, fixture.services, signal);
    expect(context.title).toBe("Basic Bearer pr");
    context = await planVisuals(context, fixture.services, signal);
    expect(context.visual_prompts).toEqual([
      "visit https://example.test",
      "watch wss://example.test",
    ]);
  });

  it("stores only a validated registered workflow identity for workflow speech", async () => {
    const registered = planningFixture({
      speech_mode: "workflow",
      speech_workflow_id: "workflow.speech.reviewed",
    });
    expect((await runPlanningStages(registered)).storyboard?.config.tts_workflow)
      .toBe("workflow.speech.reviewed");

    expect(() => planningFixture({ speech_mode: "workflow" })).toThrow();

    const pathShaped = planningFixture({
      speech_mode: "workflow",
      speech_workflow_id: "/private/workflow.json",
    });
    await expectFrozenWorkflowFailure(
      runPlanningStages(pathShaped),
      "Standard planning state is invalid",
    );
  });

  it("resolves an exact registry workflow independently of input selection", async () => {
    expectTypeOf<ReturnType<StandardCapabilityPort["resolve"]>>()
      .toEqualTypeOf<Promise<unknown>>();
    const calls: StandardCapabilityResolveRequest[] = [];
    const capabilities: StandardCapabilityPort = {
      async resolve(request) {
        calls.push(parseStandardCapabilityResolveRequest(request));
        return runningHubWorkflowDescriptor;
      },
    };
    const request = parseStandardCapabilityResolveRequest({
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: null,
    });

    const descriptor = parseStandardCapabilityResolution(
      request,
      await capabilities.resolve(request, signal),
    );

    expect(calls).toEqual([{
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: null,
    }]);
    expect(descriptor).toMatchObject({
      execution: "workflow",
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      runninghub_eligible: true,
      supports_cancel: true,
    });
  });

  it("correlates a genuinely local direct capability without a selection", () => {
    const request = {
      media_kind: "audio",
      registry_identity: null,
      selection: null,
    } as const;

    expect(parseStandardCapabilityResolution(request, localDirectDescriptor))
      .toEqual(localDirectDescriptor);
  });

  it("allows the registry result to fill an omitted selection workflow identity", () => {
    const request = {
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: {
        model_id: "video-reviewed",
        profile_id: runningHubWorkflowDescriptor.selection.profile_id,
        provider_id: "runninghub",
      },
    } as const;

    expect(parseStandardCapabilityResolution(request, runningHubWorkflowDescriptor))
      .toEqual(runningHubWorkflowDescriptor);
  });

  it.each([
    ["a null workflow selection", {
      ...runningHubWorkflowDescriptor,
      selection: null,
    }],
    ["a registry and selection mismatch", {
      ...runningHubWorkflowDescriptor,
      registry_identity: "workflow.video.other",
    }],
    ["spoofed RunningHub eligibility", {
      ...nonRunningHubWorkflowDescriptor,
      runninghub_eligible: true,
    }],
  ] as const)("rejects %s in a capability descriptor", (_name, descriptor) => {
    expect(() => parseStandardCapabilityDescriptor(descriptor)).toThrow();
  });

  it("preserves distinct direct provider and adapter identities", () => {
    const descriptor = {
      ...providerDirectDescriptor,
      adapter: { id: "dashscope-media", version: "1.0.0" },
      selection: {
        ...providerDirectDescriptor.selection,
        profile_id: "provider_profile_01k00000000000000000000006",
        provider_id: "dashscope",
      },
    } as const;

    expect(parseStandardCapabilityDescriptor(descriptor)).toEqual(descriptor);
  });

  it("rejects unsafe and contradictory capability resolve identities", () => {
    expect(() => parseStandardCapabilityResolveRequest({
      media_kind: "video",
      registry_identity: "/private/workflow.json",
      selection: null,
    })).toThrow();
    expect(() => parseStandardCapabilityResolveRequest({
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: {
        ...runningHubWorkflowDescriptor.selection,
        workflow_id: "workflow.video.other",
      },
    })).toThrow();
  });

  it.each([
    ["requested workflow A with result B", {
      media_kind: "video",
      registry_identity: "workflow.video.requested",
      selection: null,
    }, {
      ...runningHubWorkflowDescriptor,
      registry_identity: "workflow.video.returned",
      selection: {
        ...runningHubWorkflowDescriptor.selection,
        workflow_id: "workflow.video.returned",
      },
    }],
    ["a requested media kind with a different result kind", {
      media_kind: "image",
      registry_identity: "workflow.video.reviewed",
      selection: null,
    }, runningHubWorkflowDescriptor],
    ["a requested provider with a different result provider", {
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: {
        model_id: "video-reviewed",
        profile_id: runningHubWorkflowDescriptor.selection.profile_id,
        provider_id: "replicate",
      },
    }, runningHubWorkflowDescriptor],
    ["a requested model with a different result model", {
      media_kind: "video",
      registry_identity: "workflow.video.reviewed",
      selection: {
        model_id: "video-other",
        profile_id: runningHubWorkflowDescriptor.selection.profile_id,
        provider_id: "runninghub",
      },
    }, runningHubWorkflowDescriptor],
    ["a direct provider request returning a workflow", {
      media_kind: "video",
      registry_identity: null,
      selection: {
        model_id: "video-reviewed",
        profile_id: runningHubWorkflowDescriptor.selection.profile_id,
        provider_id: "runninghub",
      },
    }, runningHubWorkflowDescriptor],
    ["a null/null request returning a provider capability", {
      media_kind: "image",
      registry_identity: null,
      selection: null,
    }, providerDirectDescriptor],
    ["a null/null request returning a workflow", {
      media_kind: "video",
      registry_identity: null,
      selection: null,
    }, runningHubWorkflowDescriptor],
  ] as const)("rejects resolution pair mismatch: %s", (_name, request, descriptor) => {
    expect(parseStandardCapabilityResolveRequest(request)).toEqual(request);
    expect(parseStandardCapabilityDescriptor(descriptor)).toEqual(descriptor);
    expect(() => parseStandardCapabilityResolution(request, descriptor)).toThrow();
  });
});

it("prepares original style before production effects", async () => {
  const value = planningFixture();
  const calls: string[] = [];
  const services = { ...value.services, composition: {
    prepare: async () => { calls.push("prepare"); throw Error("selected_style_unavailable"); },
    compose: async () => { throw Error("unexpected composition"); },
  }, templates: { describe: async () => { calls.push("template"); throw Error("unexpected template"); } } };
  await expect(setupEnvironment(value.input, services, signal, value.runtime)).rejects.toThrow("selected_style_unavailable");
  expect(calls).toEqual(["prepare"]);
});


it("accepts the actual controlled interactive two-shot response under its unchanged original word bounds",async()=>{
 const {readFile}=await import("node:fs/promises"),{controlledVisualPrompts}=await import("../../../tests/e2e/fixtures/product-entry-pipeline-model.js");
 const original=JSON.parse(await readFile("tests/fixtures/product-entry/interactive01-plan-visuals.json","utf8")),context=standardContextSchema.parse(original.context);
 expect(context.input.visual.min_prompt_words).toBe(30);expect(context.input.authoring?.output).toMatchObject({width:1080,height:1920,duration_frames:180});
 const old=planningFixture({generatedVisualPrompts:original.response});await expectFrozenWorkflowFailure(planVisuals(context,old.services,signal),"Visual prompt planning failed");
 const prompts=controlledVisualPrompts(true),current=planningFixture({generatedVisualPrompts:prompts});
 expect((await planVisuals(context,current.services,signal)).visual_prompts).toEqual(prompts);
 expect(controlledVisualPrompts(false)).toEqual([original.response[0]]);
});

it("plans three explicitly silent shots without a narration model and preserves their visual intent and clock",async()=>{
 const fixture=planningFixture({n_scenes:3,generatedVisualPrompts:["A clear opening visual","A clear middle visual","A clear ending visual"]});
 fixture.services.content.narrations=async()=>{throw Error("silent narration model must not run");};
 const intents=["A red ball bounces in a green park.","Two characters catch the same red ball.","The two characters laugh together."],ids=["opening","catch","ending"];
 const input=createStandardInput({...fixture.input,mode:"generate",n_scenes:3,narration_min_words:0,narration_max_words:0,title:"Silent",speech:null,visual:{...visualSelection,min_prompt_words:0,max_prompt_words:60},authoring:{schema_version:1,narration:false,visual_kind:"video",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:144,duration_tolerance_frames:0},shots:ids.map((id,index)=>({id,visual_kind:"video" as const,duration_frames:48,visual_intent:intents[index]!}))}},{defaultTemplate:alternateTemplate});
 const original=structuredClone(input);let context=await setupEnvironment(input,fixture.services,signal,fixture.runtime);context=await generateContent(context,fixture.services,signal);
 expect(context.narrations).toEqual(["","",""]);expect(fixture.calls.narrations).toEqual([]);context=await determineTitle(context,fixture.services,signal);context=await planVisuals(context,fixture.services,signal);context=await initializeStoryboard(context,fixture.runtime);
 expect(fixture.calls.visualPrompts[0]).toMatchObject({narrations:["","",""],source_text:input.text,visual_intents:ids.map((shot_id,index)=>({shot_id,intent:intents[index]}))});expect(context.storyboard!.frames.map(frame=>frame.narration)).toEqual(["","",""]);
 const {pipelineProductionDraft}=await import("../src/production-phase.js"),draft=pipelineProductionDraft("standard",context);
 expect(draft.narration_requested).toBe(false);expect(draft.shots.map(shot=>({id:shot.id,text:shot.text,narration:shot.narration,duration:shot.duration_frames,intent:shot.visual_intent}))).toEqual(ids.map((id,index)=>({id,text:"",narration:{schema_version:1,parts:[]},duration:48,intent:intents[index]})));expect(input).toEqual(original);
});
it("keeps fixed-mode authored silence separate from the visual source text",async()=>{
 const fixture=planningFixture({mode:"fixed",text:"Visual instructions only. No spoken words."});
 const input=createStandardInput({...fixture.input,mode:"fixed",speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image",shots:[{id:"first",visual_kind:"image",duration_frames:30},{id:"second",visual_kind:"image",duration_frames:30}]}},{defaultTemplate:template});
 const context=await generateContent(await setupEnvironment(input,fixture.services,signal,fixture.runtime),fixture.services,signal);
 expect(context.narrations).toEqual(["",""]);expect(context.input.text).toBe(input.text);expect(fixture.calls.narrations).toEqual([]);
});

it("rejects silent generation beyond compositor capacity before any narration model call",async()=>{
 const fixture=planningFixture({n_scenes:100});let called=false;fixture.services.content.narrations=async()=>{called=true;return ["fake"]};
 const input=createStandardInput({...fixture.input,mode:"generate",n_scenes:100,speech:null,authoring:{schema_version:1,narration:false,visual_kind:"image"}},{defaultTemplate:template});
 await expect(generateContent(await setupEnvironment(input,fixture.services,signal,fixture.runtime),fixture.services,signal)).rejects.toMatchObject({code:"WORKFLOW_FAILED",message:"Authored shot count must match planned content"});expect(called).toBe(false);
});

it("uses three authoritative silent shots when narration scene metadata defaults to five and the title is omitted",async()=>{
 const fixture=planningFixture({generatedTitle:"Silent ball game",generatedVisualPrompts:["A clear opening visual","A clear middle visual","A clear ending visual"]}),ids=["opening","catch","ending"],intents=["The red ball bounces.","The same two characters catch it.","Both characters laugh."];
 fixture.services.content.narrations=async()=>{throw Error("Silent narration model must not run");};
 const input=createStandardInput({schema_version:2,mode:"generate",text:"Visual intent only",text_selection:textSelection,speech:null,visual:{...visualSelection,min_prompt_words:0,max_prompt_words:60},authoring:{schema_version:1,narration:false,visual_kind:"video",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:144,duration_tolerance_frames:0},shots:ids.map((id,index)=>({id,visual_kind:"video" as const,duration_frames:48,visual_intent:intents[index]!}))}},{defaultTemplate:template}),original=structuredClone(input);
 expect(input).toMatchObject({n_scenes:5,narration_min_words:5,narration_max_words:20});expect(input.title).toBeUndefined();
 let context=await generateContent(await setupEnvironment(input,fixture.services,signal,fixture.runtime),fixture.services,signal);expect(context.narrations).toEqual(["","",""]);
 context=await determineTitle(context,fixture.services,signal);context=await planVisuals(context,fixture.services,signal);context=await initializeStoryboard(context,fixture.runtime);
 const {pipelineProductionDraft}=await import("../src/production-phase.js"),draft=pipelineProductionDraft("standard",context);
 expect(fixture.calls.title).toHaveLength(1);expect(fixture.calls.narrations).toEqual([]);expect(context.storyboard!.frames).toHaveLength(3);expect(draft.output.duration_frames).toBe(144);expect(draft.shots.map(row=>[row.id,row.duration_frames,row.visual_intent,row.narration?.parts])).toEqual(ids.map((id,index)=>[id,48,intents[index],[]]));expect(input).toEqual(original);
});

it("admits an authored 186 second film with 18 native dialogue tracks before media calls", async () => {
  const fixture = planningFixture({n_scenes: 18});
  const shots = Array.from({length:18}, (_,index) => ({id:`river_${index}`, visual_kind:"video" as const, duration_frames:310, source_audio:{gain:1,locked:true}}));
  const input=createStandardInput({...fixture.input,mode:"generate",speech:null,authoring:{schema_version:1,narration:false,visual_kind:"video",shots,output:{schema_version:1,width:1920,height:1080,fps:{numerator:30,denominator:1},duration_frames:5580,duration_tolerance_frames:0}}},{defaultTemplate:template});
  const result=await generateContent(await setupEnvironment(input,fixture.services,signal,fixture.runtime),fixture.services,signal);
  expect(result.narrations).toEqual(shots.map(()=>""));
  expect(fixture.calls.narrations).toEqual([]);
});
