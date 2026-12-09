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
const CATALOG = Object.freeze([Object.freeze({
  alias: "Motion Production",
  capability: "video" as const,
  enabled: true,
  model_display_name: SELECTION.model_id,
  ...SELECTION,
  provider_display_name: "DashScope",
  verified: true,
})]);

describe("createImageToVideoPipelineRequest", () => {
  it("builds one exact normalized image-to-video@1.0.0 request", () => {
    const request = createImageToVideoPipelineRequest({
      images: [FIRST_IMAGE, SECOND_IMAGE],
      catalog: CATALOG,
      prompt: "  Slow camera push-in  ",
      selection: SELECTION,
    });

    expect(request).toEqual({
      input: createImageToVideoInput({
        images: [FIRST_IMAGE, SECOND_IMAGE],
        parameters: {},
        prompt: "Slow camera push-in",
        schema_version: 2,
        selection: SELECTION,
      }),
      pipeline_id: "image-to-video",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
    expect(request.input).toHaveProperty("selection.profile_id", SELECTION.profile_id);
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
    expect(() => createImageToVideoPipelineRequest({ ...draft, catalog: CATALOG })).toThrow();
  });

  it("rejects a disabled exact profile without falling back", () => {
    expect(() => createImageToVideoPipelineRequest({
      catalog: [{ ...CATALOG[0]!, enabled: false }],
      images: [FIRST_IMAGE],
      prompt: "Move",
      selection: SELECTION,
    })).toThrow();
  });
});

it("authors ordered mixed HappyWan media or text-only video using the motion task", () => {
  const selection = { ...SELECTION, model_id: "happywan" };
  const catalog = [{ ...CATALOG[0]!, ...selection }];
  const media = [
    { kind: "reference_video" as const, url: "https://media.example.test/base.mp4" },
    { kind: "reference_image" as const, resource: FIRST_IMAGE },
  ];
  const parameters = { reference_task_type: "edit", return_last_frame: true, output_format: "mov", duration: -1 };
  const request = createImageToVideoPipelineRequest({ images: [], catalog, selection, prompt: "", media, parameters });
  expect(request.input).toMatchObject({ images: [], media, parameters, prompt: "" });
  expect(createImageToVideoPipelineRequest({ images: [], catalog, selection, prompt: "A bird takes flight", media: [] }).input).toMatchObject({ media: [], images: [] });
});

it.each([{ duration: 1 }, { resolution: "4K" }, { ratio: "16:10" }, { audio: "false" }, { seed: 12 }])(
  "rejects unsupported HappyWan controls in a prepared request: %j", parameters => {
    const selection = { ...SELECTION, model_id: "happywan" };
    const catalog = [{ ...CATALOG[0]!, ...selection }];
    expect(() => createImageToVideoPipelineRequest({ images: [], catalog, selection, prompt: "Waves", media: [], parameters })).toThrow();
  },
);

it.each([
  ["wan2.7-i2v", "first_clip"],
  ["wan2.7-videoedit", "first_clip"],
  ["wan2.7-r2v", "reference_video"],
] as const)("authors %s with a native video role and a URL", (model_id, kind) => {
  const selection = { ...SELECTION, model_id };
  const media = [{ kind, url: "https://media.example.test/original.mov" }];
  const parameters = { duration: 5, resolution: "720P" };
  const catalog = [{ ...CATALOG[0]!, ...selection }];
  expect(createImageToVideoPipelineRequest({ images: [], catalog, selection, prompt: "Continue", media, parameters }).input)
    .toMatchObject({ media, parameters });
  expect(() => createImageToVideoPipelineRequest({ images: [], catalog, selection, prompt:"Continue", media:[{kind:"reference_audio", resource:FIRST_IMAGE}] })).toThrow();
});

it("rejects a HappyWan-only control on an ordinary Wan clip before submission", () => {
  const selection = {...SELECTION,model_id:"wan2.7-videoedit"};
  expect(() => createImageToVideoPipelineRequest({images:[],catalog:[{...CATALOG[0]!,...selection}],selection,prompt:"Edit",
    media:[{kind:"first_clip",url:"https://media.example.test/input.mov"}],parameters:{reference_task_type:"edit"}})).toThrow();
});
