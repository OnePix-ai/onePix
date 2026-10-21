import {createHash} from "node:crypto";
import {z} from "zod";
import {assetSourceBindingSchema,assetImageTransformEvidenceSchema,type AssetImageTransformEvidenceV1} from "@onepix/domain";
import {TaskMediaWorkspace} from "./workspace.js";
import {MediaProcessSupervisor} from "./process-supervisor.js";
import {identifyCompositionStill,orientationFilter} from "./composition-still.js";
import {boundedCompositionBytes} from "./composition-inspection.js";
import {inspectPng} from "./png-inspection.js";
import {mediaLimits} from "../contracts/policy.js";
import type {MediaProcessRunner} from "./probe-adapter.js";
import type {VerifiedFfmpegRuntime} from "./runtime-verifier.js";
const maxBytes=16*1024*1024,maxSourcePixels=64*1024*1024;
const inputSchema=z.object({source:assetSourceBindingSchema,bytes:z.instanceof(Uint8Array),correlation_id:z.string().regex(/^correlation_[a-z0-9]{26}$/u),max_edge:z.number().int().min(1).max(4096)}).strict();
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
/** Original source is read-only. EXIF normalization is the sole permitted mirror operation. */
interface AssetImageTransformerOptions {resolveRuntime():Promise<VerifiedFfmpegRuntime>;utilityRoot:string;supervisorFactory?:(workspaceRoot:string,runtime:VerifiedFfmpegRuntime)=>MediaProcessRunner;}
export class AssetImageTransformer {
 private readonly options:AssetImageTransformerOptions;
 constructor(options:AssetImageTransformerOptions){this.options=options;}
 async normalize(raw:unknown,signal:AbortSignal):Promise<{bytes:Uint8Array;evidence:AssetImageTransformEvidenceV1}>{
  const input=inputSchema.parse(raw);if(input.bytes.buffer instanceof SharedArrayBuffer||input.bytes.byteLength<1||input.bytes.byteLength>maxBytes)throw Error("asset_source_byte_limit");
  const bytes=new Uint8Array(input.bytes),source=input.source;signal.throwIfAborted();if(sha(bytes)!==source.source.digest)throw Error("asset_source_digest_mismatch");
  if(source.subject.kind==="unresolved")throw Error("asset_source_subject_unresolved");
  const still=identifyCompositionStill(bytes);if(!still)throw Error("asset_source_still_required");if(still.orientation!==source.image.exif_orientation)throw Error("asset_source_exif_mismatch");
  const runtime=await this.options.resolveRuntime();signal.throwIfAborted();const workspace=await TaskMediaWorkspace.create(this.options.utilityRoot,source.source.task_id);
  try{
   const runner=this.options.supervisorFactory?.(workspace.root,runtime)??new MediaProcessSupervisor({runtime,workspaceRoot:workspace.root}),binaryInput={bytes,maxBytes},common={cwd:workspace.work,correlationId:input.correlation_id,signal,timeoutMs:30000,logBudgetBytes:16384};
   const probe=await runner.run({...common,executable:"ffprobe",binaryInput,argv:["-v","error","-select_streams","v:0","-show_entries","stream=width,height,nb_read_frames","-of","json","pipe:0"]});
   if(!probe.ok)throw Error("asset_source_probe_failed");
   const metadata=z.object({streams:z.array(z.object({width:z.number().int().positive().max(32768),height:z.number().int().positive().max(32768)}).passthrough()).length(1)}).passthrough().parse(JSON.parse(probe.stdout));
   const actual=metadata.streams[0]!;if(actual.width!==source.image.width||actual.height!==source.image.height||actual.width*actual.height>maxSourcePixels)throw Error("asset_source_dimensions_mismatch");
   signal.throwIfAborted();const counted=await runner.run({...common,executable:"ffprobe",binaryInput,argv:["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=width,height,nb_read_frames","-of","json","pipe:0"]});
   if(!counted.ok)throw Error("asset_source_probe_failed");const frames=z.object({streams:z.array(z.object({width:z.literal(actual.width),height:z.literal(actual.height),nb_read_frames:z.literal("1")}).passthrough()).length(1)}).passthrough();frames.parse(JSON.parse(counted.stdout));
   const oriented={width:still.orientation>=5?actual.height:actual.width,height:still.orientation>=5?actual.width:actual.height},region=source.subject.kind==="region"?source.subject.region:undefined;
   const x=region?Math.floor(region.x*oriented.width):0,y=region?Math.floor(region.y*oriented.height):0,right=region?Math.ceil((region.x+region.width)*oriented.width):oriented.width,bottom=region?Math.ceil((region.y+region.height)*oriented.height):oriented.height;
   const crop={x,y,width:right-x,height:bottom-y};if(crop.width<1||crop.height<1||right>oriented.width||bottom>oriented.height)throw Error("asset_source_crop_invalid");
   const scale=Math.min(1,input.max_edge/crop.width,input.max_edge/crop.height,Math.sqrt(mediaLimits.maxCanvasPixels/(crop.width*crop.height))),output={width:Math.max(1,Math.floor(crop.width*scale)),height:Math.max(1,Math.floor(crop.height*scale))};
   const filter=[orientationFilter(still.orientation),`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,`scale=${output.width}:${output.height}:flags=lanczos`,"setsar=1","format=rgba"].filter(Boolean).join(",");
   const candidate=await workspace.createCandidate("png");signal.throwIfAborted();
   const transformed=await runner.run({...common,executable:"ffmpeg",binaryInput,candidatePaths:[candidate.path],candidateRoot:candidate.root,argv:["-hide_banner","-loglevel","error","-y","-noautorotate","-i","pipe:0","-map","0:v:0","-frames:v","1","-vf",filter,"-c:v","png","-update","1",candidate.path]});
   if(!transformed.ok)throw Error("asset_source_transform_failed");signal.throwIfAborted();const result=new Uint8Array(await boundedCompositionBytes(candidate.path,maxBytes));inspectPng(result,{...output,maxBytes});
   const evidence=assetImageTransformEvidenceSchema.parse({schema_version:1,algorithm:"asset-image-transform-1",source_binding_id:source.id,source_digest:source.source.digest,source_dimensions:{width:actual.width,height:actual.height},exif_orientation:still.orientation,subject:source.subject,oriented_dimensions:oriented,crop,max_edge:input.max_edge,output_dimensions:output,output_digest:sha(result),runtime:{ffmpeg_version:runtime.metadata.ffmpegVersion}});
   return {bytes:result,evidence};
  }finally{await workspace.cleanup();}
 }
}
