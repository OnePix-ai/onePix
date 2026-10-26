import { expect, it } from "vitest";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { resourceRefSchema } from "@onepix/domain";
import { createAssetBasedInput } from "@onepix/application";

function automaticAssetDraft() {
 const image=resourceRefSchema.parse({schema_version:1,id:`res_${"b".repeat(26)}`,task_id:"task_phase",digest:"b".repeat(64)}),video=resourceRefSchema.parse({schema_version:1,id:`res_${"c".repeat(26)}`,task_id:"task_phase",digest:"c".repeat(64)});
 const selection={provider_id:"ollama",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"fixture"};
 const input=createAssetBasedInput({schema_version:2,assets:[{kind:"image",display_name:"image.png",resource:image},{kind:"video",display_name:"video.mp4",resource:video}],analysis_selection:selection,text_selection:selection,authoring:{schema_version:1,narration:false,visual_kind:"image"},target_duration_seconds:15},{defaultTemplate:{id:"onepix.1080x1920.asset-default",version:"1.0.0",digest:"a".repeat(64)} as never});
 return app.productionPhaseDraftSchema.parse({schema_version:1,task_id:"task_phase",pipeline_id:"asset-based",context:{input:structuredClone(input)},title:"Mixed sources",objective:"Keep measured video coverage",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:450,duration_tolerance_frames:0},narration_requested:false,shots:[{id:"still",text:"First",duration_frames:225,source:{kind:"task-resource",ref:image},visual_motion:{kind:"still"}},{id:"video",text:"Second",duration_frames:225,source:{kind:"task-resource",ref:video},visual_motion:{kind:"native_video"}}]});
}
const measuredVideo=[{shot_id:"video",timing:{schema_version:1 as const,stream_index:0,duration_ticks:"15360",time_base:{numerator:1,denominator:15360}}}];
function allocator() {
 const allocate=(app as unknown as {allocateAutomaticAssetClock:(input:app.ProductionPhaseDraft,evidence:typeof measuredVideo)=>app.ProductionPhaseDraft["shots"]|undefined}).allocateAutomaticAssetClock;
 expect(allocate).toBeTypeOf("function");return allocate;
}
it("allocates automatic asset timing from exact video coverage without extending sources or changing total frames",()=>{
 const input=automaticAssetDraft(),before=structuredClone(input),allocate=allocator();
 expect(allocate(input,measuredVideo)?.map(shot=>shot.duration_frames)).toEqual([420,30]);
 input.shots[1]!.source_in_frame=6;
 expect(allocate(input,measuredVideo)?.map(shot=>shot.duration_frames)).toEqual([426,24]);
 input.shots[1]!.source_in_frame=0;input.output.fps={numerator:24000,denominator:1001};
 expect(allocate(input,measuredVideo)?.map(shot=>shot.duration_frames)).toEqual([427,23]);
 expect(before.shots.map(shot=>shot.duration_frames)).toEqual([225,225]);
});
it("preserves explicit or sealed clocks and refuses insufficient native video instead of inventing padding",()=>{
 const input=automaticAssetDraft(),allocate=allocator();
 const raw=input.context.input as Record<string,unknown>;
 const authoring=raw.authoring as Record<string,unknown>;
 authoring.output=input.output;expect(allocate(input,measuredVideo)).toBeUndefined();delete authoring.output;
 authoring.shots=[{id:"still",visual_kind:"image",duration_frames:225},{id:"video",visual_kind:"video"}];expect(allocate(input,measuredVideo)).toBeUndefined();delete authoring.shots;
 input.context.production_plan={};expect(allocate(input,measuredVideo)).toBeUndefined();delete input.context.production_plan;
 raw.animation={mode:"provider",selection:{provider_id:"dashscope",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"video"},parameters:{}};
 expect(()=>allocate(input,measuredVideo)).toThrow(/source_range/u);
});
it("rejects substituted, duplicate, or missing automatic video timing evidence",()=>{
 const input=automaticAssetDraft(),allocate=allocator();
 expect(()=>allocate(input,[])).toThrow(/evidence/u);
 expect(()=>allocate(input,[...measuredVideo,...measuredVideo])).toThrow(/evidence/u);
 expect(()=>allocate(input,[{...measuredVideo[0]!,shot_id:"foreign"}])).toThrow(/evidence/u);
});
it("keeps a pure still-image Asset clock unchanged without requesting video timing evidence",()=>{
 const input=automaticAssetDraft(),raw=input.context.input as Record<string,unknown>;
 (raw.assets as {kind:string}[])[1]!.kind="image";input.shots[1]!.visual_motion={kind:"still"};
 expect(allocator()(input,[])).toBeUndefined();
 expect(input.shots.map(shot=>shot.duration_frames)).toEqual([225,225]);
});
it("accepts only the measured automatic clock through the shared production coordinator",async()=>{
 const input=automaticAssetDraft(),document=creationFixture(),ref=(input.shots[0]!.source as {kind:"task-resource";ref:ReturnType<typeof resourceRefSchema.parse>}).ref;
 document.brief={...document.brief,title:input.title,objective:input.objective,output:input.output};
 document.resource_bindings=[];
 document.shots=[document.shots[0]!,document.shots[2]!].map((shot,index)=>({...shot,id:input.shots[index]!.id,intent:input.shots[index]!.text,duration_frames:index===0?420:30,visual_motion:input.shots[index]!.visual_motion!}));
 document.timeline.clips=[document.timeline.clips[0]!,document.timeline.clips[2]!].map((clip,index)=>({...clip,shot_id:input.shots[index]!.id,start_frame:index===0?0:420,duration_frames:index===0?420:30}));
 const result={schema_version:1 as const,phase_id:"phase_original",status:"unavailable" as const,request_digest:"a".repeat(64),draft:document,draft_ref:ref,assessment_ref:ref,reason:"Authored storyboard retained",clock_evidence:{schema_version:1 as const,sources:measuredVideo}};
 const service=(value:app.ProductionPhaseResult)=>new app.DefaultProductionPhaseService({prepare:async()=>value,reconcile:async()=>undefined});
 expect(await service(result).prepare(input,new AbortController().signal)).toEqual(result);
 const {clock_evidence:_,...withoutProof}=result;
 await expect(service(withoutProof).prepare(input,new AbortController().signal)).rejects.toThrow(/canonical_draft/u);
 const explicit=structuredClone(input);(explicit.context.input as Record<string,unknown>).authoring={schema_version:1,narration:false,visual_kind:"image",output:explicit.output};
 await expect(service(result).prepare(explicit,new AbortController().signal)).rejects.toThrow(/not_admitted/u);
 const wrong=structuredClone(document);wrong.shots[0]!.duration_frames=419;wrong.shots[1]!.duration_frames=31;wrong.timeline.clips[0]!.duration_frames=419;wrong.timeline.clips[1]!.start_frame=419;wrong.timeline.clips[1]!.duration_frames=31;
 await expect(service({...result,draft:wrong}).prepare(input,new AbortController().signal)).rejects.toThrow(/canonical_draft/u);
});

