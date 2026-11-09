import {constants} from "node:fs";
import {open,type FileHandle} from "node:fs/promises";
import {join} from "node:path";
import type {AssetPublicationIntentV1} from "@onepix/application";
import type {ResourceScope,NativeFileIdentity} from "@onepix/domain";
import type {NativeFsGuardClient} from "../../native-fs-guard/client.js";
import type {NativeSourceClient} from "../../native-fs-guard/source-client.js";
import type {ProjectOutputIntentRecordV1} from "@onepix/persistence";
import {nativeAssetPayloadSpecifications} from "./publication-owner.js";

/** An original reserved command is retired only while no native publisher can
 * commit to its root, with the exact root and output absence checked afresh. */
export class NativeUnpublishedAssetCommand {
 constructor(private readonly options:{native:Pick<NativeFsGuardClient,"acquireLease"|"publish">;source:Pick<NativeSourceClient,"root"|"openMetadata">;locate(scope:ResourceScope):Promise<{path:string;identity:NativeFileIdentity;revision:number}>}){}
 /** A terminal command failure is distinct from a no-effect rejection. An exact
  * read-only native proof conflict cannot establish publication; historical effects
  * and the retained native intent remain explicitly unknown and untouched. */
 async probeUnverified(intent:AssetPublicationIntentV1,record:ProjectOutputIntentRecordV1,check:()=>Promise<void>,signal:AbortSignal){
  const specs=nativeAssetPayloadSpecifications(intent.manifest),scope=intent.root_binding.scope;
  if(!["prepared","retained"].includes(record.state)||record.task_id!==intent.publication_task_id||record.output_owner_task_id!==intent.publication_task_id||record.project_id!==(scope.kind==="project"?scope.project_id:`project_${"0".repeat(26)}`)||record.expected_root_identity!==intent.root_binding.identity||record.expected_project_revision!==intent.root_binding.revision||record.protocol_version!=="2.0"||record.manifest_sha256!==intent.payload_digest||record.artifact_count!==specs.length||record.total_bytes!==specs.reduce((total,row)=>total+row.byte_count,0))return undefined;
  await check();const root=await this.options.locate(scope);if(root.identity!==intent.root_binding.identity||root.revision!==intent.root_binding.revision)return undefined;
  let outcome:import("../../native-fs-guard/client.js").NativeFsGuardOutcome;
  try{outcome=await this.options.native.publish({operation:"probe",projectRoot:root.path,projectId:record.project_id,taskId:record.task_id,outputOwnerTaskId:record.output_owner_task_id,attemptId:record.attempt_id,slot:record.slot,expectedRevision:record.expected_project_revision,expectedRootIdentity:record.expected_root_identity,manifestSha256:record.manifest_sha256,afterLeaseAcquired:()=>signal.throwIfAborted()},specs.map(row=>({index:row.index,relativePath:row.relative_path,byteCount:row.byte_count,sha256:row.sha256,read:async()=>{throw Error("probe_has_no_media_read_authority");}})),async()=>{});}
  catch{return undefined;}
  if(outcome?.status!=="failed"||outcome.code!=="TARGET_EXISTS")return undefined;
  return this.withAbsent(intent,async boundary=>{await check();await boundary.verify();boundary.assertActive();return{code:"original_asset_publication_unverified",retryable:false,original_effect_status:"unknown",retained_native_intent:true,native_probe:{operation:"probe",status:"failed",code:"TARGET_EXISTS",task_id:record.task_id,attempt_id:record.attempt_id,slot:record.slot,manifest_sha256:record.manifest_sha256},message:"The original command could not establish native publication and is closed without retry. Historical native effects, intent, time charges and staged files remain retained. Only a separate user request can authorize a new operation."};},signal);
 }
 async withAbsent<T>(intent:AssetPublicationIntentV1,seal:(boundary:{verify():Promise<void>;assertActive():void})=>Promise<T>,signal:AbortSignal):Promise<T|undefined>{
  const scope=intent.root_binding.scope,root=await this.options.locate(scope);
  const validate=async()=>{signal.throwIfAborted();const current=await this.options.locate(scope);if(current.path!==root.path||current.identity!==intent.root_binding.identity||current.revision!==intent.root_binding.revision)throw Error("asset_root_unbound");await this.options.source.root(root.path,intent.root_binding.identity);signal.throwIfAborted();};
  await validate();const lease=await this.options.native.acquireLease({projectId:scope.kind==="project"?scope.project_id:`project_${"0".repeat(26)}`});
  let parent:FileHandle|undefined;
  try{
   const active=AbortSignal.any([signal,lease.signal]),assertActive=()=>active.throwIfAborted();
   await lease.verifyActive();await validate();let relativePath:string|undefined="onepix-output",entry=intent.publication_task_id as string;
   try{parent=await open(join(root.path,"onepix-output"),constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));}
   catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;parent=await open(root.path,constants.O_RDONLY|(constants.O_DIRECTORY??0)|(constants.O_NOFOLLOW??0));relativePath=undefined;entry="onepix-output";}
   const missing=async()=>{
    assertActive();const reader=await this.options.source.openMetadata({root:root.path,rootIdentity:intent.root_binding.identity,original:parent!,kind:"directory",signal:active,...(relativePath?{relativePath}:{})});
    try{try{await reader.entry(entry,"directory");return false;}catch(error){if((error as {code?:string}).code!=="source_entry_missing")throw error;return true;}}
    finally{await reader.close();}
   };
   if(!await missing())return undefined;
   const verify=async()=>{assertActive();await lease.verifyActive();await validate();if(!await missing())throw Error("asset_publication_output_changed");assertActive();};
   await verify();return await seal({verify,assertActive});
  }finally{try{await parent?.close();}finally{await lease.release();}}
 }
}
