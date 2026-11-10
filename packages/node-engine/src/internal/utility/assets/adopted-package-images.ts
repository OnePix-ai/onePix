import {createHash} from "node:crypto";
import {z} from "zod";
import {assetPackageSchema,assetDefinitionSchema,artifactRefSchema,resourceRefSchema,productionIdSchema,type AssetAdoptionReceiptV1,type AssetVersionManifestV1} from "@onepix/domain";
import {canonicalCreationValue} from "@onepix/application";
import {FileAssetAdoptionStore} from "@onepix/persistence";
import type {AdoptedImageSource,ImageOptions} from "./adopted-image-sources.js";
import {NativeAssetPackageHydration} from "./hydration-owner.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const originalViewsSchema=z.object({format:z.literal("asset-package-1"),view_set:z.object({views:z.array(z.object({id:productionIdSchema,media:z.union([artifactRefSchema,resourceRefSchema])})).min(1).max(16)})});

/** Expose already hydrated views through the same verified image authority as media assets. */
export async function readAdoptedPackageImages(options:ImageOptions,receipt:AssetAdoptionReceiptV1,manifest:AssetVersionManifestV1,signal:AbortSignal):Promise<AdoptedImageSource[]>{
 if(manifest.content.kind!=="subject")return [];
 const content=manifest.content;
 const forbidden=async():Promise<never>=>{throw Error("adopted_package_read_has_no_effect_authority");};
 const hydration=new NativeAssetPackageHydration({
  adoptions:new FileAssetAdoptionStore(options.root),manifest:async()=>manifest,
  resources:{resolve:(...args)=>options.resources.resolve(...args),putJson:forbidden},
  artifacts:{get:(...args)=>options.artifacts.get(...args),list:(...args)=>options.artifacts.list(...args),put:forbidden},
  authorize:(admission,active)=>options.authorize?.(admission,active,"read")??Promise.resolve(),
 });
 const reference=await hydration.read(receipt.id,signal);if(!reference)return [];
 const value=await options.resources.resolve(reference,signal),pkg=assetPackageSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes)));
 const definitionValue=await options.resources.resolve(pkg.definition,signal);
 if(pkg.definition.task_id!==receipt.target_task_id||definitionValue.mediaType!=="application/json"||definitionValue.bytes.length>1_000_000||createHash("sha256").update(definitionValue.bytes).digest("hex")!==pkg.definition.digest)throw Error("adopted_package_definition_changed");
 const asset={definition:assetDefinitionSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(definitionValue.bytes))),recipe:pkg.view_set.recipe};
 const definition=receipt.entries.find(row=>row.entry_id===content.definition_entry_id);
 if(!definition||"kind"in definition.target)throw Error("adopted_package_definition_missing");
 const original=await options.resources.resolve(definition.target,signal);
 if(original.mediaType!=="application/json"||original.bytes.length>1_000_000||createHash("sha256").update(original.bytes).digest("hex")!==definition.target.digest)throw Error("adopted_package_definition_changed");
 const originalViews=originalViewsSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(original.bytes))).view_set.views;
 const allowed=new Set(content.view_entry_ids),records=await options.artifacts.list(receipt.target_task_id),verifiedReceipts=new Set<string>(),images=new Map<string,AdoptedImageSource>();
 for(const view of pkg.view_set.views){
  signal.throwIfAborted();
  const binding=pkg.sources.find(row=>view.origin.kind==="source"&&row.id===view.origin.binding_id);
  if(!binding||binding.origin.kind!=="asset-version"||!same(binding.origin.version,receipt.version)||!same(binding.source,view.media))throw Error("adopted_package_view_origin_mismatch");
  const adoption=binding.origin.adoption;
  if(!verifiedReceipts.has(adoption.digest)){
   const proof=await options.resources.resolve(adoption,signal);
   if(adoption.task_id!==receipt.target_task_id||proof.mediaType!=="application/json"||proof.bytes.length>1_000_000||createHash("sha256").update(proof.bytes).digest("hex")!==adoption.digest||!same(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(proof.bytes)),receipt))throw Error("adopted_package_receipt_changed");
   verifiedReceipts.add(adoption.digest);
  }
  const originals=originalViews.filter(row=>row.id===view.id);
  if(originals.length!==1)throw Error("adopted_package_view_entry_mismatch");
  // Content-addressed imports can share a target. The entry is source evidence;
  // binding.id, rather than the selected equivalent entry, identifies the angle.
  const selected=receipt.entries.find(row=>allowed.has(row.entry_id)&&same(row.target,originals[0]!.media));
  if(!selected)throw Error("adopted_package_view_entry_mismatch");
  const entry=manifest.entries.find(row=>row.id===selected.entry_id);
  if(!entry||entry.metadata.kind!=="image"||selected.source_digest!==entry.digest||selected.transform!=="identity"||view.media.digest!==entry.digest)throw Error("adopted_package_view_entry_mismatch");
  const prefix="kind"in selected.target?`asset-adoptions/${receipt.id}/${entry.id}.`:`asset-hydration/media/${entry.digest}.`;
  const matches=records.filter(row=>row.task_id===receipt.target_task_id&&row.path.startsWith(prefix)&&row.sha256===entry.digest&&row.kind==="image"&&row.size===entry.byte_count);
  if(matches.length!==1)throw Error("adopted_package_view_record_mismatch");
  images.set(`${entry.id}:${binding.id}`,{adoption,adoption_id:receipt.id,entry_id:entry.id,receipt_digest:hash(receipt),version:receipt.version,task_id:receipt.target_task_id,work_id:receipt.target_work.id,scope:receipt.target_scope,artifact:view.media,record:matches[0]!,media_type:entry.media_type,binding,asset});
 }
 signal.throwIfAborted();return [...images.values()];
}
