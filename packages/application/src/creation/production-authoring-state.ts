import type {ShortDramaPipelineInputV2} from "./production-input.js";
import {canonicalCreationValue} from "./canonical-value.js";

/** The same exact scene/state rule used by sealing, checked before any media call. */
export function validateProductionAuthoringStates(
 input:Pick<ShortDramaPipelineInputV2,"instances"|"layouts"|"shots">,
 assets:ShortDramaPipelineInputV2["asset_preparation"]["plan"]["assets"],
 fail:(message:string,path:(string|number)[])=>void,
){
 const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),unique=(ids:string[])=>new Set(ids).size===ids.length;
 const states=new Map<string,ShortDramaPipelineInputV2["shots"][number]["start_states"][number]>(),axes=new Map<string,ShortDramaPipelineInputV2["layouts"][number]["axis"]>();
 for(const [index,instance] of input.instances.entries())if(instance.variant_id&&!assets.find(row=>row.definition.asset_id===instance.asset_id)?.definition.variants?.some(variant=>variant.id===instance.variant_id))fail("drama_asset_variant_missing",["instances",index,"variant_id"]);
 for(const [index,shot] of input.shots.entries()){
  const path=["shots",index] as (string|number)[],layoutIndex=input.layouts.findIndex(row=>row.id===shot.layout_id),layout=input.layouts[layoutIndex];
  if(!unique(shot.visible_instance_ids)||shot.visible_instance_ids.some(id=>!input.instances.some(row=>row.instance_id===id)))fail("drama_performance_incomplete",[...path,"visible_instance_ids"]);
  if(!unique(shot.dialogue_cues.map(cue=>cue.utterance_id)))fail("drama_performance_incomplete",[...path,"dialogue_cues"]);
  for(const field of ["start_states","end_states"] as const){
   if(!unique(shot[field].map(row=>row.instance_id))||shot.visible_instance_ids.some(id=>!shot[field].some(row=>row.instance_id===id)))fail("drama_performance_incomplete",[...path,field]);
   for(const [stateIndex,state] of shot[field].entries()){
    const instance=input.instances.find(row=>row.instance_id===state.instance_id);
    if(!instance||instance.variant_id!==state.variant_id||state.held_instance_ids.some(id=>!input.instances.some(row=>row.instance_id===id)))fail("production_continuity_instance_state_conflict",[...path,field,stateIndex]);
   }
  }
  if(shot.visible_instance_ids.some(id=>!shot.views.some(row=>row.instance_id===id)))fail("drama_performance_incomplete",[...path,"views"]);
  const seenViews=new Set<string>();for(const [viewIndex,view] of shot.views.entries()){const key=canonicalCreationValue([view.instance_id,view.angle,view.purpose]);if(seenViews.has(key))fail("production_reference_instance_views_missing",[...path,"views",viewIndex]);seenViews.add(key);}
  if(!layout){fail("drama_performance_incomplete",[...path,"layout_id"]);continue;}
  if(layout.axis.id!==shot.axis_id)fail("drama_performance_incomplete",[...path,"axis_id"]);
  const scene=layout.scene.asset_id,previousAxis=axes.get(scene);
  if(previousAxis&&!same(previousAxis,layout.axis))fail("production_continuity_axis_conflict",["layouts",layoutIndex,"axis"]);
  axes.set(scene,layout.axis);
  for(const [stateIndex,state] of shot.start_states.entries()){
   const prior=states.get(`${scene}:${state.instance_id}`)??layout.initial_states.find(row=>row.instance_id===state.instance_id);
   if(!prior||!same(state,prior))fail("production_continuity_start_state_conflict",[...path,"start_states",stateIndex]);
  }
  for(const state of shot.end_states)states.set(`${scene}:${state.instance_id}`,state);
 }
}
