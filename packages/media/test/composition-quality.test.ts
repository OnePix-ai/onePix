import {expect,it} from "vitest";
import {artifactRefSchema,resourceRefSchema,type CreationQualityFindingV2} from "@onepix/domain";
import {creationFixture} from "../../domain/test/creation-fixture.js";
import * as media from "../src/index.js";
const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:"task_quality",kind:"video",digest:"b".repeat(64)});
function fixture(){
 const document=creationFixture();document.brief.title="晨光";document.shots.forEach((shot,index)=>shot.caption=`真实字幕${index}`);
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
