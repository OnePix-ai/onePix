import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  createDigitalHumanInput,
  digitalHumanDraftInputSchema,
  digitalHumanInputSchema,
  draftSpeechSchema,
  normalizeSpeechInput,
  normalizedSpeechSchema,

} from "@onepix/application";
import {  resourceRefSchema } from "@onepix/domain";

const taskId = "task_digital_human";
const textSelection = {
  model_id: "qwen-max",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "dashscope",
};
const speechSelection = {
  model_id: "speech-runtime",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "speech-provider",
};
const presenterSelection = {
  model_id: "wan2.7-image",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "dashscope",
};
const videoSelection = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "dashscope",
};

function resource(index: number, owner = taskId) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: owner,
  });
}

const character = resource(1);
const product = resource(2);

function exactCustomDraft() {
  return {
    character,
    mode: "custom" as const,
    schema_version: 2 as const,
    script: "Narration",
    speech: { mode: "direct" as const, selection: speechSelection },
    text_selection: textSelection,
    video: { selection: videoSelection },
  };
}

describe("Digital Human application contracts", () => {
  it("creates only V2 tasks with exact text, speech, presenter, and video selections", () => {
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      presenter: { selection: presenterSelection },
      product,
      product_name: "Camera",
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      video: { selection: videoSelection },
    });

    expect(input).toMatchObject({
      presenter: { selection: presenterSelection },
      schema_version: 2,
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      video: { selection: videoSelection },
    });
  });

  it("normalizes custom narration while preserving every exact selection", () => {
    const input = createDigitalHumanInput({
      ...exactCustomDraft(),
      script: "  Keep the supplied narration exactly.  ",
    });

    expect(input).toEqual({
      character,
      mode: "custom",
      schema_version: 2,
      script: "Keep the supplied narration exactly.",
      speech: {
        mode: "direct",
        reference_audio: null,
        selection: speechSelection,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      text_selection: textSelection,
      user_direction: "",
      video: { parameters: {}, selection: videoSelection },
    });
    expect(digitalHumanInputSchema.parse(input)).toEqual(input);
  });

  it("keeps supplied product narration ahead of a normalized product name", () => {
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      presenter: { selection: presenterSelection },
      product,
      product_name: "  onePix Camera  ",
      schema_version: 2,
      script: "  Use this exact promotion.  ",
      speech: { mode: "direct", selection: speechSelection },
      text_selection: textSelection,
      user_direction: "  Face the camera.  ",
      video: { selection: videoSelection },
    });

    expect(input).toMatchObject({
      mode: "product",
      presenter: { parameters: {}, selection: presenterSelection },
      product_name: "onePix Camera",
      script: "Use this exact promotion.",
      user_direction: "Face the camera.",
    });
  });

  it("accepts exact workflow selections and safe capability parameters", () => {
    const presenterWorkflow = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000004",
      provider_id: "runninghub",
      workflow_id: "digital-customize",
    };
    const speechWorkflow = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000005",
      provider_id: "comfyui.local",
      workflow_id: "tts-index2",
    };
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      presenter: {
        parameters: { prompt_extend: false, watermark: false },
        selection: presenterWorkflow,
      },
      product,
      product_name: "Coffee maker",
      schema_version: 2,
      speech: {
        mode: "workflow",
        reference_audio: resource(3),
        selection: speechWorkflow,
        speed: 0.8,
        voice_id: "reference",
      },
      text_selection: textSelection,
      video: {
        parameters: { duration: 10, resolution: "1080P" },
        selection: videoSelection,
      },
    });

    expect(input).toMatchObject({
      presenter: { selection: presenterWorkflow },
      speech: { mode: "workflow", selection: speechWorkflow },
      video: { parameters: { duration: 10, resolution: "1080P" } },
    });
  });

  it("rejects V1, missing exact selections, and mixed selection shapes", () => {
    const base = exactCustomDraft();
    for (const value of [
      { ...base, schema_version: 1 },
      { ...base, text_selection: undefined },
      { ...base, speech: undefined },
      { ...base, video: undefined },
      {
        ...base,
        text_selection: {
          model_id: textSelection.model_id,
          provider_id: textSelection.provider_id,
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
    ]) {
      expect(digitalHumanDraftInputSchema.safeParse(value).success).toBe(false);
    }
  });

  it("rejects absent product intent, duplicate roles, and cross-task resources", () => {
    const foreign = resource(9, "task_foreign");
    const validProduct = {
      character,
      mode: "product" as const,
      presenter: { selection: presenterSelection },
      product,
      product_name: "Product",
      schema_version: 2 as const,
      speech: { mode: "direct" as const, selection: speechSelection },
      text_selection: textSelection,
      video: { selection: videoSelection },
    };

    for (const value of [
      { ...validProduct, product_name: "   " },
      { ...validProduct, product: character },
      { ...validProduct, product: foreign },
      {
        ...exactCustomDraft(),
        speech: {
          mode: "direct",
          reference_audio: foreign,
          selection: speechSelection,
        },
      },
    ]) {
      expect(() => createDigitalHumanInput(value)).toThrow(ZodError);
    }
  });

  it("rejects unknown keys, empty custom text, unsafe parameters, and oversized text", () => {
    const base = exactCustomDraft();
    for (const value of [
      { ...base, output_path: "/tmp/final.mp4" },
      { ...base, script: "   " },
      { ...base, script: "x".repeat(20_001) },
      { ...base, user_direction: "x".repeat(2_001) },
      { ...base, video: { parameters: { api_key: "must-not-cross" }, selection: videoSelection } },
    ]) {
      expect(() => digitalHumanDraftInputSchema.parse(value)).toThrow(ZodError);
    }
  });

  it("copies and deeply freezes normalized role and provider input", () => {
    const draft = {
      character: { ...character },
      mode: "product" as const,
      presenter: {
        parameters: { watermark: false },
        selection: { ...presenterSelection },
      },
      product: { ...product },
      product_name: "Camera",
      schema_version: 2 as const,
      speech: { mode: "direct" as const, selection: { ...speechSelection } },
      text_selection: { ...textSelection },
      video: {
        parameters: { duration: 5 },
        selection: { ...videoSelection },
      },
    };
    const input = createDigitalHumanInput(draft);

    draft.product_name = "Mutated";
    draft.presenter.parameters.watermark = true;
    draft.text_selection.model_id = "mutated";
    draft.video.parameters.duration = 10;

    expect(input).toMatchObject({
      product_name: "Camera",
      presenter: { parameters: { watermark: false } },
      text_selection: textSelection,
      video: { parameters: { duration: 5 } },
    });
    expect(input.mode).toBe("product");
    if (input.mode !== "product") throw new Error("Expected product input");
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.character)).toBe(true);
    expect(Object.isFrozen(input.product)).toBe(true);
    expect(Object.isFrozen(input.presenter.parameters)).toBe(true);
    expect(Object.isFrozen(input.speech.selection)).toBe(true);
    expect(Object.isFrozen(input.text_selection)).toBe(true);
    expect(Object.isFrozen(input.video.selection)).toBe(true);
  });
});

describe("shared speech input", () => {
  it("requires and preserves an exact direct or workflow selection", () => {
    const direct = draftSpeechSchema.parse({
      mode: "direct",
      selection: speechSelection,
    });
    expect(normalizeSpeechInput(direct)).toEqual({
      mode: "direct",
      reference_audio: null,
      selection: speechSelection,
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    });
    const workflow = draftSpeechSchema.parse({
      mode: "workflow",
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000006",
        provider_id: "runninghub",
        workflow_id: "tts-index2",
      },
      speed: 2,
      voice_id: "custom",
    });
    expect(normalizedSpeechSchema.parse(normalizeSpeechInput(workflow))).toEqual({
      mode: "workflow",
      reference_audio: null,
      selection: workflow.selection,
      speed: 2,
      voice_id: "custom",
    });
  });
});
