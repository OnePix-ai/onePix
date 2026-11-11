import {expect,it} from "vitest";
import {seriesProductionFixture} from "./series-production-fixture.js";
import {seriesProductionInputSchema,type SeriesProductionInputV1} from "../src/series/production-input.js";
import {shortDramaPipelineInputSchema} from "../src/creation/production-input.js";

const cases:Array<{name:string;guard:string;change(input:SeriesProductionInputV1):void}>=[
 {name:"missing scene",guard:"drama_scene_asset_missing",change:v=>{v.episodes[0]!.recipe.layouts[0]!.scene.asset_id="missing_scene";}},
 {name:"wrong scene category",guard:"drama_scene_asset_missing",change:v=>{const scene=v.shared_assets.plan.assets.find(a=>a.definition.category==="scene")!;scene.definition.category="object";}},
 {name:"missing instance asset",guard:"drama_authoring_asset_missing",change:v=>{v.episodes[0]!.recipe.instances[0]!.asset_id="missing_person";}},
 {name:"unprepared view",guard:"drama_requested_view_missing",change:v=>{v.episodes[0]!.recipe.shots[0]!.views[0]!.angle="bottom";}},
 {name:"duplicate shot",guard:"drama_authoring_identity_conflict",change:v=>{v.episodes[0]!.recipe.shots[1]!.shot_id=v.episodes[0]!.recipe.shots[0]!.shot_id;}},
 {name:"missing explicit duration",guard:"drama_explicit_duration_missing",change:v=>{v.episodes[0]!.recipe.shots[0]!.duration_policy="explicit";delete v.episodes[0]!.recipe.shots[0]!.duration_frames;}},
 {name:"invalid speaker target",guard:"drama_speaker_target_mismatch",change:v=>{v.episodes[0]!.recipe.shots[0]!.speaker_targets=[{instance_id:"missing_speaker",slot:"left"}];}},
 {name:"missing postprocess route",guard:"drama_postprocess_route_missing",change:v=>{v.episodes[0]!.recipe.video.dialogue_route="postprocess";delete v.episodes[0]!.recipe.video.postprocess;}},
];

it.each(cases)("rejects $name equally for standalone and embedded episode authoring",async({change,guard})=>{
 const f=await seriesProductionFixture(["E1"]),input=structuredClone(f.input);change(input);
 const standalone=shortDramaPipelineInputSchema.safeParse({...input.episodes[0]!.recipe,work:input.work,screenplay:{kind:"inline",value:f.screenplay},asset_preparation:input.shared_assets});
 expect(standalone.success).toBe(false);
 if(!standalone.success)expect(standalone.error.issues.map(issue=>issue.message)).toContain(guard);
 const series=seriesProductionInputSchema.safeParse(input);
 expect(series.success).toBe(false);
 if(!series.success)expect(series.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({message:guard,path:expect.arrayContaining(["episodes",0,"recipe"])})]));
});

it("accepts a complete shared recipe without changing authored inputs",async()=>{
 const f=await seriesProductionFixture(["E1"]),before=structuredClone(f.input);
 expect(seriesProductionInputSchema.parse(f.input)).toEqual(before);
 expect(shortDramaPipelineInputSchema.safeParse({...f.input.episodes[0]!.recipe,work:f.input.work,screenplay:{kind:"inline",value:f.screenplay},asset_preparation:f.input.shared_assets}).success).toBe(true);
 expect(f.input).toEqual(before);
});
it("accepts only strict root recovery locators and excludes child-only modes from recipes",async()=>{
 const {input}=await seriesProductionFixture(["E1"]),original_task_id=`task_${"a".repeat(26)}`;
 const approval={schema_version:1,task_id:original_task_id,id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)};
 const recovery={schema_version:1,original_task_id,approval};
 expect(seriesProductionInputSchema.parse({...input,recovery}).recovery).toEqual(recovery);
 expect(seriesProductionInputSchema.safeParse({...input,recovery:{...recovery,claimed_approval:true}}).success).toBe(false);
 for(const field of ["dialogue_recovery","retained_export"]){
  const changed=structuredClone(input);
  Object.assign(changed.episodes[0]!.recipe,{[field]:{schema_version:1,original_task_id,decisions:[],padding:[]}});
  expect(seriesProductionInputSchema.safeParse(changed).success).toBe(false);
 }
});
