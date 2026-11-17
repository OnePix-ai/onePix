import { z } from "zod";
import { MANAGED_ASSET_ROOT_ID, assetRootBindingSchema, assetVersionRefSchema, sameResourceScope, type AssetPublicationV1, type AssetVersionRefV1 } from "@onepix/domain";
import { canonicalCreationValue } from "../creation/canonical-value.js";
export const assetLocationBindingSchema = z.object({schema_version:z.literal(1),version:assetVersionRefSchema,revision:z.number().int().safe().nonnegative(),binding:assetRootBindingSchema}).strict().refine(value=>sameResourceScope(value.version.scope,value.binding.scope),"asset_location_scope_mismatch");
export type AssetLocationBindingV1 = z.infer<typeof assetLocationBindingSchema>;
export const assetRootRebindRequestSchema = z.object({version:assetVersionRefSchema,expected_revision:z.number().int().safe().nonnegative()}).strict();
export type AssetRootRebindRequestV1 = z.infer<typeof assetRootRebindRequestSchema>;
export interface AssetLocationStatusV1 {readonly version:AssetVersionRefV1;readonly status:"available"|"missing"|"changed"|"damaged"|"root-unbound";}
export interface AssetLocationPort {verify(version:AssetVersionRefV1,signal:AbortSignal):Promise<AssetLocationStatusV1>;rebind(request:AssetRootRebindRequestV1,signal:AbortSignal):Promise<void>;}
export interface AssetLocationDependencies {
 load(version:AssetVersionRefV1):Promise<{publication:AssetPublicationV1;location:AssetLocationBindingV1}>;
 authorize(version:AssetVersionRefV1,signal:AbortSignal):Promise<AssetPublicationV1["root_binding"]>;
 verifyClosure(publication:AssetPublicationV1,binding:AssetPublicationV1["root_binding"],signal:AbortSignal,location:"current"|"candidate"):Promise<void>;
 commit(version:AssetVersionRefV1,expectedRevision:number,binding:AssetPublicationV1["root_binding"],admit:()=>Promise<void>):Promise<void>;
}
export class AssetLocationService implements AssetLocationPort {
 private readonly ports:AssetLocationDependencies;

 constructor(ports:AssetLocationDependencies){this.ports=ports;}
 async verify(raw:AssetVersionRefV1,signal:AbortSignal):Promise<AssetLocationStatusV1>{
  const version=assetVersionRefSchema.parse(raw);signal.throwIfAborted();await this.ports.authorize(version,signal);
  const {publication,location}=await this.ports.load(version);
  try {await this.ports.verifyClosure(publication,location.binding,signal,"current");return{version,status:"available"};}
  catch(error){signal.throwIfAborted();const code=(error as {code?:string}).code,message=error instanceof Error?error.message:"";
   return{version,status:message==="asset_root_unbound"?"root-unbound":code==="ENOENT"||code==="source_root_missing"?"missing":message==="asset_package_changed"||code==="source_identity_changed"?"changed":"damaged"};
  }
 }
 async rebind(raw:AssetRootRebindRequestV1,signal:AbortSignal):Promise<void>{
  const request=assetRootRebindRequestSchema.parse(raw);signal.throwIfAborted();
  const current=assetRootBindingSchema.parse(await this.ports.authorize(request.version,signal));
  const {publication,location}=await this.ports.load(request.version);
  if(location.revision!==request.expected_revision)throw Error("asset_location_revision_conflict");
  const managed=current.root_id===MANAGED_ASSET_ROOT_ID;
  if(!sameResourceScope(current.scope,request.version.scope)||!managed&&(location.binding.root_id===MANAGED_ASSET_ROOT_ID||current.root_id!==publication.root_binding.root_id))throw Error("asset_root_rebind_denied");
  const check=async()=>{signal.throwIfAborted();if(canonicalCreationValue(await this.ports.authorize(request.version,signal))!==canonicalCreationValue(current))throw Error("asset_root_rebind_changed");};
  await this.ports.verifyClosure(publication,current,signal,"candidate");await check();
  if(managed){
   // Verification can migrate the retained bytes and commit the location itself.
   const latest=await this.ports.load(request.version);
   if(canonicalCreationValue(latest.location.binding)!==canonicalCreationValue(current))throw Error("asset_root_rebind_changed");
   return;
  }
  await this.ports.commit(request.version,request.expected_revision,current,check);
 }
}
