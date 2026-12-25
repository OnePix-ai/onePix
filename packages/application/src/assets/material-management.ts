import {materialMatcher} from "./semantic-match.js";
import {z} from "zod";
import {assetEntrySchema,assetVersionManifestSchema,resourceScopeSchema,sameResourceScope,type AssetVersionManifestV1,type AssetVersionRefV1,type ResourceScope} from "@onepix/domain";
import {canonicalCreationValue} from "../creation/canonical-value.js";
import {compileMediaAssetManifest} from "./transfer-service.js";
import {compileAssetScopeTransform} from "./scope-transform.js";
import {ResourceOwnerError} from "../resources/owner-service.js";
import {materialNameSchema,materialDescriptionSchema,materialTextSchema,materialQuerySchema,materialRowSchema,materialPageSchema,type MaterialQueryV1,type MaterialRowV1} from "./material-contracts.js";
export {materialActionSchema,type MaterialRowV1} from "./material-contracts.js";
async function hash(bytes:Uint8Array):Promise<string>{return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes)))).map(byte=>byte.toString(16).padStart(2,"0")).join("");}

/** Text uses the same immutable media-manifest/publication path as imported documents. */
export async function compileMaterialText(input:{scope:ResourceScope;asset_id:string;name:string;description:string;text:string;revision?:number;derived_from?:AssetVersionRefV1}):Promise<{manifest:AssetVersionManifestV1;files:ReadonlyMap<string,Uint8Array>}>{
 const bytes=new TextEncoder().encode(materialTextSchema.parse(input.text)),entry=assetEntrySchema.parse({id:"media",path:"material.txt",digest:await hash(bytes),byte_count:bytes.byteLength,media_type:"text/plain",metadata:{kind:"document"},role:"media",required:true});
 const manifest=assetVersionManifestSchema.parse({...compileMediaAssetManifest({asset:{scope:input.scope,asset_id:input.asset_id,revision:input.revision??1},name:materialNameSchema.parse(input.name),entry}),metadata:{description:materialDescriptionSchema.parse(input.description)},...(input.derived_from?{derived_from:input.derived_from}:{})});
 return{manifest,files:new Map([[entry.id,bytes]])};
}
export async function compileMaterialMetadataRevision(input:{source:AssetVersionManifestV1;source_version:AssetVersionRefV1;name:string;description:string;definition_bytes:ReadonlyMap<string,Uint8Array>}):Promise<{manifest:AssetVersionManifestV1;files:ReadonlyMap<string,Uint8Array>}>{
 const next=await compileAssetScopeTransform({source:input.source,source_version:input.source_version,target_scope:input.source_version.scope,target_asset_id:input.source_version.asset_id,revision:input.source_version.revision+1,name:materialNameSchema.parse(input.name),metadata:{...input.source.metadata,description:materialDescriptionSchema.parse(input.description)},definition_bytes:input.definition_bytes});
 return{manifest:next.manifest,files:next.definition_overrides};
}
/** Cursors bind the true filtered snapshot, so archive/delete/filter changes cannot invent pages. */
export async function selectMaterialPage(scope:ResourceScope,catalogRevision:number,rows:readonly MaterialRowV1[],raw:MaterialQueryV1):Promise<z.infer<typeof materialPageSchema>>{
 resourceScopeSchema.parse(scope);z.number().int().safe().nonnegative().parse(catalogRevision);
 const input=materialQuerySchema.parse(raw),parsed=z.array(materialRowSchema).max(2048).parse(rows);
 if(parsed.some(row=>!sameResourceScope(row.version.scope,scope)))throw Error("material_scope_mismatch");
 if(new Set(parsed.map(row=>row.version.asset_id)).size!==parsed.length)throw Error("material_catalog_ambiguous");
 const query=input.query.normalize("NFKC").trim().toLowerCase();
 const search=input.match==="semantic"&&query?materialMatcher(query):undefined;
 const selected:MaterialRowV1[]=[];
 for(const {match:_prior,...row} of parsed) {
  if(input.kind!=="all"&&row.kind!==input.kind||input.source!=="all"&&row.source!==input.source)continue;
  if(search){
   const match=search(row);
   if(match)selected.push({...row,match});
  }else if(`${row.name}\n${row.description}`.normalize("NFKC").toLowerCase().includes(query))selected.push(row);
 }
 selected.sort((a,b)=>(b.match?.score??0)-(a.match?.score??0)||
   (b.updated_at?Date.parse(b.updated_at):0)-(a.updated_at?Date.parse(a.updated_at):0)||
   (a.version.asset_id<b.version.asset_id?-1:a.version.asset_id>b.version.asset_id?1:0));
 const query_digest=await hash(new TextEncoder().encode(canonicalCreationValue({scope,query:input.query,match:input.match??"literal",kind:input.kind,source:input.source,page_size:input.page_size,versions:selected.map(row=>row.version)}))),offset=input.cursor?.offset??0;
 if(input.cursor&&(input.cursor.catalog_revision!==catalogRevision||input.cursor.query_digest!==query_digest||offset>=selected.length))throw new ResourceOwnerError("cursor_invalid","material_cursor_stale");
 const items=selected.slice(offset,offset+input.page_size),next=offset+items.length;
 return materialPageSchema.parse({kind:"page",scope,catalog_revision:catalogRevision,offset,items,total_count:selected.length,...(next<selected.length?{next_cursor:{catalog_revision:catalogRevision,query_digest,offset:next}}:{})});
}
