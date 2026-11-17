import { z } from "zod";
import { assetRootBindingSchema, assetVersionRefSchema, sameResourceScope, type AssetPublicationV1, type AssetVersionRefV1 } from "@onepix/domain";
export const assetLocationBindingSchema = z.object({schema_version:z.literal(1),version:assetVersionRefSchema,revision:z.number().int().safe().nonnegative(),binding:assetRootBindingSchema}).strict().refine(value=>sameResourceScope(value.version.scope,value.binding.scope),"asset_location_scope_mismatch");
export type AssetLocationBindingV1 = z.infer<typeof assetLocationBindingSchema>;
export interface AssetLocationStatusV1 {readonly version:AssetVersionRefV1;readonly status:"available"|"missing"|"changed"|"damaged"|"root-unbound";}
export interface AssetLocationDependencies {
 load(version:AssetVersionRefV1):Promise<AssetPublicationV1>;
 authorize(version:AssetVersionRefV1,signal:AbortSignal):Promise<AssetPublicationV1["root_binding"]>;
 verifyClosure(publication:AssetPublicationV1,binding:AssetPublicationV1["root_binding"],signal:AbortSignal):Promise<void>;
}
export class AssetLocationService {
 private readonly ports:AssetLocationDependencies;

 constructor(ports:AssetLocationDependencies){this.ports=ports;}
 async verify(raw:AssetVersionRefV1,signal:AbortSignal):Promise<AssetLocationStatusV1>{
  const version=assetVersionRefSchema.parse(raw);signal.throwIfAborted();const binding=await this.ports.authorize(version,signal);
  const publication=await this.ports.load(version);
  try {await this.ports.verifyClosure(publication,binding,signal);return{version,status:"available"};}
  catch(error){signal.throwIfAborted();const code=(error as {code?:string}).code,message=error instanceof Error?error.message:"";
   return{version,status:message==="asset_root_unbound"?"root-unbound":code==="ENOENT"||code==="source_root_missing"?"missing":message==="asset_package_changed"||code==="source_identity_changed"?"changed":"damaged"};
  }
 }
}
