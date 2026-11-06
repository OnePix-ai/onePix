import {z} from "zod";
import {assetPreparationPlanSchema,assetSourceBindingSchema,assetPackageSchema,assetViewSchema,assetViewSetSchema,taskIdSchema,productionRevisionRefSchema,type AssetPackageV1,type AssetSourceBindingV1,type AssetViewV1,type ResourceRef,type ArtifactRef} from "@onepix/domain";
import {productionCapabilityPlanSchema,compileProductionCapabilityPlan,type ProductionCapabilityPlanV1} from "./production-capability-plan.js";
import {compileProductionStyle,mergeProductionInvariants,productionStyleInputSchema,type ProductionStyleProjectionV1} from "./production-style.js";
import {canonicalCreationValue} from "./canonical-value.js";
export const assetPreparationInputSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,operation_id:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u),work:productionRevisionRefSchema,asset:assetPreparationPlanSchema.shape.assets.element,capability_plan:productionCapabilityPlanSchema.optional(),view_set_revision:z.number().int().safe().nonnegative(),projection:assetViewSchema.shape.projection,framing:assetViewSchema.shape.framing,width:z.number().int().min(16).max(4096),height:z.number().int().min(16).max(4096),style:productionStyleInputSchema.omit({purpose:true,technical_view:true}).optional()}).strict();
export type AssetPreparationInputV1=z.infer<typeof assetPreparationInputSchema>;
/** Capability IDs are global; dependency node IDs remain local to their asset. */
export function assetPreparationCapabilityId(definition:Pick<AssetPreparationInputV1["asset"]["definition"],"scope"|"asset_id">,node:{readonly angle:string;readonly custom_angle?:unknown},digest:(value:unknown)=>string){return `asset_${digest([definition.scope,definition.asset_id,node.angle,node.custom_angle??null]).slice(0,40)}`;}
export interface AssetViewGenerationInputV1 {readonly key:string;readonly task_id:string;readonly operation_id:string;readonly angle:AssetViewV1["angle"];readonly definition:AssetViewV1["definition"];readonly projection:AssetViewV1["projection"];readonly framing:AssetViewV1["framing"];readonly custom_angle?:NonNullable<AssetViewV1["custom_angle"]>;readonly reference?:ArtifactRef;readonly references:readonly ArtifactRef[];readonly prompt:string;readonly width:number;readonly height:number;readonly style:ProductionStyleProjectionV1;readonly capability:ProductionCapabilityPlanV1["nodes"][number];}
export interface AssetPreparationPorts {
 digest(value:unknown):string;
 assertCurrent(input:AssetPreparationInputV1,signal:AbortSignal):Promise<void>;
 authorizeRedraw?(source:AssetSourceBindingV1,input:AssetPreparationInputV1,node:AssetPreparationInputV1["asset"]["nodes"][number],signal:AbortSignal):Promise<void>;
 conditioningReference?(reference:ArtifactRef,signal:AbortSignal):Promise<ArtifactRef>;
 normalize(source:AssetSourceBindingV1,signal:AbortSignal):Promise<AssetSourceBindingV1>;
 readNode(key:string,signal:AbortSignal):Promise<AssetViewV1|undefined>;
 /** Original immutable result retention; never selects it as current work. */
 retainNode(key:string,view:AssetViewV1):Promise<void>;
 generate(input:AssetViewGenerationInputV1,signal:AbortSignal):Promise<AssetViewV1>;
 verifyView(view:AssetViewV1,signal:AbortSignal):Promise<void>;
 putJson(value:unknown,signal:AbortSignal):Promise<ResourceRef>;
}
export interface AssetPreparationPort {prepare(input:AssetPreparationInputV1,signal:AbortSignal):Promise<AssetPackageV1>;}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
function order(input:Pick<AssetPreparationInputV1,"asset">){
 const {asset}=input,seen=new Set<string>(),pending=new Set<string>(),ordered:typeof asset.nodes=[];
 if(new Set(asset.sources.map(source=>source.id)).size!==asset.sources.length||new Set(asset.nodes.map(node=>node.id)).size!==asset.nodes.length||new Set(asset.nodes.map(node=>node.angle)).size!==asset.nodes.length||asset.nodes.some(node=>!asset.recipe.required_views.includes(node.angle)))throw Error("asset_preparation_identity_conflict");
 const visit=(id:string)=>{if(seen.has(id))return;if(pending.has(id))throw Error("asset_preparation_cycle");const node=asset.nodes.find(node=>node.id===id);if(!node)throw Error("asset_preparation_dependency_missing");pending.add(id);node.depends_on.forEach(visit);pending.delete(id);seen.add(id);ordered.push(node);};asset.nodes.forEach(node=>visit(node.id));return ordered;
}
/** Planned physical reference count is shared by native preflight and execution, including adopted aliases. */
export function assetPreparationReferenceCount(asset:AssetPreparationInputV1["asset"],node:AssetPreparationInputV1["asset"]["nodes"][number]):number {
 if(node.reference_artifact)return 1;
 const source=node.source_binding_id?asset.sources.find(row=>row.id===node.source_binding_id):asset.sources.find(row=>row.known_view===node.angle),refs=new Set<string>(source?[`source:${source.id}`]:[]);
 if(node.source_binding_id&&!source)throw Error("asset_preparation_source_missing");
 for(const id of node.depends_on){const parent=asset.nodes.find(row=>row.id===id);if(!parent)throw Error("asset_preparation_dependency_missing");const bound=parent.source_binding_id?asset.sources.find(row=>row.id===parent.source_binding_id):asset.sources.find(row=>row.known_view===parent.angle);refs.add(parent.kind!=="generate"&&bound?`source:${bound.id}`:`node:${id}`);}
 if(node.kind==="generate"&&asset.recipe.required_views.length>1&&node.angle!==asset.recipe.required_views[0]&&!refs.size)throw Error("asset_secondary_view_reference_required");return refs.size;
}
/** Whole-recipe validation has no provider or storage effects and grants no source authority. */
export function assertAssetPreparationRecipe(asset:AssetPreparationInputV1["asset"]):void {
 order({asset});if(asset.sources.some(source=>source.asset_id!==asset.definition.asset_id||source.subject.kind==="unresolved"||!source.known_view))throw Error("asset_source_subject_or_angle_unresolved");
 for(const angle of asset.recipe.required_views){const node=asset.nodes.find(row=>row.angle===angle),candidates=asset.sources.filter(row=>row.known_view===angle),source=node?.source_binding_id?asset.sources.find(row=>row.id===node.source_binding_id):candidates[0];
  if(candidates.length>1&&!node?.source_binding_id)throw Error("asset_source_selection_required");if(node?.source_binding_id&&!source||node?.kind!=="generate"&&source&&source.known_view!==angle)throw Error("asset_source_view_mismatch");
  if(node?.kind!=="generate"&&!source)throw Error("asset_missing_view_not_authorized");if(node)assetPreparationReferenceCount(asset,node);
 }
}
/** Shared preparation for human, animal, object and scene assets. No current-work selection or publication occurs here. */
export class AssetPreparationService implements AssetPreparationPort {
 private readonly ports:AssetPreparationPorts;

