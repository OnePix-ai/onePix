import {expect,it} from "vitest";
import {resolveStyleRules} from "@onepix/domain";
import {source} from "../../resources/test/style-profile-fixture.js";
it("keeps locked selected style groups above built-in caption recipe defaults",async()=>{
 const {resolveCaptionRecipeOverrides}=await import("../src/creation/caption-recipe-style.js"),profile=source().body,recipe={overrides:{colors:{accent:"#EF6754",ink:"#FFFFFF",muted:"#DFE6E3",surface:"#17211F"},composition:{density:"balanced",text_align:"left"}}};
 const overrides=resolveCaptionRecipeOverrides(recipe as never,profile);expect(overrides).not.toHaveProperty("colors");expect(overrides.composition).toEqual(recipe.overrides.composition);expect(resolveStyleRules(profile,overrides).colors).toEqual(profile.rules.colors);
});

it("respects locked V2 layout components when filtering built-in recipe defaults",async()=>{
 const {resolveCaptionRecipeOverrides}=await import("../src/creation/caption-recipe-style.js"),{stylePlanInputFixture}=await import("./style-plan-fixture.js"),fixture=stylePlanInputFixture(),layout=fixture.sources[1]!;
 if(layout.body.schema_version!==2||layout.body.style_type!=="layout")throw Error("layout fixture");
 layout.body.spec.locked=["composition"];
 const recipe={overrides:{composition:{density:"compact",text_align:"right"}}};
 expect(resolveCaptionRecipeOverrides(recipe as never,fixture.sources[0]!.body,fixture.sources.map(source=>({ref:source.metadata.ref,body:source.body})))).not.toHaveProperty("composition");
});
