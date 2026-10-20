import {z} from "zod";
import {assetVersionManifestSchema} from "@onepix/domain";
/** File metadata is informative; only the independent catalogue/adoption owner grants reuse. */
export const assetFileSummarySchema=z.object({schema_version:z.literal(1),name:z.string().max(256),asset_id:z.string().max(128),revision:z.number().int().safe().nonnegative(),kind:z.enum(["media","subject"]),declared_views:z.number().int().min(0).max(128),file_exists:z.literal(true),views_complete:z.literal("unverified"),adoptable:z.literal("unverified"),consumer_support:z.literal("unknown"),assessment:z.enum(["unassessed","imported-claim"]),selected:z.literal("unknown")}).strict();
export type AssetFileSummaryV1=z.infer<typeof assetFileSummarySchema>;
export function summarizeAssetManifest(value:unknown):AssetFileSummaryV1|undefined {
 const parsed=assetVersionManifestSchema.safeParse(value);if(!parsed.success)return undefined;const manifest=parsed.data;
 return assetFileSummarySchema.parse({schema_version:1,name:manifest.name,asset_id:manifest.asset.asset_id,revision:manifest.asset.revision,kind:manifest.content.kind,declared_views:manifest.content.kind==="subject"?manifest.content.view_entry_ids.length:0,file_exists:true,views_complete:"unverified",adoptable:"unverified",consumer_support:"unknown",assessment:manifest.evidence.some(entry=>entry.kind==="assessment"&&entry.trust==="imported-claim")?"imported-claim":"unassessed",selected:"unknown"});
}
