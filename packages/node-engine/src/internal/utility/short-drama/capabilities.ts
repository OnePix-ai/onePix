import {previewShotSplit,usesNativeAudio,originalUtterances,dramaVideoNodeId,selectDramaVideoCandidate,shortDramaPipelineInputSchema,validateShortDramaScreenplay,resolveShotDialogue,compileProductionCapabilityPlan,assetPreparationReferenceCount,assetPreparationCapabilityId,assertAssetPreparationRecipe,assertDistinctProductionVoices,canonicalCreationValue,type ShortDramaPipelineInputV2,type ProductionRouteSelection,type ProductionCapabilityInputV1,type ProductionCapabilityPlanV1} from "@onepix/application";
import {compositionLimits} from "@onepix/media";
import {screenplaySchema,type ScreenplayV1,type CapabilitySelection,type ProductionCapabilityV1} from "@onepix/domain";
import type {ProviderRegistryLease} from "@onepix/model-ports";
import {productionDigest} from "./files.js";

/** An execution seals the exact routes it uses. Other catalog routes can be added independently. */
export function sameNativeDramaRoutes(original: ProductionCapabilityPlanV1, current: ProductionCapabilityPlanV1): boolean {
  const used = (plan: ProductionCapabilityPlanV1) => ({
    ...plan,
    nodes: plan.nodes.map(node => ({
      ...node,
      descriptor: { ...node.descriptor, routes: node.descriptor.routes.filter(route => route.id === node.route_id) },
    })),
  });
  return canonicalCreationValue(used(original)) === canonicalCreationValue(used(current));
}
/** Only the retained real registry and authenticated canonical screenplay supply generation semantics. */
export function resolveNativeDramaCapabilities(raw:ShortDramaPipelineInputV2,lease:ProviderRegistryLease,screenplay:ScreenplayV1,retained?:ProductionCapabilityPlanV1){
 const input=shortDramaPipelineInputSchema.parse(raw);screenplaySchema.parse(screenplay);
 if(input.screenplay.kind==="inline"&&canonicalCreationValue(input.screenplay.value)!==canonicalCreationValue(screenplay))throw Error("drama_screenplay_authority_mismatch");
 validateShortDramaScreenplay(input,screenplay);
 const decisions=new Map(input.dialogue_recovery?.decisions.map(row=>[row.utterance_id,row.kind]));
 const original=originalUtterances(input);
 const spoken=(id:string)=>!original.has(id)&&decisions.get(id)!=="subtitle_only";
 const capabilities:{selection:CapabilitySelection;descriptor:ProductionCapabilityV1}[]=[],requirements:ProductionCapabilityInputV1["requirements"]=[];
 if(input.shots.length>compositionLimits.maxClips||input.shots.length+input.shots.reduce((count,row)=>count+row.dialogue_cues.filter(cue=>spoken(cue.utterance_id)).length,0)>compositionLimits.maxSources)throw Error("production_composition_capacity_unavailable");
 const capability=(selection:CapabilitySelection,kind:"image"|"video"|"speech")=>{const descriptor=lease.productionCapabilities?.(selection,kind);if(!descriptor)throw Error("production_capability_unavailable");if(!capabilities.some(row=>productionDigest(row.selection)===productionDigest(selection)&&row.descriptor.capability===kind))capabilities.push({selection,descriptor});return descriptor;};
 const asset=(id:string)=>{const row=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===id);if(!row)throw Error("drama_asset_definition_missing");return row;};
 const instance=(id:string)=>{const row=input.instances.find(row=>row.instance_id===id);if(!row)throw Error("drama_asset_instance_missing");return row;};
 const subject=(id:string)=>asset(instance(id).asset_id).definition.category;
 const resolved=input.shots.map(shot=>usesNativeAudio(input,shot)?[]:resolveShotDialogue(shot,screenplay,input.characters,input.video.dialogue_route).filter(row=>spoken(row.utterance.utterance_id))),speakingRoles=[...new Map(resolved.flat().map(row=>[row.character.role_id,row.character])).values()];assertDistinctProductionVoices(speakingRoles);
 for(const role of speakingRoles){const voice=role.voice;if(!voice)throw Error("shot_dialogue_voice_missing");if(voice.selection.workflow_id)throw Error("drama_speech_workflow_unavailable");const configuration=lease.speechConfiguration?.(voice.selection);if(configuration&&(voice.speed<configuration.speed.min||voice.speed>configuration.speed.max||voice.reference_audio&&!configuration.reference_audio||configuration.voice_ids!==null&&!configuration.voice_ids.includes(voice.voice_id)&&!configuration.custom_voice_id_allowed))throw Error("drama_speech_configuration_unavailable");}
 for(const row of input.asset_preparation.plan.assets)assertAssetPreparationRecipe(row);
 for(const row of input.asset_preparation.plan.assets)for(const node of row.nodes.filter(node=>node.kind==="generate")){
  const image=input.asset_preparation.image;if(!image)throw Error("asset_view_capability_missing");capability(image.selection,"image");const count=assetPreparationReferenceCount(row,node);
  requirements.push({id:assetPreparationCapabilityId(row.definition,node,productionDigest),purpose:"asset-view",selection:image.selection,route_id:image.route_id,subjects:[row.definition.category],reference_count:count,requires_reference_derivation:count>0,lip_sync:false,input_phase:"preflight",media:[]});
 }
 capability(input.storyboard.selection,"image");
 for(const [index,shot] of input.shots.entries()){
  const rows=resolved[index]!,onScreen=rows.filter(row=>row.cue.delivery==="on_screen"),driven=input.video.dialogue_route!=="voiceover"&&onScreen.length>0;
  const layout=input.layouts.find(row=>row.id===shot.layout_id)!,references=new Set([...shot.views.map(view=>productionDigest([instance(view.instance_id).asset_id,view.angle,view.custom_angle??null,view.view_id??null])),productionDigest([layout.scene.asset_id,layout.scene.angle,layout.scene.custom_angle??null,layout.scene.view_id??null])]),subjects=[...new Set([...shot.visible_instance_ids.map(subject),"scene" as const])];
  requirements.push({id:`storyboard_${shot.shot_id}`,purpose:"storyboard",selection:input.storyboard.selection,route_id:input.storyboard.route_id,subjects,reference_count:references.size,requires_reference_derivation:true,lip_sync:false,input_phase:"preflight",media:[]});
  const eligibleSilent=(route:ProductionCapabilityV1["routes"][number])=>route.lip_sync==="none"&&route.inputs.some(port=>port.role==="first_frame"&&port.min<=1&&port.max>=1)&&!route.inputs.some(port=>port.role!=="first_frame"&&port.min>0)&&subjects.every(value=>route.subjects.includes(value));
  const baseId=dramaVideoNodeId(shot.shot_id,"base");
  let selection=input.video.selection,base:ProductionCapabilityV1["routes"][number];
  const usesSilent=!driven||input.video.dialogue_route==="postprocess";
  if(usesSilent&&input.video.silent){selection=input.video.silent.selection;const descriptor=capability(selection,"video"),candidate=descriptor.routes.find(row=>row.id===input.video.silent!.route_id);if(!candidate||!eligibleSilent(candidate))throw Error("drama_silent_route_unavailable");base=candidate;}
  else{const primary=capability(input.video.selection,"video"),selected=primary.routes.find(row=>row.id===input.video.route_id);if(!selected)throw Error("production_route_unavailable");base=selected;
   if(usesSilent&&!eligibleSilent(selected)){
    const originalRoute=retained?.nodes.find(node=>node.requirement.id===baseId)?.route_id;
    const silent=primary.routes.filter(route=>eligibleSilent(route)&&
      (!route.output_sizes||route.output_sizes.some(size=>size.width===input.output.width&&size.height===input.output.height))&&
      (originalRoute===undefined||route.id===originalRoute));
    if(silent.length!==1)throw Error("drama_silent_route_unavailable");
    base=silent[0]!;
   }
  }
  if(usesNativeAudio(input,shot)){
   const config=lease.directVideo?.(selection);
   if(!config?.native_audio||(!config.default_generate_audio&&typeof base.request_parameters?.generate_audio!=="boolean"))throw Error("drama_native_audio_unavailable:"+shot.shot_id);
  }
  const addVideo=(id:string,routeSelection:ProductionRouteSelection,route:ProductionCapabilityV1["routes"][number],lipSync:boolean,generator=true)=>{
   if(generator&&!(input.video.fallback&&driven&&input.video.dialogue_route==="native")&&(!route.duration_parameter||!route.duration_seconds.some(seconds=>BigInt(seconds)*BigInt(input.output.fps.numerator)>=BigInt(shot.duration_frames??1)*BigInt(input.output.fps.denominator)))){
    const proposal=previewShotSplit(shot,input.output.fps,Math.max(...route.duration_seconds));
    throw Error("drama_video_duration_mapping_unavailable:"+JSON.stringify(proposal??{shot_id:shot.shot_id}));
   }
   const dual=lipSync&&route.lip_sync==="first-frame-dual-driving-audio",drivenSubjects=[...new Set(onScreen.map(row=>subject(row.character.instance_id)))];
   if(dual){if(shot.speaker_targets.length!==2||new Set(shot.speaker_targets.map(row=>row.instance_id)).size!==2||shot.speaker_targets.some(row=>!shot.visible_instance_ids.includes(row.instance_id)))throw Error("drama_dual_visible_targets_required");
    if(route.dialogue_mapping?.target==="reference-image-left-right"){
     const visibleCast=shot.visible_instance_ids.filter(id=>input.characters.some(character=>character.instance_id===id)||subject(id)==="human"||subject(id)==="animal");
     if(visibleCast.length!==route.dialogue_mapping.required_instances)throw Error("drama_dual_visible_cast_required");
    }
    const expected=["first_frame","driving_audio_left","driving_audio_right"];if(expected.some(role=>{const port=route.inputs.find(row=>row.role===role);return!port||port.min!==1||port.max!==1;}))throw Error("drama_dual_input_ports_required");}
   else if(lipSync&&(onScreen.some(row=>subject(row.character.instance_id)!=="human")||new Set(onScreen.map(row=>row.character.role_id)).size!==1||input.characters.some(row=>shot.visible_instance_ids.includes(row.instance_id)&&!onScreen.some(line=>line.character.role_id===row.role_id))))throw Error("drama_single_visible_human_speaker_required");
   requirements.push({id,purpose:"shot-video",selection:routeSelection.selection,route_id:route.id,...(route.output_sizes?{output_size:{width:input.output.width,height:input.output.height}}:{}),subjects:dual?[...new Set(shot.speaker_targets.map(row=>subject(row.instance_id)))]:lipSync?drivenSubjects:subjects,reference_count:route.inputs.some(port=>port.role==="first_frame")?1:0,requires_reference_derivation:false,lip_sync:lipSync,...(dual?{driven_instances:shot.speaker_targets.map(row=>({...row,subject:subject(row.instance_id)}))}:{}),input_phase:"preflight",media:[]});
  };
  for(const row of rows){if(decisions.get(row.utterance.utterance_id)==="reuse")continue;if(!row.character.voice)throw Error("shot_dialogue_voice_missing");const speech=capability(row.character.voice.selection,"speech"),route=speech.routes.find(item=>item.id==="speech");if(!route)throw Error("production_voice_unavailable");const voiceReference=Boolean(row.character.voice.reference_audio),referencePort=route.inputs.find(port=>port.role==="reference_audio");if(voiceReference?!(referencePort&&referencePort.max>=1):(referencePort?.min??0)>0)throw Error("drama_voice_reference_route_unavailable");requirements.push({id:`speech_${row.utterance.utterance_id}`,purpose:"speech",selection:row.character.voice.selection,route_id:route.id,subjects:[subject(row.character.instance_id)],reference_count:0,requires_reference_derivation:false,lip_sync:false,voice_id:row.character.voice.voice_id,input_phase:"preflight",media:[]});}
  addVideo(baseId,{selection,route_id:base.id},base,driven&&input.video.dialogue_route==="native");
  if(driven&&input.video.dialogue_route==="postprocess"){const lip=input.video.postprocess;if(!lip)throw Error("drama_postprocess_route_missing");const descriptor=capability(lip.selection,"video"),route=descriptor.routes.find(row=>row.id===lip.route_id);if(!route)throw Error("production_route_unavailable");addVideo(dramaVideoNodeId(shot.shot_id,"lip-sync"),lip,route,true,false);}
  if(input.video.fallback&&driven){const fallback=input.video.fallback,descriptor=capability(fallback.selection,"video"),route=descriptor.routes.find(row=>row.id===fallback.route_id);if(!route)throw Error("production_route_unavailable");addVideo(dramaVideoNodeId(shot.shot_id,"fallback"),fallback,route,driven&&input.video.dialogue_route==="native");}
 }
 const plan=compileProductionCapabilityPlan({schema_version:1,work_kind:"short_drama",provider_snapshot_digest:productionDigest(lease.snapshot),planning_cost_microunits:0,capabilities,requirements});
 for(const shot of input.shots){const backup=plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,"fallback"));if(backup){if(input.video.dialogue_route!=="native")throw Error("drama_video_fallback_pair_invalid");selectDramaVideoCandidate(plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,"base"))!,backup,{shot_id:shot.shot_id,duration_frames:shot.duration_frames??1},input.output.fps);}}
 return plan;
}
