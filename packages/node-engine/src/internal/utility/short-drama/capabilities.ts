import {shortDramaPipelineInputSchema,compileProductionCapabilityPlan,assetPreparationReferenceCount,assertAssetPreparationRecipe,assertDistinctProductionVoices,type ShortDramaPipelineInputV1,type ProductionCapabilityInputV1} from "@onepix/application";
import {compositionLimits} from "@onepix/media";
import type {CapabilitySelection,ProductionCapabilityV1} from "@onepix/domain";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import {productionDigest} from "./files.js";
/** Only the retained real registry supplies characterized model/workflow semantics. */
export function resolveNativeDramaCapabilities(raw:ShortDramaPipelineInputV1,lease:ProviderRegistryLease){
 const input=shortDramaPipelineInputSchema.parse(raw),capabilities:{selection:CapabilitySelection;descriptor:ProductionCapabilityV1}[]=[],requirements:ProductionCapabilityInputV1["requirements"]=[];
 if(input.shots.length>compositionLimits.maxClips||input.shots.length+input.shots.reduce((count,row)=>count+row.utterance_ids.length,0)>compositionLimits.maxSources)throw Error("production_composition_capacity_unavailable");
 const capability=(selection:CapabilitySelection,kind:"image"|"video"|"speech")=>{const descriptor=lease.productionCapabilities?.(selection,kind);if(!descriptor)throw Error("production_capability_unavailable");if(!capabilities.some(row=>productionDigest(row.selection)===productionDigest(selection)&&row.descriptor.capability===kind))capabilities.push({selection,descriptor});return descriptor;};
 const asset=(id:string)=>{const row=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===id);if(!row)throw Error("drama_asset_definition_missing");return row;};
 const instance=(id:string)=>{const row=input.instances.find(row=>row.instance_id===id);if(!row)throw Error("drama_asset_instance_missing");return row;};
 const speakingRoles=input.characters.filter(row=>input.shots.some(shot=>shot.speaking_role_id===row.role_id&&shot.utterance_ids.length));assertDistinctProductionVoices(speakingRoles);
 for(const role of speakingRoles){const voice=role.voice;if(!voice)throw Error("dialogue_voice_missing");if(voice.selection.workflow_id)throw Error("drama_speech_workflow_unavailable");const configuration=lease.speechConfiguration?.(voice.selection);if(configuration&&(voice.speed<configuration.speed.min||voice.speed>configuration.speed.max||voice.reference_audio&&!configuration.reference_audio||configuration.voice_ids!==null&&!configuration.voice_ids.includes(voice.voice_id)&&!configuration.custom_voice_id_allowed))throw Error("drama_speech_configuration_unavailable");}

 for(const row of input.asset_preparation.plan.assets)assertAssetPreparationRecipe(row);
 for(const row of input.asset_preparation.plan.assets)for(const node of row.nodes.filter(node=>node.kind==="generate")){
  const image=input.asset_preparation.image;if(!image)throw Error("asset_view_capability_missing");capability(image.selection,"image");const count=assetPreparationReferenceCount(row,node);
  requirements.push({id:node.id,purpose:"asset-view",selection:image.selection,route_id:image.route_id,subjects:[row.definition.category],reference_count:count,requires_reference_derivation:count>0,lip_sync:false,media:[]});
 }
 capability(input.storyboard.selection,"image");const video=capability(input.video.selection,"video"),selectedVideo=video.routes.find(row=>row.id===input.video.route_id);if(!selectedVideo)throw Error("production_route_unavailable");
 for(const shot of input.shots){
  const layout=input.layouts.find(row=>row.id===shot.layout_id)!,references=new Set([...shot.views.map(view=>{const declared=instance(view.instance_id);return productionDigest([declared.asset_id,view.angle,view.custom_angle??null,view.view_id??null]);}),productionDigest([layout.scene.asset_id,layout.scene.angle,layout.scene.custom_angle??null,layout.scene.view_id??null])]),subjects=[...new Set([...shot.visible_instance_ids.map(id=>asset(instance(id).asset_id).definition.category),"scene" as const])];
  requirements.push({id:`storyboard_${shot.shot_id}`,purpose:"storyboard",selection:input.storyboard.selection,route_id:input.storyboard.route_id,subjects,reference_count:references.size,requires_reference_derivation:true,lip_sync:false,media:[]});
  const speaking=shot.utterance_ids.length>0,native=speaking&&input.video.dialogue_route==="native";
  const silent=video.routes.filter(row=>row.lip_sync==="none"&&row.inputs.some(port=>port.role==="first_frame"&&port.min<=1&&port.max>=1)&&!row.inputs.some(port=>port.role!=="first_frame"&&port.min>0)&&subjects.every(subject=>row.subjects.includes(subject)));
  const base=native?selectedVideo:selectedVideo.lip_sync==="none"&&silent.some(row=>row.id===selectedVideo.id)?selectedVideo:silent.length===1?silent[0]:undefined;if(!base)throw Error("drama_silent_route_unavailable");
  if(speaking){const role=input.characters.find(row=>row.role_id===shot.speaking_role_id);if(!role?.voice)throw Error("dialogue_voice_missing");if(asset(instance(role.instance_id).asset_id).definition.category!=="human"||input.characters.some(row=>row.role_id!==role.role_id&&shot.visible_instance_ids.includes(row.instance_id)))throw Error("drama_single_visible_human_speaker_required");const speech=capability(role.voice.selection,"speech"),route=speech.routes.find(row=>row.id==="speech");if(!route)throw Error("production_voice_unavailable");for(const id of shot.utterance_ids)requirements.push({id:`speech_${id}`,purpose:"speech",selection:role.voice.selection,route_id:route.id,subjects:["human"],reference_count:0,requires_reference_derivation:false,lip_sync:false,voice_id:role.voice.voice_id,media:[]});}
  requirements.push({id:`video_${shot.shot_id}`,purpose:"shot-video",selection:input.video.selection,route_id:base.id,subjects:native?["human"]:subjects,reference_count:1,requires_reference_derivation:false,lip_sync:native,media:[]});
  if(speaking&&!native){const lip=input.video.postprocess;if(!lip)throw Error("drama_postprocess_route_missing");capability(lip.selection,"video");requirements.push({id:`lip_${shot.shot_id}`,purpose:"shot-video",selection:lip.selection,route_id:lip.route_id,subjects:["human"],reference_count:0,requires_reference_derivation:false,lip_sync:true,media:[]});}
 }
 return compileProductionCapabilityPlan({schema_version:1,work_kind:"short_drama",provider_snapshot_digest:productionDigest(lease.snapshot),planning_cost_microunits:0,capabilities,requirements});
}
