import {z} from "zod";
import {assetPackageSchema,assetDefinitionSchema,assetInstanceSchema,characterBindingSchema,sceneLayoutSchema,shotPerformanceSchema,artifactRefSchema,resourceRefSchema,taskIdSchema,productionReferenceProjectionSchema,type ResourceScope,type AssetViewAngleV1,type AssetDefinitionV1,type AssetPackageV1,type ProductionReferenceProjectionV1} from "@onepix/domain";
import {productionCapabilityPlanSchema,compileProductionCapabilityPlan} from "./production-capability-plan.js";
import {productionStyleInputSchema,compileProductionStyle} from "./production-style.js";
import {canonicalCreationValue} from "./canonical-value.js";
export const productionPackageInputSchema=z.object({definition:assetDefinitionSchema,package:assetPackageSchema,reference:resourceRefSchema,media:z.array(z.object({bytes:z.instanceof(Uint8Array),media_type:z.enum(["image/png","image/jpeg","image/webp"]),artifact:artifactRefSchema.refine(ref=>ref.kind==="image")}).strict()).max(16)}).strict();
export const productionReferenceInputSchema=z.object({schema_version:z.literal(1),task_id:taskIdSchema,performance:shotPerformanceSchema,layout:sceneLayoutSchema,instances:z.array(assetInstanceSchema).max(64),characters:z.array(characterBindingSchema).max(64),packages:z.array(productionPackageInputSchema).max(64),capability:productionCapabilityPlanSchema.shape.nodes.element,style:productionStyleInputSchema.omit({purpose:true,technical_view:true}).optional()}).strict();
export type ProductionReferenceInputV1=z.input<typeof productionReferenceInputSchema>;
export async function productionValueDigest(value:unknown,newline=false){return productionByteDigest(new TextEncoder().encode(`${canonicalCreationValue(value)}${newline?"\n":""}`));}
export async function productionByteDigest(bytes:Uint8Array){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes)))).map(value=>value.toString(16).padStart(2,"0")).join("");}
export async function productionAssetViewNodeId(scope:ResourceScope,assetId:string,angle:AssetViewAngleV1,customAngle?:{yaw_degrees:number;pitch_degrees:number}){return `asset_${(await productionValueDigest([scope,assetId,angle,customAngle??null])).slice(0,40)}`;}
/** Only selected views become provider inputs. Instances remain separate even when their physical bytes are shared. */
export async function compileProductionReferences(raw:unknown,retainedPrompt?:string):Promise<ProductionReferenceProjectionV1>{
 const input=productionReferenceInputSchema.parse(raw),performance=input.performance,layout=input.layout,same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
 if(performance.layout.id!==layout.id||performance.layout.revision!==layout.revision||performance.layout.digest!==await productionValueDigest(layout)||performance.axis_id!==layout.axis.id)throw Error("production_reference_layout_mismatch");
 if(performance.views.some(view=>!performance.visible_instance_ids.includes(view.instance_id))||performance.visible_instance_ids.some(id=>!performance.views.some(view=>view.instance_id===id))||new Set(performance.views.map(view=>canonicalCreationValue(view))).size!==performance.views.length)throw Error("production_reference_instance_views_missing");
 if(new Set(input.instances.map(item=>item.instance_id)).size!==input.instances.length)throw Error("production_reference_instance_identity");
 const inputs:ProductionReferenceProjectionV1["inputs"]=[],bindings:ProductionReferenceProjectionV1["bindings"]=[],definitions:AssetDefinitionV1[]=[],prompts:string[]=[],subjects:AssetDefinitionV1["category"][]=[];
 const bind=async(instance_id:string,definition:AssetPackageV1["view_set"]["definition"],viewSet:{id:string;revision:number;digest:string},viewId:string,purpose:ProductionReferenceProjectionV1["bindings"][number]["purpose"])=>{
  const candidates=input.packages.filter(item=>same(item.package.view_set.definition,definition));if(candidates.length!==1)throw Error("production_reference_asset_missing");const row=candidates[0]!,pkg=row.package;
  if(row.definition.asset_id!==pkg.asset_id||row.definition.revision!==pkg.view_set.definition.revision||!same(row.definition.scope,pkg.scope))throw Error("production_reference_definition_identity");
  if(pkg.task_id!==input.task_id||row.reference.task_id!==input.task_id||pkg.definition.digest!==await productionValueDigest(row.definition,true)||row.reference.digest!==await productionValueDigest(pkg,true)||viewSet.id!==pkg.view_set.id||viewSet.revision!==pkg.view_set.revision||viewSet.digest!==await productionValueDigest(pkg.view_set))throw Error("production_reference_package_mismatch");
  const view=pkg.view_set.views.find(item=>item.id===viewId);if(!view)throw Error("production_reference_view_missing");const media=row.media.filter(item=>same(item.artifact,view.media));if(media.length!==1)throw Error("production_reference_media_missing");const value=media[0]!;
  if(value.artifact.task_id!==input.task_id||value.bytes.buffer instanceof SharedArrayBuffer||value.bytes.byteLength<1||value.bytes.byteLength>16*1024*1024||await productionByteDigest(value.bytes)!==value.artifact.digest)throw Error("production_reference_bytes_changed");
  let index=inputs.findIndex(item=>same(item.artifact,value.artifact));if(index<0){index=inputs.length;inputs.push({provider_slot:"reference_image",index,artifact:value.artifact,digest:value.artifact.digest,media_type:value.media_type,byte_count:value.bytes.byteLength});}
  bindings.push({instance_id,asset_id:pkg.asset_id,view_id:view.id,view_digest:await productionValueDigest(view),definition_digest:definition.digest,purpose,provider_slot:"reference_image",input_index:index});definitions.push(row.definition);subjects.push(row.definition.category);
  prompts.push(`Instance ${instance_id}: asset ${pkg.asset_id}, view ${view.angle}${view.custom_angle?` (${canonicalCreationValue(view.custom_angle)})`:""}, input reference_image[${index}]. ${canonicalCreationValue({name:row.definition.name,category:row.definition.category,description:row.definition.description,invariants:row.definition.invariants})}`);
 };
 for(const selected of performance.views){const instance=input.instances.find(item=>item.instance_id===selected.instance_id);if(!instance)throw Error("production_reference_instance_missing");await bind(instance.instance_id,instance.definition,instance.view_set,selected.view_id,selected.purpose);}
 await bind(`scene_${layout.id}`,layout.scene.definition,layout.scene.view_set,layout.scene.view_id,"layout");
 const original=input.capability;if(original.requirement.purpose!=="storyboard"||original.requirement.id!==`storyboard_${performance.shot_id}`||original.route_id!==original.requirement.route_id)throw Error("production_reference_capability_mismatch");
 const plan=compileProductionCapabilityPlan({schema_version:1,work_kind:"short_drama",provider_snapshot_digest:"0".repeat(64),planning_cost_microunits:0,capabilities:[{selection:original.requirement.selection,descriptor:original.descriptor}],requirements:[{...original.requirement,subjects:[...new Set(subjects)],reference_count:inputs.length,requires_reference_derivation:true,media:inputs.map(item=>({role:item.provider_slot,media_type:item.media_type,byte_count:item.byte_count}))}]});
 const style=compileProductionStyle({schema_version:1,...input.style,purpose:"storyboard",locked_invariants:[...(input.style?.locked_invariants??[]),...definitions.flatMap(item=>item.invariants)]});
 const {scene:_scene,...sceneBody}=layout,{layout:_layout,views:_views,start_states,end_states,...performanceBody}=performance;
 const startRef=same(start_states,layout.initial_states)?"Scene layout.initial_states":undefined;
 const openingState=startRef?{start_states_ref:startRef}:{start_states};
 const views=bindings.filter(row=>row.instance_id!==`scene_${layout.id}`).map(row=>({instance_id:row.instance_id,purpose:row.purpose,input_index:row.input_index}));
 const scenePrompt=`Scene layout: ${canonicalCreationValue({...sceneBody,scene:{asset_id:layout.scene.definition.asset_id,input_index:bindings.find(row=>row.purpose==="layout"&&row.instance_id===`scene_${layout.id}`)?.input_index}})}`;
 const compositionPrompt=[
  `Speaker composition intent: ${canonicalCreationValue(performance.speaker_targets)}. Place these exact visible instances on the indicated image sides while preserving the scene axis and selected reference identity. These slots are not verified visual localization or output observation.`,
  "Preserve subject-relative left/right and asymmetric markings. Do not mirror reference views.",
  style.prompt,
 ];
 const {action:_action,gaze:_gaze,dialogue_cues:_dialogue,...openingPerformance}=performanceBody;
 let prompt=[
  "Generate exactly one full-frame still image of the opening moment. Compose one continuous scene from a single camera, based on the opening poses. Use each reference image only to condition its subject or scene. The image has no grid, contact sheet, collage, split screen, panels, frame numbers, labels, captions, or other text.",
  ...prompts,
  scenePrompt,
  `Performance: ${canonicalCreationValue({...openingPerformance,...openingState,layout_id:layout.id,views})}`,
  ...compositionPrompt,
 ].filter(Boolean).join("\n");
 if(retainedPrompt!==undefined&&retainedPrompt!==prompt){
  // Preserve the exact request identity when verifying or resuming already retained work.
  const endingState=same(end_states,start_states)?{end_states_ref:startRef??"Performance.start_states"}:{end_states};
  const originalPrompt=[...prompts,scenePrompt,`Performance: ${canonicalCreationValue({...performanceBody,...openingState,...endingState,layout_id:layout.id,views})}`,...compositionPrompt].filter(Boolean).join("\n");
  if(retainedPrompt!==originalPrompt)throw Error("production_reference_retained_prompt_changed");
  prompt=originalPrompt;
 }
 return productionReferenceProjectionSchema.parse({schema_version:1,compiler_version:"production-references-4",shot_id:performance.shot_id,performance_digest:await productionValueDigest(performance),layout_digest:await productionValueDigest(layout),capability_digest:await productionValueDigest(plan.nodes[0]),selection:original.requirement.selection,adapter:original.descriptor.adapter,route_id:original.route_id,inputs,bindings,style_consumed:style.consumed_projection,prompt,visual_assessment:"not-assessed"});
}

const videoStyleInputSchema=productionReferenceInputSchema.omit({task_id:true,capability:true}).extend({packages:z.array(productionPackageInputSchema.omit({media:true})).max(64)});
/** Video generation consumes its own characterized style projection, with the same exact selected asset locks. */
export function compileProductionVideoStyle(raw:unknown){
 const input=videoStyleInputSchema.parse(raw),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),definitions=[input.layout.scene.definition,...input.performance.visible_instance_ids.map(id=>{const instance=input.instances.find(row=>row.instance_id===id);if(!instance)throw Error("production_video_style_instance_missing");return instance.definition;})],assets=definitions.map(definition=>{const matches=input.packages.filter(row=>same(row.package.view_set.definition,definition));if(matches.length!==1)throw Error("production_video_style_asset_missing");return matches[0]!.definition;});
 return compileProductionStyle({schema_version:1,...input.style,purpose:"shot-video",generation_requested:true,locked_invariants:[...(input.style?.locked_invariants??[]),...[...new Map(assets.map(row=>[canonicalCreationValue([row.scope,row.asset_id,row.revision]),row])).values()].flatMap(row=>row.invariants)]});
}
