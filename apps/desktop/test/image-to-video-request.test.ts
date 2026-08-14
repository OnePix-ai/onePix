import { createImageToVideoInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createImageToVideoPipelineRequest } from
  "../src/renderer/src/features/tasks/image-to-video-request.js";

const FIRST_IMAGE = resourceRefSchema.parse({
  digest: "a".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: "task_motion",
});
const SECOND_IMAGE = resourceRefSchema.parse({
  digest: "b".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: "task_motion",
});
const SELECTION = Object.freeze({
  model_id: "wan2.7-i2v-2026-04-25",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "dashscope",
});
const LEGACY_SELECTION = Object.freeze({
  model_id: SELECTION.model_id,
  provider_id: SELECTION.provider_id,
});

describe("createImageToVideoPipelineRequest", () => {
  it("builds one exact normalized image-to-video@1.0.0 request", () => {
    const request = createImageToVideoPipelineRequest({
      images: [FIRST_IMAGE, SECOND_IMAGE],
      prompt: "  Slow camera push-in  ",
      selection: SELECTION,
    });

    expect(request).toEqual({
      input: createImageToVideoInput({
        images: [FIRST_IMAGE, SECOND_IMAGE],
        parameters: {},
        prompt: "Slow camera push-in",
        schema_version: 1,
        selection: LEGACY_SELECTION,
      }),
      pipeline_id: "image-to-video",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
    expect(request.input).not.toHaveProperty("selection.profile_id");
  });

  it.each([
    { images: [], prompt: "Move", selection: SELECTION },
    { images: [FIRST_IMAGE], prompt: "   ", selection: SELECTION },
    {
      images: [FIRST_IMAGE, FIRST_IMAGE],
      prompt: "Move",
      selection: SELECTION,
    },
    {
      images: [FIRST_IMAGE],
      prompt: "Move",
      selection: { ...SELECTION, workflow_id: "" },
    },
  ])("rejects an invalid strict draft", (draft) => {
    expect(() => createImageToVideoPipelineRequest(draft)).toThrow();
  });
});
