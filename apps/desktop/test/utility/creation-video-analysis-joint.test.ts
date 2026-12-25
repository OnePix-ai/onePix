import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {canonicalCreationValue,creationAssetAnalysisInputSchema,creationMaterializationProofSchema} from "@onepix/application";
import type {VisionAnalysisRequest,ProviderRegistryLease} from "@onepix/model-ports";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {analyzeCreationVideo,verifyCreationVideoEvidence} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-video-analysis.js";

const signal=new AbortController().signal,hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const requirements=[{id:"children",kind:"character",shot_ids:["shot_1","shot_3"],invariants:"The same two children, age eight, in yellow jackets.",visual_inputs:[]},{id:"art",kind:"style",shot_ids:["shot_1","shot_2","shot_3"],invariants:"Watercolor cartoon throughout.",visual_inputs:[]}];
function fixture(maxFrames=3,deliveryFps?:number){
 const task_id="task_joint_analysis",session=`task_session_${"a".repeat(26)}`,document=creationFixture();
 document.brief.output={...document.brief.output,fps:{numerator:4,denominator:1},duration_frames:12};
 if(deliveryFps!==undefined)document.delivery_fps={numerator:deliveryFps,denominator:1};
 document.shots.forEach((shot,index)=>shot.duration_frames=[1,7,4][index]!);
 document.timeline.clips.forEach((clip,index)=>Object.assign(clip,{start_frame:[0,1,8][index],duration_frames:[1,7,4][index]}));
 Object.assign(document,{continuity:{schema_version:1,visual_pins:[],voice_pins:[],requirements:structuredClone(requirements)}});
 let resourceIndex=0;const resourceBytes=new Map<string,{bytes:Uint8Array;mediaType:string;size:number}>(),records:Array<Record<string,unknown>>=[],artifactBytes=new Map<string,Uint8Array>();
 const resource=(bytes:Uint8Array,mediaType:string)=>{const ref=resourceRefSchema.parse({schema_version:1,id:`res_${String(++resourceIndex).padStart(26,"0")}`,task_id,digest:createHash("sha256").update(bytes).digest("hex")});resourceBytes.set(ref.id,{bytes,mediaType,size:bytes.length});return ref;};
 const resources={resolve:async(ref:{id:string})=>resourceBytes.get(ref.id)!,putJson:async(_task:string,value:unknown)=>resource(new TextEncoder().encode(JSON.stringify(value)),"application/json"),putDerivedMedia:async(_task:string,value:{bytes:Uint8Array;mediaType:string})=>resource(value.bytes,value.mediaType)};
 const target=resource(new Uint8Array([1,2,3]),"video/mp4"),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:"task_producer",kind:"video",digest:target.digest});
 const source={kind:"composition-publication",artifact,proof:{schema_version:1,task_session_id:session,scope:{kind:"global"},work:{id:document.id,revision:document.revision,digest:hash(document),render_input_digest:hash(document)},publication:{kind:"pipeline-run",owner_id:"owner",owner_digest:hash("owner"),parent_operation_id:"producer",admission_digest:hash("producer"),receipt:{...target,task_id:artifact.task_id}},record:{schema_version:1,task_id:artifact.task_id,kind:"video",path:"composition/final.mp4",sha256:artifact.digest,size:3,created_at:"2026-10-02T00:00:00Z"}}};
 const input=creationAssetAnalysisInputSchema.parse({schema_version:2,source,mode:"video",question:"Check the requested children, wardrobe and art style across their declared shots.",selection:{provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"vision"},authorization_digest:hash("scope"),limits:{...DEFAULT_CREATION_ANALYSIS_LIMITS,max_frames:maxFrames,max_provider_calls:1},deadline:"2026-10-02T00:02:00Z"});
 const proof=creationMaterializationProofSchema.parse({schema_version:2,source:input.source,target,task_session_id:session,work_id:document.id,role:"analysis-input",byte_count:3,media_type:"video/mp4",comparisons:[]}),admission={task_id,task_session_id:session,operation_id:"joint",document},calls:Array<Record<string,unknown>>=[],requests:VisionAnalysisRequest[]=[];
 let timestamps:number[]=[],response:unknown;
 const nativeFps=deliveryFps??4,decodedFrames=3*nativeFps;
 const clock={source_digest:target.digest,time_base:{numerator:1,denominator:nativeFps},start_pts:"20",end_pts:String(20+decodedFrames),decoded_frames:decodedFrames};
 const media={detectSceneCuts:async()=>({kind:"scene-cut-candidates",...clock,coverage:"full-decoded-clock",threshold:0.3,capped:false,candidates:[]}),sampleFrames:async(job:{timestamps_ms:number[];outputs:Array<{id:string}>})=>{timestamps=job.timestamps_ms;const frames=job.timestamps_ms.map((ms,index)=>{const bytes=new Uint8Array([index+10]),digest=createHash("sha256").update(bytes).digest("hex"),path=`samples/${index}.png`,frame_index=Math.floor(ms*nativeFps/1000);artifactBytes.set(path,bytes);records.push({path,sha256:digest,size:bytes.length});return{requested_ms:ms,pts:String(20+frame_index),duration_ticks:"1",frame_index,artifact:artifactRefSchema.parse({schema_version:1,id:job.outputs[index]!.id,task_id,kind:"image",digest}),path,width:64,height:48};});return{kind:"sampled-frames",...clock,coverage:"sampled-only",frames};}};
 const entry={dependencies:{artifacts:{get:async(_task:string,path:string)=>artifactBytes.get(path),list:async()=>records}},sessions:{get:async()=>({operations:[{id:"joint",provider_calls:calls}]})}};
 const lease={resolveVision:()=>({analyze:async(request:VisionAnalysisRequest)=>{requests.push(request);const output={adapter:{id:"fixture-vision",version:"1.0.0"},diagnostics:[],response_format:"json",response:response??{frames:timestamps.map((_,sample_index)=>({sample_index,description:["Cartoon children in yellow coats","Live action children","Live action adults"][sample_index]})),continuity:[{requirement_id:"children",dimension:"identity-age",status:maxFrames<3?"unavailable":"concern",sample_indices:maxFrames<3?[0]:[0,2],explanation:"The final sampled characters appear adult."},{requirement_id:"children",dimension:"clothing",status:maxFrames<3?"unavailable":"consistent",sample_indices:maxFrames<3?[0]:[0,2],explanation:"Yellow clothing in the examined samples."},{requirement_id:"art",dimension:"style",status:"concern",sample_indices:timestamps.map((_,i)=>i),explanation:"Cartoon and live action styles differ."}]}};const call={id:"call_joint",request_digest:hash(request),provider_task_id:task_id,capability:"vision",status:"succeeded",result_ref:await resources.putJson(task_id,{call_id:"call_joint",request_digest:hash(request),provider_task_id:task_id,output})};calls.push(call);return output;}})} as unknown as ProviderRegistryLease;
 const options={entry:()=>entry as never,resources:resources as never,media:media as never};
 const scoped=()=>{
  const original=resourceBytes.get(target.id)!.bytes,source=input.source;
  if(source.kind!=="composition-publication")throw Error("fixture");
  document.continuity!.requirements=[];source.proof.work.digest=hash(document);proof.source=source;
  proof.video_snapshot=true;proof.media_type="application/json";
  proof.target=resource(new TextEncoder().encode(JSON.stringify({artifact:source.artifact})),proof.media_type);
  Object.assign(media,{detectSceneCuts:async()=>{throw Error("A scoped request must not scan the rest for cuts");},
   executeAnalysisSource:async(job:Parameters<typeof media.sampleFrames>[0]&{scope:string;video:{digest:string}},bytes:Uint8Array)=>{
    expect(job.scope).toBe("composition");expect(job.video.digest).toBe(source.artifact.digest);expect(bytes).toEqual(original);
    return media.sampleFrames(job);
   }});
  return original;
 };
 const reference=()=>{
  const bytes=new Uint8Array([201]),target=resource(bytes,"image/png"),original=document.artifacts[0]!;if(original.kind!=="image"||input.source.kind!=="composition-publication")throw Error("fixture");original.digest=target.digest;original.content=artifactRefSchema.parse({...original.content,digest:target.digest});
  document.continuity!.visual_pins=[{id:"hero",kind:"character",artifact:{id:original.id,revision:original.revision},locked:true}];document.continuity!.requirements![0]!.visual_inputs=[{pin_id:"hero",role:"reference_image"}];input.source.proof.work.digest=hash(document);proof.source=input.source;
  const source={kind:"workspace-adoption" as const,origin:{id:`adoption_${"a".repeat(26)}`,receipt_digest:hash("adoption")},artifact:original.content};input.comparisons.push({role:"reference",purpose:"identity",source});proof.comparisons.push({role:"reference",purpose:"identity",proof:{schema_version:2,source,target,task_session_id:session,work_id:document.id,role:"analysis-input",byte_count:bytes.length,media_type:"image/png"}});
  Object.assign(media,{imagePreview:async(job:{output:{id:string}})=>{const path="samples/reference.png";artifactBytes.set(path,bytes);records.push({path,sha256:target.digest,size:bytes.length});return{kind:"image-preview",source_digest:target.digest,source_width:64,source_height:48,orientation:1,width:64,height:48,path,artifact:artifactRefSchema.parse({schema_version:1,id:job.output.id,task_id,kind:"image",digest:target.digest})};}});
 };
 const candidate=()=>{
  const bytes=new Uint8Array([202]),target=resource(bytes,"video/mp4");
  const artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"b".repeat(26)}`,task_id:"task_candidate",kind:"video",digest:target.digest});
  const source={kind:"workspace-adoption" as const,origin:{id:`adoption_${"b".repeat(26)}`,receipt_digest:hash("candidate")},artifact};
  input.comparisons.push({role:"candidate",purpose:"performance",source});
  proof.comparisons.push({role:"candidate",purpose:"performance",proof:{schema_version:2,source,target,task_session_id:session,work_id:document.id,role:"analysis-input",byte_count:bytes.length,media_type:"video/mp4"}});
  const {sampleFrames,detectSceneCuts}=media;
  Object.assign(media,{
   detectSceneCuts:async(job:{video:{digest:string}})=>({...await detectSceneCuts(),source_digest:job.video.digest}),
   sampleFrames:async(job:Parameters<typeof sampleFrames>[0]&{video:{digest:string}})=>{
    const sampled=await sampleFrames(job);
    sampled.source_digest=job.video.digest;
    for(const frame of sampled.frames){
     frame.path=`samples/${frame.artifact.id}.png`;
     const bytes=new Uint8Array([frame.frame_index,job.video.digest===target.digest?255:0]);
     frame.artifact.digest=createHash("sha256").update(bytes).digest("hex");
     artifactBytes.set(frame.path,bytes);records.push({path:frame.path,sha256:frame.artifact.digest,size:bytes.length});
    }
    return sampled;
   },
  });
  return artifact;
 };
 return{document,options,media,lease,admission,input,proof,requests,reference,candidate,scoped,timestamps:()=>timestamps,response:(value:unknown)=>response=value,run:(original?:Uint8Array,verifyBeforeProvider?:()=>Promise<void>)=>analyzeCreationVideo(options,lease,admission as never,input,proof,async()=>{},signal,original,verifyBeforeProvider)};
}

it("refuses a mismatched primary sample before paying for a comparison",async()=>{
 const h=fixture(6);h.candidate();
 const sample=h.media.sampleFrames;
 let first=true;
 h.media.sampleFrames=async job=>{
  const samples=await sample(job);
  if(first)samples.source_digest=hash("different");
  first=false;
  return samples;
 };
 await expect(h.run()).rejects.toThrow("analysis_native_proof_mismatch");
 expect(h.requests).toHaveLength(0);
});

it("compares a candidate take and reference in one vision request with a shared frame budget and replayable proof",async()=>{
 const h=fixture(6),artifact=h.candidate();h.reference();
 const decision={comparison_index:0,status:"prefer-candidate",primary_indices:[0,2],candidate_indices:[0,2],explanation:"Only the candidate keeps the jacket."};
 h.response({frames:[0,1,2].map(sample_index=>({sample_index,description:"Observed"})),comparisons:[decision]});
 const evidence=await h.run(),request=h.requests[0]!;
 expect(request.inputs).toHaveLength(7);
 expect(request.prompt).toContain('"reference_slots":[{"input_slot":4,"pin_id":"hero"');
 expect(request.prompt).toContain('"input_slots":[5,6,7]');
 expect(evidence.video).toMatchObject({comparisons:[{...decision,artifact,frames:[{frame_index:0},{frame_index:5},{frame_index:11}]}]});
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
 expect(h.requests).toHaveLength(1);
 const changed=structuredClone(evidence);changed.video!.comparisons![0]!.status="prefer-primary";
 await expect(verifyCreationVideoEvidence(h.options,h.admission as never,h.input,changed,signal)).rejects.toThrow("analysis_native_evidence_changed");
});

it("does not accept a preference based on an unsupplied frame or spend with an inadequate budget",async()=>{
 const limited=fixture(1);limited.candidate();
 await expect(limited.run()).rejects.toThrow("analysis_comparison_frame_budget");
 expect(limited.requests).toHaveLength(0);
 const h=fixture(6);h.candidate();
 h.response({frames:[{sample_index:0,description:"Observed"}],comparisons:[{comparison_index:0,status:"prefer-primary",primary_indices:[1],candidate_indices:[7],explanation:"Unsupported"}]});
 const evidence=await h.run();
 expect(evidence.video).toMatchObject({comparisons:[{status:"unavailable",primary_indices:[],candidate_indices:[]}]});
});

it("spreads a limited general review across the timeline instead of only checking the opening",async()=>{
 const h=fixture(2);h.document.continuity!.requirements=[];
 if(h.input.source.kind!=="composition-publication")throw Error("fixture");
 h.input.source.proof.work.digest=hash(h.document);h.proof.source=h.input.source;
 h.response({frames:[0,1].map(sample_index=>({sample_index,description:"Observed"}))});
 await h.run();
 expect(h.timestamps()).toEqual([0,2250]);
});

it("requires fresh authorization after scoped sampling before calling the vision provider",async()=>{
 const h=fixture(),original=h.scoped();h.input.video_frame_range={start_frame:5,end_frame:8};
 const verify=vi.fn(async()=>{throw Error("creation_original_cancelled");});
 await expect(h.run(original,verify)).rejects.toThrow("creation_original_cancelled");
 expect(h.timestamps()).toEqual([1250,1500,1750]);
 expect(verify).toHaveBeenCalledOnce();
 expect(h.requests).toHaveLength(0);
});

it("compares authenticated shot samples together with one accounted structured vision call",async()=>{
 const h=fixture(),evidence=await h.run();
 expect(h.timestamps()).toEqual([0,1000,2250]);expect(h.requests).toHaveLength(1);expect(h.requests[0]).toMatchObject({response_format:"json",inputs:[{kind:"image"},{kind:"image"},{kind:"image"}]});
 expect(evidence.video).toMatchObject({frames:[{frame_index:0},{frame_index:4},{frame_index:9}],continuity:{policy_version:"sampled-continuity-v1",requirements:[{id:"children",shot_ids:["shot_1","shot_3"],sample_indices:[0,2],uncovered_shot_ids:[]},{id:"art",sample_indices:[0,1,2]}],observations:[{dimension:"identity-age",status:"concern",sample_indices:[0,2]},{dimension:"clothing",status:"consistent"},{dimension:"style",status:"concern"}]}});
 expect(evidence.provider_result_refs).toHaveLength(1);
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);expect(h.requests).toHaveLength(1);
});

it("attributes actual delivered frames to the corresponding editorial shots",async()=>{
 const h=fixture(3,2),evidence=await h.run();
 expect(h.timestamps()).toEqual([0,1000,2500]);
 expect(evidence.video).toMatchObject({decoded_frames:6,frames:[{frame_index:0},{frame_index:2},{frame_index:5}],continuity:{requirements:[{id:"children",sample_indices:[0,2],uncovered_shot_ids:[]},{id:"art",sample_indices:[0,1,2]}]}});
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
});

it("retains short-shot coverage and records the shots omitted by the original frame limit",async()=>{
 const h=fixture(2),evidence=await h.run();expect(h.timestamps()).toEqual([0,1000]);
 expect(evidence.video).toMatchObject({continuity:{requirements:[{id:"children",sample_indices:[0],uncovered_shot_ids:["shot_3"]},{id:"art",uncovered_shot_ids:["shot_3"]}]}});
});

it.each(["foreign-sample","foreign-scope","wrong-dimension","incomplete-positive","missing"])("preserves independent observations when the continuity response has %s evidence",async(mode)=>{
 const h=fixture();
 const invalidRow={requirement_id:mode==="foreign-scope"?"invented":"children",dimension:mode==="wrong-dimension"?"scene":"identity-age",status:mode==="incomplete-positive"?"consistent":"concern",sample_indices:mode==="foreign-sample"?[1]:[0],explanation:"Unproven claim"};
 h.response({frames:[0,1,2].map(sample_index=>({sample_index,description:"Observed"})),continuity:[
  ...(mode==="missing"?[]:[invalidRow]),
  {requirement_id:"children",dimension:"clothing",status:"consistent",sample_indices:[0,2],explanation:"Clothing observed"},
  {requirement_id:"art",dimension:"style",status:"concern",sample_indices:[0,1,2],explanation:"Style observed"},
 ]});

 const evidence=await h.run();
 expect(evidence.coverage).toEqual({kind:"sampled-video",sample_count:3,complete:false});
 expect(evidence.video?.continuity?.observations).toMatchObject([
  {requirement_id:"children",dimension:"identity-age",status:"unavailable",sample_indices:[]},
  {requirement_id:"children",dimension:"clothing",status:"consistent",sample_indices:[0,2],explanation:"Clothing observed"},
  {requirement_id:"art",dimension:"style",status:"concern",sample_indices:[0,1,2],explanation:"Style observed"},
 ]);
 expect(evidence.video?.continuity?.observations[0]?.explanation).not.toBe("Unproven claim");
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
});

it("ignores a comparison image reported as a sampled frame",async()=>{
 const h=fixture(1);h.reference();
 h.response({frames:[
  {sample_index:0,description:"Valid video sample"},
  {sample_index:1,description:"Only the comparison image"},
 ],continuity:[]});

 const evidence=await h.run();
 expect(h.requests[0]?.inputs).toHaveLength(2);
 expect(evidence.coverage).toEqual({kind:"sampled-video",sample_count:1,complete:false});
 expect(evidence.video?.scenes[0]).toMatchObject({sample_indices:[0],basis:"sampled-visual-evidence"});
 expect(evidence.text).toContain("Valid video sample");
 expect(evidence.text).not.toContain("Only the comparison image");
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
});

it("keeps an unambiguous frame when other reports are duplicated or missing",async()=>{
 const h=fixture();
 h.response({frames:[
  {sample_index:0,description:"Ambiguous first report"},
  {sample_index:0,description:"Ambiguous second report"},
  {sample_index:1,description:"Independent valid frame"},
 ],continuity:[
  {requirement_id:"children",dimension:"clothing",status:"consistent",sample_indices:[0,2],explanation:"Claims coverage of two unobserved shots"},
  {requirement_id:"art",dimension:"style",status:"concern",sample_indices:[1],explanation:"Style concern in the valid frame"},
 ]});

 const evidence=await h.run();
 expect(evidence.coverage).toEqual({kind:"sampled-video",sample_count:1,complete:false});
 expect(evidence.text).toContain("Independent valid frame");
 expect(evidence.text).not.toContain("Ambiguous");
 expect(evidence.video?.scenes[0]).toMatchObject({sample_indices:[1],basis:"sampled-visual-evidence"});
 expect(evidence.video?.continuity?.observations).toMatchObject([
  {requirement_id:"children",dimension:"identity-age",status:"unavailable",sample_indices:[]},
  {requirement_id:"children",dimension:"clothing",status:"unavailable",sample_indices:[]},
  {requirement_id:"art",dimension:"style",status:"concern",sample_indices:[1]},
 ]);
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
});

it("rejects a response when no unambiguous video frame was observed",async()=>{
 const h=fixture(1);
 h.response({frames:[{sample_index:1,description:"No match in the video samples"}],continuity:[]});
 await expect(h.run()).rejects.toThrow(/sample.*observation|sample.*evidence/);
});

it("describes composed shots without declaring a shared cast when no continuity scope is authored",async()=>{
 const h=fixture();h.document.continuity!.requirements=[];
 if(h.input.source.kind!=="composition-publication")throw Error("fixture");h.input.source.proof.work.digest=hash(h.document);h.proof.source=h.input.source;
 h.response({frames:[0,1,2].map(sample_index=>({sample_index,description:"Different intentional scenes."})),continuity:[]});
 const evidence=await h.run();expect(h.timestamps()).toEqual([0,1000,2250]);expect(evidence.video?.continuity?.observations).toEqual([]);
});

it("does not produce a semantic verdict without an available original vision selection",async()=>{
 const h=fixture();delete h.input.selection;await expect(h.run()).rejects.toThrow("analysis_video_adapter_unavailable");expect(h.requests).toHaveLength(0);
});

it("rejects a changed authored scope before spending on the joint review",async()=>{
 const h=fixture();h.document.continuity!.requirements![0]!.invariants="A changed scope";
 await expect(h.run()).rejects.toThrow("analysis_continuity_original_work_mismatch");expect(h.requests).toHaveLength(0);
});

it("binds a supplied pinned reference to its declared character scope and exact joint image slot",async()=>{
 const h=fixture();h.reference();const evidence=await h.run();expect(h.requests[0]!.inputs).toHaveLength(4);
 expect(h.requests[0]!.prompt).toContain('"reference_slots":[{"input_slot":4,"pin_id":"hero","role":"reference_image"}]');
 expect(evidence.video?.continuity?.requirements[0]?.id).toBe("children");
});

it("retains the exact two sides of a requested cut as source-bound evidence",async()=>{
 const h=fixture(),original=h.scoped();h.input.transition_frames=[8];
 h.response({frames:[{sample_index:0,description:"Cup on the tray"},{sample_index:1,description:"Cup already in hand"}],continuity:[],transitions:[{cut_frame:8,status:"concern",explanation:"The cup changes place without visible handover."}]});
 const evidence=await h.run(original);
 expect(h.timestamps()).toEqual([1750,2000]);
 expect(h.requests[0]!.prompt).toContain("Exact cut pairs");
 expect(evidence.video).toMatchObject({frames:[{frame_index:7},{frame_index:8}],scenes:[],transitions:[{
  cut_frame:8,left_sample:0,right_sample:1,left_shot_id:"shot_2",right_shot_id:"shot_3",status:"concern",
 }]});
 expect(evidence.video?.cuts).toBeUndefined();
 expect(await verifyCreationVideoEvidence(h.options,h.admission as never,h.input,evidence,signal)).toEqual(evidence);
});

it("retains only sampled frame coverage for the requested segment",async()=>{
 const h=fixture(),original=h.scoped();h.input.video_frame_range={start_frame:5,end_frame:8};
 h.response({frames:[0,1,2].map(sample_index=>({sample_index,description:"A sampled pose"})),continuity:[]});
 const evidence=await h.run(original);
 expect(evidence.coverage).toEqual({kind:"sampled-video",sample_count:3,complete:false});
 expect(evidence.video).toMatchObject({frame_range:{start_frame:5,end_frame:8},frames:[{frame_index:5},{frame_index:6},{frame_index:7}],scenes:[{start_pts:"25",end_pts:"28",sample_indices:[0,1,2]}]});
});

it("reads a scoped frame range in the delivered video's frame clock",async()=>{
 const h=fixture(3,8),original=h.scoped();h.input.video_frame_range={start_frame:20,end_frame:23};
 h.response({frames:[0,1,2].map(sample_index=>({sample_index,description:"A sampled pose"})),continuity:[]});
 const evidence=await h.run(original);
 expect(h.timestamps()).toEqual([2500,2625,2750]);
 expect(evidence.video).toMatchObject({decoded_frames:24,frame_range:{start_frame:20,end_frame:23},frames:[{frame_index:20},{frame_index:21},{frame_index:22}]});
});

it("keeps canonical cut identities while sampling adjacent delivery frames",async()=>{
 const h=fixture(3,2),original=h.scoped();h.input.transition_frames=[8];
 h.response({frames:[0,1].map(sample_index=>({sample_index,description:"Observed"})),continuity:[],transitions:[{cut_frame:8,status:"consistent",explanation:"The same cup remains visible."}]});
 const evidence=await h.run(original);
 expect(h.timestamps()).toEqual([1500,2000]);
 expect(evidence.video).toMatchObject({frames:[{frame_index:3},{frame_index:4}],transitions:[{cut_frame:8,left_shot_id:"shot_2",right_shot_id:"shot_3",left_sample:0,right_sample:1,status:"consistent"}]});
});

it("keeps derived review images within the original provider input byte budget",async()=>{
 const h=fixture(),original=h.scoped();h.input.transition_frames=[8];
 h.input.limits.max_source_bytes=1;
 await expect(h.run(original)).rejects.toThrow("analysis_sample_media_limit");
 expect(h.requests).toHaveLength(0);
});
