import { createActionTransferInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createActionTransferPipelineRequest } from
  "../src/renderer/src/features/tasks/action-transfer-request.js";

const CHARACTER_IMAGE = resourceRefSchema.parse({
  digest: "a".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: "task_transfer",
});
const REFERENCE_VIDEO = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: "task_transfer",
});
const SELECTION = Object.freeze({
  model_id: "wan2.2-animate-move",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "dashscope",
});
const CATALOG = Object.freeze([Object.freeze({
  alias: "Transfer Production",
  capability: "video" as const,
  enabled: true,
  model_display_name: SELECTION.model_id,
  ...SELECTION,
  provider_display_name: "DashScope",
  verified: true,
})]);

describe("createActionTransferPipelineRequest", () => {
  it("builds one exact normalized action-transfer@1.0.0 request", () => {
    const request = createActionTransferPipelineRequest({
      characterImage: CHARACTER_IMAGE,
      catalog: CATALOG,
      prompt: "  Match the reference dance  ",
      referenceVideo: REFERENCE_VIDEO,
      selection: SELECTION,
    });

    expect(request).toEqual({
      input: createActionTransferInput({
        character_image: CHARACTER_IMAGE,
        parameters: {},
        prompt: "Match the reference dance",
        reference_video: REFERENCE_VIDEO,
        schema_version: 2,
        selection: SELECTION,
      }),
      pipeline_id: "action-transfer",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
    expect(request.input).toHaveProperty("selection.profile_id", SELECTION.profile_id);
  });

  it.each([
    { prompt: "   ", referenceVideo: REFERENCE_VIDEO, selection: SELECTION },
    {
      prompt: "Move",
      referenceVideo: { ...REFERENCE_VIDEO, task_id: "task_other" },
      selection: SELECTION,
    },
    { prompt: "Move", referenceVideo: CHARACTER_IMAGE, selection: SELECTION },
    {
      prompt: "Move",
      referenceVideo: REFERENCE_VIDEO,
      selection: { ...SELECTION, workflow_id: "" },
    },
  ])("rejects an invalid strict draft", ({ prompt, referenceVideo, selection }) => {
    expect(() => createActionTransferPipelineRequest({
      characterImage: CHARACTER_IMAGE,
      catalog: CATALOG,
      prompt,
      referenceVideo,
      selection,
    })).toThrow();
  });

  it("rejects a stale exact profile without using catalog order", () => {
    expect(() => createActionTransferPipelineRequest({
      catalog: [{ ...CATALOG[0]!, verified: false }],
      characterImage: CHARACTER_IMAGE,
      prompt: "Move",
      referenceVideo: REFERENCE_VIDEO,
      selection: SELECTION,
    })).toThrow();
  });
});
