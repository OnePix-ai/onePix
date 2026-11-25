import {expect,it} from "vitest";
import {compileProductionReferences,compileProductionVideoStyle} from "../src/creation/production-references.js";
import {canonicalCreationValue} from "../src/creation/canonical-value.js";
import {digest,productionFixture} from "./production-snapshot-fixture.js";
it("maps each requested identity and scene to exact characterized provider slots and bytes",async()=>{
 const f=productionFixture(),projections=await Promise.all([0,1,2].map(index=>compileProductionReferences(f.referenceInput(index))));
 expect(projections.map(item=>item.inputs.length)).toEqual([3,2,2]);expect(projections[0]!.bindings.map(row=>row.instance_id)).toEqual(["person_A","person_B","scene_window_table"]);expect(projections[1]!.bindings[0]).toMatchObject({instance_id:"person_A",view_id:"A_front",input_index:0,provider_slot:"reference_image"});
 expect(projections[0]!.inputs[0]!.digest).toBe(f.packages[0]!.media[0]!.artifact.digest);expect(projections[0]!.visual_assessment).toBe("not-assessed");
});
it.each(["missing-view","capacity","changed-bytes","mirror"])("refuses %s rather than dropping references or synthesizing a mirrored view",async mode=>{
 const f=productionFixture(),input=f.referenceInput();if(mode==="missing-view")input.performance!.views[0]!.view_id="A_right";
 if(mode==="capacity")input.capability.descriptor.routes[0]!.inputs[0]!.max=2;
 if(mode==="changed-bytes")input.packages[0]!.media[0]!.bytes=new Uint8Array([1,2,3]);
 if(mode==="mirror")Object.assign(input.performance!.views[0]!,{mirror:true});
 await expect(compileProductionReferences(input)).rejects.toThrow();
});
it("shares physical input bytes for two instances while retaining both instance bindings and positions",async()=>{
 const f=productionFixture(),input=f.referenceInput();input.instances[1]={...input.instances[0]!,instance_id:"person_B"};input.performance!.views[1]!.view_id="A_front";
 const projection=await compileProductionReferences(input);expect(projection.inputs).toHaveLength(2);expect(projection.bindings.slice(0,2).map(row=>row.instance_id)).toEqual(["person_A","person_B"]);expect(projection.bindings[0]!.input_index).toBe(projection.bindings[1]!.input_index);expect(projection.prompt).toContain("person_A");expect(projection.prompt).toContain("person_B");
});
it("rejects a definition body relabelled under another asset identity even when all JSON digests agree",async()=>{
 const {json}=await import("./production-snapshot-fixture.js"),f=productionFixture(),input=f.referenceInput(),row=input.packages[0]!;row.definition.asset_id="different_person";row.package.definition=json(row.definition);const identity={...row.package.view_set.definition,digest:row.package.definition.digest};row.package.view_set.definition=identity;row.package.view_set.views.forEach(view=>view.definition=identity);row.reference=json(row.package);input.instances[0]!.definition=identity;const {digest}=await import("./production-snapshot-fixture.js");input.instances[0]!.view_set.digest=digest(row.package.view_set);
 await expect(compileProductionReferences(input)).rejects.toThrow("production_reference_definition_identity");
});
it('keeps custody hashes out of actual storyboard prompts while retaining them in the reference proof',async()=>{
 const f=productionFixture(),input=f.referenceInput(),projection=await compileProductionReferences(input);
 expect(projection.prompt).not.toContain(input.layout!.scene.view_set.digest);expect(projection.prompt).not.toContain(input.performance!.layout.digest);expect(projection.prompt).not.toContain(input.performance!.views[0]!.view_id);expect(projection.bindings[0]!.view_id).toBe(input.performance!.views[0]!.view_id);
 expect(projection.prompt).toContain(input.layout!.lighting);
});

it("uses the shot's opening state for a single full-frame still and keeps the timed performance out of the image prompt",async()=>{
 const f=productionFixture(),input=f.referenceInput();
 input.performance!.action="第 0–89 帧：两人并排跳绳。第 90–119 帧：兔子摔坐。第 120–149 帧：木木再跳一拍。";
 input.performance!.gaze="Later, looks down at the rope.";
 input.performance!.start_states[0]!.pose="Standing ready to jump.";
 input.performance!.end_states[0]!.pose="Sitting on the ground after the race.";
 const projection=await compileProductionReferences(input);
 const firstLine=projection.prompt.split("\n")[0]!;
 expect(firstLine).toContain("exactly one full-frame still");
 expect(firstLine).toContain("opening moment");
 for(const term of ["contact sheet","grid","frame numbers","text"])expect(firstLine).toContain(term);
 expect(projection.prompt).toContain("Standing ready to jump.");
 for(const term of ["第 0–89 帧","兔子摔坐","Sitting on the ground","Later, looks down","dialogue_cues","end_states"])expect(projection.prompt).not.toContain(term);
 expect(projection.performance_digest).toBe(digest(input.performance));
 expect(input.performance!.action).toContain("兔子摔坐");
});

