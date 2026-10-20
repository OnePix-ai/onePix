import { z } from "zod";
import { assetEntryPathSchema, sha256Schema } from "@onepix/domain";

/** Actual host file observations; declarations in a package do not prove these bytes. */
export const assetEntryObservationSchema = z.object({
  id: z.string().min(1).max(128), path: assetEntryPathSchema, digest: sha256Schema,
  byte_count: z.number().int().safe().positive(), media_type: z.string().min(1).max(128),
}).strict();
export type AssetEntryObservationV1 = z.infer<typeof assetEntryObservationSchema>;

/** A host-held bounded reader, not an arbitrary file path or model-supplied grant. */
export interface ProductionMediaReaderV1 {
 read(buffer:Uint8Array,offset:number,length:number,position:number):Promise<{readonly bytesRead:number}>;
 stat():Promise<{readonly identity:string;readonly nlink:1;readonly size:number;isFile():true}|{readonly dev:number|bigint;readonly ino:number|bigint;readonly nlink:number;readonly size:number;isFile():boolean}>;
 verify():Promise<void>;
}
export interface ProductionMediaImportInputV1 {
 readonly task_id:string;readonly kind:Exclude<import("./media-policy.js").AssetMediaKindV1,"package">;readonly media_type:string;readonly byte_count:number;readonly expected_digest:string;readonly display_name:string;
 readonly purpose:"storage"|"adoption"|"export";readonly source:ProductionMediaReaderV1;admit():Promise<void>;
}
