import {createHash} from "node:crypto";
import {artifactRefSchema,resourceRefSchema,type ArtifactRef,type ResourceRef,type ArtifactRecord} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import type {TaskResourceStore} from "@onepix/persistence";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
export const productionDigest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export const productionBytesDigest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
interface Options {task_id:string;artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;admit():Promise<void>;}
/** Task-owned bytes and immutable JSON; reading a digest never grants access to another task. */
export class NativeProductionFiles {
 readonly task_id:string;
 private readonly options:Options;
 constructor(options:Options){this.options=options;this.task_id=options.task_id;}
 async readArtifact(raw:ArtifactRef,signal:AbortSignal,maximum=16*1024*1024){
  const ref=artifactRefSchema.parse(raw);signal.throwIfAborted();if(ref.task_id!==this.task_id)throw Error("production_artifact_task");
  const bound=this.options.manifest.resolve(ref),matches=bound?[bound]:(await this.options.artifacts.list(ref.task_id)).filter(row=>row.kind===ref.kind&&row.sha256===ref.digest);
  if(matches.length!==1)throw Error("production_artifact_record");const record=matches[0]!;if(record.task_id!==ref.task_id||record.kind!==ref.kind||record.sha256!==ref.digest||record.size<1||record.size>maximum)throw Error("production_artifact_limit");
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(ref.task_id,record.path);if(!bytes||bytes.byteLength!==record.size||productionBytesDigest(bytes)!==ref.digest)throw Error("production_artifact_digest");
  this.options.manifest.bind(ref,record);signal.throwIfAborted();return {bytes,record};
 }
 async putArtifact(bytes:Uint8Array,kind:ArtifactRef["kind"],extension:"png"|"wav"|"mp4",signal:AbortSignal){
  signal.throwIfAborted();if(bytes.buffer instanceof SharedArrayBuffer||bytes.length<1||bytes.length>512*1024*1024)throw Error("production_artifact_limit");const digest=productionBytesDigest(bytes),path=`production/media/${digest}.${extension}`;
  await this.options.admit();const rows=(await this.options.artifacts.list(this.task_id)).filter(row=>row.path===path);let record:ArtifactRecord;
  if(rows.length){if(rows.length!==1||rows[0]!.kind!==kind||rows[0]!.sha256!==digest||rows[0]!.size!==bytes.length)throw Error("production_artifact_conflict");record=rows[0]!;}else record=await this.options.artifacts.put({task_id:this.task_id,path,kind,bytes,admit:()=>this.options.admit()});
  const artifact=artifactRefSchema.parse({schema_version:1,task_id:this.task_id,id:`art_${productionDigest([kind,digest]).slice(0,26)}`,kind,digest});this.options.manifest.bind(artifact,record);await this.readArtifact(artifact,signal,bytes.length);return {artifact,path:record.path,size:record.size};
 }
 putJson(value:unknown,signal:AbortSignal){return this.options.resources.putJson(this.task_id,value,signal,()=>this.options.admit());}
 async readJson(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw);if(reference.task_id!==this.task_id)throw Error("production_resource_task");const result=await this.options.resources.resolve(reference,signal);if(result.mediaType!=="application/json"||result.bytes.length>1_000_000||productionBytesDigest(result.bytes)!==reference.digest)throw Error("production_resource_digest");return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result.bytes)) as unknown;}
 async imageResource(artifact:ArtifactRef,mediaType:string,signal:AbortSignal){const {bytes}=await this.readArtifact(artifact,signal);return this.options.resources.putDerivedMedia(this.task_id,{bytes,mediaType,displayName:`production-${artifact.digest.slice(0,16)}.${mediaType==="image/jpeg"?"jpg":mediaType==="image/webp"?"webp":"png"}`},()=>this.options.admit(),signal);}
}
