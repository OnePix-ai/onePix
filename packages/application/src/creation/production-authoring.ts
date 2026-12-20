import {z} from "zod";
import {assetInstanceSchema,sceneLayoutSchema,shotPerformanceSchema,screenplaySchema,sameResourceScope,type AssetPackageV1,type AssetViewV1} from "@onepix/domain";
import {shortDramaPipelineInputSchema,validateShortDramaScreenplay} from "./production-input.js";
import {productionPackageInputSchema,productionValueDigest} from "./production-references.js";
import {canonicalCreationValue} from "./canonical-value.js";
import {adoptedAssetViewBindingId} from "./asset-package-transport.js";
export const productionPackageRecordSchema=productionPackageInputSchema.omit({media:true});
export type ProductionPackageRecordV1=z.infer<typeof productionPackageRecordSchema>;
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
async function matchesAdoptedView(pkg:AssetPackageV1,view:AssetViewV1,originalId:string){
 const bindingId=await adoptedAssetViewBindingId(originalId),origin=view.origin;
 return pkg.sources.some(source=>{
  if(source.id!==bindingId||source.origin.kind!=="asset-version"||source.origin.version.asset_id!==pkg.asset_id||!sameResourceScope(source.origin.version.scope,pkg.scope)||
   source.subject.kind!=="single"||source.subject.authority!=="verified-source"||source.known_view!==view.angle||!same(source.known_custom_angle??null,view.custom_angle??null))return false;
  if(origin.kind==="source")return origin.binding_id===source.id&&same(origin.evidence,source.origin.adoption)&&same(view.media,source.source);
  return origin.kind==="transformation"&&source.normalized_source&&source.transformation_receipt&&same(origin.source,source.source)&&same(origin.evidence,source.transformation_receipt)&&same(view.media,source.normalized_source);
 });
}
/** Resolve immutable prepared media. This computes bindings and does not grant access or select global assets. */
export async function resolveProductionAuthoringBindings(raw:unknown,rawPackages:readonly unknown[],rawScreenplay:unknown){
 const input=shortDramaPipelineInputSchema.parse(raw),screenplay=screenplaySchema.parse(rawScreenplay),rows=z.array(productionPackageInputSchema.partial({media:true})).max(64).parse(rawPackages);validateShortDramaScreenplay(input,screenplay);
 const packages:ProductionPackageRecordV1[]=rows.map(({definition,package:pkg,reference})=>({definition,package:pkg,reference}));
 if(packages.length!==input.asset_preparation.plan.assets.length||new Set(packages.map(row=>canonicalCreationValue([row.package.scope,row.package.asset_id]))).size!==packages.length)throw Error("drama_asset_package_set_mismatch");
 for(const expected of input.asset_preparation.plan.assets){const row=packages.find(row=>row.package.asset_id===expected.definition.asset_id&&sameResourceScope(row.package.scope,expected.definition.scope));
  if(!row||!same(row.definition,expected.definition))throw Error("drama_asset_definition_changed");
  if(row.package.definition.digest!==await productionValueDigest(row.definition,true)||row.reference.digest!==await productionValueDigest(row.package,true))throw Error("drama_asset_package_digest_mismatch");
 }
 const asset=(id:string)=>{const expected=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===id),row=expected&&packages.find(row=>row.package.asset_id===id&&sameResourceScope(row.package.scope,expected.definition.scope));if(!row)throw Error("drama_asset_package_missing");return row;};
 const select=async(pkg:AssetPackageV1,request:{angle:AssetViewV1["angle"];custom_angle?:AssetViewV1["custom_angle"];view_id?:string|undefined})=>{
  const candidates=pkg.view_set.views.filter(view=>view.angle===request.angle&&same(view.custom_angle??null,request.custom_angle??null));
  if(candidates.length>1)throw Error("drama_view_selection_ambiguous");
  const view=candidates[0];
  if(!view||request.view_id&&request.view_id!==view.id&&!await matchesAdoptedView(pkg,view,request.view_id))throw Error("drama_requested_view_missing");
  return view;
 };
 const instances=await Promise.all(input.instances.map(async instance=>{const row=asset(instance.asset_id);if(instance.variant_id&&!row.definition.variants?.some(variant=>variant.id===instance.variant_id))throw Error("drama_asset_variant_missing");return assetInstanceSchema.parse({schema_version:1,instance_id:instance.instance_id,definition:row.package.view_set.definition,view_set:{id:row.package.view_set.id,revision:row.package.view_set.revision,digest:await productionValueDigest(row.package.view_set)},...(instance.variant_id?{variant_id:instance.variant_id}:{})});}));
 const layouts=await Promise.all(input.layouts.map(async raw=>{const {scene,...body}=raw,row=asset(scene.asset_id),view=await select(row.package,scene);return sceneLayoutSchema.parse({...body,scene:{definition:row.package.view_set.definition,view_set:{id:row.package.view_set.id,revision:row.package.view_set.revision,digest:await productionValueDigest(row.package.view_set)},view_id:view.id}});}));
 const performances=await Promise.all(input.shots.map(async raw=>{const {layout_id,views,duration_frames:_frames,duration_policy:_policy,audio_mode:_audioMode,...body}=raw,layout=layouts.find(row=>row.id===layout_id)!;return shotPerformanceSchema.parse({...body,layout:{id:layout.id,revision:layout.revision,digest:await productionValueDigest(layout)},views:await Promise.all(views.map(async request=>{const declared=input.instances.find(row=>row.instance_id===request.instance_id)!,view=await select(asset(declared.asset_id).package,request);return{instance_id:request.instance_id,view_id:view.id,purpose:request.purpose};}))});}));
 return{instances,characters:input.characters,layouts,performances};
}
