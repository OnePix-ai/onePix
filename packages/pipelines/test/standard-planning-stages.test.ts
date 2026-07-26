import { describe, expect, it } from "vitest";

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
  planVisuals,
  setupEnvironment,
  type StandardPlanningRuntime,
  type StandardServices,
} from "../src/index.js";

const taskId = "task_standard";
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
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

type FixtureOverrides = {
  readonly mode?: "fixed" | "generate";
  readonly n_scenes?: number;
  readonly split_mode?: "paragraph" | "line" | "sentence";
  readonly template_category?: "static" | "image" | "video";
  readonly text?: string;
  readonly title?: string;
  readonly visual_prefix?: string;
  readonly generatedNarrations?: readonly string[];
  readonly generatedTitle?: string;
  readonly generatedVisualPrompts?: readonly string[];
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
  const input = createStandardInput(
    overrides.mode === "fixed"
      ? {
        schema_version: 1 as const,
        mode: "fixed" as const,
        split_mode: overrides.split_mode ?? "paragraph",
        text: overrides.text ?? "First.\n\nSecond.",
        ...(overrides.title === undefined ? {} : { title: overrides.title }),
        speech: { mode: "local" as const, reference_audio: referenceAudio },
      }
      : {
        schema_version: 1 as const,
        mode: "generate" as const,
        n_scenes: overrides.n_scenes ?? 2,
        text: overrides.text ?? "A short source.",
        ...(overrides.title === undefined ? {} : { title: overrides.title }),
        visual: { max_prompt_words: 4, min_prompt_words: 2 },
        speech: { mode: "local" as const, reference_audio: referenceAudio },
      },
    { defaultTemplate: template },
  );
  const services: StandardServices = {
    assets: {} as StandardServices["assets"],
    content: {
      async narrations(request) {
        calls.narrations.push(request);
        return overrides.generatedNarrations ?? ["Generated first.", "Generated second.", "Ignored extra."];
      },
      async title(request) {
        calls.title.push(request);
        return overrides.generatedTitle ?? " Generated title ";
      },
      async visualPrompts(request) {
        calls.visualPrompts.push(request);
        return overrides.generatedVisualPrompts ?? ["first visual", "second visual"];
      },
    },
    media: {} as StandardServices["media"],
    persistence: {} as StandardServices["persistence"],
    templates: {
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
    },
    workspace: {
      async prepare(id) {
        calls.workspace.push(id);
      },
    },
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

  it("selects exactly n_scenes generated narrations in source order", async () => {
    const fixture = planningFixture({ n_scenes: 2, generatedNarrations: ["One.", "Two.", "Three."] });
    const context = await runPlanningStages(fixture);
    expect(context.narrations).toEqual(["One.", "Two."]);
    expect(fixture.calls.narrations).toEqual([{
      max_words: 20,
      min_words: 5,
      n_scenes: 2,
      source_text: "A short source.",
    }]);
  });

  it("rejects too few or blank generated narrations as a stable frozen workflow failure", async () => {
    for (const generatedNarrations of [["Only one."], ["One.", " \n "]] as const) {
      const fixture = planningFixture({ n_scenes: 2, generatedNarrations });
      const setup = await setupEnvironment(fixture.input, fixture.services, signal, fixture.runtime);
      try {
        await generateContent(setup, fixture.services, signal);
        throw new Error("Expected narration planning to fail");
      } catch (error) {
        expect(error).toEqual({
          code: "WORKFLOW_FAILED",
          message: "Narration planning failed",
          retryable: false,
        });
        expect(Object.isFrozen(error)).toBe(true);
      }
    }
  });

  it("uses characterized and automatic title strategies and limits generated Unicode titles", async () => {
    const fixed = planningFixture({ mode: "fixed", template_category: "static", generatedTitle: "  " + "😀".repeat(16) + "  " });
    const fixedContext = await runPlanningStages(fixed);
    expect(fixed.calls.title).toEqual([{
      narrations: ["First.", "Second."],
      source_text: "First.\n\nSecond.",
      strategy: "characterized-llm",
    }]);
    expect(fixedContext.title).toBe("😀".repeat(15));

    const generated = planningFixture({ generatedTitle: "Automatic title" });
    await runPlanningStages(generated);
    expect(generated.calls.title).toEqual([{
      narrations: ["Generated first.", "Generated second."],
      source_text: "A short source.",
      strategy: "automatic",
    }]);
  });

  it.each(["image", "video"] as const)("plans exactly one ordered %s prompt per narration", async (template_category) => {
    const fixture = planningFixture({ template_category, n_scenes: 2 });
    const context = await runPlanningStages(fixture);
    expect(fixture.calls.visualPrompts).toEqual([{
      category: template_category,
      max_words: 4,
      min_words: 2,
      narrations: ["Generated first.", "Generated second."],
      source_text: "A short source.",
    }]);
    expect(context.visual_prompts).toEqual(["Cinematic: first visual", "Cinematic: second visual"]);
  });

  it("applies a descriptor prompt prefix without mutating future planning", async () => {
    const prefixed = planningFixture({ visual_prefix: "Immutable: " });
    const unprefixed = planningFixture({ visual_prefix: "Clean: " });
    expect((await runPlanningStages(prefixed)).visual_prompts).toEqual(["Immutable: first visual", "Immutable: second visual"]);
    expect((await runPlanningStages(unprefixed)).visual_prompts).toEqual(["Clean: first visual", "Clean: second visual"]);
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
      image_prompt: "Cinematic: first visual",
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
    expect(() => setupEnvironment(fixture.input, {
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
});
