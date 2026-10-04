import { expect, it } from "vitest";
import { createStandardInput, pipelineRecipeAvailable, pipelineAuthoringSchema } from "../src/index.js";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
const template = templateBundleRefSchema.parse({ id: "onepix.1080x1920.image-default", version: "1.0.0", digest: "a".repeat(64) });
const selection = { provider_id: "provider", profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "model" };
const draft = { schema_version: 2, mode: "fixed", text: "第一镜头\n第二镜头", text_selection: selection, speech: { mode: "direct", selection }, visual: selection };
it("distinguishes automatic defaults from an explicitly selected per-shot recipe", () => {
  const automatic = createStandardInput(draft, { defaultTemplate: template });
  expect(automatic.authoring).toMatchObject({ schema_version: 1, narration: true, visual_kind: "image" });
  expect(automatic.authoring?.recipe).toBeUndefined();
  const explicit = createStandardInput({ ...draft, template, template_params: { brand: "一素" } }, { defaultTemplate: template });
  expect(explicit.authoring?.recipe).toEqual({ bundle: template, parameters: { brand: "一素" } });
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
