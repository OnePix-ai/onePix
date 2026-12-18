import {creationAssetReferenceKey,type AssetVersionRefV1,type CreationAuthorizationV1} from "@onepix/domain";
import type {CreationLocalToolPolicy, CreationTurnV2} from "@onepix/agent-contracts";
import type {AssetCatalogStore} from "@onepix/application";
/** Only a native user submission can change publication permission; a pipeline plan cannot grant it. */
export function creationAssetPolicy(policy:CreationLocalToolPolicy,authorization:CreationAuthorizationV1|undefined):CreationLocalToolPolicy {
 if (!authorization?.assets) {
   // A fresh request without a selection cannot revive an earlier intent's pins.
   if (!policy.asset_access?.references) return policy;
   const { references: _removed, ...asset_access } = policy.asset_access;
   return { ...policy, asset_access };
 }
 const { publish_global, read_project_ids, references } = authorization.assets;
 return {
   ...policy,
   asset_publication: { write_global: publish_global },
   asset_access: {
     read_global: policy.asset_access?.read_global ?? false,
     write_global: policy.asset_access?.write_global ?? false,
     read_projects: read_project_ids ?? [],
     ...(references?.length ? { references } : {}),
   },
 };
}

export interface SelectedMaterialCatalog extends AssetCatalogStore {
  archived?(version: AssetVersionRefV1): Promise<boolean>;
}

/** Only expose the requested versions. Discovery and actual adoption keep their own checks. */
export async function selectedMaterialEvidence(
  references: readonly AssetVersionRefV1[],
  catalog: SelectedMaterialCatalog | undefined,
  signal: AbortSignal,
): Promise<NonNullable<CreationTurnV2["asset_references"]>> {
  const selected = new Set(references.map(creationAssetReferenceKey));
  const scopes = new Map(references.map(({scope}) => [scope.kind === "project" ? scope.project_id : "global", scope]));
  const matches = new Map<string,NonNullable<CreationTurnV2["asset_references"]>[number]>();
  if (catalog) for (const scope of scopes.values()) {
    signal.throwIfAborted();
    try {
      const {entries} = await catalog.list(scope);
      for (const row of entries) {
        if (!row.selected) continue;
        const key = creationAssetReferenceKey(row.version);
        if (!selected.has(key)) continue;
        signal.throwIfAborted();
        if (await catalog.archived?.(row.version)) continue;
        const media = row.media.map(entry => entry.kind).find(kind => kind !== "json");
        matches.set(key, {version:row.version,status:"listed",name:row.name,
          kind:row.kind === "subject" ? "subject" : media ?? "media"});
      }
    } catch {
      // Unavailable catalogs may be fixed or deselected on a later intent.
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  return references.map(version => matches.get(creationAssetReferenceKey(version)) ?? {version,status:"unavailable"});
}
