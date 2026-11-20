import { describe, expect, it } from "vitest";
import { createAssetBasedInput, createStandardInput, pipelineRecipeAvailable, pipelineAuthoringSchema } from "../src/index.js";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
const template = templateBundleRefSchema.parse({ id: "onepix.1080x1920.image-default", version: "1.0.0", digest: "a".repeat(64) });
const selection = { provider_id: "provider", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "model" };
const draft = { schema_version: 2, mode: "fixed", text: "第一镜头\n第二镜头", text_selection: selection, speech: { mode: "direct", selection }, visual: selection };
it("keeps canonical style alternatives exclusive while allowing omitted style authoring to inherit", () => {
  const style = { kind: "style", id: "style_demo", scope: { kind: "global" }, revision: 2, digest: "a".repeat(64) };
  const style_selection = { schema_version: 1, preset: style, components: { art: null, brand: null, camera: null, layout: null } };
  const authoring = { schema_version: 1, narration: false, visual_kind: "video" };
  for (const value of [authoring, { ...authoring, style }, { ...authoring, style_selection }]) {
    expect(pipelineAuthoringSchema.parse(value)).toEqual(value);
  }
  const invalid = pipelineAuthoringSchema.safeParse({ ...authoring, style, style_selection });
  expect(invalid.success).toBe(false);
  if (invalid.success) throw Error("Identical references still cannot supply two canonical style alternatives");
  expect(invalid.error.issues).toMatchObject([{ code: "custom", path: ["style_selection"] }]);
});
it("keeps automatic and explicit image templates separate from optional recipes", () => {
  const automatic = createStandardInput(draft, { defaultTemplate: template });
  expect(automatic.authoring).toMatchObject({ schema_version: 1, narration: true, visual_kind: "image" });
  expect(automatic.authoring?.recipe).toBeUndefined();
  const explicit = createStandardInput({ ...draft, template, template_params: { brand: "一素" } }, { defaultTemplate: template });
  expect(explicit.template).toEqual(template);
  expect(explicit.template_params).toEqual({ brand: "一素" });
  expect(explicit.authoring?.recipe).toBeUndefined();
});
it("preserves exact independent shot choices and rational output frame clock without requiring narration", () => {
  const resource = resourceRefSchema.parse({ schema_version: 1, task_id: "task_local", id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) });
  const authoring = { schema_version: 1, narration: false, visual_kind: "video", output: { schema_version: 1, width: 640, height: 360, fps: { numerator: 24000, denominator: 1001 }, duration_frames: 120, duration_tolerance_frames: 0 }, shots: [
    { id: "first", visual_kind: "image", duration_frames: 48, source: resource, source_in_frame: 0 },
    { id: "second", visual_kind: "video", duration_frames: 72, selection, source_in_frame: 10, source_audio: { gain: 0.75, locked: true } },
  ] };
  expect(createStandardInput({ ...draft, authoring }, { defaultTemplate: template }).authoring).toEqual(authoring);
});

it("advertises only the supported semantic shot recipe without disabling automatic styles", () => {
  expect(pipelineRecipeAvailable({ id: "onepix.1080x1920.video-default", version: "1.0.0" })).toBe(true);
  expect(pipelineRecipeAvailable({ id: "onepix.1080x1920.image-simple-black", version: "1.0.0" })).toBe(false);
  expect(pipelineRecipeAvailable({ id: "onepix.1080x1920.video-default", version: "2.0.0" })).toBe(false);
});

it("binds native video size to a newly generated direct Standard shot", () => {
  const video_size = {width:854,height:480}, source_work = {id:"adopted",revision:2};
  const shot = {id:"wide",visual_kind:"video",selection,video_size};
  const authoring = {schema_version:1,narration:false,visual_kind:"video",shots:[
    {id:"original",visual_kind:"video",source_work},shot,
  ]};
  expect(createStandardInput({...draft,speech:null,authoring},{defaultTemplate:template}).authoring).toEqual(authoring);
  for (const invalid of [
    {...shot,selection:undefined,source_work}, {...shot,visual_kind:"image"}, {...shot,visual_kind:"graphic"},
    {...shot,selection:{...selection,workflow_id:"workflow.video"}}, {...shot,video_size:{width:0,height:480}},
  ]) expect(pipelineAuthoringSchema.safeParse({...authoring,shots:[invalid]}).success).toBe(false);
  const inherited = {...authoring,shots:[{...shot,selection:undefined}]};
  expect(()=>createStandardInput({...draft,speech:null,visual:{...selection,workflow_id:"workflow.video"},authoring:inherited},
    {defaultTemplate:template})).toThrow(/direct video/i);
  expect(()=>createAssetBasedInput({...assetDraft,speech:null,authoring},{defaultTemplate:template})).toThrow(/direct video/i);
});

