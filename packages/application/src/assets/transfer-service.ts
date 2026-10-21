import {z} from "zod";
import {assetTransferManifestSchema,assetVersionManifestSchema,assetVersionRefSchema,resourceScopeSchema,type AssetPublicationV1,type AssetVersionManifestV1,type AssetVersionEntryV1,type AssetTransferManifestV1} from "@onepix/domain";
import {canonicalCreationValue} from "../creation/canonical-value.js";
import {validateAssetClosure} from "./manifest.js";
import {compileAssetScopeTransform} from "./scope-transform.js";
import type {ProductionMediaReaderV1,AssetEntryObservationV1} from "./contracts.js";
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
export const assetExportRequestSchema=z.object({schema_version:z.literal(1),version:assetVersionRefSchema,destination_id:id}).strict();
export const assetImportRequestSchema=z.object({schema_version:z.literal(1),snapshot_id:id,target_asset_id:id,target_scope:resourceScopeSchema}).strict();
export type AssetExportRequestV1=z.infer<typeof assetExportRequestSchema>;
export type AssetImportRequestV1=z.infer<typeof assetImportRequestSchema>;
export interface AssetTransferEvidenceV1 {readonly integrity:"verified";readonly local_execution:"unverified";readonly claims:AssetTransferManifestV1["evidence_claims"];}
export type AssetTransferStreamV1=<T>(entry:AssetVersionEntryV1,operation:(source:ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,signal:AbortSignal)=>Promise<T>;
export interface AssetImportPlanV1 {readonly request:AssetImportRequestV1;readonly manifest:AssetVersionManifestV1;readonly evidence:AssetTransferEvidenceV1;readonly withStream?:AssetTransferStreamV1|undefined;read(entry:AssetVersionEntryV1,signal:AbortSignal):Promise<Uint8Array>;}
export interface AssetTransferDependencies {
 source:{withStream?: (<T>(snapshotId:string,entry:AssetVersionEntryV1,operation:(source:ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,signal:AbortSignal)=>Promise<T>)|undefined;open(snapshotId:string,signal:AbortSignal):Promise<{transfer:AssetTransferManifestV1;observations:readonly (AssetEntryObservationV1&{kind:"file"})[]}>;read(snapshotId:string,entry:AssetVersionEntryV1,signal:AbortSignal):Promise<Uint8Array>};
 target:{authorize(request:AssetImportRequestV1,signal:AbortSignal):Promise<void>;publish(plan:AssetImportPlanV1,signal:AbortSignal):Promise<AssetPublicationV1>};
 exports:{open(request:AssetExportRequestV1,signal:AbortSignal):Promise<{publication:AssetPublicationV1;manifest:AssetVersionManifestV1;withStream?:AssetTransferStreamV1;read(entry:AssetVersionEntryV1,signal:AbortSignal):Promise<Uint8Array>}>;write(request:AssetExportRequestV1,transfer:AssetTransferManifestV1,read:(entry:AssetVersionEntryV1,signal:AbortSignal)=>Promise<Uint8Array>,signal:AbortSignal,withStream?:AssetTransferStreamV1):Promise<void>};
}
export interface AssetTransferPort {export(request:AssetExportRequestV1,signal:AbortSignal):Promise<AssetTransferManifestV1>;import(request:AssetImportRequestV1,signal:AbortSignal):Promise<AssetPublicationV1>;}
async function hash(bytes:Uint8Array){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes)))).map(byte=>byte.toString(16).padStart(2,"0")).join("");}
const bytes=(value:unknown)=>new TextEncoder().encode(canonicalCreationValue(value));
function assertPortableJson(value:unknown,depth=0,budget={nodes:0}):void {
 if(depth>64||++budget.nodes>32768)throw Error("asset_transfer_json_limit");
 if(typeof value==="string"){
  if(/^(?:\/|\\\\|[a-z]:[\\/])/iu.test(value))throw Error("asset_export_private_metadata");
  try{const url=new URL(value);if(url.username||url.password||[...url.searchParams.keys()].some(key=>/(?:token|signature|credential|api.?key)/iu.test(key)))throw Error("asset_export_private_metadata");}catch(error){if(error instanceof Error&&error.message==="asset_export_private_metadata")throw error;}
 }else if(value&&typeof value==="object"){
  if(!Array.isArray(value)&&"task_id" in value&&"digest" in value&&"id" in value)throw Error("asset_transfer_foreign_reference");
  for(const [key,item]of Object.entries(value)){
   if(/(?:api.?key|authorization|credential|secret|signed.?url|preview.?url|token)/iu.test(key))throw Error("asset_export_private_metadata");
   assertPortableJson(item,depth+1,budget);
  }
 }
}
async function checkedJson(entry:AssetVersionEntryV1,read:()=>Promise<Uint8Array>){
 const content=await read();if(content.byteLength!==entry.byte_count||await hash(content)!==entry.digest)throw Error("asset_transfer_bytes_changed");
 const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(content));assertPortableJson(value);return content;
}
export class AssetTransferService implements AssetTransferPort {
 private readonly ports:AssetTransferDependencies;

