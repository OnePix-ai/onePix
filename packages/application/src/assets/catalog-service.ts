import {z} from "zod";
import {assetCatalogQuerySchema,type AssetCatalogQueryV1,assetVersionRefSchema,creationAssetReferencesSchema,creationAssetReferenceKey,resourceScopeSchema,type AssetVersionRefV1,type ResourceScope} from "@onepix/domain";
import {canonicalCreationValue} from "../creation/canonical-value.js";
export const assetCatalogEntrySchema=z.object({version:assetVersionRefSchema,name:z.string().min(1).max(256),kind:z.enum(["media","subject"]),view_ids:z.array(z.string().min(1).max(128)).max(128),publication_operation_id:z.string().min(1).max(128),media:z.array(z.object({kind:z.enum(["json","image","audio","video","document"]),media_type:z.string(),byte_count:z.number().int().safe().nonnegative()}).strict()).max(128),selected:z.boolean()}).strict();
export type AssetCatalogEntryV1=z.infer<typeof assetCatalogEntrySchema>;
export const assetCatalogItemSchema=assetCatalogEntrySchema.extend({availability:z.enum(["available","missing","changed","damaged","root-unbound"]),exists:z.boolean(),views_complete:z.boolean(),adoptable:z.boolean(),consumer_support:z.enum(["unknown","supported","unsupported"]),assessment:z.enum(["unassessed","imported-claim","local-evaluated"])}).strict();
export type AssetCatalogItemV1=z.infer<typeof assetCatalogItemSchema>;
export const assetCatalogPageSchema=z.object({schema_version:z.literal(1),items:z.array(assetCatalogItemSchema).max(50),cursor:z.string().max(2048).nullable()}).strict();
export type AssetCatalogPageV1=z.infer<typeof assetCatalogPageSchema>;
export interface AssetCatalogStore {list(scope:ResourceScope):Promise<{revision:number;entries:readonly AssetCatalogEntryV1[]}>;}
export interface AssetCatalogDependencies {scopes(signal:AbortSignal):Promise<readonly ResourceScope[]>;list(scope:ResourceScope):Promise<{revision:number;entries:readonly AssetCatalogEntryV1[]}>;inspect(entry:AssetCatalogEntryV1,signal:AbortSignal):Promise<Omit<AssetCatalogItemV1,"views_complete">|undefined>;}
export interface AssetCatalogPort {query(query:AssetCatalogQueryV1,signal:AbortSignal):Promise<AssetCatalogPageV1>;}
async function hash(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalCreationValue(value))))).map(byte=>byte.toString(16).padStart(2,"0")).join("");}
export class AssetCatalogService implements AssetCatalogPort {
 private readonly ports:AssetCatalogDependencies;
 private readonly references:readonly AssetVersionRefV1[];

 /** Only an authenticated host supplies references. A query cannot grant itself access. */
 constructor(ports:AssetCatalogDependencies,references:readonly AssetVersionRefV1[]=[]){
  this.ports=ports;
  this.references=creationAssetReferencesSchema.parse(references);
 }
 async query(raw:AssetCatalogQueryV1,signal:AbortSignal):Promise<AssetCatalogPageV1>{
  const query=assetCatalogQuerySchema.parse(raw),scopes=z.array(resourceScopeSchema).max(32).parse(await this.ports.scopes(signal));
  const unique=[...new Map(scopes.map(scope=>[canonicalCreationValue(scope),scope])).values()].sort((a,b)=>canonicalCreationValue(a).localeCompare(canonicalCreationValue(b)));
  const snapshots=await Promise.all(unique.map(async scope=>({scope,...await this.ports.list(scope)})));
  if (this.references.length) {
   // Only include explicitly selected foreign versions in searches, cursors and
   // publication checks. Do not reveal changes to unrelated project entries.
   const permitted = new Set(this.references.map(creationAssetReferenceKey));
   const extra = new Map(this.references.map(({scope}) => [canonicalCreationValue(scope), scope]));
   for (const scope of unique) extra.delete(canonicalCreationValue(scope));
   for (const scope of extra.values()) {
    signal.throwIfAborted();
    const catalog = await this.ports.list(scope);
    const entries = catalog.entries.filter(row => row.selected && permitted.has(creationAssetReferenceKey(row.version)));
    snapshots.push({scope, revision: 0, entries});
   }
  }
  const {cursor:_cursor,...filter}=query,binding=await hash({filter,scopes:await Promise.all(snapshots.map(async row=>({scope:row.scope,revision:row.revision,projection_digest:await hash(row.entries)})))});
  let offset=0;if(query.cursor){let cursor;try{cursor=z.object({binding:z.string(),offset:z.number().int().min(0).max(32768)}).strict().parse(JSON.parse(decodeURIComponent(query.cursor)));}catch{throw Error("asset_catalog_cursor_changed");}if(cursor.binding!==binding)throw Error("asset_catalog_cursor_changed");offset=cursor.offset;}
  const rows=snapshots.flatMap(row=>row.entries).filter(row=>(!query.name||row.name.toLocaleLowerCase().includes(query.name.toLocaleLowerCase()))&&(!query.kind||row.kind===query.kind)).sort((a,b)=>canonicalCreationValue(a.version).localeCompare(canonicalCreationValue(b.version)));
  if(rows.length>32768)throw Error("asset_catalog_capacity");const items:AssetCatalogItemV1[]=[];let index=offset;
  for(;index<rows.length&&items.length<query.limit;index++){signal.throwIfAborted();const row=await this.ports.inspect(rows[index]!,signal);if(row)items.push(assetCatalogItemSchema.parse({...row,views_complete:query.required_views.every(view=>row.view_ids.includes(view))}));}
  const current=[...new Map((await this.ports.scopes(signal)).map(scope=>[canonicalCreationValue(scope),scope])).values()].sort((a,b)=>canonicalCreationValue(a).localeCompare(canonicalCreationValue(b)));if(canonicalCreationValue(current)!==canonicalCreationValue(unique))throw Error("asset_catalog_scope_changed");signal.throwIfAborted();return assetCatalogPageSchema.parse({schema_version:1,items,cursor:index<rows.length?encodeURIComponent(JSON.stringify({binding,offset:index})):null});
 }
}

export {assetCatalogQuerySchema,type AssetCatalogQueryV1} from "@onepix/domain";
