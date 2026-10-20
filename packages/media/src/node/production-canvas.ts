import {createHash} from "node:crypto";
import {z} from "zod";
import {taskIdSchema} from "@onepix/domain";
import {mediaLimits} from "../contracts/policy.js";
import {TaskMediaWorkspace} from "./workspace.js";
import {MediaProcessSupervisor} from "./process-supervisor.js";
import {identifyCompositionStill,orientationFilter} from "./composition-still.js";
import {boundedCompositionBytes} from "./composition-inspection.js";
import {inspectPng} from "./png-inspection.js";
import type {VerifiedFfmpegRuntime} from "./runtime-verifier.js";
const maxBytes=16*1024*1024,sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const inputSchema=z.object({task_id:taskIdSchema,correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),bytes:z.instanceof(Uint8Array),source_digest:z.string().regex(/^[a-f0-9]{64}$/u),width:z.number().int().min(16).max(4096),height:z.number().int().min(16).max(4096)}).strict();
/** Formal framing is a deterministic media transformation, independent of subject/angle authority. */
export class ProductionCanvasNormalizer {
 private readonly options:{resolveRuntime():Promise<VerifiedFfmpegRuntime>;utilityRoot:string};
 constructor(options:{resolveRuntime():Promise<VerifiedFfmpegRuntime>;utilityRoot:string}){this.options=options;}
 async normalize(raw:unknown,signal:AbortSignal){
  const input=inputSchema.parse(raw);signal.throwIfAborted();if(input.bytes.buffer instanceof SharedArrayBuffer||input.bytes.byteLength<1||input.bytes.byteLength>maxBytes||input.width*input.height>mediaLimits.maxCanvasPixels)throw Error("production_canvas_limit");
  const bytes=new Uint8Array(input.bytes);if(sha(bytes)!==input.source_digest)throw Error("production_canvas_digest");const still=identifyCompositionStill(bytes);if(!still)throw Error("production_canvas_still_required");
  const runtime=await this.options.resolveRuntime(),workspace=await TaskMediaWorkspace.create(this.options.utilityRoot,input.task_id);
  try{
   const runner=new MediaProcessSupervisor({runtime,workspaceRoot:workspace.root}),binaryInput={bytes,maxBytes},common={cwd:workspace.work,correlationId:input.correlation_id,signal,timeoutMs:30000,logBudgetBytes:16384};
   const header=await runner.run({...common,executable:"ffprobe",binaryInput,argv:["-v","error","-select_streams","v:0","-show_entries","stream=width,height","-of","json","pipe:0"]});if(!header.ok)throw Error("production_canvas_probe");
   const source=z.object({streams:z.array(z.object({width:z.number().int().positive().max(32768),height:z.number().int().positive().max(32768)}).passthrough()).length(1)}).parse(JSON.parse(header.stdout)).streams[0]!;
   if(source.width*source.height>64*1024*1024)throw Error("production_canvas_source_limit");
   const frames=await runner.run({...common,executable:"ffprobe",binaryInput,argv:["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=nb_read_frames","-of","json","pipe:0"]});if(!frames.ok)throw Error("production_canvas_probe");z.object({streams:z.array(z.object({nb_read_frames:z.literal("1")}).passthrough()).length(1)}).parse(JSON.parse(frames.stdout));
   const oriented=still.orientation>=5?{width:source.height,height:source.width}:source,scale=Math.max(input.width/oriented.width,input.height/oriented.height),scaled={width:Math.max(input.width,Math.ceil(oriented.width*scale)),height:Math.max(input.height,Math.ceil(oriented.height*scale))};
   if(scaled.width*scaled.height>64*1024*1024)throw Error("production_canvas_intermediate_limit");
   const crop={x:Math.floor((scaled.width-input.width)/2),y:Math.floor((scaled.height-input.height)/2),width:input.width,height:input.height},filter=[orientationFilter(still.orientation),`scale=${scaled.width}:${scaled.height}:flags=lanczos`,`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,"setsar=1","format=rgba"].filter(Boolean).join(","),candidate=await workspace.createCandidate("png");
   const encoded=await runner.run({...common,executable:"ffmpeg",binaryInput,candidatePaths:[candidate.path],candidateRoot:candidate.root,argv:["-hide_banner","-loglevel","error","-y","-noautorotate","-i","pipe:0","-map","0:v:0","-frames:v","1","-vf",filter,"-c:v","png","-update","1",candidate.path]});if(!encoded.ok)throw Error("production_canvas_encode");signal.throwIfAborted();const output=new Uint8Array(await boundedCompositionBytes(candidate.path,maxBytes));inspectPng(output,{width:input.width,height:input.height,maxBytes});
   return {bytes:output,evidence:{schema_version:1 as const,algorithm:"production-canvas-1" as const,source_digest:input.source_digest,source_dimensions:source,exif_orientation:still.orientation,oriented_dimensions:oriented,scaled_dimensions:scaled,crop,output_dimensions:{width:input.width,height:input.height},output_digest:sha(output),runtime:{ffmpeg_version:runtime.metadata.ffmpegVersion}}};
  }finally{await workspace.cleanup();}
 }
}
