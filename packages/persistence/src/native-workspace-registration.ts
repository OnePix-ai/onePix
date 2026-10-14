import {createHash} from "node:crypto";
import {join} from "node:path";
import {getExistingTasksRoot,ensureTasksRoot,DirectoryGuard} from "./atomic-json.js";
import {z} from "zod";
import {NativeRootAcquisitionUnavailable,nativeFileIdentitySchema,type NativeFileIdentity} from "@onepix/domain";
import {readSourceAgentRecord,recordFileName,canonicalAgentJson} from "./agent-record-file.js";
import {acquireFixedRecordLease} from "./agent-record-lease.js";
const namespace="workspace-root-registrations-v2";
const schema=z.object({schema_version:z.literal(2),id:z.literal("global"),root_path:z.string().min(1).max(4096),root_identity:nativeFileIdentitySchema}).strict();
export class NativeWorkspaceRegistrationUnavailable extends Error {
 readonly code="WORKSPACE_REGISTRATION_UNAVAILABLE" as const;
 readonly reason:"unknown"|"changed"|"missing";
 constructor(reason:"unknown"|"changed"|"missing"){super(`workspace_registration_${reason}`);this.reason=reason;this.name="NativeWorkspaceRegistrationUnavailable";}
}
/** Only the precise registration-unavailable state may be isolated at startup. */
export async function initializeNativeGlobalWorkspace(...args:Parameters<typeof registerNativeGlobalWorkspace>):Promise<NativeFileIdentity|undefined>{
 try{return await registerNativeGlobalWorkspace(...args);}catch(error){if(error instanceof NativeWorkspaceRegistrationUnavailable)return undefined;throw error;}
}
export async function readNativeWorkspaceRegistration(root:string){
 const previous=await readSourceAgentRecord(root,namespace,"global",value=>schema.parse(value),value=>value.id);
 if(previous)return previous;
 // Even an empty namespace is the residue of an original initial enrollment.
 // A pure observation cannot reacquire its lost root binding.
 if(await getExistingTasksRoot(join(root,namespace)))throw new NativeWorkspaceRegistrationUnavailable("unknown");
 return undefined;
}
/** Called in the current runtime namespace. Only native exclusive initial ownership permits root capture. */
export async function registerNativeGlobalWorkspace(root:string,path:string,acquire:(expected?:NativeFileIdentity)=>Promise<NativeFileIdentity>):Promise<NativeFileIdentity>{
 const previous=await readNativeWorkspaceRegistration(root);
 if(previous){if(previous.root_path!==path)throw new NativeWorkspaceRegistrationUnavailable("changed");try{await acquire(previous.root_identity);}catch(error){if(error instanceof NativeRootAcquisitionUnavailable)throw new NativeWorkspaceRegistrationUnavailable(error.reason==="missing"?"missing":"changed");throw error;}return previous.root_identity;}
 const parent=await ensureTasksRoot(root);const original=await DirectoryGuard.tryOpen(parent.path,parent.identity);if(!original)throw new NativeWorkspaceRegistrationUnavailable("unknown");
 try{
  const native=await acquireFixedRecordLease({root:parent.path,namespace:"workspace-root-registrations-v2-initial",directory:original.identityToken(),originalHandle:original.nativeOriginalHandle()});
  try{
   // Native has durably created the fixed namespace under this original parent.
   // From here any loss leaves existing-namespace unknown, never first absence.
   await original.assertStable(true);
   const identity=nativeFileIdentitySchema.parse(await acquire());
   const record=schema.parse({schema_version:2,id:"global",root_path:path,root_identity:identity});
   const digest=createHash("sha256").update(canonicalAgentJson(record)).digest("hex");
   await native.write({name:recordFileName("global"),bytes:Buffer.from(canonicalAgentJson({schema_version:1,digest,record})+"\n"),createOnly:true});
   await original.assertStable(true);return identity;
  }finally{await native.close();}
 }finally{await original.close();}
}
