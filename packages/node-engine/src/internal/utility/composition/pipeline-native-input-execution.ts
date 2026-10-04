import {createHash} from "node:crypto";
import {canonicalCreationValue,pipelineNativeSourceSchema,pipelineNativeSourceTerminalSchema,type ArtifactStore,type PipelineNativeSource} from "@onepix/application";
import {artifactRecordSchema,artifactRefSchema,type ArtifactRef,type RelativeArtifactPath} from "@onepix/domain";
import {mediaJobSchema,normalizedProbeSchema,type MediaJob,type NormalizedProbe} from "@onepix/media";
import type {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type NativeInputJob=Extract<MediaJob,{kind:"extractFrame"|"concatAudio"}>;
interface Published {artifact:ArtifactRef;path:RelativeArtifactPath;size:number;probe?:NormalizedProbe;}
interface NativeInputExecution {
 readonly owner:PipelineNativeSource;
 readonly store:Pick<FilePipelineSourceStore,"reserveNative"|"nativeTerminal"|"publishNative">;
 readonly artifacts:ArtifactStore;
 /** Trusted original source owner revalidates the sealed plan, inputs and current authority. */
 readonly assertCurrent:()=>Promise<void>;
 /** Bound existing StandardMediaService operation; resolves only after its real executor cleanup. */
 readonly execute:(job:NativeInputJob,signal:AbortSignal,admit:()=>Promise<void>)=>Promise<Published>;
}
/** A provenance wrapper for two existing native operations, without retries or a new executor. */
export async function executeNativeInput(options:NativeInputExecution,signal:AbortSignal):Promise<Published>{
 const owner=pipelineNativeSourceSchema.parse(options.owner),job=mediaJobSchema.parse(owner.job);
 if(job.kind!=="extractFrame"&&job.kind!=="concatAudio"||compositionDigest(job)!==owner.job_digest||owner.correlation_id!==`correlation_${createHash("sha256").update(`${job.kind}:${owner.run.task_id}:${job.output.id}`).digest("hex").slice(0,26)}`)throw Error("pipeline_native_job_identity_mismatch");
 const admit=async()=>{signal.throwIfAborted();await options.assertCurrent();signal.throwIfAborted();};
 await admit();const reserved=await options.store.reserveNative(owner);
 if(!same(reserved.owner,owner))throw Error("pipeline_native_owner_changed");
 if(!reserved.created){
  const raw=await options.store.nativeTerminal(owner.id);if(!raw)throw Error("pipeline_native_original_unknown");
  const terminal=pipelineNativeSourceTerminalSchema.parse(raw),{digest:_digest,...output}=terminal.artifact;
  if(terminal.owner_digest!==compositionDigest(owner)||!same(output,job.output))throw Error("pipeline_native_terminal_mismatch");
  await admit();await verifiedCompositionBytes(options.artifacts,terminal.artifact,terminal.record,signal);await admit();
  return {artifact:terminal.artifact,path:terminal.record.path,size:terminal.record.size,...(terminal.probe===null?{}:{probe:normalizedProbeSchema.parse(terminal.probe)})};
 }
 await admit();const result=await options.execute(job,signal,admit);await admit();
 const artifact=artifactRefSchema.parse(result.artifact),{digest:_digest,...output}=artifact;
 if(!same(output,job.output))throw Error("pipeline_native_actual_output_mismatch");
 const records=(await options.artifacts.list(owner.run.task_id)).map(value=>artifactRecordSchema.parse(value)).filter(record=>record.path===result.path&&record.task_id===artifact.task_id&&record.kind===artifact.kind&&record.sha256===artifact.digest&&record.size===result.size);
 if(records.length!==1)throw Error("pipeline_native_actual_record_mismatch");
 const record=records[0]!;await verifiedCompositionBytes(options.artifacts,artifact,record,signal);
 const probe=job.kind==="concatAudio"?normalizedProbeSchema.parse(result.probe):null;
 const terminal=pipelineNativeSourceTerminalSchema.parse({schema_version:1,id:owner.id,owner_digest:compositionDigest(owner),artifact,record,probe});
 await admit();await options.store.publishNative(terminal);
 return {artifact,path:record.path,size:record.size,...(probe?{probe}:{})};
}
