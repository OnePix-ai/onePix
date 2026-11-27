import { artifactRefSchema, templateBundleRefSchema } from "@onepix/domain";
import { deriveProductionDocument } from "@onepix/application";
import { buildAuthoredWork, type AuthoredWorkFacts } from "@onepix/pipelines";
import { creationSceneText } from "../../src/utility/media/creation-scene-policy.js";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { ImmutableTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
import * as recipes from "../../src/utility/composition/pipeline-recipe-owner.js";
const bundle = templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" });
it("uses verified empty recipe text to suppress visible titles and captions while preserving work metadata and caption locks", async () => {
  const resolver = new recipes.PipelineRecipeOwner(new ImmutableTemplateBundleLoader(resolve("resources")));
  const signal = new AbortController().signal;
  const directory = await resolver.describe(new ImmutableTemplateCatalog(resolve("resources")), signal);
  const selected = directory.find(row => row.parameters.title?.type === "string" && row.parameters.text?.type === "string");
  expect(selected).toBeDefined();
  if (!selected) throw Error("The exact verified caption recipe is required");
  const empty = await resolver.prepare({ recipe: { bundle: selected.bundle, parameters: { title: "", text: "" } } }, signal);
  await resolver.verify(empty[0]!.recipe, signal);
  const omitted = await resolver.prepare({ recipe: { bundle: selected.bundle, parameters: {} } }, signal);
  const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"a".repeat(26)}`, kind: "video", task_id: "task_recipe_no_text", digest: "a".repeat(64) });
  const facts: AuthoredWorkFacts = {
    taskId: artifact.task_id, title: "Preserve this metadata title", objective: "Pure media", plan: {
      narration: false, output: { schema_version: 1, width: 1280, height: 720, fps: { numerator: 30, denominator: 1 }, duration_frames: 150, duration_tolerance_frames: 0 },
      shots: [{ id: "shot", visual_kind: "video", duration_frames: 150 }],
    },
    frames: [{ index: 0, narration: "Generated storyboard prose", visual: { artifact }, graphicCaption: true }], sources: [{ artifact }], bgm: { mode: "none", music: null, volume: 0 }, inventory: [],
  };
  const fallback = buildAuthoredWork({ ...facts, recipes: omitted });
  expect(creationSceneText(fallback, fallback.shots[0]!)).toEqual({
    title: null, caption: "Generated storyboard prose", roles: ["caption"],
    text: [{ role: "caption", content: "Generated storyboard prose", start_frame: 0, duration_frames: 150 }],
  });
  const original = structuredClone(fallback);
  delete original.shots[0]!.caption;
  delete original.shots[0]!.recipe;
  original.shots[0]!.locked.caption = true;
  const result = deriveProductionDocument(original, buildAuthoredWork({ ...facts, recipes: empty }), "phase_no_text");
  expect(result.brief.title).toBe("Preserve this metadata title");
  expect(result.shots[0]).toMatchObject({ locked: { caption: true } });
  expect(result.shots[0]!.caption).toBeUndefined();
  expect(creationSceneText(result, result.shots[0]!)).toEqual({ title: null, caption: null, roles: [], text: [] });
});
it("binds a supported caption recipe to exact packaged content and explicit title/text", async () => {
  const resolver = new recipes.PipelineRecipeOwner(new ImmutableTemplateBundleLoader(resolve("resources")));
  const result = await resolver.prepare({ recipe: { bundle, parameters: { title: "我的标题", text: "真实字幕", brand: "onePix" } } }, new AbortController().signal);
  expect(result[0]).toMatchObject({ target_shot_id: null, recipe: { bundle, title: "我的标题", caption: "真实字幕", layout: { layers: ["media", "title", "caption"] } } });
  await expect(resolver.prepare({ recipe: { bundle, parameters: { author: "明确作者" } } }, new AbortController().signal)).rejects.toThrow("recipe.parameters.author");
  await expect(resolver.prepare({ recipe: { bundle: { ...bundle, digest: "a".repeat(64) }, parameters: {} } }, new AbortController().signal)).rejects.toThrow();
});

it("discovers only verified caption recipes and supported explicit text parameters",async()=>{
 const loader=new ImmutableTemplateBundleLoader(resolve("resources")),catalog=new ImmutableTemplateCatalog(resolve("resources"));
 const resolver=new recipes.PipelineRecipeOwner(loader);
 const rows=await resolver.describe(catalog,new AbortController().signal);
 expect(rows).toEqual([{schema_version:1,policy:"caption-recipe-v1",bundle,layout:"video-caption",parameters:{title:{type:"string",default:expect.any(String)},text:{type:"string",default:expect.any(String)}}}]);
 const prepared=await resolver.prepare({shots:[{id:"first",visual_kind:"image",recipe:{bundle:rows[0]!.bundle,parameters:{title:"Original first title",text:"Original first caption"}}},{id:"second",visual_kind:"image",recipe:{bundle:rows[0]!.bundle,parameters:{title:"Different second title",text:"Different second caption"}}}]},new AbortController().signal);
 expect(prepared.map(row=>row.recipe.title)).toEqual(["Original first title","Different second title"]);
 expect(prepared.every(row=>row.recipe.layout.id==="video-caption")).toBe(true);
 const candidates=await catalog.list();
 await expect(resolver.describe({list:async()=>candidates.map(row=>row.id===bundle.id?{...row,digest:"a".repeat(64)}:row)},new AbortController().signal)).rejects.toThrow();
 expect(await resolver.describe({list:async()=>candidates.filter(row=>row.id!==bundle.id)},new AbortController().signal)).toEqual([]);
});
it("prepares the real short-drama caption bundle through the shared original composition host",async()=>{
 const {DesktopPipelineRunCompositionPort}=await import("../../src/utility/composition/full-pipeline-port.js"),{dramaProductionHostFixture}=await import("./drama-production-host-fixture.js"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),f=await dramaProductionHostFixture(),admission=f.f.f.admission;if("kind"in admission.request)throw Error("pipeline");admission.request.input.template=bundle;admission.input_digest=productionDigest(admission.request);
 const style={kind:"style",scope:{kind:"global"},id:"controlled-rendering-style",revision:1,digest:"b".repeat(64)},checkpoint={task_id:admission.task_id,pipeline_id:"short-drama",request_sha256:admission.input_digest,original_request:admission.request},port=new DesktopPipelineRunCompositionPort({checkpoints:{load:async()=>checkpoint},recipes:new recipes.PipelineRecipeOwner(new ImmutableTemplateBundleLoader(resolve("resources"))),stylePreparation:{prepare:async()=>({style})}} as never);
 expect(await port.prepare(admission.task_id,new AbortController().signal)).toMatchObject({style,recipes:[{target_shot_id:null,recipe:{bundle,policy:"caption-recipe-v1"}}]});
});

it("does not opt a work metadata title into visible text when no presentation recipe was selected",()=>{
 const document={brief:{title:"Pip与Posy公园拍球"},timeline:{clips:[{shot_id:"first"}]},shots:[{id:"first"},{id:"second"}]} as never;
 expect(creationSceneText(document,{id:"first"} as never)).toEqual({title:null,caption:null,roles:[],text:[]});
 expect(creationSceneText(document,{id:"second"} as never)).toEqual({title:null,caption:null,roles:[],text:[]});
});
