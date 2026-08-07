import { createDigitalHumanInput } from "@onepix/application";
import { resourceRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createDigitalHumanPipelineRequest } from
  "../src/renderer/src/features/tasks/digital-human-request.js";

const TASK_ID = "task_digital_human_request";
const character = resourceRefSchema.parse({
  digest: "1".repeat(64),
  id: `res_${"0".repeat(25)}1`,
  schema_version: 1,
  task_id: TASK_ID,
});
const product = resourceRefSchema.parse({
  digest: "2".repeat(64),
  id: `res_${"0".repeat(25)}2`,
  schema_version: 1,
  task_id: TASK_ID,
});

describe("Digital Human renderer request", () => {
  it("builds the exact normalized product request and preserves supplied narration priority", () => {
    const request = createDigitalHumanPipelineRequest({
      character,
      mode: "product",
      product,
      productName: "  OnePix Camera  ",
      script: "  Use this supplied narration.  ",
      speechSpeed: 1.2,
      voiceId: "zh-CN-YunjianNeural",
    });
    const input = createDigitalHumanInput({
      character,
      mode: "product",
      product,
      product_name: "  OnePix Camera  ",
      schema_version: 1,
      script: "  Use this supplied narration.  ",
      speech: {
        mode: "local",
        reference_audio: null,
        speed: 1.2,
        voice_id: "zh-CN-YunjianNeural",
      },
    }, {
      defaultPresenter: {
        model_id: "wan2.7-image",
        provider_id: "dashscope",
      },
      defaultVideo: {
        model_id: "wan2.7-r2v-2026-06-12",
        provider_id: "dashscope",
      },
    });

    expect(request).toEqual({
      input,
      pipeline_id: "digital-human",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
    expect(request.input).toMatchObject({
      presenter: {
        parameters: {},
        selection: { model_id: "wan2.7-image", provider_id: "dashscope" },
      },
      product_name: "OnePix Camera",
      script: "Use this supplied narration.",
      video: {
        parameters: {},
        selection: {
          model_id: "wan2.7-r2v-2026-06-12",
          provider_id: "dashscope",
        },
      },
    });
  });

  it("accepts product-name-only input and rejects incomplete custom input", () => {
    expect(createDigitalHumanPipelineRequest({
      character,
      mode: "product",
      product,
      productName: "OnePix Camera",
      script: "",
      speechSpeed: 1.2,
      voiceId: "zh-CN-YunjianNeural",
    }).input).toMatchObject({ product_name: "OnePix Camera", script: "" });
    expect(() => createDigitalHumanPipelineRequest({
      character,
      mode: "custom",
      productName: "",
      script: "   ",
      speechSpeed: 1.2,
      voiceId: "zh-CN-YunjianNeural",
    })).toThrow();
  });
});