it("recovers the previous storyboard prompt only on an exact retained match",async()=>{
 const input=productionFixture().referenceInput(),fresh=await compileProductionReferences(input);
 const [, ...lines]=fresh.prompt.split("\n");
 const previous=lines.map(line=>{
  if(!line.startsWith("Performance: "))return line;
  const opening=JSON.parse(line.slice("Performance: ".length));
  const {action,gaze,dialogue_cues}=input.performance!;
  return `Performance: ${canonicalCreationValue({...opening,action,gaze,dialogue_cues,end_states_ref:"Scene layout.initial_states"})}`;
 }).join("\n");
 expect(await compileProductionReferences(input,previous)).toEqual({...fresh,prompt:previous});
 await expect(compileProductionReferences(input,previous.replace("two adults seated at window","altered action"))).rejects.toThrow("production_reference_retained_prompt_changed");
 expect(await compileProductionReferences(input)).toEqual(fresh);
});

it("keeps scoped continuity style locks in storyboard and video prompts alongside the exact asset references",async()=>{
 const f=productionFixture(),input=f.referenceInput(),before=await compileProductionReferences(input),text="Keep the shared navy coat and soft watercolor texture.";
 const style={...input.style,locked_invariants:[{id:"continuity_scope",kind:"other" as const,value:text,locked:true}]};
 const storyboard=await compileProductionReferences({...input,style});
 const video=compileProductionVideoStyle({schema_version:1,performance:input.performance,layout:input.layout,instances:input.instances,characters:input.characters,packages:input.packages.map(({media:_media,...row})=>row),style});
 expect(storyboard.prompt).toContain(text);expect(video.prompt).toContain(text);
 expect(storyboard.prompt).toContain("Never mirror asymmetric logo");expect(video.prompt).toContain("Never mirror asymmetric logo");
 expect(storyboard.inputs).toEqual(before.inputs);expect(storyboard.bindings).toEqual(before.bindings);expect(storyboard.style_consumed).not.toEqual(before.style_consumed);
});
it("references identical layout and opening states once while preserving style locks",async()=>{
 const f=productionFixture(),input=f.referenceInput();input.performance!.start_states=structuredClone(input.layout!.initial_states);input.performance!.end_states=structuredClone(input.performance!.start_states);
 const value="Keep the shared soft daylight without changing any subject identity.";const style={...input.style,locked_invariants:[{id:"look_one",kind:"other",value,locked:true},{id:"look_two",kind:"other",value,locked:true}]};
 const projection=await compileProductionReferences({...input,style}),layout=JSON.parse(projection.prompt.split("\n").find(line=>line.startsWith("Scene layout: "))!.slice("Scene layout: ".length)),performance=JSON.parse(projection.prompt.split("\n").find(line=>line.startsWith("Performance: "))!.slice("Performance: ".length));
 expect(layout.initial_states).toEqual(input.layout!.initial_states);expect(performance.start_states_ref).toBe("Scene layout.initial_states");expect(performance).not.toHaveProperty("start_states");expect(performance).not.toHaveProperty("end_states");expect(performance).not.toHaveProperty("end_states_ref");
 expect(projection.prompt.split("\n").filter(line=>line===`Preserve locked other: ${value}`)).toHaveLength(1);expect(projection.style_consumed.locks).toEqual(style.locked_invariants.concat(input.packages.flatMap(row=>row.definition.invariants)));
 expect(projection.bindings).toHaveLength(3);
});

it("binds composition intent to exact visible instance slots without certifying visual evidence",async()=>{
 const f=productionFixture(),input=f.referenceInput();input.performance!.speaker_targets=[{slot:"left",instance_id:"person_B"},{slot:"right",instance_id:"person_A"}];const projection=await compileProductionReferences(input);
 expect(projection.prompt).toContain('Speaker composition intent: [{"instance_id":"person_B","slot":"left"},{"instance_id":"person_A","slot":"right"}]');expect(projection.prompt).toContain("not verified visual localization");expect(projection.visual_assessment).toBe("not-assessed");expect(projection.compiler_version).toBe("production-references-4");
});

it("keeps original compiler-3 projections readable only through the explicit archive decoder",async()=>{
 const {productionReferenceProjectionSchema,productionReferenceProjectionV3ArchiveSchema}=await import("../../domain/src/production-references.js"),f=productionFixture(),current=await compileProductionReferences(f.referenceInput()),archive={...current,compiler_version:"production-references-3"};expect(productionReferenceProjectionV3ArchiveSchema.parse(archive)).toEqual(archive);expect(()=>productionReferenceProjectionSchema.parse(archive)).toThrow();expect(()=>productionReferenceProjectionV3ArchiveSchema.parse(current)).toThrow();
});
