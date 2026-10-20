import {expect,it} from "vitest";
import {sealProductionSnapshot} from "../src/creation/production-snapshot.js";
import {diffProductionDependencies} from "../src/creation/production-dependencies.js";
import {snapshotFixture,refreshProductionReferences,json,digest} from "./production-snapshot-fixture.js";
it("freezes_three_real_storyboards_and_exact_consumed_refs",async()=>{
 const input=await snapshotFixture(),snapshot=await sealProductionSnapshot(input);expect(snapshot.storyboards.map(row=>row.shot_id)).toEqual(["S1","S2","S3"]);expect(snapshot.references).toHaveLength(3);expect(snapshot.clock).toEqual(input.clock.reference);expect(snapshot.dialogue.map(row=>row.voice.voice_id)).toEqual(["A","B"]);expect(snapshot.dependencies.some(row=>row.consumer==="storyboard_S1"&&row.source_kind==="view")).toBe(true);
});
it.each(["placeholder","speaker","position","axis","held-item","clock","source-digest"])("blocks %s contradictions before any video dispatch",async mode=>{
 const input=await snapshotFixture();if(mode==="placeholder")Object.assign(input.document.artifacts[0]!,{placeholder:{schema_version:1,kind:"storyboard",phase_id:"ordinary_preview"}});
 if(mode==="speaker")input.performances[1]!.speaking_role_id="B";
 if(mode==="position")input.performances[1]!.start_states[0]!.position.x=9;
 if(mode==="axis")input.performances[1]!.axis_id="opposite_axis";
 if(mode==="held-item")input.performances[1]!.start_states[0]!.held_instance_ids=["imaginary_cup"];
 if(mode==="clock")input.document.shots[1]!.duration_frames=89;
 if(mode==="source-digest")input.screenplay.reference.digest="b".repeat(64);
 await expect(sealProductionSnapshot(input)).rejects.toThrow();
});
it("only invalidates actual consumed fields, preserving appearance when voice or unused views change",async()=>{
 const input=await snapshotFixture(),before=await sealProductionSnapshot(input),after=structuredClone(before);after.characters[1]!.voice!.revision++;
 expect(diffProductionDependencies(before,after).affected_nodes).toEqual([]);
 const voice=after.dependencies.find(row=>row.consumer==="video_S3"&&row.source_kind==="voice")!;voice.digest="c".repeat(64);const impact=diffProductionDependencies(before,after);expect(impact.affected_nodes).toContain("video_S3");expect(impact.affected_nodes).toContain("composition");expect(impact.affected_nodes.some(id=>id.startsWith("asset_"))).toBe(false);
 const caption=structuredClone(before);caption.dependencies.find(row=>row.consumer==="composition"&&row.source_kind==="caption")!.digest="d".repeat(64);expect(diffProductionDependencies(before,caption).affected_nodes).toEqual(["composition"]);
});

it("retains two instances of the same appearance in a valid sealed scene",async()=>{
 const input=await snapshotFixture();input.instances[1]={...input.instances[0]!,instance_id:"person_B"};for(const performance of input.performances)for(const view of performance.views)if(view.instance_id==="person_B")view.view_id="A_front";await refreshProductionReferences(input);
 const snapshot=await sealProductionSnapshot(input);expect(snapshot.instances).toHaveLength(2);expect(snapshot.instances[0]!.definition).toEqual(snapshot.instances[1]!.definition);
});
it("camera edits affect actual storyboards and their videos while preserving retained asset preparation inputs",async()=>{
 const input=await snapshotFixture();input.consumptions.push({consumer:"asset_A_front",consumer_kind:"asset-view",source_kind:"style",source_id:"asset_art",digest:"a".repeat(64),fields:["art.medium"]} as never);const before=await sealProductionSnapshot(input);
 Object.assign(input.style.value,{camera:{schema_version:1,framing:"close-up",angle:"eye-level",focal_intent:"",motion:"push-in",strength:0.5,pacing:"slow",transition:"cut",applies_to:["image","video"],policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}});input.style.reference=json(input.style.value);await refreshProductionReferences(input);const after=await sealProductionSnapshot(input),impact=diffProductionDependencies(before,after);
 expect(impact.affected_nodes).toContain("storyboard_S1");expect(impact.affected_nodes).toContain("video_S1");expect(impact.affected_nodes).toContain("composition");expect(impact.affected_nodes).not.toContain("asset_A_front");
});
it("rejects a second editable continuity projection that differs from actual asset inputs",async()=>{
 const input=await snapshotFixture();input.document.continuity={schema_version:1,visual_pins:[{id:"unrelated_pin",kind:"reference",artifact:{id:"board_0",revision:0},locked:false}],voice_pins:[]};input.document.shots[0]!.continuity={visuals:[{pin_id:"unrelated_pin",role:"reference_image"}]};
 await expect(sealProductionSnapshot(input)).rejects.toThrow("production_continuity_projection_mismatch");
});

