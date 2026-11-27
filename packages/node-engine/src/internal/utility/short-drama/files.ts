import {createHash} from "node:crypto";
import {z} from "zod";
import {artifactRefSchema,artifactRecordSchema,resourceRefSchema,type ArtifactRef,type ResourceRef,type ArtifactRecord} from "@onepix/domain";
import {canonicalCreationValue,type ArtifactStore} from "@onepix/application";
import type {TaskResourceStore} from "@onepix/persistence";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
export const productionDigest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export const productionBytesDigest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
export function productionArtifactRef(task_id:string,kind:ArtifactRef["kind"],digest:string):ArtifactRef {
 return artifactRefSchema.parse({schema_version:1,task_id,id:`art_${productionDigest([kind,digest]).slice(0,26)}`,kind,digest});
}
type AuthoredAudioExtension="wav"|"mp3"|"m4a"|"ogg"|"flac";
export function authoredAudioExtension(path:string):AuthoredAudioExtension|undefined {
 const extension=path.split(".").at(-1)?.toLowerCase();
 if(extension==="wav"||extension==="mp3"||extension==="m4a"||extension==="ogg"||extension==="flac")return extension;
}
const mediaBindingSchema=z.object({schema_version:z.literal(1),kind:z.literal("production-media-binding"),artifact:artifactRefSchema,record:artifactRecordSchema}).strict();
export const nativeProductionMediaReadLimit=16*1024*1024;
interface Options {task_id:string;artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;admit():Promise<void>;}
/** Task-owned bytes and immutable JSON; reading a digest never grants access to another task. */
export class NativeProductionFiles {
 readonly task_id:string;
 private readonly options:Options;
 constructor(options:Options){this.options=options;this.task_id=options.task_id;}
 async resolveRecord(raw:ArtifactRef,signal:AbortSignal,maximum=nativeProductionMediaReadLimit){
  const ref=artifactRefSchema.parse(raw);signal.throwIfAborted();if(ref.task_id!==this.task_id)throw Error("production_artifact_task");
  const bound=this.options.manifest.resolve(ref),records=await this.options.artifacts.list(ref.task_id),saved=records.filter(row=>row.path===this.bindingPath(ref));
  let original=bound;
  if(saved.length){
   if(saved.length!==1||saved[0]!.kind!=="production-media-binding"||saved[0]!.size>256*1024)throw Error("production_artifact_binding");
   const row=saved[0]!,raw=await this.options.artifacts.get(ref.task_id,row.path);if(!raw||raw.length!==row.size||productionBytesDigest(raw)!==row.sha256)throw Error("production_artifact_binding");
   const binding=mediaBindingSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)));if(canonicalCreationValue(binding.artifact)!==canonicalCreationValue(ref)||bound&&canonicalCreationValue(bound)!==canonicalCreationValue(binding.record))throw Error("production_artifact_binding");original=binding.record;
  }
  const matches=records.filter(row=>row.kind===ref.kind&&row.sha256===ref.digest&&(!original||canonicalCreationValue(row)===canonicalCreationValue(original)));
  if(matches.length!==1)throw Error("production_artifact_record");const record=matches[0]!;if(record.task_id!==ref.task_id||record.kind!==ref.kind||record.sha256!==ref.digest||record.size<1||record.size>maximum)throw Error("production_artifact_limit");
  signal.throwIfAborted();return record;
 }
 async readArtifact(raw:ArtifactRef,signal:AbortSignal,maximum=nativeProductionMediaReadLimit){
  const ref=artifactRefSchema.parse(raw),record=await this.resolveRecord(ref,signal,maximum);
  const bytes=this.options.artifacts.getVerified?await this.options.artifacts.getVerified(record):await this.options.artifacts.get(ref.task_id,record.path);if(!bytes||bytes.byteLength!==record.size||productionBytesDigest(bytes)!==ref.digest)throw Error("production_artifact_digest");
  this.options.manifest.bind(ref,record);signal.throwIfAborted();return {bytes,record};
 }

 private bindingPath(ref:ArtifactRef){return `production/media-bindings/${ref.id}-${ref.digest}.json`;}
 /** Called by an authenticated producer while the original manifest binding is still available. Readers never create authority. */
 async retainArtifact(raw:ArtifactRef,signal:AbortSignal){
  const ref=artifactRefSchema.parse(raw),{record}=await this.readArtifact(ref,signal,512*1024*1024),path=this.bindingPath(ref),value=mediaBindingSchema.parse({schema_version:1,kind:"production-media-binding",artifact:ref,record});
  const bytes=new TextEncoder().encode(`${canonicalCreationValue(value)}\n`),existing=(await this.options.artifacts.list(this.task_id)).filter(row=>row.path===path);
  if(existing.length){if(existing.length!==1||existing[0]!.kind!=="production-media-binding"||existing[0]!.sha256!==productionBytesDigest(bytes)||existing[0]!.size!==bytes.length)throw Error("production_artifact_binding_conflict");return;}
  signal.throwIfAborted();await this.options.admit();await this.options.artifacts.put({task_id:this.task_id,path,kind:"production-media-binding",bytes,admit:()=>this.options.admit()});
 }
 async putArtifact(bytes:Uint8Array,kind:ArtifactRef["kind"],extension:"png"|"jpg"|"webp"|"mp4"|AuthoredAudioExtension,signal:AbortSignal){
  signal.throwIfAborted();if(bytes.buffer instanceof SharedArrayBuffer||bytes.length<1||bytes.length>512*1024*1024)throw Error("production_artifact_limit");const digest=productionBytesDigest(bytes),path=`production/media/${digest}.${extension}`;
  await this.options.admit();const rows=(await this.options.artifacts.list(this.task_id)).filter(row=>row.path===path);let record:ArtifactRecord;
  if(rows.length){if(rows.length!==1||rows[0]!.kind!==kind||rows[0]!.sha256!==digest||rows[0]!.size!==bytes.length)throw Error("production_artifact_conflict");record=rows[0]!;}else record=await this.options.artifacts.put({task_id:this.task_id,path,kind,bytes,admit:()=>this.options.admit()});
  const artifact=productionArtifactRef(this.task_id,kind,digest);this.options.manifest.bind(artifact,record);await this.retainArtifact(artifact,signal);await this.readArtifact(artifact,signal,bytes.length);return {artifact,path:record.path,size:record.size};
 }
 putJson(value:unknown,signal:AbortSignal){return this.options.resources.putJson(this.task_id,value,signal,()=>this.options.admit());}
 async readDocumentBytes(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw);if(reference.task_id!==this.task_id)throw Error("production_resource_task");const result=await this.options.resources.resolve(reference,signal);if(!["application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(result.mediaType)||result.bytes.length>20*1024*1024||productionBytesDigest(result.bytes)!==reference.digest)throw Error("production_resource_digest");return result.bytes;}
 async readSourceText(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw);if(reference.task_id!==this.task_id)throw Error("production_resource_task");const result=await this.options.resources.resolve(reference,signal);if(!["application/json","text/plain"].includes(result.mediaType)||result.bytes.length>1_000_000||productionBytesDigest(result.bytes)!==reference.digest)throw Error("production_resource_digest");return new TextDecoder("utf-8",{fatal:true}).decode(result.bytes);}
 async readJsonText(raw:ResourceRef,signal:AbortSignal){const reference=resourceRefSchema.parse(raw);if(reference.task_id!==this.task_id)throw Error("production_resource_task");const result=await this.options.resources.resolve(reference,signal);if(result.mediaType!=="application/json"||result.bytes.length>1_000_000||productionBytesDigest(result.bytes)!==reference.digest)throw Error("production_resource_digest");return new TextDecoder("utf-8",{fatal:true}).decode(result.bytes);}
 async readJson(raw:ResourceRef,signal:AbortSignal){return JSON.parse(await this.readJsonText(raw,signal)) as unknown;}
 async imageResource(artifact:ArtifactRef,mediaType:string,signal:AbortSignal){const {bytes}=await this.readArtifact(artifact,signal);return this.options.resources.putDerivedMedia(this.task_id,{bytes,mediaType,displayName:`production-${artifact.digest.slice(0,16)}.${mediaType==="image/jpeg"?"jpg":mediaType==="image/webp"?"webp":"png"}`},()=>this.options.admit(),signal);}
}
