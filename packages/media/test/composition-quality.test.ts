import {expect,it} from "vitest";
import {artifactRefSchema,resourceRefSchema,creationShotRecipeSchema,type CreationQualityFindingV2} from "@onepix/domain";
import {creationFixture} from "../../domain/test/creation-fixture.js";
import * as media from "../src/index.js";
const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:"task_quality",kind:"video",digest:"b".repeat(64)});
function fixture(){
 const document=creationFixture();document.brief.title="晨光";document.shots[0]!.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)},parameters:{title:"晨光"},title:"晨光",layout:{id:"fixture",description:"Explicit measured title",layers:["media","title"],regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}}},overrides:{}});document.shots.forEach((shot,index)=>shot.caption=`真实字幕${index}`);
 delete document.resource_bindings[0]!.target_shot_id;
 const evidence:media.CompositionEvidence={schema_version:1,work:{id:document.id,revision:document.revision},video:{width:1080,height:1920,frames:600,fps:{numerator:30,denominator:1}},audio:null,motion:[],sources:[],rasters:[]};
 const scenes:media.CompositionScene[]=document.shots.map((shot,index)=>({shot_id:shot.id,background:"#000000",media:{rect:{x:0,y:0,width:1080,height:1920},fit:"contain",position:"center",corner_radius_px:0},layers:[{kind:"media"},...([...(index===0?["title" as const]:[]),"caption" as const]).map(role=>{
  const raster=artifactRefSchema.parse({...artifact,kind:"image",id:`art_${String(index*2+(role==="title"?0:1)).padStart(26,"0")}`}),measurement_ref=resourceRefSchema.parse({schema_version:1,id:`res_${String(index*2+(role==="title"?0:1)).padStart(26,"0")}`,task_id:artifact.task_id,digest:"c".repeat(64)});
  const layer:media.CompositionRasterPlane={kind:"raster",id:`${role}:${shot.id}`,artifact:raster,revision:0,start_frame:0,duration_frames:200,coordinate_space:"output",text:{measurement_ref,measurement:{schema_version:1,id:`measure_${role}_${shot.id}`,revision:0,renderer_id:"actual-test-measurement",renderer_version:"1",work:evidence.work,shot_id:shot.id,role,content:role==="title"?document.brief.title:shot.caption!,style:document.resource_bindings[0]!.ref,font_digests:["d".repeat(64)],width:1080,height:1920,bounds:[{x:100,y:100,width:200,height:50}],safe_area:{x:50,y:50,width:980,height:1820},raster_digest:raster.digest}}};
  evidence.rasters.push({id:layer.id,artifact:raster,revision:0,measurement_ref});return layer;
 })]}));
 return {document,evidence,scenes,artifact};
}
function assess(input:ReturnType<typeof fixture>):CreationQualityFindingV2[]{const fn=(media as unknown as {assessCompositionQuality:(input:unknown)=>CreationQualityFindingV2[]}).assessCompositionQuality;expect(fn).toBeTypeOf("function");return fn(input);}
it("checks every exact rendered cue and marks missing measurement coverage instead of passing",()=>{
 const input=fixture(),findings=assess(input),text=findings.filter(row=>row.category==="text-bounds");expect(text).toHaveLength(4);expect(text.every(row=>row.status==="pass")).toBe(true);expect(text[3]!.interval).toEqual({time_base:{numerator:1,denominator:30},start_pts:"400",end_pts:"600"});
 input.scenes[2]!.layers=[{kind:"media"}];expect(assess(input).find(row=>row.targets.some(target=>target.id==="caption:shot_3"))?.status).toBe("not-covered");
});
it("reports actual clipped bounds and wrong cue correspondence with stable target evidence",()=>{
 const input=fixture(),layer=input.scenes[1]!.layers[1]!;if(layer.kind!=="raster"||!layer.text)throw Error();layer.text.measurement.bounds[0]!.x=1050;
 expect(assess(input).find(row=>row.id==="text_caption_shot_2")).toMatchObject({status:"fail",targets:[{kind:"cue",id:"caption:shot_2"}],evidence:[layer.text.measurement_ref]});
 layer.text.measurement.content="different actual cue";expect(()=>assess(input)).toThrow("quality_text_correspondence_mismatch");
});
it("retains contextual example-copy concern, deliberate dark concern and optional silence",()=>{
 const input=fixture();input.document.shots[1]!.caption='讨论 “Lorem ipsum” 的历史';const layer=input.scenes[1]!.layers[1]!;if(layer.kind!=="raster"||!layer.text)throw Error();layer.text.measurement.content=input.document.shots[1]!.caption;
 input.evidence.decoded_visual=media.inspectDecodedLuminance({bytes:new Uint8Array(600),clock:Array.from({length:600},(_,i)=>({pts:String(i),duration:"1"})),time_base:{numerator:1,denominator:30},output_digest:artifact.digest,expected_frames:600,width:1,height:1});
 const findings=assess(input);expect(findings.find(row=>row.category==="placeholder-copy"&&row.targets[0]?.id==="caption:shot_2")).toMatchObject({status:"concern",uncertainty:"limited"});expect(findings.filter(row=>row.category==="blank-frames").every(row=>row.status==="concern")).toBe(true);expect(findings.some(row=>row.category==="audio-content"&&row.status==="fail")).toBe(false);
 input.evidence.decoded_visual.output_digest="f".repeat(64);expect(()=>assess(input)).toThrow("quality_decoded_output_mismatch");
});
it("fails actual output mismatch and visual holes; missing decoded evidence never passes",()=>{
 const input=fixture();input.evidence.video.frames=599;input.document.timeline.clips[1]!.start_frame++;
 const findings=assess(input);expect(findings.find(row=>row.category==="output-profile")?.status).toBe("fail");expect(findings.find(row=>row.category==="timeline")?.status).toBe("fail");expect(findings.find(row=>row.category==="blank-frames")?.status).toBe("not-covered");
});

