import {assetVersionRefSchema,sameResourceScope,type AssetVersionRefV1} from "@onepix/domain";
import {canonicalCreationValue,type AssetCatalogStore} from "@onepix/application";
import type {SettingsResourceValue} from "@onepix/contracts";
import type {NativeAssetPackageReader} from "./package-reader.js";
import type {FileAssetReferenceStore,FileAssetPublicationStore} from "@onepix/persistence";
/** Exact native manifest read only; entry bytes are deliberately not claimed verified. */
export async function readAssetSettingsDetail(options:{publications:Pick<FileAssetPublicationStore,"findPublication">;packages:Pick<NativeAssetPackageReader,"open">;catalog:Pick<AssetCatalogStore,"list">;references:Pick<FileAssetReferenceStore,"lifecycle">},raw:AssetVersionRefV1,signal:AbortSignal,check:()=>Promise<void>):Promise<Extract<SettingsResourceValue,{kind:"read_asset"}>>{
 const version=assetVersionRefSchema.parse(raw);await check();signal.throwIfAborted();
 const publication=await options.publications.findPublication(version);
 if(canonicalCreationValue(publication.version)!==canonicalCreationValue(version))throw Error("asset_detail_reference_mismatch");
 const manifest=await options.packages.open(publication,signal);await check();
 const catalog=await options.catalog.list(version.scope),lifecycle=await options.references.lifecycle(version);
 const selected=catalog.entries.filter(row=>row.selected&&row.version.asset_id===version.asset_id&&sameResourceScope(row.version.scope,version.scope));
 if(selected.length>1)throw Error("asset_detail_catalog_ambiguous");
 await check();signal.throwIfAborted();
 return {kind:"read_asset",version,manifest,current_version:selected[0]?.version??null,lifecycle_revision:lifecycle.revision,archived:lifecycle.archived,files_verified:false};
}
