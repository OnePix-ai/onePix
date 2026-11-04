import {z} from "zod";
import {screenplaySchema,type VideoCreationDocumentV2,type ScreenplayV1} from "@onepix/domain";
import {canonicalCreationValue} from "./canonical-value.js";
export const screenplayWordingChangesSchema=z.array(z.object({utterance_id:z.string().min(1).max(128),text:z.string().min(1).max(4096)}).strict()).min(1).max(32).refine(rows=>new Set(rows.map(row=>row.utterance_id)).size===rows.length);
export type ScreenplayWordingChanges=z.infer<typeof screenplayWordingChangesSchema>;
export function reviseScreenplayWording(raw:ScreenplayV1,changes:ScreenplayWordingChanges):ScreenplayV1{const before=screenplaySchema.parse(raw),next=structuredClone(before);for(const change of screenplayWordingChangesSchema.parse(changes)){const line=next.scenes.flatMap(scene=>scene.utterances).find(line=>line.utterance_id===change.utterance_id);if(!line)throw Error("screenplay_wording_unknown");if(line.locked)throw Error("screenplay_wording_locked");line.text=change.text;}next.revision++;changedScreenplayUtterances(before,next);return screenplaySchema.parse(next);}
/** Only text may differ. References to a remapped source map require separate native custody. */
export function changedScreenplayUtterances(raw:ScreenplayV1,updated:ScreenplayV1):string[]{const before=screenplaySchema.parse(raw),after=screenplaySchema.parse(updated),normalize=({revision:_revision,source_map:_map,...body}:ScreenplayV1)=>({...body,scenes:body.scenes.map(scene=>({...scene,utterances:scene.utterances.map(({text:_text,...line})=>line)}))});if(after.revision!==before.revision+1||canonicalCreationValue(normalize(before))!==canonicalCreationValue(normalize(after)))throw Error("screenplay_wording_scope");const changed=before.scenes.flatMap(scene=>scene.utterances).filter(line=>line.text!==after.scenes.flatMap(scene=>scene.utterances).find(row=>row.utterance_id===line.utterance_id)!.text);if(changed.some(row=>row.locked))throw Error("screenplay_wording_locked");if(!changed.length)throw Error("screenplay_wording_unchanged");return changed.map(row=>row.utterance_id).sort();}

/** Existing automatic text follows canonical wording; explicit custom/locked text remains independent. */
export function synchronizeWordingCaptions(before:VideoCreationDocumentV2,old:ScreenplayV1,next:ScreenplayV1):VideoCreationDocumentV2["shots"]{
 const lines=old.scenes.flatMap(scene=>scene.utterances),updated=next.scenes.flatMap(scene=>scene.utterances);
 return before.shots.map(shot=>{
  if(!shot.performance||!shot.dialogue_captions)return shot;
  let changed=false;
  const cues=shot.dialogue_captions.cues.map(cue=>{
   const line=lines.find(row=>row.utterance_id===cue.utterance_id),after=updated.find(row=>row.utterance_id===cue.utterance_id);
   if(!line||!after)throw Error('screenplay_wording_caption_identity');
   if(cue.text_source==='custom'||after.text===line.text)return cue;
   if(shot.locked.caption)throw Error('screenplay_wording_caption_locked');
   changed=true;return{...cue,text:after.text};
  });
  return changed?{...shot,dialogue_captions:{...shot.dialogue_captions,cues}}:shot;
 });
}