it("propagates a proposed asset request change through all dependent storyboards and clips before paid repair",async()=>{
 const {productionAssetViewNodeId}=await import("../src/creation/production-references.js"),input=await snapshotFixture(),row=input.packages[0]!,view=row.package.view_set.views[0]!;view.origin={kind:"generation",operation_id:"prepare",call_id:"call_A",request_digest:"e".repeat(64),evidence:json({generated:"A_front"})};row.reference=json(row.package);input.instances[0]!.view_set.digest=digest(row.package.view_set);const node=await productionAssetViewNodeId(row.package.scope,row.package.asset_id,view.angle,view.custom_angle);input.consumptions.push({consumer:node,consumer_kind:"asset-view",source_kind:"style",source_id:"asset_art",digest:"a".repeat(64),fields:["art.medium"]} as never);await refreshProductionReferences(input);
 const before=await sealProductionSnapshot(input),after=structuredClone(before);after.dependencies.find(item=>item.consumer===node)!.digest="b".repeat(64);const impact=diffProductionDependencies(before,after);
 expect(impact.affected_nodes).toEqual(expect.arrayContaining([node,"storyboard_S1","storyboard_S2","video_S1","video_S2","composition"]));expect(impact.paid_media_nodes).toHaveLength(5);expect(impact.affected_nodes).not.toContain("video_S3");
});

it("freezes per-shot style inputs instead of silently replacing a selected shot camera with the task default",async()=>{
 const {compileProductionReferences}=await import("../src/creation/production-references.js"),input=await snapshotFixture(),value={...input.style.value,camera:{schema_version:1 as const,framing:"close-up",angle:"low",focal_intent:"shallow",motion:"push-in",strength:0.8,pacing:"slow",transition:"cut",applies_to:["image" as const,"video" as const],policy:{importance:"preferred" as const,mechanisms:["prompt-guidance" as const]}}},shot_styles=[{shot_id:"S2",reference:json(value),value}],performance=input.performances[1]!,projection=await compileProductionReferences({schema_version:1,task_id:input.task_id,performance,layout:input.layouts[0],instances:input.instances,characters:input.characters,packages:input.packages,capability:input.capability_plan.value.nodes[1],style:value});input.references[1]={reference:json(projection),value:projection};const snapshot=await sealProductionSnapshot({...input,shot_styles});expect(snapshot).toHaveProperty("shot_styles",[{shot_id:"S2",reference:shot_styles[0]!.reference}]);expect(snapshot.dependencies.find(row=>row.consumer==="storyboard_S2"&&row.source_kind==="style")?.digest).toBe(digest(projection.style_consumed));await expect(sealProductionSnapshot({...input,shot_styles:[{...shot_styles[0],reference:input.style.reference}]})).rejects.toThrow("production_snapshot_resource_changed");
});

it("invalidates only actual video consumers when camera guidance applies to video without changing formal storyboards",async()=>{
 const input=await snapshotFixture(),before=await sealProductionSnapshot(input);Object.assign(input.style.value,{camera:{schema_version:1,framing:"close-up",angle:"eye-level",focal_intent:"",motion:"push-in",strength:0.5,pacing:"slow",transition:"cut",applies_to:["video"],policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}});input.style.reference=json(input.style.value);await refreshProductionReferences(input);const after=await sealProductionSnapshot(input),impact=diffProductionDependencies(before,after);expect(impact.affected_nodes).toEqual(["composition","video_S1","video_S2","video_S3"]);expect(impact.paid_media_nodes).toEqual(["video_S1","video_S2","video_S3"]);
});
