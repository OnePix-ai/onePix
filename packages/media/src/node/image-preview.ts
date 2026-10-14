import {createHash} from "node:crypto";
import {artifactRefSchema,relativeArtifactPathSchema} from "@onepix/domain";
import type {ArtifactStore} from "@onepix/application";
import type {MediaJob} from "../contracts/media-job.js";
import {CompositionError} from "../contracts/composition.js";
import {imagePreviewSchema} from "../contracts/timed-extraction.js";
import {inspectCompositionMedia,compositionProcess,boundedCompositionBytes,type CompositionIO} from "./composition-inspection.js";
import {inspectPng} from "./png-inspection.js";
export async function executeImagePreview(job:Extract<MediaJob,{kind:"imagePreview"}>,io:CompositionIO,store:ArtifactStore){
 const check=async()=>{io.context.signal.throwIfAborted();await io.context.admit?.();};await check();
 const input=await io.snapshot(job.image);if(input.bytes.byteLength>20*1024*1024)throw new CompositionError("LIMIT",[],"Image exceeds analysis byte budget");
 const inspected=await inspectCompositionMedia(io,input.path,input.bytes);if(inspected.evidence.kind!=="image")throw new CompositionError("MISSING_CONTENT",[],"Image preview requires one still image");
 const original=inspected.evidence,scale=Math.min(1,512/original.width,512/original.height),width=Math.max(1,Math.floor(original.width*scale)),height=Math.max(1,Math.floor(original.height*scale));
 const path=await compositionProcess(io,["-noautorotate","-i",inspected.visual_path??input.path,"-map","0:v:0","-frames:v","1","-vf",`scale=${width}:${height},setsar=1`,"-c:v","png","-update","1"],"png");
 const bytes=await boundedCompositionBytes(path,4*1024*1024);inspectPng(bytes,{width,height,maxBytes:4*1024*1024});
 const artifact=artifactRefSchema.parse({...job.output,digest:createHash("sha256").update(bytes).digest("hex")}),relative=relativeArtifactPathSchema.parse(`media/${artifact.id}.png`);
 await check();const record=await store.put({task_id:artifact.task_id,kind:"image",path:relative,bytes,admit:check});
 if(record.sha256!==artifact.digest||record.path!==relative||record.task_id!==artifact.task_id||record.size!==bytes.byteLength)throw new CompositionError("OUTPUT_INVALID",[],"Image preview publication changed");await check();
 return imagePreviewSchema.parse({kind:"image-preview",source_digest:job.image.digest,source_width:original.width,source_height:original.height,orientation:original.orientation,width,height,artifact,path:relative});
}
