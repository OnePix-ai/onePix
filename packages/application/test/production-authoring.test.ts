import {expect,it} from "vitest";
import {resolveProductionAuthoringBindings} from "../src/creation/production-authoring.js";
import {productionAuthoringFixture} from "./production-authoring-fixture.js";
import {productionFixture,digest,json} from "./production-snapshot-fixture.js";
import {shortDramaPipelineInputSchema} from "../src/creation/production-input.js";

it("admits only exact fixed-shot dialogue recovery decisions on a short-drama child",()=>{
 const input=productionAuthoringFixture(),original_task_id=`task_${"a".repeat(26)}`;
 Object.assign(input.shots[2]!,{duration_policy:"explicit",duration_frames:126});
 const decisions=[{utterance_id:"line_A",kind:"reuse"},{utterance_id:"line_B",kind:"subtitle_only"}];
 const dialogue_recovery={schema_version:1,original_task_id,decisions,padding:[]};
 expect(shortDramaPipelineInputSchema.parse({...input,dialogue_recovery})).toMatchObject({dialogue_recovery});
 for(const invalid of [{...dialogue_recovery,decisions:decisions.slice(0,1)},
  {...dialogue_recovery,decisions:[decisions[0],decisions[0]]},
  {...dialogue_recovery,decisions:decisions.slice().reverse()},
  {...dialogue_recovery,padding:[{shot_id:"foreign",lead_frames:8,tail_frames:8}]},
  {...dialogue_recovery,padding:[{shot_id:"S3",lead_frames:8,tail_frames:8}]}]){
  expect(shortDramaPipelineInputSchema.safeParse({...input,dialogue_recovery:invalid}).success).toBe(false);
 }
 const retained_export={schema_version:1,original_task_id};
 expect(shortDramaPipelineInputSchema.parse({...input,retained_export})).toMatchObject({retained_export});
 expect(()=>shortDramaPipelineInputSchema.parse({...input,dialogue_recovery,retained_export})).toThrow("drama_recovery_mode_conflict");
});
it.each(["views","initial","chain","variant","held","axis"] as const)("rejects authored %s conflicts before any production starts and identifies the exact field",defect=>{
 const input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());let path:(string|number)[];
 if(defect==="views"){input.shots[1]!.views=[];path=["shots",1,"views"];}
 else if(defect==="axis"){const layout=structuredClone(input.layouts[0]!);layout.id="conflicting_layout";layout.axis.id="other_axis";input.layouts.push(layout);input.shots[1]!.layout_id=layout.id;input.shots[1]!.axis_id=layout.axis.id;path=["layouts",input.layouts.length-1,"axis"];}
 else {const index=defect==="chain"?1:0,shot=input.shots[index]!;path=["shots",index,defect==="held"?"end_states":"start_states",0];if(defect==="variant")shot.start_states[0]!.variant_id="unexpected_variant";else if(defect==="held")shot.end_states[0]!.held_instance_ids=["missing_instance"];else shot.start_states[0]!.pose+=" changed";}
 const result=shortDramaPipelineInputSchema.safeParse(input);expect(result.success).toBe(false);if(!result.success)expect(result.error.issues.some(issue=>JSON.stringify(issue.path)===JSON.stringify(path))).toBe(true);
});
it("checks per-episode state continuity before shared series media generation",async()=>{
 const {seriesProductionInputSchema}=await import("@onepix/application"),{seriesProductionFixture}=await import("./series-production-fixture.js"),{input}=await seriesProductionFixture();input.episodes[0]!.recipe.shots[0]!.start_states[0]!.pose+=" changed";const result=seriesProductionInputSchema.safeParse(input);expect(result.success).toBe(false);if(!result.success)expect(result.error.issues.some(issue=>JSON.stringify(issue.path)===JSON.stringify(["episodes",0,"recipe","shots",0,"start_states",0]))).toBe(true);
});
it.each([undefined,"A_front","other_front"])("rejects duplicate authored views with view id %s before paid preparation",view_id=>{
 const raw=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),shot=raw.shots[0]!;shot.views.push({...shot.views[0]!,...(view_id?{view_id}:{})});const result=shortDramaPipelineInputSchema.safeParse(raw);expect(result.success).toBe(false);if(!result.success)expect(result.error.issues).toContainEqual(expect.objectContaining({path:["shots",0,"views",shot.views.length-1],message:"production_reference_instance_views_missing"}));
});
it("rejects a consistently referenced but undefined variant before paid preparation",async()=>{
 const raw=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),instance=raw.instances[0]!;instance.variant_id="missing_variant";
 for(const layout of raw.layouts)for(const state of layout.initial_states)if(state.instance_id===instance.instance_id)state.variant_id=instance.variant_id;
 for(const shot of raw.shots)for(const state of [...shot.start_states,...shot.end_states])if(state.instance_id===instance.instance_id)state.variant_id=instance.variant_id;
 const result=shortDramaPipelineInputSchema.safeParse(raw);expect(result.success).toBe(false);if(!result.success)expect(result.error.issues).toContainEqual(expect.objectContaining({path:["instances",0,"variant_id"],message:"drama_asset_variant_missing"}));
 const {seriesProductionInputSchema}=await import("@onepix/application"),{seriesProductionFixture}=await import("./series-production-fixture.js"),{input}=await seriesProductionFixture();
 input.episodes[0]!.recipe.instances[0]!.variant_id="missing_variant";expect(seriesProductionInputSchema.safeParse(input).success).toBe(false);
});
it("resolves declared angles to actual immutable generated view identities without inventing future digests",async()=>{
 const f=productionFixture(),result=await resolveProductionAuthoringBindings(productionAuthoringFixture(),f.packages,f.screenplay.value);
 expect(result.performances[0]!.views.map(row=>row.view_id)).toEqual(["A_front","B_front"]);expect(result.layouts[0]!.scene.view_id).toBe("room_front");expect(result.instances[0]!.view_set.digest).toBe(digest(f.packages[0]!.package.view_set));expect(result.characters[0]!.voice).toEqual(f.characters[0]!.voice);
});
it("refuses changed definitions, missing real angles and ambiguous retained candidates",async()=>{
 const f=productionFixture(),input=productionAuthoringFixture(),changed=structuredClone(f.packages);changed[0]!.definition.description="Different identity";await expect(resolveProductionAuthoringBindings(input,changed,f.screenplay.value)).rejects.toThrow("drama_asset_definition_changed");
 const absent=structuredClone(f.packages);absent[0]!.package.view_set.views=absent[0]!.package.view_set.views.filter(row=>row.angle!=="front");await expect(resolveProductionAuthoringBindings(input,absent,f.screenplay.value)).rejects.toThrow();
 const ambiguous=structuredClone(f.packages),view=ambiguous[0]!.package.view_set.views[0]!;ambiguous[0]!.package.view_set.views.push({...view,id:"another_front"});ambiguous[0]!.reference=json(ambiguous[0]!.package);await expect(resolveProductionAuthoringBindings(input,ambiguous,f.screenplay.value)).rejects.toThrow("asset_view_set_mismatch");
});

it("rejects unused postprocess authority on voiceover in both episode and series recipes",async()=>{
 const {shortDramaPipelineInputSchema,seriesProductionInputSchema}=await import("@onepix/application"),{seriesProductionFixture}=await import("./series-production-fixture.js"),raw=productionAuthoringFixture();
 raw.video.dialogue_route="voiceover";raw.video.route_id="first-frame";expect(shortDramaPipelineInputSchema.safeParse(raw).success).toBe(true);
 const poisoned={...raw,video:{...raw.video,dialogue_route:"voiceover" as const,postprocess:{selection:raw.video.selection,route_id:"unused-lip"}}};expect(()=>shortDramaPipelineInputSchema.parse(poisoned)).toThrow("drama_voiceover_postprocess_forbidden");
 const series=(await seriesProductionFixture(["E1"])).input;series.episodes[0]!.recipe.video={...poisoned.video};expect(()=>seriesProductionInputSchema.parse(series)).toThrow("drama_voiceover_postprocess_forbidden");
});
