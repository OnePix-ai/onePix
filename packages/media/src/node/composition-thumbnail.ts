import { createHash } from "node:crypto";
import { artifactRefSchema, relativeArtifactPathSchema } from "@onepix/domain";
import type { ArtifactStore } from "@onepix/application";
import type { MediaJob } from "../contracts/media-job.js";
import { CompositionError } from "../contracts/composition.js";
import { boundedCompositionBytes, compositionProcess, type CompositionIO } from "./composition-inspection.js";
import { FfmpegProbeAdapter } from "./probe-adapter.js";
import { inspectPng } from "./png-inspection.js";
import { captureVerifiedOutput, type VerifiedMediaOutputHook } from "./verified-output.js";
export async function executeCompositionThumbnail(job:Extract<MediaJob,{kind:"compositionThumbnail"}>,io:CompositionIO,store:ArtifactStore,hook?:VerifiedMediaOutputHook){
 const input=await io.snapshot(job.video);
 if(input.bytes.length>512*1024*1024)throw new CompositionError("LIMIT",[],"Thumbnail parent exceeds byte budget");
 const inspected=await new FfmpegProbeAdapter(io.runner).inspect(input.path,{correlationId:io.context.correlationId,cwd:io.workspace.work,signal:io.context.signal,countFrames:true});
 if(Number(inspected.timing.videoExact?.decoded_frames)!==job.parent_frames)throw new CompositionError("OUTPUT_INVALID",[],"Thumbnail parent frame count differs from admission");
 const fit=job.fit==="contain"?`scale=${job.width}:${job.height}:force_original_aspect_ratio=decrease,pad=${job.width}:${job.height}:(ow-iw)/2:(oh-ih)/2:color=black`:`scale=${job.width}:${job.height}:force_original_aspect_ratio=increase,crop=${job.width}:${job.height}`;
 const path=await compositionProcess(io,["-i",input.path,"-map","0:v:0","-an","-vf",`trim=start_frame=${job.frame}:end_frame=${job.frame+1},setpts=PTS-STARTPTS,${fit},setsar=1`,"-frames:v","1","-c:v","png","-update","1"],"png");
 const bytes=await boundedCompositionBytes(path,24*1024*1024),image=inspectPng(bytes,{width:job.width,height:job.height,maxBytes:24*1024*1024});
 const digest=createHash("sha256").update(bytes).digest("hex"),artifact=artifactRefSchema.parse({...job.output,digest}),artifactPath=relativeArtifactPathSchema.parse(`media/${job.output.id}.png`);
 io.context.signal.throwIfAborted();
 await captureVerifiedOutput(hook,{schema_version:1,kind:"thumbnail",job,task_id:io.context.taskId,correlation_id:io.context.correlationId,output:artifact,path:artifactPath,size:bytes.length,image},io.context.signal);
 const record=await store.put({bytes,kind:"image",path:artifactPath,task_id:job.output.task_id});
 if(record.kind!=="image"||record.path!==artifactPath||record.task_id!==job.output.task_id||record.size!==bytes.length||record.sha256!==digest)throw new CompositionError("OUTPUT_INVALID",[],"Thumbnail artifact commit differs from verified bytes");
 return Object.freeze({kind:"image-artifact" as const,artifact});
}
