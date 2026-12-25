import {refreshAssetSearch} from "../assets/catalog-search.js";
import { z } from "zod";
import { AssetCatalogService, AssetLocationService, canonicalCreationValue } from "@onepix/application";
import { assetRootBindingSchema, resourceScopeSchema, sameResourceScope, taskSessionIdSchema, sha256Schema, type AssetCatalogQueryV1, type AssetVersionRefV1 } from "@onepix/domain";
import { FileAssetCatalogStore, FileAssetPublicationStore, FileAssetReferenceStore } from "@onepix/persistence";
import { AssetCatalogOwner } from "../assets/catalog-owner.js";
import { AssetLocationOwner } from "../assets/location-owner.js";
import type { NativeAssetPackageReader } from "../assets/package-reader.js";

const admissionSchema = z.object({ task_session_id: taskSessionIdSchema, source_scopes: z.array(resourceScopeSchema).max(32), authority_digest: sha256Schema, source_root: assetRootBindingSchema.optional(), source_root_unavailable: z.literal(true).optional() }).strict();
class AssetDirectoryRootUnavailable extends Error {}
/** Query the existing native asset owners using read-only original-work admissions. No action is synthesized. */
export function createManagedAssetDirectory(options: {
  readonly root: string;
  readonly packages: NativeAssetPackageReader;
  readonly admit: (request: { session_id: string; read_version?: AssetVersionRefV1 }, signal: AbortSignal) => Promise<unknown>;
}) {
  const publications = new FileAssetPublicationStore(options.root), catalog = new FileAssetCatalogStore(options.root), references = new FileAssetReferenceStore(options.root);
  const admit = async (id: string, signal: AbortSignal, version?: AssetVersionRefV1) => {
    signal.throwIfAborted();
    const proof = admissionSchema.parse(await options.admit({ session_id: id, ...(version ? { read_version: version } : {}) }, signal));
    if (proof.task_session_id !== id || proof.source_root && proof.source_root_unavailable || version && (!proof.source_scopes.some(scope => sameResourceScope(scope, version.scope)) || !proof.source_root && !proof.source_root_unavailable || proof.source_root && !sameResourceScope(proof.source_root.scope, version.scope))) throw Error("asset_directory_admission_mismatch");
    signal.throwIfAborted(); return proof;
  };
  return Object.freeze({
    async scopes(id: string, signal: AbortSignal) { return (await admit(id, signal)).source_scopes; },
    async query(id: string, query: AssetCatalogQueryV1, signal: AbortSignal) {
      const initial = await admit(id, signal);
      const check = async (version?: AssetVersionRefV1) => {
        const proof = await admit(id, signal, version);
        if (proof.authority_digest !== initial.authority_digest) throw Error("asset_directory_authority_changed");
        if (canonicalCreationValue(proof.source_scopes) !== canonicalCreationValue(initial.source_scopes)) throw Error("asset_directory_scope_changed");
        return proof;
      };
      const location = new AssetLocationService(new AssetLocationOwner({ publications, reader: options.packages, authorize: async version => {
        const proof = await check(version);
        if (proof.source_root_unavailable) throw new AssetDirectoryRootUnavailable();
        return proof.source_root!;
      } }));
      const metadata = await refreshAssetSearch({catalog, publications, scopes:initial.source_scopes, query, signal, check});
      const result = await new AssetCatalogService(new AssetCatalogOwner({ store: catalog,
        scopes: async () => (await check()).source_scopes,
        publication: async version => { await check(version); return publications.findPublication(version); },
        status: async (version, active) => {
          try { return await location.verify(version, active); }
          catch (error) {
            active.throwIfAborted();
            if (error instanceof AssetDirectoryRootUnavailable) return { version, status: "root-unbound" as const };
            throw error;
          }
        },
        archived: async version => (await references.lifecycle(version)).archived,
        assessment: async version => {
          const publication = await publications.findPublication(version), state = await publications.load(publication.operation_id);
          return state?.intent.manifest.evidence.some(item => item.trust === "imported-claim" && item.kind === "assessment") ? "imported-claim" : "unassessed";
        },
      }), [], metadata).query(query, signal);
      await check(); return result;
    },
  });
}
