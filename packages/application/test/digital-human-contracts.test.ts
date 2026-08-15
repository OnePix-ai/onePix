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
import { resourceRefSchema } from "@onepix/domain";

const taskId = "task_digital_human";
const defaultPresenter = {
  model_id: "wan2.7-image",
  provider_id: "dashscope",
};
const defaultVideo = {
  model_id: "wan2.7-r2v-2026-06-12",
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

describe("Digital Human application contracts", () => {
  it("normalizes custom narration with shared speech and video defaults", () => {
    const input = createDigitalHumanInput({
      character,
      mode: "custom",
      schema_version: 1,
      script: "  Keep the supplied narration exactly.  ",
    }, { defaultPresenter, defaultVideo });

    expect(input).toEqual({
      character,
      mode: "custom",
      schema_version: 1,
      script: "Keep the supplied narration exactly.",
      speech: {
        mode: "local",
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
      user_direction: "",
      video: { parameters: {}, selection: defaultVideo },
    });
    expect(digitalHumanInputSchema.parse(input)).toEqual(input);
  });

  it("keeps supplied product narration ahead of a normalized product name", () => {
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      product,
      product_name: "  OnePix Camera  ",
      schema_version: 1,
      script: "  Use this exact promotion.  ",
      user_direction: "  Face the camera.  ",
    }, { defaultPresenter, defaultVideo });

    expect(input).toMatchObject({
      mode: "product",
      presenter: { parameters: {}, selection: defaultPresenter },
      product_name: "OnePix Camera",
      script: "Use this exact promotion.",
      user_direction: "Face the camera.",
    });
  });

  it("accepts product-name-only input and explicit safe capability settings", () => {
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      presenter: {
        parameters: { prompt_extend: false, watermark: false },
        selection: {
          model_id: "workflow-runtime",
          provider_id: "runninghub",
          workflow_id: "digital-customize",
        },
      },
      product,
      product_name: "Coffee maker",
      schema_version: 1,
      speech: {
        mode: "workflow",
        reference_audio: resource(3),
        selection: {
          model_id: "workflow-runtime",
          provider_id: "comfyui.local",
          workflow_id: "tts-index2",
        },
        speed: 0.8,
        voice_id: "reference",
      },
      video: {
        parameters: { duration: 10, resolution: "1080P" },
        selection: defaultVideo,
      },
    }, { defaultPresenter, defaultVideo });

    expect(input).toMatchObject({
      mode: "product",
      product_name: "Coffee maker",
      script: "",
      speech: {
        mode: "workflow",
        reference_audio: resource(3),
        speed: 0.8,
        voice_id: "reference",
      },
      video: { parameters: { duration: 10, resolution: "1080P" } },
    });
  });

  it("rejects absent product intent, duplicate roles, and cross-task resources", () => {
    const foreign = resource(9, "task_foreign");
    const validProduct = {
      character,
      mode: "product" as const,
      product,
      product_name: "Product",
      schema_version: 1 as const,
    };

    for (const value of [
      { ...validProduct, product_name: "   " },
      { ...validProduct, product: character },
      { ...validProduct, product: foreign },
      {
        character,
        mode: "custom",
        schema_version: 1,
        script: "Narration",
        speech: { mode: "local", reference_audio: foreign },
      },
    ]) {
      expect(() => createDigitalHumanInput(
        value,
        { defaultPresenter, defaultVideo },
      )).toThrow(ZodError);
    }
  });

  it("rejects unknown keys, empty custom text, unsafe parameters, and oversized text", () => {
    const base = {
      character,
      mode: "custom" as const,
      schema_version: 1 as const,
      script: "Narration",
    };

    for (const value of [
      { ...base, output_path: "/tmp/final.mp4" },
      { ...base, script: "   " },
      { ...base, script: "x".repeat(20_001) },
      { ...base, user_direction: "x".repeat(2_001) },
      {
        ...base,
        video: {
          parameters: { api_key: "must-not-cross" },
          selection: defaultVideo,
        },
      },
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
        selection: { ...defaultPresenter },
      },
      product: { ...product },
      product_name: "Camera",
      schema_version: 1 as const,
      video: {
        parameters: { duration: 5 },
        selection: { ...defaultVideo },
      },
    };
    const input = createDigitalHumanInput(
      draft,
      { defaultPresenter, defaultVideo },
    );

    draft.product_name = "Mutated";
    draft.presenter.parameters.watermark = true;
    draft.video.parameters.duration = 10;

    expect(input).toMatchObject({
      product_name: "Camera",
      presenter: { parameters: { watermark: false } },
      video: { parameters: { duration: 5 } },
    });
    expect(input.mode).toBe("product");
    if (input.mode !== "product") throw new Error("Expected product input");
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.character)).toBe(true);
    expect(Object.isFrozen(input.product)).toBe(true);
    expect(Object.isFrozen(input.presenter)).toBe(true);
    expect(Object.isFrozen(input.presenter.parameters)).toBe(true);
    expect(Object.isFrozen(input.video.selection)).toBe(true);
  });
});

describe("shared speech input", () => {
  it("requires and preserves an exact direct or workflow selection", () => {
    const direct = draftSpeechSchema.parse({
      mode: "direct",
      selection: {
        model_id: "speech-runtime",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "speech-provider",
      },
    });
    expect(normalizeSpeechInput(direct)).toEqual({
      mode: "direct",
      reference_audio: null,
      selection: direct.selection,
      speed: 1.2,
      voice_id: "zh-CN-YunjianNeural",
    });
    const workflow = draftSpeechSchema.parse({
      mode: "workflow",
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "runninghub",
        workflow_id: "tts-index2",
      },
      speed: 2,
      voice_id: "custom",
    });
    expect(normalizedSpeechSchema.parse(normalizeSpeechInput(workflow))).toEqual({
      mode: "workflow",
      reference_audio: null,
      selection: {
        model_id: "workflow-runtime",
        profile_id: "provider_profile_01j00000000000000000000001",
        provider_id: "runninghub",
        workflow_id: "tts-index2",
      },
      speed: 2,
      voice_id: "custom",
    });
  });
});
