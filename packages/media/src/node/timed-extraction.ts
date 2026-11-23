import {createHash} from "node:crypto";
import {join} from "node:path";
import {artifactRefSchema,relativeArtifactPathSchema} from "@onepix/domain";
import type {ArtifactStore} from "@onepix/application";
import type {MediaJob} from "../contracts/media-job.js";
import {sampledFramesSchema,sceneCutCandidatesSchema,type SampledFrames} from "../contracts/timed-extraction.js";
import {CompositionError,compositionLimits} from "../contracts/composition.js";
import {FfmpegProbeAdapter} from "./probe-adapter.js";
import {MediaExecutionError} from "./media-executor.js";
import {inspectFrameClock,compositionProcess,boundedCompositionBytes,type CompositionIO} from "./composition-inspection.js";
import {inspectPng} from "./png-inspection.js";
type Job=Extract<MediaJob,{kind:"sampleFrames"|"detectSceneCuts"}>;
/** Half-open decoded intervals. Gaps and overlapping coverage are not guessed. */
export function coveringFrameIndex(frames:readonly {pts:string;duration:string}[],timeBase:{numerator:number;denominator:number},requestedMs:number):number {
 const scale=BigInt(timeBase.numerator)*1000n;
 const requested=BigInt(frames[0]!.pts)*scale+BigInt(requestedMs)*BigInt(timeBase.denominator);
 let selected=-1;
 for(const [index,frame] of frames.entries()){
  const start=BigInt(frame.pts)*scale,end=(BigInt(frame.pts)+BigInt(frame.duration))*scale;
  if(start<=requested&&requested<end){
   if(selected!==-1)throw new CompositionError("SOURCE_TIMING",[],"Overlapping decoded frames cover requested offset");
   selected=index;
  }
 }
 if(selected<0)throw new CompositionError("SOURCE_TIMING",[],"No decoded frame covers requested offset");
 return selected;
}

