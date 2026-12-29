import {z} from "zod";
import {materialMatcher} from "./semantic-match.js";
import {assetMatchSchema,assetCatalogQuerySchema,type AssetVersionManifestV1,type AssetCatalogQueryV1,assetVersionRefSchema,creationAssetReferencesSchema,creationAssetReferenceKey,resourceScopeSchema,type AssetVersionRefV1,type ResourceScope} from "@onepix/domain";
import {canonicalCreationValue} from "../creation/canonical-value.js";
export const assetCatalogEntrySchema=z.object({version:assetVersionRefSchema,name:z.string().min(1).max(256),kind:z.enum(["media","subject"]),view_ids:z.array(z.string().min(1).max(128)).max(128),publication_operation_id:z.string().min(1).max(128),media:z.array(z.object({kind:z.enum(["json","image","audio","video","document"]),media_type:z.string(),byte_count:z.number().int().safe().nonnegative()}).strict()).max(128),selected:z.boolean()}).strict();
export type AssetCatalogEntryV1=z.infer<typeof assetCatalogEntrySchema>;
export const assetCatalogItemSchema=assetCatalogEntrySchema.extend({match:assetMatchSchema.optional(),availability:z.enum(["available","missing","changed","damaged","root-unbound"]),exists:z.boolean(),views_complete:z.boolean(),adoptable:z.boolean(),consumer_support:z.enum(["unknown","supported","unsupported"]),assessment:z.enum(["unassessed","imported-claim","local-evaluated"])}).strict();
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
 private readonly metadata:ReadonlyMap<string,AssetVersionManifestV1["metadata"]>;

 /** Only an authenticated host supplies references. A query cannot grant itself access. */
 constructor(ports:AssetCatalogDependencies,references:readonly AssetVersionRefV1[]=[],
   metadata:ReadonlyMap<string,AssetVersionManifestV1["metadata"]>=new Map()){
  this.ports=ports;
  this.metadata=metadata;
  this.references=creationAssetReferencesSchema.parse(references);
 }
 async query(raw:AssetCatalogQueryV1,signal:AbortSignal):Promise<AssetCatalogPageV1>{
  return (await this.queryFirst([raw],signal)).page;
 }
 /** Resolve ordered fallback terms against a single scoped projection. Each
  * returned page and cursor is bound to the query that actually matched. */
 async queryFirst(raw:readonly AssetCatalogQueryV1[],signal:AbortSignal){
  signal.throwIfAborted();
  const queries=z.array(assetCatalogQuerySchema).min(1).max(5).parse(raw);
  const scopes=z.array(resourceScopeSchema).max(32).parse(await this.ports.scopes(signal));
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
  let index=0;
  let page=await this.page(queries[index]!,snapshots,signal);
  while(!page.items.length&&!page.cursor&&index+1<queries.length){
   signal.throwIfAborted();
   page=await this.page(queries[++index]!,snapshots,signal);
  }
  const current=[...new Map((await this.ports.scopes(signal)).map(scope=>[canonicalCreationValue(scope),scope])).values()].sort((a,b)=>canonicalCreationValue(a).localeCompare(canonicalCreationValue(b)));if(canonicalCreationValue(current)!==canonicalCreationValue(unique))throw Error("asset_catalog_scope_changed");signal.throwIfAborted();
  return {index,page,scopes};
 }
 private async page(query:AssetCatalogQueryV1,snapshots:readonly {scope:ResourceScope;revision:number;entries:readonly AssetCatalogEntryV1[]}[],signal:AbortSignal){
  // A complete first page neither consumes nor emits a cursor. Skip hashing
  // the entire projection for these pages (including empty fallback terms).
  const bind=async()=>{
   const {cursor:_cursor,...filter}=query;
   return hash({filter,scopes:await Promise.all(snapshots.map(async row=>({scope:row.scope,revision:row.revision,projection_digest:await hash(row.entries)})))});
  };
  let binding:string|undefined;
  let offset=0;if(query.cursor){binding=await bind();let cursor;try{cursor=z.object({binding:z.string(),offset:z.number().int().min(0).max(32768)}).strict().parse(JSON.parse(decodeURIComponent(query.cursor)));}catch{throw Error("asset_catalog_cursor_changed");}if(cursor.binding!==binding)throw Error("asset_catalog_cursor_changed");offset=cursor.offset;}
  const search=query.match==="semantic"&&query.name?.trim()?materialMatcher(query.name):undefined;
  const rows:{entry:AssetCatalogEntryV1;match:AssetCatalogItemV1["match"];key:string}[]=[];
  for(const {entries} of snapshots)for(const entry of entries){
    signal.throwIfAborted();
    if(!entry.selected||query.kind&&entry.kind!==query.kind)continue;
    const match=search?.({name:entry.name,...this.metadata.get(creationAssetReferenceKey(entry.version))});
    if(search?!match:query.name&&!entry.name.toLocaleLowerCase().includes(query.name.toLocaleLowerCase()))continue;
    rows.push({entry,match,key:canonicalCreationValue(entry.version)});
    if(rows.length>32768)throw Error("asset_catalog_capacity");
  }
  rows.sort((a,b)=>(b.match?.score??0)-(a.match?.score??0)||a.key.localeCompare(b.key));
  const items:AssetCatalogItemV1[]=[];
  let index=offset;
  for(;index<rows.length&&items.length<query.limit;index++){
    signal.throwIfAborted();
    const {entry,match}=rows[index]!;
    const row=await this.ports.inspect(entry,signal);
    if(!row)continue;
    if(creationAssetReferenceKey(row.version)!==creationAssetReferenceKey(entry.version))throw Error("asset_catalog_inspection_changed");
    items.push(assetCatalogItemSchema.parse({...row,...(match?{match}:{}),views_complete:query.required_views.every(view=>row.view_ids.includes(view))}));
  }
  if(index<rows.length)binding??=await bind();
  return assetCatalogPageSchema.parse({schema_version:1,items,cursor:index<rows.length?encodeURIComponent(JSON.stringify({binding,offset:index})):null});
 }
}

export {assetCatalogQuerySchema,type AssetCatalogQueryV1} from "@onepix/domain";