it("accepts explicit local image animation and independent effect timing without conflating model and source",()=>{
 const source=resourceRefSchema.parse({schema_version:1,task_id:"task_local",id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)});
 const authoring={schema_version:1,narration:false,visual_kind:"image",shots:[{id:"still",visual_kind:"image",source,duration_frames:30},{id:"motion",visual_kind:"video",source,duration_frames:30,animation:{mode:"provider",selection,parameters:{use_narration_audio_as_driving_audio:false},reference:"source"}}],effect_tracks:[{id:"effect_one",locked:true,clips:[{id:"effect_hit",source,start_frame:15,duration_frames:12,source_in_frame:3,gain:0.4}]}]};
 expect(pipelineAuthoringSchema.parse(authoring)).toEqual(authoring);
 expect(() => createStandardInput({...draft,speech:null,authoring},{defaultTemplate:template})).toThrow(/asset/i);
});
it("keeps original work selection logical and mutually exclusive with generation or other source strategies",()=>{
 const value={schema_version:1,narration:false,visual_kind:"image",shots:[{id:"original",visual_kind:"image",source_work:{id:"image_original",revision:2}}]};
 expect(pipelineAuthoringSchema.parse(value)).toEqual(value);
 for(const patch of [{visual_kind:"graphic"},{source:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:"a".repeat(64)}},{selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"image"}},{visual_kind:"video",animation:{mode:"provider",selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"video"}}}])expect(pipelineAuthoringSchema.safeParse({...value,shots:[{...value.shots[0],...patch}]}).success).toBe(false);
});


const captionTemplate = templateBundleRefSchema.parse({
  id: "onepix.1080x1920.video-default",
  version: "1.0.0",
  digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc",
});
const assetDraft = {
  schema_version: 2,
  analysis_selection: selection,
  text_selection: selection,
  speech: { mode: "direct", selection },
  assets: [{
    display_name: "frame.png",
    kind: "image",
    resource: resourceRefSchema.parse({ schema_version: 1, task_id: "task_local", id: `res_${"b".repeat(26)}`, digest: "c".repeat(64) }),
  }],
};

for (const [name, createInput, factoryDraft] of [
  ["Standard", createStandardInput, draft],
  ["AssetBased", createAssetBasedInput, assetDraft],
] as const) {
  describe(`${name} optional template recipe promotion`, () => {
    it.each([
      ["static", templateBundleRefSchema.parse({ ...template, id: "onepix.1080x1920.static-default" })],
      ["image", template],
      ["unsupported-version", templateBundleRefSchema.parse({ ...captionTemplate, version: "2.0.0" })],
    ] as const)("keeps %s template data without creating an unsupported recipe", (_label, selectedTemplate) => {
      const parameters = { brand: "一素", layout: { accent: "#EF6754", weights: [1, 2] } };
      const automatic = createInput(factoryDraft, { defaultTemplate: template });
      const input = createInput({ ...factoryDraft, template: selectedTemplate, template_params: parameters }, { defaultTemplate: template });
      expect(input.authoring?.recipe).toBeUndefined();
      expect(input).toEqual({ ...automatic, template: selectedTemplate, template_params: parameters });
    });

    it.each([
      ["omitted", undefined, {}],
      ["title-and-text", { title: "真实标题", text: "真实字幕" }, { title: "真实标题", text: "真实字幕" }],
    ] as const)("promotes a supported caption template with %s parameters intact", (_label, parameters, expectedParameters) => {
      const input = createInput({
        ...factoryDraft,
        template: captionTemplate,
        ...(parameters === undefined ? {} : { template_params: parameters }),
      }, { defaultTemplate: template });
      expect(input.template).toEqual(captionTemplate);
      expect(input.template_params).toEqual(parameters ?? null);
      expect(input.authoring?.recipe).toEqual({ bundle: captionTemplate, parameters: expectedParameters });
    });

    it.each([
      ["caption recipe over image template", template, captionTemplate],
      ["caption recipe over caption template parameters", captionTemplate, captionTemplate],
      ["explicit unsupported recipe for later owner refusal", captionTemplate, template],
    ] as const)("preserves %s without replacing explicit authority", (_label, selectedTemplate, recipeBundle) => {
      const recipe = { bundle: recipeBundle, parameters: { title: "显式标题", text: "显式字幕" } };
      const authoring = { schema_version: 1, narration: true, visual_kind: "image", recipe };
      const parameters = { title: "模板标题", text: "模板字幕" };
      const input = createInput({ ...factoryDraft, authoring, template: selectedTemplate, template_params: parameters }, { defaultTemplate: template });
      expect(input.authoring).toEqual(authoring);
      expect(input.template).toEqual(selectedTemplate);
      expect(input.template_params).toEqual(parameters);
    });

    it("keeps a supported implicit default template independent of authoring recipe selection", () => {
      const input = createInput(factoryDraft, { defaultTemplate: captionTemplate });
      expect(input.template).toEqual(captionTemplate);
      expect(input.template_params).toBeNull();
      expect(input.authoring?.recipe).toBeUndefined();
    });
  });
}