it("validates the canonical prepared work against the actual admitted shot clock before bulk can continue", async () => {
 const document=creationFixture(),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_phase",digest:"a".repeat(64)});
 const input={schema_version:1 as const,task_id:"task_phase",pipeline_id:"standard" as const,context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames})),narration_requested:true};
 const api=app as unknown as {DefaultProductionPhaseService:new(host:unknown)=>{prepare:(input:unknown,signal:AbortSignal)=>Promise<unknown>}};
 expect(api.DefaultProductionPhaseService).toBeTypeOf("function");
 const result={schema_version:1,phase_id:"phase_original",status:"unavailable",request_digest:"a".repeat(64),draft:document,draft_ref:ref,assessment_ref:ref,reason:"Preview renderer unavailable; authored storyboard retained",missing_audio:"Narration has not been synthesized"};
 const host={prepare:async()=>result,reconcile:async()=>undefined};
 expect(await new api.DefaultProductionPhaseService(host).prepare(input,new AbortController().signal)).toEqual(result);
 const wrong=structuredClone(document);wrong.shots[0]!.intent="Unreviewed replacement";
 await expect(new api.DefaultProductionPhaseService({...host,prepare:async()=>({...result,draft:wrong})}).prepare(input,new AbortController().signal)).rejects.toThrow(/canonical/u);
 const reordered=structuredClone(document);reordered.timeline.clips.reverse();
 await expect(new api.DefaultProductionPhaseService({...host,prepare:async()=>({...result,draft:reordered})}).prepare(input,new AbortController().signal)).rejects.toThrow(/order/u);
});

it("rejects a storyboard that drops an original source trim or locked source audio",async()=>{
 const document=creationFixture(),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_phase",digest:"a".repeat(64)});
 const input={schema_version:1,task_id:"task_phase",pipeline_id:"standard",context:{},title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:document.shots.map((shot,index)=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,...(index===2?{source:{kind:"task-resource",ref},source_in_frame:30,source_audio:{gain:0.5,locked:true},visual_motion:{kind:"native_video"}}:{})}))};
 const result={schema_version:1,phase_id:"phase_original",status:"unavailable",request_digest:"a".repeat(64),draft:document,draft_ref:ref,assessment_ref:ref,reason:"No renderer"};
 const service=new app.DefaultProductionPhaseService({prepare:async()=>result as app.ProductionPhaseResult,reconcile:async()=>undefined});
 await expect(service.prepare(input as app.ProductionPhaseDraft,new AbortController().signal)).rejects.toThrow(/canonical.*source/u);
});

it("seals only actual authored cue identities, with title on its actual shot",()=>{
 const document=creationFixture();document.shots[1]!.caption="Second scene";
 const api=app as unknown as {productionPhaseTargets:(value:typeof document)=>{kind:string;id:string}[]};
 expect(api.productionPhaseTargets).toBeTypeOf("function");
 expect(api.productionPhaseTargets(document).filter(target=>target.kind==="cue")).toEqual([{kind:"cue",id:"caption:shot_2"}]);
});

it("never seals a metadata title as a visible cue, and preserves an explicit recipe title",()=>{
 const document=creationFixture();document.brief.title="Metadata label";expect(app.productionPhaseTargets(document).some(target=>target.kind==="cue"&&target.id.startsWith("title:"))).toBe(false);
 document.shots[1]!.recipe={title:"Visible second title"} as never;expect(app.productionPhaseTargets(document).filter(target=>target.kind==="cue")).toEqual([{kind:"cue",id:"title:shot_2"}]);
});
