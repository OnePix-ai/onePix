import {canonicalCreationValue,type AssetCatalogDependencies,type AssetCatalogEntryV1,type AssetCatalogStore,type AssetCatalogItemV1} from "@onepix/application";
import type {AssetPublicationV1,ResourceScope} from "@onepix/domain";
export class AssetCatalogOwner implements AssetCatalogDependencies {
 constructor(private readonly options:{store:AssetCatalogStore;scopes:AssetCatalogDependencies["scopes"];publication(version:AssetPublicationV1["version"]):Promise<AssetPublicationV1>;status(version:AssetPublicationV1["version"],signal:AbortSignal):Promise<{status:AssetCatalogItemV1["availability"]}>;assessment(version:AssetPublicationV1["version"],signal:AbortSignal):Promise<AssetCatalogItemV1["assessment"]>;archived?:(version:AssetPublicationV1["version"])=>Promise<boolean>}){}
 scopes:AssetCatalogDependencies["scopes"]=(...args)=>this.options.scopes(...args);
 list(scope:ResourceScope){return this.options.store.list(scope);}
 async inspect(entry:AssetCatalogEntryV1,signal:AbortSignal){
  if(!entry.selected)return undefined;
  let publication:AssetPublicationV1;try{publication=await this.options.publication(entry.version);}catch(error){if(error instanceof Error&&(error.message==="asset_publication_missing"||error.message==="missing_publication"||error.message==="asset_source_scope_denied"))return undefined;throw error;}
  if(canonicalCreationValue(publication.version)!==canonicalCreationValue(entry.version)||publication.operation_id!==entry.publication_operation_id||await this.options.archived?.(entry.version))return undefined;
  const {status}=await this.options.status(entry.version,signal),assessment=await this.options.assessment(entry.version,signal);
  return{...entry,availability:status,exists:status!=="missing"&&status!=="root-unbound",adoptable:status==="available",consumer_support:"unknown" as const,assessment};
 }
}
