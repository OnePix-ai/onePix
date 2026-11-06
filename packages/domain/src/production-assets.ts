import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,sha256Schema} from "./media-ref.js";
import {taskIdSchema} from "./ids.js";
import {sameResourceScope,resourceScopeSchema} from "./resources.js";
import {assetVersionRefSchema} from "./asset-version.js";
export const productionIdSchema=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const operationId=z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const revision=z.number().int().safe().nonnegative(),text=z.string().min(1).max(4096);
export const productionRevisionRefSchema=z.object({id:productionIdSchema,revision,digest:sha256Schema}).strict();
export const assetDefinitionRefSchema=z.object({scope:resourceScopeSchema,asset_id:productionIdSchema,revision,digest:sha256Schema}).strict();
export const assetViewAngleSchema=z.enum(["front","left","right","back","top","bottom","three-quarter-left","three-quarter-right","custom"]);
export type AssetViewAngleV1=z.infer<typeof assetViewAngleSchema>;
const invariant=z.object({id:productionIdSchema,kind:z.enum(["identity","shape","material","color","costume","marking","other"]),value:text,locked:z.boolean()}).strict();
export const assetDefinitionSchema=z.object({schema_version:z.literal(1),asset_id:productionIdSchema,scope:resourceScopeSchema,revision,name:z.string().min(1).max(256),category:z.enum(["human","animal","object","scene","other"]),description:text,invariants:z.array(invariant).max(64),source_binding_ids:z.array(productionIdSchema).max(64),variants:z.array(z.object({id:productionIdSchema,description:text,invariants:z.array(invariant).max(64)}).strict()).max(32).optional()}).strict().superRefine((value,ctx)=>{
 if(new Set(value.invariants.map(item=>item.id)).size!==value.invariants.length||new Set(value.source_binding_ids).size!==value.source_binding_ids.length||new Set(value.variants?.map(item=>item.id)).size!==(value.variants?.length??0))ctx.addIssue({code:"custom",message:"asset_definition_duplicate_identity"});
});
export type AssetDefinitionV1=z.infer<typeof assetDefinitionSchema>;
export const assetCropRegionSchema=z.object({coordinate_system:z.literal("oriented-normalized"),x:z.number().finite().min(0).max(1),y:z.number().finite().min(0).max(1),width:z.number().finite().positive().max(1),height:z.number().finite().positive().max(1)}).strict().refine(region=>region.x+region.width<=1&&region.y+region.height<=1,"asset_region_outside_image");
export const assetCustomAngleSchema=z.object({yaw_degrees:z.number().finite().min(-180).max(180),pitch_degrees:z.number().finite().min(-90).max(90)}).strict();
export const assetSourceBindingSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,asset_id:productionIdSchema,source:artifactRefSchema.refine(ref=>ref.kind==="image"),origin:z.discriminatedUnion("kind",[
 z.object({kind:z.literal("workspace"),evidence:resourceRefSchema}).strict(),
 z.object({kind:z.literal("generated"),operation_id:operationId,call_id:productionIdSchema,evidence:resourceRefSchema}).strict(),
 z.object({kind:z.literal("asset-version"),version:assetVersionRefSchema,adoption:resourceRefSchema}).strict(),
]),image:z.object({width:z.number().int().positive().max(32768),height:z.number().int().positive().max(32768),exif_orientation:z.number().int().min(1).max(8)}).strict(),subject:z.discriminatedUnion("kind",[
 z.object({kind:z.literal("single"),authority:z.enum(["user","verified-source"])}).strict(),
 z.object({kind:z.literal("region"),authority:z.literal("user"),region:assetCropRegionSchema}).strict(),
 z.object({kind:z.literal("unresolved")}).strict(),
]),known_view:assetViewAngleSchema.optional(),known_custom_angle:assetCustomAngleSchema.optional(),normalized_source:artifactRefSchema.refine(ref=>ref.kind==="image").optional(),transformation_receipt:resourceRefSchema.optional()}).strict().refine(value=>Boolean(value.normalized_source)===Boolean(value.transformation_receipt),"asset_source_transformation_evidence_missing").refine(value=>(value.known_view==="custom")===Boolean(value.known_custom_angle),"asset_source_custom_angle_missing");
export type AssetSourceBindingV1=z.infer<typeof assetSourceBindingSchema>;
export const assetViewRecipeSchema=z.object({id:productionIdSchema,version:z.string().min(1).max(64),required_views:z.array(assetViewAngleSchema).min(1).max(16)}).strict().refine(value=>new Set(value.required_views).size===value.required_views.length,"asset_recipe_duplicate_angle");
export const assetViewSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision,definition:assetDefinitionRefSchema,angle:assetViewAngleSchema,custom_angle:assetCustomAngleSchema.optional(),projection:z.enum(["orthographic","perspective"]),framing:z.enum(["full-subject","detail","scene-wide"]),media:artifactRefSchema.refine(ref=>ref.kind==="image"),origin:z.discriminatedUnion("kind",[
 z.object({kind:z.literal("source"),binding_id:productionIdSchema,evidence:resourceRefSchema}).strict(),
 z.object({kind:z.literal("transformation"),source:artifactRefSchema,evidence:resourceRefSchema}).strict(),
 z.object({kind:z.literal("generation"),operation_id:operationId,call_id:productionIdSchema,request_digest:sha256Schema,evidence:resourceRefSchema}).strict(),
])}).strict().refine(view=>(view.angle==="custom")===Boolean(view.custom_angle),"asset_custom_angle_missing");
export type AssetViewV1=z.infer<typeof assetViewSchema>;
export const assetViewSetSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision,definition:assetDefinitionRefSchema,recipe:assetViewRecipeSchema,main_view_id:productionIdSchema.optional(),views:z.array(assetViewSchema).max(16)}).strict().superRefine((value,ctx)=>{
 if(new Set(value.views.map(view=>view.id)).size!==value.views.length||new Set(value.views.map(view=>view.angle)).size!==value.views.length||value.views.some(view=>JSON.stringify(view.definition)!==JSON.stringify(value.definition))||value.main_view_id&&!value.views.some(view=>view.id===value.main_view_id))ctx.addIssue({code:"custom",message:"asset_view_set_mismatch"});
});
export type AssetViewSetV1=z.infer<typeof assetViewSetSchema>;
export const assetPackageSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision,task_id:taskIdSchema,asset_id:productionIdSchema,scope:resourceScopeSchema,definition:resourceRefSchema,view_set:assetViewSetSchema,sources:z.array(assetSourceBindingSchema).max(64),evidence:z.array(resourceRefSchema).max(128),publication:assetVersionRefSchema.optional(),derived_from:assetVersionRefSchema.optional()}).strict().superRefine((value,ctx)=>{
 const refs=[value.definition,...value.evidence,...value.view_set.views.map(view=>view.media)];
 if(!sameResourceScope(value.scope,value.view_set.definition.scope)||value.publication&&(!sameResourceScope(value.scope,value.publication.scope)||value.publication.asset_id!==value.asset_id)||value.asset_id!==value.view_set.definition.asset_id||value.definition.digest!==value.view_set.definition.digest||refs.some(ref=>ref.task_id!==value.task_id)||value.sources.some(source=>source.asset_id!==value.asset_id)||!value.view_set.main_view_id||value.view_set.recipe.required_views.some(angle=>!value.view_set.views.some(view=>view.angle===angle)))ctx.addIssue({code:"custom",message:"asset_package_incomplete"});
});
export type AssetPackageV1=z.infer<typeof assetPackageSchema>;
export const assetInstanceSchema=z.object({schema_version:z.literal(1),instance_id:productionIdSchema,definition:assetDefinitionRefSchema,view_set:productionRevisionRefSchema,variant_id:productionIdSchema.optional()}).strict();
export type AssetInstanceV1=z.infer<typeof assetInstanceSchema>;
export const productionVoiceSchema=z.object({revision,selection:z.object({provider_id:productionIdSchema,profile_id:productionIdSchema,model_id:z.string().min(1).max(256),workflow_id:productionIdSchema.optional()}).strict(),voice_id:z.string().min(1).max(256),speed:z.number().finite().min(0.5).max(2),reference_audio:artifactRefSchema.refine(ref=>ref.kind==="audio").optional()}).strict();
export const characterBindingSchema=z.object({schema_version:z.literal(1),role_id:productionIdSchema,revision,instance_id:productionIdSchema,voice:productionVoiceSchema.optional()}).strict();
export type CharacterBindingV1=z.infer<typeof characterBindingSchema>;
export const productionPositionSchema=z.object({x:z.number().finite().min(-1e6).max(1e6),y:z.number().finite().min(-1e6).max(1e6),z:z.number().finite().min(-1e6).max(1e6)}).strict();
export const instanceStateSchema=z.object({instance_id:productionIdSchema,variant_id:productionIdSchema.optional(),position:productionPositionSchema,pose:z.string().max(1024),held_instance_ids:z.array(productionIdSchema).max(32)}).strict().refine(value=>new Set(value.held_instance_ids).size===value.held_instance_ids.length&&!value.held_instance_ids.includes(value.instance_id),"instance_state_identity_conflict");
export type InstanceStateV1=z.infer<typeof instanceStateSchema>;
export const sceneLayoutSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision,scene:z.object({definition:assetDefinitionRefSchema,view_set:productionRevisionRefSchema,view_id:productionIdSchema}).strict(),coordinate_system:z.literal("meters-z-up"),initial_states:z.array(instanceStateSchema).max(64),axis:z.object({id:productionIdSchema,origin:productionPositionSchema,direction:productionPositionSchema}).strict().refine(value=>value.direction.x!==0||value.direction.y!==0||value.direction.z!==0),relations:z.array(z.object({subject:productionIdSchema,relation:z.enum(["holds","left-of","right-of","near","on"]),object:productionIdSchema}).strict()).max(128),lighting:z.string().max(4096)}).strict().refine(value=>new Set(value.initial_states.map(state=>state.instance_id)).size===value.initial_states.length&&value.relations.every(relation=>value.initial_states.some(state=>state.instance_id===relation.subject)&&value.initial_states.some(state=>state.instance_id===relation.object)),"scene_layout_instance_missing");
export type SceneLayoutV1=z.infer<typeof sceneLayoutSchema>;
const assetPreparationNodeSchema = z.object({
  id: productionIdSchema, angle: assetViewAngleSchema, custom_angle: assetCustomAngleSchema.optional(),
  kind: z.enum(["adopt", "transform", "generate"]), depends_on: z.array(productionIdSchema).max(16),
  source_binding_id: productionIdSchema.optional(),
  reference_artifact: artifactRefSchema.refine(ref => ref.kind === "image").optional(),
}).strict()
  .refine(node => (node.angle === "custom") === Boolean(node.custom_angle), "asset_node_custom_angle_missing")
  .refine(node => !node.reference_artifact || node.kind === "generate" && !node.source_binding_id && !node.depends_on.length,
    "asset_conditioning_reference_requires_generation");
