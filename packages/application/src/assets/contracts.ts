import { z } from "zod";
import { assetEntryPathSchema, sha256Schema } from "@onepix/domain";

/** Actual host file observations; declarations in a package do not prove these bytes. */
export const assetEntryObservationSchema = z.object({
  id: z.string().min(1).max(128), path: assetEntryPathSchema, digest: sha256Schema,
  byte_count: z.number().int().safe().positive(), media_type: z.string().min(1).max(128),
}).strict();
export type AssetEntryObservationV1 = z.infer<typeof assetEntryObservationSchema>;
