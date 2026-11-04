import {z} from "zod";
import {capabilitySelectionSchema as generationCapabilitySelectionSchema,productionCapabilitySchema} from "@onepix/domain";
import {assertAssetMediaRoute,assetMediaKindForMime} from "../assets/media-policy.js";
const selection=generationCapabilitySelectionSchema,hash=z.string().regex(/^[a-f0-9]{64}$/u);
const outputSize=productionCapabilitySchema.shape.routes.element.shape.output_sizes.unwrap().element;
const drivenInstance=z.object({slot:z.enum(["left","right"]),instance_id:z.string().min(1).max(128),subject:z.enum(["human","animal","object","scene","other"])}).strict();
const requirement=z.object({input_phase:z.enum(["preflight","dispatch"]).optional(),driven_instances:z.array(drivenInstance).max(2).optional(),output_size:outputSize.optional(),id:z.string().min(1).max(128),purpose:z.enum(["asset-view","storyboard","speech","shot-video"]),selection,route_id:z.string().min(1).max(128),subjects:z.array(z.enum(["human","animal","object","scene","other"])).max(64),reference_count:z.number().int().min(0).max(64),requires_reference_derivation:z.boolean(),lip_sync:z.boolean(),voice_id:z.string().min(1).max(256).optional(),duration_seconds:z.number().int().positive().max(120).optional(),media:z.array(z.object({role:z.string().min(1).max(128),media_type:z.string().min(1),byte_count:z.number().int().positive()}).strict()).max(64)}).strict();
export const productionCapabilityInputSchema=z.object({schema_version:z.literal(1),work_kind:z.enum(["asset_preparation","short_drama"]),provider_snapshot_digest:hash,planning_cost_microunits:z.number().int().safe().nonnegative(),capabilities:z.array(z.object({selection,descriptor:productionCapabilitySchema}).strict()).max(128),requirements:z.array(requirement).min(1).max(512)}).strict();
export type ProductionCapabilityInputV1=z.input<typeof productionCapabilityInputSchema>;
export const productionCapabilityPlanSchema=z.object({schema_version:z.literal(1),mapping_version:z.literal("production-routes-1"),provider_snapshot_digest:hash,work_kind:productionCapabilityInputSchema.shape.work_kind,planning_cost_microunits:productionCapabilityInputSchema.shape.planning_cost_microunits,nodes:z.array(z.object({requirement,descriptor:productionCapabilitySchema,route_id:z.string(),quality_assessed:z.literal(false)}).strict()).min(1).max(512)}).strict();
export type ProductionCapabilityPlanV1=z.infer<typeof productionCapabilityPlanSchema>;
const sameSelection=(a:z.infer<typeof selection>,b:z.infer<typeof selection>)=>a.provider_id===b.provider_id&&a.profile_id===b.profile_id&&a.model_id===b.model_id&&a.workflow_id===b.workflow_id;
/** Compile the complete recipe before dispatch. This pure result grants no scope or budget. */
export function compileProductionCapabilityPlan(raw:unknown):ProductionCapabilityPlanV1 {
 const input=productionCapabilityInputSchema.parse(raw);if(new Set(input.requirements.map(node=>node.id)).size!==input.requirements.length)throw Error("production_node_identity_conflict");
 const nodes=input.requirements.map(node=>{
  const capability=node.purpose==="speech"?"speech":node.purpose==="shot-video"?"video":"image";
  const candidates=input.capabilities.filter(row=>sameSelection(row.selection,node.selection)&&row.descriptor.capability===capability);if(candidates.length!==1)throw Error("production_capability_unavailable");
  const descriptor=candidates[0]!.descriptor;if(node.selection.workflow_id!==descriptor.workflow_binding?.workflow_id)throw Error("production_workflow_binding_unavailable");const route=descriptor.routes.find(value=>value.id===node.route_id);if(!route||descriptor.model_id!==node.selection.model_id)throw Error("production_route_unavailable");
  if(route.output_sizes&&(!node.output_size||!route.output_sizes.some(size=>size.width===node.output_size!.width&&size.height===node.output_size!.height)))throw Error("production_output_size_unavailable");
  if(node.subjects.some(subject=>!route.subjects.includes(subject)))throw Error("production_subject_unavailable");
  if(node.requires_reference_derivation&&(!route.reference_derivation||node.reference_count===0))throw Error("production_reference_derivation");
  const image=route.inputs.find(input=>input.role===(capability==="image"?"reference_image":"first_frame"));if(node.reference_count>(image?.max??0)||node.reference_count<(image?.min??0))throw Error("production_reference_capacity");
  if(route.lip_sync==="first-frame-dual-driving-audio"){
   const targets=node.driven_instances;
   if(!node.lip_sync||!targets||targets.length!==2||new Set(targets.map(row=>row.instance_id)).size!==2||new Set(targets.map(row=>row.slot)).size!==2||targets.some(row=>!node.subjects.includes(row.subject)||!route.subjects.includes(row.subject)))throw Error("production_dialogue_target_mapping");
  }else if(node.driven_instances!==undefined)throw Error("production_dialogue_target_mapping");
  else if(node.lip_sync&&(!["first-frame-driving-audio","video-driving-audio"].includes(route.lip_sync)||node.subjects.length!==1||node.subjects[0]!=="human"))throw Error("production_lip_sync_unavailable");
  if(node.duration_seconds!==undefined&&!route.duration_seconds.includes(node.duration_seconds))throw Error("production_duration_unavailable");
  if(capability==="speech"&&(!node.voice_id||!route.custom_voice_ids&&!route.voices?.includes(node.voice_id)))throw Error("production_voice_unavailable");
  if(node.media.filter(media=>media.role===(capability==="image"?"reference_image":"first_frame")).length>node.reference_count)throw Error("production_reference_count_mismatch");
  let total=0;for(const media of node.media){const consumer=route.inputs.find(input=>input.role===media.role);if(!consumer)throw Error("production_input_role_unavailable");assertAssetMediaRoute({kind:assetMediaKindForMime(media.media_type),media_type:media.media_type,byte_count:media.byte_count,purpose:"provider",consumers:[{id:route.id,...consumer}]});total+=media.byte_count;}if(!Number.isSafeInteger(total)||total>route.max_total_bytes)throw Error("production_media_total_limit");
  for(const port of route.inputs){const count=node.media.filter(media=>media.role===port.role).length;if(count>port.max||node.input_phase==="dispatch"&&count<port.min)throw Error("production_input_capacity");}
  return {requirement:node,descriptor,route_id:route.id,quality_assessed:false as const};
 });return productionCapabilityPlanSchema.parse({schema_version:1,mapping_version:"production-routes-1",provider_snapshot_digest:input.provider_snapshot_digest,work_kind:input.work_kind,planning_cost_microunits:input.planning_cost_microunits,nodes});
}