it("checks delivery cadence for output and the original clock for timeline and cues",()=>{
 const input=fixture(),fps={numerator:24,denominator:1};
 const document={...input.document,delivery_fps:fps};
 const findings=assess({...input,document,evidence:{...input.evidence,video:{...input.evidence.video,fps,frames:480}}});
 expect(findings.find(row=>row.category==="output-profile")?.status).toBe("pass");
 expect(findings.find(row=>row.category==="timeline")?.status).toBe("pass");
 expect(findings.find(row=>row.id==="text_caption_shot_3")?.interval).toEqual({time_base:{numerator:1,denominator:30},start_pts:"400",end_pts:"600"});
});

it("reports exact mix windows and keeps spoken content unassessed",()=>{
 const input=fixture();
 const mix_windows=[
  {clip_id:"clip_1",start_sample:0,end_sample:320000,rms:0.25,peak:0.5,longest_digital_silence_samples:0},
  {clip_id:"clip_2",start_sample:320000,end_sample:640000,rms:0,peak:0,longest_digital_silence_samples:320000},
  {clip_id:"clip_3",start_sample:640000,end_sample:960000,rms:0.125,peak:0.25,longest_digital_silence_samples:4800},
 ];
 input.evidence.audio={sample_rate:48000,channels:2,content_samples:960000,pre_encode_samples:960000,
  pre_encode_digest:"a".repeat(64),decoded_samples:960000,terminal_padding_samples:0,padding_peak:0,padding_rms:0};
 const archived=assess(input);
 Object.assign(input.evidence.audio,{mix_windows});
 const findings=assess(input);
 const mix=findings.filter(row=>row.id.startsWith("audio_mix_window_"));
 expect(mix).toHaveLength(3);
 expect(mix[1]).toMatchObject({category:"audio-content",status:"pass",targets:[{kind:"clip",id:"clip_2"}],
  interval:{time_base:{numerator:1,denominator:48000},start_pts:"320000",end_pts:"640000"},
  coverage:{kind:"complete",examined_frames:200,total_frames:200}});
 expect(mix[0]!.explanation).toContain("-12.04 dBFS");
 expect(findings.filter(row=>!row.id.startsWith("audio_mix_window_"))).toEqual(archived);
 expect(findings.find(row=>row.id==="audio_content_unavailable")?.status).toBe("not-covered");
 const options={reservedFindingSlots:1024-archived.length-1};
 expect(media.assessCompositionQuality(input,options)).toEqual([...archived,mix[0]]);
 mix_windows[1]!.clip_id="unknown_clip";
 expect(()=>assess(input)).toThrow("quality_audio_mix_window_mismatch");
});

it("recomputes original metadata-title findings only with an authenticated host producing policy",()=>{
 const input=fixture();delete input.document.shots[0]!.recipe;
 const current=media.assessCompositionQuality(input);expect(current.some(row=>row.id==="text_title_shot_1")).toBe(false);
 const historical=media.assessCompositionQuality(input,{historicalTitleFallback:true});
 expect(historical.find(row=>row.id==="text_title_shot_1")).toMatchObject({category:"text-bounds",status:"pass",targets:[{kind:"cue",id:"title:shot_1"}]});
 expect(historical.filter(row=>row.id!=="text_title_shot_1")).toEqual(current);
 const plane=input.scenes[0]!.layers.find(row=>row.kind==="raster"&&row.text?.measurement.role==="title");if(plane?.kind!=="raster"||!plane.text)throw Error("fixture");plane.text.measurement.content="forged";expect(()=>media.assessCompositionQuality(input,{historicalTitleFallback:true})).toThrow("quality_text_correspondence_mismatch");
});