 constructor(ports:AssetTransferDependencies){this.ports=ports;}
 async export(raw:AssetExportRequestV1,signal:AbortSignal){
  const request=assetExportRequestSchema.parse(raw);signal.throwIfAborted();const source=await this.ports.exports.open(request,signal);
  if(canonicalCreationValue(source.publication.version)!==canonicalCreationValue(request.version)||await hash(bytes(source.manifest))!==request.version.digest)throw Error("asset_transfer_source_changed");
  for(const entry of source.manifest.entries)if(entry.media_type==="application/json")await checkedJson(entry,()=>source.read(entry,signal));
  const transfer=assetTransferManifestSchema.parse({schema_version:1,source_version:request.version,manifest:source.manifest,evidence_claims:source.manifest.evidence.filter(item=>item.kind==="generation"||item.kind==="assessment").map(item=>({entry_id:item.entry_id,kind:item.kind==="assessment"?"human":"provider",digest:source.manifest.entries.find(entry=>entry.id===item.entry_id)!.digest,trust:"imported-claim"}))});
  assertPortableJson(transfer);await this.ports.exports.write(request,transfer,(entry,active)=>source.read(entry,active),signal,source.withStream);return transfer;
 }
 async prepareImport(raw:AssetImportRequestV1,signal:AbortSignal):Promise<AssetImportPlanV1>{
  const request=assetImportRequestSchema.parse(raw);signal.throwIfAborted();await this.ports.target.authorize(request,signal);
  const source=await this.ports.source.open(request.snapshot_id,signal),transfer=assetTransferManifestSchema.parse(source.transfer);
  if(await hash(bytes(transfer.manifest))!==transfer.source_version.digest||source.observations.some(entry=>entry.kind!=="file"))throw Error("asset_transfer_closure_invalid");
  validateAssetClosure(transfer.manifest,source.observations.map(({id,path,digest,byte_count,media_type})=>({id,path,digest,byte_count,media_type})));
  for(const claim of transfer.evidence_claims)if(!transfer.manifest.entries.some(entry=>entry.id===claim.entry_id&&entry.digest===claim.digest&&entry.role==="evidence"))throw Error("asset_transfer_claim_mismatch");
  const definitions=new Map<string,Uint8Array>();
  for(const entry of transfer.manifest.entries)if(entry.media_type==="application/json"){
   const value=await checkedJson(entry,()=>this.ports.source.read(request.snapshot_id,entry,signal));if(entry.role==="definition")definitions.set(entry.id,value);
  }
  const transformed=await compileAssetScopeTransform({source:transfer.manifest,source_version:transfer.source_version,target_scope:request.target_scope,target_asset_id:request.target_asset_id,definition_bytes:definitions});
  const manifest={...transformed.manifest,evidence:transformed.manifest.evidence.map(item=>({...item,trust:"imported-claim" as const}))};
  await this.ports.target.authorize(request,signal);signal.throwIfAborted();
  return {request,manifest,withStream:this.ports.source.withStream?((entry,operation,active)=>this.ports.source.withStream!(request.snapshot_id,entry,operation,active)):undefined,evidence:{integrity:"verified",local_execution:"unverified",claims:transfer.evidence_claims},read:(entry,active)=>{const replacement=transformed.definition_overrides.get(entry.id);return replacement?Promise.resolve(replacement):this.ports.source.read(request.snapshot_id,entry,active);}};
 }
 async import(raw:AssetImportRequestV1,signal:AbortSignal){return this.ports.target.publish(await this.prepareImport(raw,signal),signal);}
}

/** Existing media registration is a local immutable package operation; it has no model port. */
export function compileMediaAssetManifest(input:{asset:AssetVersionManifestV1["asset"];name:string;entry:AssetVersionEntryV1}):AssetVersionManifestV1 {
 return assetVersionManifestSchema.parse({schema_version:1,asset:input.asset,name:input.name,content:{kind:"media",entry_id:input.entry.id},entries:[{...input.entry,role:"media",required:true}],evidence:[]});
}
export {assertPortableJson as assertPortableAssetJson};
