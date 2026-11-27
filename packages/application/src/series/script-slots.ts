import type {EpisodeContextInputV1} from "./context-pack.js";
import type {SeriesProductionInputV1} from "./production-input.js";

/** Pure authoring constraints shared by admission and runtime request construction. */
export function bindSeriesScriptContext<T extends EpisodeContextInputV1>(context:T,recipe:SeriesProductionInputV1["episodes"][number]["recipe"],options:{readonly bindSpeakerRoles?:boolean}={}){
 const cues=recipe.shots.flatMap(shot=>shot.dialogue_cues.map(cue=>({shot,cue})));
 const role_ids=recipe.characters.map(value=>value.role_id),ids=cues.map(({cue})=>cue.utterance_id),slots=context.script_slots;
 if(new Set(ids).size!==ids.length||slots&&(slots.role_ids.length!==role_ids.length||slots.role_ids.some(role=>!role_ids.includes(role))||slots.utterances.length!==ids.length||slots.utterances.some((slot,index)=>slot.utterance_id!==ids[index]||slot.role_id!==undefined&&!role_ids.includes(slot.role_id))))throw Error("series_script_slots_mismatch");
 const script_slots:NonNullable<EpisodeContextInputV1["script_slots"]>=slots??{role_ids,utterances:ids.map(utterance_id=>({utterance_id}))};
 if(!options.bindSpeakerRoles)return{...context,script_slots};
 const voiced=recipe.characters.filter(character=>character.voice);
 const utterances=cues.map(({shot,cue},index)=>{
  const slot=script_slots.utterances[index]!;
  const eligible=recipe.video.dialogue_route!=="voiceover"&&cue.delivery==="on_screen"
   ?voiced.filter(character=>shot.speaker_targets.some(target=>target.instance_id===character.instance_id))
   :voiced;
  if(!eligible.length||slot.role_id!==undefined&&!eligible.some(character=>character.role_id===slot.role_id))throw Error("series_script_slots_mismatch");
  return slot.role_id===undefined&&eligible.length===1?{...slot,role_id:eligible[0]!.role_id}:slot;
 });
 return{...context,script_slots:{...script_slots,utterances}};
}
