import {expect,it} from "vitest";
import * as app from "@onepix/application";
import {creationFixture} from "./creation-fixture.js";
const visual="定格卡通：蓝色小风车立在春日草地上，叶片缓慢旋转，镜头轻轻推进；无可见文字。";
function inherit(authoring:unknown,shots:unknown){
 const fn=(app as unknown as {inheritPipelineVisualIntent:(authoring:unknown,shots:unknown)=>unknown}).inheritPipelineVisualIntent;
 expect(fn).toBeTypeOf("function");return fn(authoring,shots) as app.PipelineAuthoring|undefined;
}
it("accepts bounded explicit visual intent separately from narration and refuses empty or oversized values",()=>{
 const shot={id:"windmill",visual_kind:"video",visual_intent:visual};
 expect(app.pipelineAuthoredShotSchema.safeParse(shot).success).toBe(true);
 for(const value of ["","   ","x".repeat(20001)])expect(app.pipelineAuthoredShotSchema.safeParse({...shot,visual_intent:value}).success).toBe(false);
});
it("inherits exact visual intent and distinct visual requirements by stable shot ID without mutating original work",()=>{
 const shots=[{id:"windmill",intent:visual,visual_requirement:{motion:"required",description:"蓝色风车，叶片缓转。"}},{id:"boat",intent:"雨后的绿色纸船"}],before=structuredClone(shots);
 const authored={schema_version:1,narration:true,visual_kind:"video",shots:[{id:"boat",visual_kind:"video"},{id:"windmill",visual_kind:"video"},{id:"new",visual_kind:"video"}]};
 const result=inherit(authored,shots)!;
 expect(result.shots?.map(shot=>({id:shot.id,visual_intent:(shot as unknown as {visual_intent?:string}).visual_intent}))).toEqual([{id:"boat",visual_intent:"雨后的绿色纸船"},{id:"windmill",visual_intent:visual+"\n蓝色风车，叶片缓转。"},{id:"new",visual_intent:undefined}]);
 expect(result.shots?.[1]).toHaveProperty("visual_requirement",shots[0]!.visual_requirement);
 expect(authored.shots[0]).not.toHaveProperty("visual_intent");expect(shots).toEqual(before);
});
it("preserves explicit valid visual intent and deduplicates exact source descriptions",()=>{
 const result=inherit({schema_version:1,narration:true,visual_kind:"video",shots:[{id:"windmill",visual_kind:"video",visual_intent:"Explicit red windmill"},{id:"same",visual_kind:"video"}]},[{id:"windmill",intent:visual},{id:"same",intent:visual,visual_requirement:{motion:"optional",description:visual}}])!;
 expect(result.shots?.[0]).toHaveProperty("visual_intent","Explicit red windmill");expect(result.shots?.[1]).toHaveProperty("visual_intent",visual);
});
it("keeps old unbound authoring and narration semantics unchanged",()=>{
 expect(inherit(undefined,[])).toBeUndefined();
 const authored={schema_version:1,narration:true,visual_kind:"video",shots:[{id:"new",visual_kind:"video"}]};
 expect(inherit(authored,[{id:"another",intent:visual}])).toEqual(authored);
});
it("retains required visual treatment on final real media but never on a labelled still preview or an ordinary still substitute",()=>{
 const before=creationFixture(),raw=creationFixture(),id=before.shots[0]!.id;
 before.shots[0]!.visual_requirement={motion:"required",description:visual};before.shots[0]!.intent=visual;
 delete before.shots[0]!.selected_visual;before.shots[0]!.candidates=[];before.timeline.clips=before.timeline.clips.filter(clip=>clip.shot_id!==id);
 raw.shots[0]!.intent=visual;raw.shots[0]!.visual_motion={kind:"still"};
 expect(()=>app.deriveProductionDocument(before,raw,"ordinary_still")).toThrow();
 const image=raw.artifacts[0]!;if(image.kind!=="image")throw Error("Expected image fixture");image.placeholder={schema_version:1,kind:"storyboard",phase_id:"preview"};
 const preview=app.deriveProductionDocument(before,raw,"placeholder");expect(preview.shots[0]!.visual_requirement).toBeUndefined();expect(preview.shots[0]!.intent).toBe(visual);
 delete image.placeholder;raw.artifacts[0]={...image,kind:"video",content:{...image.content,kind:"video"}};raw.shots[0]!.visual_motion={kind:"native_video"};
 const final=app.deriveProductionDocument(before,raw,"final");expect(final.shots[0]!.visual_requirement).toEqual(before.shots[0]!.visual_requirement);expect(final.shots[0]!.visual_motion).toEqual({kind:"native_video"});
});
