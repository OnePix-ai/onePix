import { expect,it } from "vitest";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { applyResolvedStylePlan, buildResolvedStylePlan } from "../src/creation/resolved-style-plan.js";
import { stylePlanInputFixture, stylePlanDigest } from "./style-plan-fixture.js";
it("adds only the pinned plan's exact component closure under an unchanged style root",()=>{
 const before=creationFixture(),input=stylePlanInputFixture();input.shots=before.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:false}));
 const plan=buildResolvedStylePlan(input,stylePlanDigest);before.resource_bindings=[{ref:plan.root}];
 const generated=applyResolvedStylePlan(structuredClone(before),plan);
 const result=app.deriveProductionDocument(before,generated,"phase_style",[],undefined,plan);
 expect(result.resource_bindings).toEqual(generated.resource_bindings);
 expect(()=>app.deriveProductionDocument(before,generated,"unproven_style")).toThrow("resource_pin");
});
it("derives one canonical work while retaining old artifacts and unrelated locked audio",()=>{
 const original=creationFixture(),generated=creationFixture();generated.id="pipeline_work";generated.artifacts[0]!.digest="b".repeat(64);if(typeof generated.artifacts[0]!.content==="object")generated.artifacts[0]!.content.digest="b".repeat(64);
 original.audio_tracks=[{id:"locked_source",role:"source",locked:true,clips:[{id:"audio_original",artifact:{id:"local_video",revision:0},start_frame:400,duration_frames:100,source_in_frame:0,gain:0.6}]}];
 const api=app as unknown as {deriveProductionDocument:(before:typeof original,after:typeof original,namespace:string)=>typeof original};
 expect(api.deriveProductionDocument).toBeTypeOf("function");
 const result=api.deriveProductionDocument(original,generated,"phase_original");expect(result.audio_tracks).toEqual(original.audio_tracks);expect(result.id).toBe(original.id);expect(result.revision).toBe(1);expect(result.artifacts).toEqual(expect.arrayContaining(original.artifacts));expect(result.shots[0]!.selected_visual).not.toEqual(original.shots[0]!.selected_visual);expect(result.shots[0]!.candidates).toEqual(expect.arrayContaining(original.shots[0]!.candidates));
 original.shots[0]!.locked.visual=true;
 expect(()=>api.deriveProductionDocument(original,generated,"phase_original")).toThrow();
});
it("preserves exact logical locked sources when the host supplies authenticated original-to-task copy mappings",()=>{
 const original=creationFixture(),generated=creationFixture();original.shots[0]!.locked.visual=true;
 const artifact=generated.artifacts[0]!;if(typeof artifact.content==="string")throw Error("media required");
 artifact.content={...artifact.content,task_id:"task_destination",id:`art_${"z".repeat(26)}`};
 const mapping={generated:{id:artifact.id,revision:artifact.revision},original:original.shots[0]!.selected_visual!};
 const result=app.deriveProductionDocument(original,generated,"phase_copy",[mapping]);
 expect(result.shots[0]!.selected_visual).toEqual(original.shots[0]!.selected_visual);expect(result.artifacts).toEqual(original.artifacts);
 artifact.digest="b".repeat(64);artifact.content.digest=artifact.digest;
 expect(()=>app.deriveProductionDocument(original,generated,"phase_copy",[mapping])).toThrow("copy_mapping");
});

it("preserves authored caption text and timing independently of canonical narration",()=>{
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.caption="晨光将至";original.shots[0]!.caption_timing={start_frame:4,duration_frames:20};
 generated.shots[0]!.caption="Canonical narration is not the authored caption";
 const result=app.deriveProductionDocument(original,generated,"phase_caption");expect(result.shots[0]!.caption).toBe("晨光将至");expect(result.shots[0]!.caption_timing).toEqual(original.shots[0]!.caption_timing);
 original.shots[0]!.locked.caption=true;expect(app.deriveProductionDocument(original,generated,"phase_caption_locked").shots[0]!.caption).toBe("晨光将至");
 original.shots[0]!.caption="";expect(app.deriveProductionDocument(original,generated,"phase_caption_empty").shots[0]!.caption).toBe("");
});

it("retains original resource pins when preparation adds its global style",()=>{
 const original=creationFixture(),generated=creationFixture();
 original.resource_bindings=[{ref:{kind:"knowledge",id:"original_knowledge",scope:{kind:"global"},revision:2,digest:"a".repeat(64)}}];
 generated.resource_bindings=[{ref:{kind:"style",id:"onepix-neutral",scope:{kind:"global"},revision:1,digest:"b".repeat(64)}}];
 expect(app.deriveProductionDocument(original,generated,"phase_resources").resource_bindings).toEqual([...original.resource_bindings,...generated.resource_bindings]);
 original.resource_bindings.push({...generated.resource_bindings[0]!,ref:{...generated.resource_bindings[0]!.ref,digest:"c".repeat(64)}});
 expect(()=>app.deriveProductionDocument(original,generated,"phase_changed_pin")).toThrow("resource_pin");
});
