import {
  createImageToVideoInput,
  imageToVideoDraftInputSchema,
  imageToVideoInputSchema,
  recoverImageToVideoInputV1,
} from "@onepix/application";
import { providerProfileIdSchema, resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

const taskId = "task_image_to_video";
const selection = {
  model_id: "wan2.7-i2v-2026-04-25",
  profile_id: "provider_profile_01j00000000000000000000000",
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

const firstImage = resource(1);
const ignoredImage = resource(2);

describe("Image-to-Video application contracts", () => {
  it("creates only V2 tasks with one exact visual selection", () => {
    const input = createImageToVideoInput({
      images: [firstImage],
      prompt: "Move",
      schema_version: 2,
      selection,
    });

    expect(input.schema_version).toBe(2);
    expect(input.selection).toEqual(selection);
  });

  it("normalizes prompt and fixed nominal dimensions without changing image order", () => {
    const input = createImageToVideoInput({
      images: [firstImage, ignoredImage],
      parameters: {},
      prompt: "  Slow camera push-in  ",
      schema_version: 2,
      selection,
    });

    expect(input).toEqual({
      height: 720,
      images: [firstImage, ignoredImage],
      parameters: {},
      prompt: "Slow camera push-in",
      schema_version: 2,
      selection,
      width: 1_280,
    });
    expect(imageToVideoInputSchema.parse(input)).toEqual(input);
  });

  it("accepts one through sixteen ordered images and an exact workflow selection", () => {
    const images = Array.from({ length: 16 }, (_, index) => resource(index + 10));
    const workflowSelection = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "runninghub",
      workflow_id: "i2v-ltx2",
    };

    const input = createImageToVideoInput({
      images,
      parameters: { duration_seconds: 5 },
      prompt: "Animate the first frame",
      schema_version: 2,
      selection: workflowSelection,
    });

    expect(input.images).toEqual(images);
    expect(input.selection).toEqual(workflowSelection);
    expect(input.parameters).toEqual({ duration_seconds: 5 });
  });

  it("rejects V1 and mixed legacy/exact selection shapes", () => {
    const base = {
      images: [firstImage],
      prompt: "Move",
      schema_version: 2 as const,
      selection,
    };
    for (const value of [
      { ...base, schema_version: 1 },
      {
        ...base,
        selection: {
          model_id: selection.model_id,
          provider_id: selection.provider_id,
        },
      },
      { ...base, selection: { ...selection, extra: true } },
    ]) {
      expect(imageToVideoDraftInputSchema.safeParse(value).success).toBe(false);
    }
  });

  it("rejects invalid image lists and non-distinct resource IDs", () => {
    const seventeen = Array.from({ length: 17 }, (_, index) => resource(index + 30));
    const duplicateId = { ...ignoredImage, id: firstImage.id };
    const base = {
      parameters: {},
      prompt: "Move",
      schema_version: 2 as const,
      selection,
    };

    for (const images of [[], seventeen, [firstImage, duplicateId]]) {
      expect(() => createImageToVideoInput({ ...base, images })).toThrow(ZodError);
    }
  });

  it("rejects cross-task images, unknown keys, unsafe parameters, and bad selections", () => {
    const base = {
      images: [firstImage],
      prompt: "Move",
      schema_version: 2 as const,
      selection,
    };

    for (const value of [
      { ...base, images: [firstImage, resource(99, "task_foreign")] },
      { ...base, output_path: "/tmp/final.mp4" },
      { ...base, parameters: { api_key: "must-not-cross" } },
      { ...base, selection: { ...selection, provider_id: "INVALID" } },
    ]) {
      expect(() => imageToVideoDraftInputSchema.parse(value)).toThrow(ZodError);
    }
  });

  it("requires a trimmed non-empty prompt of at most 20,000 code points", () => {
    const base = {
      images: [firstImage],
      schema_version: 2 as const,
      selection,
    };

    expect(createImageToVideoInput({ ...base, prompt: "x".repeat(20_000) }).prompt)
      .toHaveLength(20_000);
    for (const prompt of ["", "   ", "x".repeat(20_001)]) {
      expect(() => createImageToVideoInput({ ...base, prompt })).toThrow(ZodError);
    }
  });

  it("copies and deeply freezes the normalized request", () => {
    const draft = {
      images: [{ ...firstImage }, { ...ignoredImage }],
      parameters: { duration_seconds: 5, nested: { watermark: false } },
      prompt: "Move",
      schema_version: 2 as const,
      selection: { ...selection },
    };

    const input = createImageToVideoInput(draft);
    draft.images.reverse();
    draft.parameters.duration_seconds = 10;
    draft.parameters.nested.watermark = true;
    draft.selection.model_id = "mutated";

    expect(input.images).toEqual([firstImage, ignoredImage]);
    expect(input.parameters).toEqual({
      duration_seconds: 5,
      nested: { watermark: false },
    });
    expect(input.selection).toEqual(selection);
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.images)).toBe(true);
    expect(Object.isFrozen(input.images[0])).toBe(true);
    expect(Object.isFrozen(input.parameters)).toBe(true);
    expect(Object.isFrozen(input.parameters.nested)).toBe(true);
    expect(Object.isFrozen(input.selection)).toBe(true);
  });
});

describe("Image-to-Video V1 retained-snapshot recovery", () => {
  const legacyInput = {
    height: 720 as const,
    images: [firstImage, ignoredImage],
    parameters: { duration_seconds: 5 },
    prompt: "Move",
    schema_version: 1 as const,
    selection: {
      model_id: selection.model_id,
      provider_id: selection.provider_id,
    },
    width: 1_280 as const,
  };

  function retainedProfile(profileId: string) {
    return {
      enabled: true,
      models: [{
        capabilities: ["video"],
        model_id: selection.model_id,
        verified: true,
      }],
      profile_id: providerProfileIdSchema.parse(profileId),
      provider_id: selection.provider_id,
    };
  }

  it("recovers one exact retained profile without changing the caller's V1 value", () => {
    const source = structuredClone(legacyInput);
    const before = structuredClone(source);
    const recovered = recoverImageToVideoInputV1(source, {
      profiles: [retainedProfile(selection.profile_id)],
    });

    expect(recovered).toMatchObject({ schema_version: 2, selection });
    expect(source).toEqual(before);
    expect(Object.isFrozen(source)).toBe(false);
    expect(Object.isFrozen(source.images)).toBe(false);
    expect(Object.isFrozen(recovered)).toBe(true);
    expect(Object.isFrozen(recovered.selection)).toBe(true);
  });

  it("fails safely for zero or multiple retained matches instead of choosing by order", () => {
    expect(() => recoverImageToVideoInputV1(legacyInput, { profiles: [] }))
      .toThrow("UNRESOLVED_LEGACY_SELECTION");
    expect(() => recoverImageToVideoInputV1(legacyInput, {
      profiles: [
        retainedProfile(selection.profile_id),
        retainedProfile("provider_profile_01j00000000000000000000001"),
      ],
    })).toThrow("AMBIGUOUS_LEGACY_SELECTION");
  });

  it("keeps the V1 reader strict and separate from current V2 creation", () => {
    const snapshot = { profiles: [retainedProfile(selection.profile_id)] };
    expect(() => recoverImageToVideoInputV1(
      { ...legacyInput, unexpected: true },
      snapshot,
    )).toThrow(ZodError);
    expect(() => recoverImageToVideoInputV1(
      createImageToVideoInput({
        images: [firstImage],
        prompt: "Move",
        schema_version: 2,
        selection,
      }),
      snapshot,
    )).toThrow(ZodError);
  });
});
