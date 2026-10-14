import { templateBundleRefSchema } from "@onepix/domain";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { ImmutableTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
import * as recipes from "../../src/utility/composition/pipeline-recipe-owner.js";
const bundle = templateBundleRefSchema.parse({ id: "onepix.1080x1920.video-default", version: "1.0.0", digest: "8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc" });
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
