import {historicalCreationDocumentV1Schema} from "./creation-history-v1.js";
export interface HistoricalCreationProjectionV1 {readonly schema_version:1;readonly status:"read-only"|"unavailable";readonly original_bytes:Uint8Array;readonly resume_allowed:false;readonly title?:string;readonly artifacts?:readonly {readonly id:string;readonly revision:number;readonly kind:string}[];}
/** Validate the original contract before projecting. The original bytes and authorization digests are never normalized or replaced. */
export function readHistoricalCreation(rawBytes:Uint8Array):HistoricalCreationProjectionV1 {
 const original_bytes=new Uint8Array(rawBytes),base={schema_version:1 as const,original_bytes,resume_allowed:false as const};
 if(original_bytes.length>1_000_000)return{...base,status:"unavailable"};
 try{const decoded:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(original_bytes));const record=decoded&&typeof decoded==="object"&&"record"in decoded?Reflect.get(decoded,"record"):decoded;const document=record&&typeof record==="object"&&"document"in record?Reflect.get(record,"document"):record;const parsed=historicalCreationDocumentV1Schema.safeParse(document);if(!parsed.success)return{...base,status:"unavailable"};return{...base,status:"read-only",title:parsed.data.brief.title,artifacts:parsed.data.artifacts.map(({id,revision,kind})=>({id,revision,kind}))};}catch{return{...base,status:"unavailable"};}
}