const assetPreparationAssetSchema = z.object({
  definition: assetDefinitionSchema, sources: z.array(assetSourceBindingSchema).max(64),
  recipe: assetViewRecipeSchema, nodes: z.array(assetPreparationNodeSchema).max(32),
}).strict().refine(asset => !asset.nodes.some(node => node.reference_artifact) ||
  !asset.sources.length && !asset.definition.source_binding_ids.length, "asset_conditioning_reference_source_conflict");
export const assetPreparationPlanSchema=z.object({schema_version:z.literal(1),id:productionIdSchema,revision,assets:z.array(assetPreparationAssetSchema).min(1).max(32),publish:z.boolean()}).strict().superRefine((value,ctx)=>{
 if(new Set(value.assets.map(asset=>asset.definition.asset_id)).size!==value.assets.length||value.assets.some(asset=>asset.sources.some(source=>source.asset_id!==asset.definition.asset_id)||new Set(asset.nodes.map(node=>node.id)).size!==asset.nodes.length||asset.nodes.some(node=>node.depends_on.includes(node.id)||node.depends_on.some(id=>!asset.nodes.some(candidate=>candidate.id===id)))))ctx.addIssue({code:"custom",message:"asset_preparation_plan_invalid"});
});
export type AssetPreparationPlanV1=z.infer<typeof assetPreparationPlanSchema>;
const imageDimensions=z.object({width:z.number().int().positive().max(32768),height:z.number().int().positive().max(32768)}).strict();
export const assetImageTransformEvidenceSchema=z.object({schema_version:z.literal(1),algorithm:z.literal("asset-image-transform-1"),source_binding_id:productionIdSchema,source_digest:sha256Schema,source_dimensions:imageDimensions,exif_orientation:z.number().int().min(1).max(8),subject:assetSourceBindingSchema.shape.subject,oriented_dimensions:imageDimensions,crop:z.object({x:z.number().int().nonnegative(),y:z.number().int().nonnegative(),width:z.number().int().positive(),height:z.number().int().positive()}).strict(),max_edge:z.number().int().positive().max(4096),output_dimensions:imageDimensions,output_digest:sha256Schema,runtime:z.object({ffmpeg_version:z.string().min(1).max(128)}).strict()}).strict().superRefine((value,ctx)=>{if(value.crop.x+value.crop.width>value.oriented_dimensions.width||value.crop.y+value.crop.height>value.oriented_dimensions.height||value.output_dimensions.width>value.crop.width||value.output_dimensions.height>value.crop.height)ctx.addIssue({code:"custom",message:"asset_transform_evidence_mismatch"});});
export type AssetImageTransformEvidenceV1=z.infer<typeof assetImageTransformEvidenceSchema>;