 constructor(ports:AssetPreparationPorts){this.ports=ports;}
 async prepare(raw:unknown,signal:AbortSignal):Promise<AssetPackageV1>{
  const input=assetPreparationInputSchema.parse(raw),{asset}=input,ordered=order(input);signal.throwIfAborted();assertAssetPreparationRecipe(asset);
  const invariants=mergeProductionInvariants(input.style?.locked_invariants??[],asset.definition.invariants);
  if(asset.sources.some(source=>source.asset_id!==asset.definition.asset_id||source.source.task_id!==input.task_id||source.subject.kind==="unresolved"||!source.known_view))throw Error("asset_source_subject_or_angle_unresolved");
  const required=asset.recipe.required_views;
  const sourceFor=(node:typeof asset.nodes[number])=>node.source_binding_id?asset.sources.find(source=>source.id===node.source_binding_id):asset.sources.find(source=>source.known_view===node.angle);
  const redraws:{source:AssetSourceBindingV1;node:typeof asset.nodes[number]}[]=[];
  const actualRequirements:ProductionCapabilityPlanV1["nodes"][number]["requirement"][]=[];
  for(const angle of required){
   const candidates=asset.sources.filter(source=>source.known_view===angle),node=asset.nodes.find(node=>node.angle===angle);
   if(candidates.length>1&&!node?.source_binding_id)throw Error("asset_source_selection_required");
   const source=node?sourceFor(node):candidates[0];
   if(node?.source_binding_id&&!source||node?.kind!=="generate"&&source&&source.known_view!==angle)throw Error("asset_source_view_mismatch");
   if(node?.kind!=="generate"){if(!source)throw Error("asset_missing_view_not_authorized");continue;}
   if(source?.known_view===node.angle)redraws.push({source,node});
   const capabilityId=assetPreparationCapabilityId(asset.definition,node,this.ports.digest),capability=input.capability_plan?.nodes.find(item=>item.requirement.id===capabilityId&&item.requirement.purpose==="asset-view"&&item.requirement.subjects.includes(asset.definition.category));
   if(!capability)throw Error("asset_view_capability_missing");
   const count=assetPreparationReferenceCount(asset,node);
   actualRequirements.push({...capability.requirement,reference_count:count,requires_reference_derivation:count>0});
  }
  if(actualRequirements.length){const plan=input.capability_plan!;const capabilities=[...new Map(plan.nodes.map(node=>[canonicalCreationValue([node.requirement.selection,node.descriptor]),{selection:node.requirement.selection,descriptor:node.descriptor}])).values()];compileProductionCapabilityPlan({schema_version:1,work_kind:"asset_preparation",provider_snapshot_digest:plan.provider_snapshot_digest,planning_cost_microunits:plan.planning_cost_microunits,capabilities,requirements:actualRequirements});}
  await this.ports.assertCurrent(input,signal);
  for(const {source,node}of redraws){if(!this.ports.authorizeRedraw)throw Error("asset_redraw_not_authorized");await this.ports.authorizeRedraw(source,input,node,signal);signal.throwIfAborted();}
  const conditioning = new Map<string, ArtifactRef>();
  for (const { reference_artifact } of ordered) {
   if (!reference_artifact) continue;
   const identity = canonicalCreationValue(reference_artifact);
   if (conditioning.has(identity)) continue;
   if (!this.ports.conditioningReference) throw Error("asset_conditioning_reference_unavailable");
   await this.ports.assertCurrent(input,signal);
   const projected = await this.ports.conditioningReference(reference_artifact, signal);
   if (projected.kind !== "image" || projected.task_id !== input.task_id || projected.digest !== reference_artifact.digest) throw Error("asset_conditioning_reference_changed");
   conditioning.set(identity, projected);
  }
  const definition=await this.ports.putJson(asset.definition,signal);if(definition.task_id!==input.task_id)throw Error("asset_definition_task_mismatch");
  const definitionRef={scope:asset.definition.scope,asset_id:asset.definition.asset_id,revision:asset.definition.revision,digest:definition.digest};
  const sources:AssetSourceBindingV1[]=[];
  for(const original of asset.sources){signal.throwIfAborted();await this.ports.assertCurrent(input,signal);const normalized=assetSourceBindingSchema.parse(await this.ports.normalize(original,signal));const {normalized_source:_normalized,transformation_receipt:_receipt,...sourceBase}=normalized,{normalized_source:_originalNormalized,transformation_receipt:_originalReceipt,...originalBase}=original;if((original.subject.kind==="region"||original.image.exif_orientation!==1)&&!normalized.normalized_source)throw Error("asset_source_normalization_required");if(!same(sourceBase,originalBase)||normalized.normalized_source&&normalized.normalized_source.task_id!==input.task_id||normalized.transformation_receipt&&normalized.transformation_receipt.task_id!==input.task_id)throw Error("asset_normalized_source_identity_mismatch");sources.push(normalized);}
  const byNode=new Map<string,AssetViewV1>();
  const styleTraces:{node_id:string;view_id:string;media_digest:string;style:ProductionStyleProjectionV1}[]=[];
  const views:AssetViewV1[]=[],nodes=[...ordered,...required.filter(angle=>!ordered.some(node=>node.angle===angle)).map(angle=>({id:`adopt_${angle}`,angle,kind:"adopt" as const,depends_on:[]}))];
  for(const node of nodes){
   signal.throwIfAborted();await this.ports.assertCurrent(input,signal);
   const source=("source_binding_id"in node&&node.source_binding_id?sources.find(source=>source.id===node.source_binding_id):sources.find(source=>source.known_view===node.angle));
   const custom_angle="custom_angle"in node?node.custom_angle:source?.known_custom_angle;
   if(source?.known_custom_angle&&!same(source.known_custom_angle,custom_angle))throw Error("asset_custom_source_angle_mismatch");
   const style=compileProductionStyle({...input.style,schema_version:1,purpose:"asset-view",generation_requested:node.kind==="generate",locked_invariants:invariants,technical_view:{angle:node.angle,projection:input.projection,framing:input.framing,...(custom_angle?{custom_angle}:{})}});
   const conditioned="reference_artifact"in node&&node.reference_artifact?conditioning.get(canonicalCreationValue(node.reference_artifact)):undefined;
   const references=[...new Map([...(conditioned?[conditioned]:source?[source.normalized_source??source.source]:[]),...node.depends_on.map(id=>{const parent=byNode.get(id);if(!parent)throw Error("asset_view_dependency_missing");return parent.media;})].map(ref=>[canonicalCreationValue(ref),ref])).values()];
   const reference=references[0];
   const key=`view_${this.ports.digest({work:input.work,operation_id:input.operation_id,definition:definitionRef,node,source:source??null,references,style:style.consumed_projection,width:input.width,height:input.height})}`;
   let view=await this.ports.readNode(key,signal);
   if(!view){
    if(source&&node.kind!=="generate"){if(node.kind==="transform"&&!source.transformation_receipt)throw Error("asset_source_transform_missing");const evidence=source.transformation_receipt??(source.origin.kind==="asset-version"?source.origin.adoption:source.origin.evidence);view=assetViewSchema.parse({schema_version:1,id:key,revision:0,definition:definitionRef,angle:node.angle,projection:input.projection,framing:input.framing,...(custom_angle?{custom_angle}:{}),media:reference,origin:source.normalized_source?{kind:"transformation",source:source.source,evidence}:{kind:"source",binding_id:source.id,evidence}});}
    else{const capabilityId=assetPreparationCapabilityId(asset.definition,node,this.ports.digest),capability=input.capability_plan!.nodes.find(item=>item.requirement.id===capabilityId)!;view=assetViewSchema.parse(await this.ports.generate({key,task_id:input.task_id,operation_id:input.operation_id,angle:node.angle,definition:definitionRef,projection:input.projection,framing:input.framing,...(custom_angle?{custom_angle}:{}),...(reference?{reference}:{}),references,prompt:[asset.definition.description,style.prompt].filter(Boolean).join("\n"),width:input.width,height:input.height,style,capability},signal));}
    await this.ports.retainNode(key,view);
   }
   signal.throwIfAborted();await this.ports.assertCurrent(input,signal);
   if(view.id!==key||view.angle!==node.angle||view.media.task_id!==input.task_id||!same(view.definition,definitionRef)||view.projection!==input.projection||view.framing!==input.framing||!same(view.custom_angle??null,custom_angle??null))throw Error("asset_view_result_identity_mismatch");
   await this.ports.verifyView(view,signal);views.push(view);byNode.set(node.id,view);styleTraces.push({node_id:node.id,view_id:view.id,media_digest:view.media.digest,style});
  }
  if(!views.length)throw Error("asset_views_missing");const id=this.ports.digest({scope:asset.definition.scope,asset_id:asset.definition.asset_id}).slice(0,48),view_set=assetViewSetSchema.parse({schema_version:1,id:`views_${id}`,revision:input.view_set_revision,definition:definitionRef,recipe:asset.recipe,main_view_id:views[0]!.id,views});
  const styleReport=await this.ports.putJson({schema_version:1,kind:"asset-style-consumption",asset_id:asset.definition.asset_id,nodes:styleTraces,visual_assessment:"not-assessed"},signal);
  const evidence=[styleReport,...new Map(views.map(view=>[view.origin.evidence.id,view.origin.evidence])).values()];
  await this.ports.assertCurrent(input,signal);signal.throwIfAborted();return assetPackageSchema.parse({schema_version:1,id:`package_${id}`,revision:input.view_set_revision,task_id:input.task_id,asset_id:asset.definition.asset_id,scope:asset.definition.scope,definition,view_set,sources,evidence});
 }
}
