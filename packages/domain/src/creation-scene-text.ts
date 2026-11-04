import type {VideoCreationDocumentV2} from './creation.js';
export interface AuthoredSceneText {role:'title'|'caption';utterance_id?:string;content:string;start_frame:number;duration_frames:number}
/** Shared visible copy projection. Empty authored cues retain identity in the document, without a raster plane. */
export function authoredSceneText(shot:VideoCreationDocumentV2['shots'][number]):AuthoredSceneText[]{
 const rows:AuthoredSceneText[]=[];
 if(shot.recipe?.title)rows.push({role:'title',content:shot.recipe.title,start_frame:0,duration_frames:shot.duration_frames});
 if(shot.performance){for(const cue of shot.dialogue_captions?.cues??[])if(cue.text)rows.push({role:'caption',utterance_id:cue.utterance_id,content:cue.text,start_frame:cue.start_frame,duration_frames:cue.duration_frames});}
 else if(shot.caption)rows.push({role:'caption',content:shot.caption,start_frame:shot.caption_timing?.start_frame??0,duration_frames:shot.caption_timing?.duration_frames??shot.duration_frames});
 return rows;
}
