import { creationAssetReferenceKey, sameResourceScope, type AssetCatalogQueryV1, type AssetVersionManifestV1, type AssetVersionRefV1, type ResourceScope } from "@onepix/domain";
import type { FileAssetCatalogStore, FileAssetPublicationStore } from "@onepix/persistence";

/** Project metadata from the manifests already verified by rebuild. Never copy
 * descriptions into the size-limited catalog or the model's result page. */
export async function refreshAssetSearch(input:{
  catalog:FileAssetCatalogStore; publications:FileAssetPublicationStore;
  query:AssetCatalogQueryV1; scopes:readonly ResourceScope[];
  references?:readonly AssetVersionRefV1[] | undefined;
  check(version?:AssetVersionRefV1):Promise<unknown>; signal:AbortSignal;
}) {
  const {query,publications,scopes,signal}=input;
  const semantic=query.match==="semantic"&&query.name?.trim();
  const metadata=new Map<string,AssetVersionManifestV1["metadata"]>();
  signal.throwIfAborted();
  if(scopes.length)await input.check();
  const retained=await publications.listRetainedByScope(scopes,signal);
  for(const [index,scope] of scopes.entries()){
    signal.throwIfAborted();
    if(index)await input.check();
    const rows=retained[index]!;
    await input.catalog.rebuild(scope,rows,signal);
    if(semantic)for(const {publication,manifest} of rows){
      if(manifest.metadata)metadata.set(creationAssetReferenceKey(publication.version),manifest.metadata);
    }
  }
  // Explicit out-of-project references are individual grants. Never request
  // retained manifests for the surrounding project.
  if(semantic)for(const version of input.references??[]){
    if(scopes.some(scope=>sameResourceScope(scope,version.scope)))continue;
    signal.throwIfAborted();
    try {
      await input.check(version);
      const publication=await publications.findPublication(version);
      const state=await publications.load(publication.operation_id);
      if(state?.receipt&&creationAssetReferenceKey(state.receipt.version)===creationAssetReferenceKey(version)){
        metadata.set(creationAssetReferenceKey(version),state.intent.manifest.metadata);
      }
    }catch(error){
      signal.throwIfAborted();
      if(!(error instanceof Error&&["asset_publication_missing","missing_publication","asset_source_scope_denied"].includes(error.message)))throw error;
    }
  }
  return metadata;
}
