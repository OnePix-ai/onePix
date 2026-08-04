import { describe, expect, it } from "vitest";

import {
  createStandardInput,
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

describe("Standard Application contracts", () => {
  it("normalizes fixed defaults without accepting blank text or raw paths", () => {
    const input = createStandardInput({
      schema_version: 1,
      mode: "fixed",
      text: "First.\nSecond.",
    }, {
      defaultTemplate: reviewedImageDefaultRef,
    });

    expect(input).toMatchObject({
      mode: "fixed",
      split_mode: "paragraph",
      speech: {
        mode: "local",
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
    expect(standardDraftInputSchema.parse({
      schema_version: 1,
      mode: "generate",
      text: exactText,
      title: "t".repeat(200),
      n_scenes: 100,
      speech: { mode: "local", speed: 0.5 },
      visual: {
        model_id: "flux-1-dev",
        provider_id: "runninghub",
        min_prompt_words: 30,
        max_prompt_words: 30,
      },
      execution: { runninghub_concurrency: 8 },
      video_fps: 120,
    })).toMatchObject({ text: exactText, title: "t".repeat(200) });

    for (const invalid of [
      { ...standardDraftInputSchema.parse({ schema_version: 1, mode: "fixed", text: "x" }), text: exactText + "b" },
      { schema_version: 1, mode: "generate", text: "x", title: "t".repeat(201) },
      { schema_version: 1, mode: "generate", text: "x", speech: { mode: "local", speed: 0.49 } },
      { schema_version: 1, mode: "generate", text: "x", speech: { mode: "local", speed: 2.01 } },
      { schema_version: 1, mode: "generate", text: "x", video_fps: 0 },
      { schema_version: 1, mode: "generate", text: "x", video_fps: 121 },
      { schema_version: 1, mode: "generate", text: "x", execution: { runninghub_concurrency: 0 } },
      { schema_version: 1, mode: "generate", text: "x", execution: { runninghub_concurrency: 9 } },
      { schema_version: 1, mode: "generate", text: "x", n_scenes: 0 },
      { schema_version: 1, mode: "generate", text: "x", n_scenes: 101 },
      {
        schema_version: 1,
        mode: "generate",
        text: "x",
        visual: {
          model_id: "flux-1-dev",
          provider_id: "runninghub",
          min_prompt_words: 61,
          max_prompt_words: 60,
        },
      },
    ]) {
      expect(() => standardDraftInputSchema.parse(invalid)).toThrow();
    }
  });

  it("uses exact BGM defaults and snapshots deeply frozen normalized input", () => {
    const draft = {
      schema_version: 1 as const,
      mode: "generate" as const,
      text: "A brief story.",
      bgm: { music: { ...musicRef } },
      visual: { model_id: "flux-1-dev", provider_id: "runninghub" },
    };
    const normalized = createStandardInput(draft, { defaultTemplate: reviewedImageDefaultRef });
    draft.text = "Mutated after normalization.";
    draft.bgm.music.id = "res_zzzzzzzzzzzzzzzzzzzzzzzzzz";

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

    const noMusic = createStandardInput({
      schema_version: 1,
      mode: "fixed",
      text: "No music.",
    }, { defaultTemplate: reviewedImageDefaultRef });
    expect(noMusic.bgm).toEqual({ mode: "none", music: null, volume: 0 });
  });

  it("exports a strict generate configuration for Batch", () => {
    expect(standardGenerateConfigurationSchema.parse({
      n_scenes: 1,
      narration_max_words: 20,
      narration_min_words: 5,
      visual: {
        model_id: "flux-1-dev",
        provider_id: "runninghub",
        min_prompt_words: 30,
        max_prompt_words: 60,
      },
    })).toMatchObject({ n_scenes: 1 });
    expect(() => standardGenerateConfigurationSchema.parse({
      n_scenes: 1,
      narration_max_words: 4,
      narration_min_words: 5,
      visual: { model_id: "flux-1-dev", provider_id: "runninghub" },
    })).toThrow();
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
    expect(createStandardInput({
      schema_version: 1,
      mode: "fixed",
      text: "Safe parameters.",
      template_params: templateParams,
    }, { defaultTemplate: reviewedImageDefaultRef }).template_params).toEqual(templateParams);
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
    expect(() => standardDraftInputSchema.parse({
      schema_version: 1,
      mode: "fixed",
      text: "Unsafe parameters.",
      template_params: templateParams,
    })).toThrow();
    const normalized = createStandardInput({
      schema_version: 1,
      mode: "fixed",
      text: "Unsafe normalized parameters.",
    }, { defaultTemplate: reviewedImageDefaultRef });
    expect(() => standardInputSchema.parse({
      ...normalized,
      template_params: templateParams,
    })).toThrow();
  });
});
