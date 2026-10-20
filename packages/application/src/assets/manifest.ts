import { assetVersionManifestSchema, type AssetVersionManifestV1 } from "@onepix/domain";
import { assetEntryObservationSchema, type AssetEntryObservationV1 } from "./contracts.js";

/** Every declared file, including retained evidence, must match the observed closure. */
export function validateAssetClosure(raw: AssetVersionManifestV1, rawEntries: readonly AssetEntryObservationV1[]): void {
  const manifest = assetVersionManifestSchema.parse(raw);
  const observations = assetEntryObservationSchema.array().max(128).parse(rawEntries);
  const entries = new Map(observations.map(entry => [entry.id, entry]));
  if (entries.size !== observations.length || entries.size !== manifest.entries.length) throw Error("asset_closure_incomplete");
  for (const required of manifest.entries) {
    const observed = entries.get(required.id);
    if (!observed || observed.path !== required.path || observed.digest !== required.digest || observed.byte_count !== required.byte_count || observed.media_type !== required.media_type) throw Error("asset_closure_bytes_changed");
  }
}
