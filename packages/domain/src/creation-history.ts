import {historicalCreationDocumentV1Schema} from "./creation-history-v1.js";
import {z} from "zod";
import {videoCreationDocumentSchema} from "./creation.js";
import {shotPerformanceV1ArchiveSchema} from "./episode-production.js";

/** The retired document contract is a decoder only, never an execution input. */
export const historicalCreationDocumentV2ArchiveSchema=z.object({
 ...videoCreationDocumentSchema.shape,
 shots:z.array(z.object({...videoCreationDocumentSchema.shape.shots.element.shape,performance:shotPerformanceV1ArchiveSchema.optional()}).omit({dialogue_captions:true}).strict()),
}).strict().superRefine((document,ctx)=>{
 if(!document.shots.some(shot=>shot.performance))ctx.addIssue({code:"custom",message:"historical_v1_performance_required"});
 // Reuse unchanged document invariants without interpreting V1 evidence as V2.
 // This validation-only value is neither returned nor persisted.
 const common=videoCreationDocumentSchema.safeParse({...document,shots:document.shots.map(({performance:_performance,...shot})=>shot)});
 if(!common.success)for(const issue of common.error.issues)ctx.addIssue({code:"custom",message:issue.message,path:[...issue.path]});
});
// This selects the display document only. The persistence boundary authenticates
// and validates the complete original state, sealed plan and phase publication.
const nestedArchivedDocumentSchema=z.object({production_phase:z.object({production:z.object({document:historicalCreationDocumentV2ArchiveSchema}).passthrough()}).passthrough()}).passthrough();
export interface HistoricalCreationProjectionV1 {readonly schema_version:1;readonly status:"read-only"|"unavailable";readonly original_bytes:Uint8Array;readonly resume_allowed:false;readonly title?:string;readonly artifacts?:readonly {readonly id:string;readonly revision:number;readonly kind:string}[];readonly session?:{readonly task_session_id:string;readonly scope:"global"|"project";readonly project_id?:string};}
/** Validate the original contract before projecting. The original bytes and authorization digests are never normalized or replaced. */
export function readHistoricalCreation(rawBytes:Uint8Array):HistoricalCreationProjectionV1 {
 const original_bytes=new Uint8Array(rawBytes),base={schema_version:1 as const,original_bytes,resume_allowed:false as const};
 if(original_bytes.length>1_000_000)return{...base,status:"unavailable"};
 try{const decoded:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(original_bytes));const record=decoded&&typeof decoded==="object"&&"record"in decoded?Reflect.get(decoded,"record"):decoded;const document=record&&typeof record==="object"&&"document"in record?Reflect.get(record,"document"):record;const schema=nestedArchivedDocumentSchema.safeParse(record).success?z.union([historicalCreationDocumentV1Schema,historicalCreationDocumentV2ArchiveSchema,videoCreationDocumentSchema]):z.union([historicalCreationDocumentV1Schema,historicalCreationDocumentV2ArchiveSchema]);const parsed=schema.safeParse(document);if(!parsed.success)return{...base,status:"unavailable"};return{...base,status:"read-only",title:parsed.data.brief.title,artifacts:parsed.data.artifacts.map(({id,revision,kind})=>({id,revision,kind}))};}catch{return{...base,status:"unavailable"};}
}
