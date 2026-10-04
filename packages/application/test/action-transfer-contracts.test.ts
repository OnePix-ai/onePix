import {
  actionTransferDraftInputSchema,
  actionTransferInputSchema,
  createActionTransferInput,
  recoverActionTransferInputV1,
} from "@onepix/application";
import { providerProfileIdSchema, resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

const taskId = "task_action_transfer";
const selection = {
  model_id: "wan2.7-videoedit",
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

const characterImage = resource(1);
const referenceVideo = resource(2);

function validDraft() {
  return {
    character_image: characterImage,
    parameters: { resolution: "1080P" },
    prompt: "  Match the reference dance  ",
    reference_video: referenceVideo,
    schema_version: 2 as const,
    selection,
  };
}

describe("Action Transfer application contracts", () => {
  it("creates only V2 tasks with one exact visual selection", () => {
    const input = createActionTransferInput(validDraft());

    expect(input.schema_version).toBe(2);
    expect(input.selection).toEqual(selection);
  });

  it("normalizes the prompt and fixed nominal dimensions", () => {
    const input = createActionTransferInput(validDraft());

    expect(input).toEqual({
      character_image: characterImage,
      height: 720,
      parameters: { resolution: "1080P" },
      prompt: "Match the reference dance",
      reference_video: referenceVideo,
      schema_version: 2,
      selection,
      width: 1_280,
    });
    expect(actionTransferInputSchema.parse(input)).toEqual(input);
  });

  it("accepts an exact workflow selection and defaults parameters", () => {
    const workflowSelection = {
      model_id: "workflow-runtime",
      profile_id: "provider_profile_01j00000000000000000000001",
      provider_id: "runninghub",
      workflow_id: "af-scail",
    };

    const input = createActionTransferInput({
      character_image: characterImage,
      prompt: "Follow the reference movement",
      reference_video: referenceVideo,
      schema_version: 2,
      selection: workflowSelection,
    });

    expect(input.parameters).toEqual({});
    expect(input.selection).toEqual(workflowSelection);
  });

  it("rejects V1 and mixed legacy/exact selection shapes", () => {
    for (const value of [
      { ...validDraft(), schema_version: 1 },
      {
        ...validDraft(),
        selection: {
          model_id: selection.model_id,
          provider_id: selection.provider_id,
        },
      },
      { ...validDraft(), selection: { ...selection, extra: true } },
    ]) {
      expect(actionTransferDraftInputSchema.safeParse(value).success).toBe(false);
    }
  });

  it("rejects duplicate or cross-task resources", () => {
    for (const value of [
      {
        ...validDraft(),
        reference_video: { ...referenceVideo, id: characterImage.id },
      },
      { ...validDraft(), character_image: resource(3, "task_foreign") },
      { ...validDraft(), reference_video: resource(4, "task_foreign") },
    ]) {
      expect(() => createActionTransferInput(value)).toThrow(ZodError);
    }
  });

  it("rejects every pipeline-owned parameter name", () => {
    for (const name of [
      "duration",
      "second",
      "prompt",
      "operation",
      "first_clip",
      "reference_image",
      "video",
      "image",
    ]) {
      expect(() => createActionTransferInput({
        ...validDraft(),
        parameters: { [name]: 1 },
      })).toThrow(ZodError);
    }
  });

  it("rejects unknown keys, unsafe parameters, and invalid selections", () => {
    for (const value of [
      { ...validDraft(), output_path: "/tmp/final.mp4" },
      { ...validDraft(), parameters: { api_key: "must-not-cross" } },
      { ...validDraft(), selection: { ...selection, provider_id: "INVALID" } },
    ]) {
      expect(() => actionTransferDraftInputSchema.parse(value)).toThrow(ZodError);
    }
  });

  it("requires a trimmed non-empty prompt of at most 20,000 code points", () => {
    expect(createActionTransferInput({
      ...validDraft(),
      prompt: "x".repeat(20_000),
    }).prompt).toHaveLength(20_000);

    for (const prompt of ["", "   ", "x".repeat(20_001)]) {
      expect(() => createActionTransferInput({ ...validDraft(), prompt })).toThrow(ZodError);
    }
  });

  it("copies and deeply freezes the normalized request", () => {
    const draft = {
      character_image: { ...characterImage },
      parameters: { nested: { watermark: false }, resolution: "1080P" },
      prompt: "Transfer motion",
      reference_video: { ...referenceVideo },
      schema_version: 2 as const,
      selection: { ...selection },
    };

    const input = createActionTransferInput(draft);
    draft.character_image.id = referenceVideo.id;
    draft.parameters.nested.watermark = true;
    draft.parameters.resolution = "720P";
    draft.reference_video.id = characterImage.id;
    draft.selection.model_id = "mutated";

    expect(input.character_image).toEqual(characterImage);
    expect(input.parameters).toEqual({
      nested: { watermark: false },
      resolution: "1080P",
    });
    expect(input.reference_video).toEqual(referenceVideo);
    expect(input.selection).toEqual(selection);
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(input.character_image)).toBe(true);
    expect(Object.isFrozen(input.parameters)).toBe(true);
    expect(Object.isFrozen(input.parameters.nested)).toBe(true);
    expect(Object.isFrozen(input.reference_video)).toBe(true);
    expect(Object.isFrozen(input.selection)).toBe(true);
  });
});

describe("Action Transfer V1 retained-snapshot recovery", () => {
  const legacyInput = {
    character_image: characterImage,
    height: 720 as const,
    parameters: { resolution: "1080P" },
    prompt: "Transfer motion",
    reference_video: referenceVideo,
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

  it("recovers one exact retained profile without mutating or freezing the V1 artifact", () => {
    const source = structuredClone(legacyInput);
    const before = structuredClone(source);
    const recovered = recoverActionTransferInputV1(source, {
      profiles: [retainedProfile(selection.profile_id)],
    });

    expect(recovered).toMatchObject({ schema_version: 2, selection });
    expect(source).toEqual(before);
    expect(Object.isFrozen(source)).toBe(false);
    expect(Object.isFrozen(source.character_image)).toBe(false);
    expect(Object.isFrozen(recovered)).toBe(true);
    expect(Object.isFrozen(recovered.selection)).toBe(true);
  });

  it("fails safely for zero or multiple retained matches instead of choosing by order", () => {
    expect(() => recoverActionTransferInputV1(legacyInput, { profiles: [] }))
      .toThrow("UNRESOLVED_LEGACY_SELECTION");
    expect(() => recoverActionTransferInputV1(legacyInput, {
      profiles: [
        retainedProfile(selection.profile_id),
        retainedProfile("provider_profile_01j00000000000000000000001"),
      ],
    })).toThrow("AMBIGUOUS_LEGACY_SELECTION");
  });

  it("keeps the V1 reader strict and separate from current V2 creation", () => {
    const snapshot = { profiles: [retainedProfile(selection.profile_id)] };
    expect(() => recoverActionTransferInputV1(
      { ...legacyInput, unexpected: true },
      snapshot,
    )).toThrow(ZodError);
    expect(() => recoverActionTransferInputV1(
      createActionTransferInput(validDraft()),
      snapshot,
    )).toThrow(ZodError);
  });
});
