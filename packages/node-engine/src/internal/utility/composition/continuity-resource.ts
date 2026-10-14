import {createHash} from "node:crypto";
import {resourceRefSchema,type ArtifactRef,type ResourceRef} from "@onepix/domain";
import type {TaskResourceStore} from "@onepix/persistence";
export type ContinuityResourceStore=Pick<TaskResourceStore,"resolve"> & Partial<Pick<TaskResourceStore,"putDerivedMedia">>;
const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
/** Called only within the original source owner's admitted copy/publication transaction. */
export async function copyContinuityResource(store:ContinuityResourceStore,artifact:ArtifactRef,bytes:Uint8Array,extension:string,admit:()=>Promise<void>,signal:AbortSignal):Promise<ResourceRef>{
 signal.throwIfAborted();
 const types:Record<string,string>={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",wav:"audio/wav",mp3:"audio/mpeg",m4a:"audio/mp4"};
 const mediaType=types[extension];
 if(!store.putDerivedMedia||!mediaType?.startsWith(`${artifact.kind}/`)||digest(bytes)!==artifact.digest)throw Error("continuity_original_media_invalid");
 const resource=await store.putDerivedMedia(artifact.task_id,{bytes,mediaType,displayName:`continuity-${artifact.id}.${extension}`},admit,signal);
 await verifyContinuityResource(store,artifact,resource,signal);return resource;
}
/** Never trusts a publication's task label or digest without resolving its actual bytes. */
export async function verifyContinuityResource(store:Pick<TaskResourceStore,"resolve">,artifact:ArtifactRef,raw:ResourceRef,signal:AbortSignal):Promise<void>{
 signal.throwIfAborted();const resource=resourceRefSchema.parse(raw);
 if(resource.task_id!==artifact.task_id||resource.digest!==artifact.digest)throw Error("continuity_resource_binding_mismatch");
 const value=await store.resolve(resource,signal);
 if(!value.mediaType.startsWith(`${artifact.kind}/`)||value.size!==value.bytes.length||digest(value.bytes)!==artifact.digest)throw Error("continuity_resource_bytes_mismatch");
 signal.throwIfAborted();
}