async function decodeCompositionSamples(io:CompositionIO,inputPath:string,frameIndices:readonly number[],width:number,height:number) {
 const indices=[...new Set(frameIndices)];
 const candidate=await io.workspace.createCandidate("png");
 const paths=indices.map((_,index)=>join(candidate.root,`sample-${String(index+1).padStart(2,"0")}.png`));
 const selection=indices.map(index=>`eq(n\\,${index})`).join("+");
 const result=await io.runner.run({executable:"ffmpeg",argv:["-hide_banner","-loglevel","error","-nostdin","-y","-noautorotate","-i",inputPath,"-map","0:v:0","-an",
  "-vf",`select=${selection},scale=${width}:${height},setsar=1`,"-fps_mode","passthrough","-frames:v",String(paths.length),"-c:v","png","-start_number","1",join(candidate.root,"sample-%02d.png")],
  cwd:io.workspace.work,candidatePaths:paths,candidateRoot:candidate.root,correlationId:io.context.correlationId,signal:io.context.signal,timeoutMs:120000,logBudgetBytes:262144});
 if(!result.ok)throw new MediaExecutionError(result.diagnostic);
 return new Map(indices.map((frame,index)=>[frame,paths[index]!]));
}
export async function executeTimedExtraction(job:Job,io:CompositionIO,store:ArtifactStore){
 const check=async()=>{io.context.signal.throwIfAborted();await io.context.admit?.();};await check();
 const composition=job.kind==="sampleFrames"&&job.scope==="composition";
 const maxBytes=composition?compositionLimits.maxSourceBytes:20*1024*1024,maxFrames=composition?compositionLimits.maxFrames:3600,maxSeconds=composition?compositionLimits.maxDurationSeconds:120;
 const input=await io.snapshot(job.video);if(input.bytes.byteLength>maxBytes)throw new CompositionError("LIMIT",[],"Analysis video exceeds byte budget");
 const inspection=await new FfmpegProbeAdapter(io.runner).inspect(input.path,{correlationId:io.context.correlationId,cwd:io.workspace.work,signal:io.context.signal,countFrames:!composition});
 const video=inspection.probe.streams.find(value=>value.codec_type==="video"),exact=inspection.timing.videoExact;
 if(!video||!exact?.time_base||(!composition&&(!exact.decoded_frames||Number(exact.decoded_frames)>maxFrames))||inspection.probe.format.duration>maxSeconds)throw new CompositionError("SOURCE_TIMING",[],"Analysis requires bounded decoded video timing");
 const frames=await inspectFrameClock(io,input.path,"v:0",maxFrames);
 if((!composition&&frames.length!==Number(exact.decoded_frames))||frames.some((frame,index)=>index>0&&BigInt(frame.pts)<=BigInt(frames[index-1]!.pts)))throw new CompositionError("SOURCE_TIMING",[],"Analysis decoded clock is incomplete or unordered");
 const first=frames[0]!,last=frames.at(-1)!,end=BigInt(last.pts)+BigInt(last.duration),time_base=exact.time_base;
 const durationMs=Number(end-BigInt(first.pts))*time_base.numerator*1000/time_base.denominator;
 if(durationMs>maxSeconds*1000||durationMs<=0)throw new CompositionError("LIMIT",[],"Analysis duration exceeds capacity");
 const clock={source_digest:createHash("sha256").update(input.bytes).digest("hex"),time_base,start_pts:first.pts,end_pts:String(end),decoded_frames:frames.length};
 if(job.kind==="sampleFrames"){
  const scale=Math.min(1,1920/video.width,1920/video.height),width=Math.max(1,Math.floor(video.width*scale)),height=Math.max(1,Math.floor(video.height*scale));
  const sampled:SampledFrames["frames"]=[];
  const selected=job.timestamps_ms.map(requested_ms=>{
   if(requested_ms>=durationMs)throw new CompositionError("SOURCE_TIMING",[],"Requested sample is outside video content");
   // Compare integer rational timestamps; render exactly that decoded ordinal without seeking/rebasing.
   return coveringFrameIndex(frames,time_base,requested_ms);
  });
  await check();
  const paths=composition?await decodeCompositionSamples(io,input.path,selected,width,height):undefined;
  for(const [i,requested_ms] of job.timestamps_ms.entries()){
   const index=selected[i]!;
   await check();const path=paths?.get(index)??await compositionProcess(io,["-noautorotate","-i",input.path,"-map","0:v:0","-an","-vf",`trim=start_frame=${index}:end_frame=${index+1},setpts=PTS-STARTPTS,scale=${width}:${height},setsar=1`,"-frames:v","1","-c:v","png","-update","1"],"png");
   const bytes=await boundedCompositionBytes(path,4*1024*1024);inspectPng(bytes,{width,height,maxBytes:4*1024*1024});
   const artifact=artifactRefSchema.parse({...job.outputs[i],digest:createHash("sha256").update(bytes).digest("hex")}),relative=relativeArtifactPathSchema.parse(`media/${artifact.id}.png`);
   await check();const record=await store.put({task_id:artifact.task_id,kind:"image",path:relative,bytes,admit:check});
   if(record.sha256!==artifact.digest||record.size!==bytes.byteLength||record.task_id!==artifact.task_id||record.path!==relative||record.kind!=="image")throw new CompositionError("OUTPUT_INVALID",[],"Sample publication differs from decoded bytes");
   sampled.push({requested_ms,pts:frames[index]!.pts,duration_ticks:frames[index]!.duration,frame_index:index,artifact,path:relative,width,height});
  }
  await check();return sampledFramesSchema.parse({kind:"sampled-frames",...clock,coverage:"sampled-only",frames:sampled});
 }
 await check();
 const result=await io.runner.run({executable:"ffmpeg",argv:["-hide_banner","-loglevel","info","-nostdin","-copyts","-noautorotate","-i",input.path,"-map","0:v:0","-an","-vf",`select=gt(scene\\,${job.threshold}),showinfo,metadata=mode=print:key=lavfi.scene_score`,"-fps_mode","passthrough","-f","null","-"],cwd:io.workspace.work,correlationId:io.context.correlationId,signal:io.context.signal,timeoutMs:120000,logBudgetBytes:262144});
 if(!result.ok)throw new MediaExecutionError(result.diagnostic);
 const log=result.stderr,filterTime=log.match(/config in time_base:\s*(\d+)\/(\d+)/u);
 if(!filterTime||Number(filterTime[1])*time_base.denominator!==Number(filterTime[2])*time_base.numerator)throw new CompositionError("SOURCE_TIMING",[],"Scene filter native time base differs from decoded clock");
 const candidates:Array<{pts:string;duration_ticks:string;frame_index:number;score:number}>=[];let selected:string|undefined;
 for(const line of log.split(/\r?\n/u)){
  const pts=line.match(/\bn:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:/u);if(pts)selected=pts[1];
  const score=line.match(/lavfi.scene_score=([0-9.]+)/u);if(!score)continue;
  const index=frames.findIndex(frame=>frame.pts===selected),value=Number(score[1]);if(index<0||!Number.isFinite(value)||value<job.threshold||value>1||candidates.some(candidate=>candidate.pts===selected))throw new CompositionError("SOURCE_TIMING",[],"Scene candidate is not in native decoded clock");
  candidates.push({pts:frames[index]!.pts,duration_ticks:frames[index]!.duration,frame_index:index,score:value});selected=undefined;
 }
 await check();return sceneCutCandidatesSchema.parse({kind:"scene-cut-candidates",...clock,coverage:"full-decoded-clock",threshold:job.threshold,capped:candidates.length>job.max_candidates,candidates:candidates.slice(0,job.max_candidates)});
}
