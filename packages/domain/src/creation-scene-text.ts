import type {VideoCreationDocumentV2} from './creation.js';
import type {ShotOverlay} from './shot-overlay.js';
interface TimedText {content:string;start_frame:number;duration_frames:number}
type OverlayText = {
  [Kind in ShotOverlay['kind']]: TimedText & {role:Kind;overlay:Extract<ShotOverlay,{kind:Kind}>;utterance_id?:never}
}[ShotOverlay['kind']];
export type AuthoredSceneText = TimedText & {role:'title'|'caption';utterance_id?:string;overlay?:never} | OverlayText;
/** Shared visible copy projection. Empty authored cues retain identity in the document, without a raster plane. */
export function authoredSceneText(shot:VideoCreationDocumentV2['shots'][number]):AuthoredSceneText[]{
 const rows:AuthoredSceneText[]=[];
 if(shot.recipe?.title)rows.push({role:'title',content:shot.recipe.title,start_frame:0,duration_frames:shot.duration_frames});
 if(shot.performance){for(const cue of shot.dialogue_captions?.cues??[])if(cue.text)rows.push({role:'caption',utterance_id:cue.utterance_id,content:cue.text,start_frame:cue.start_frame,duration_frames:cue.duration_frames});}
 else if(shot.caption)rows.push({role:'caption',content:shot.caption,start_frame:shot.caption_timing?.start_frame??0,duration_frames:shot.caption_timing?.duration_frames??shot.duration_frames});
 for (const overlay of shot.overlays ?? []) {
  const {start_frame,duration_frames} = overlay;
  if (overlay.kind === 'character') {
   rows.push({role:overlay.kind,overlay,start_frame,duration_frames,content:[overlay.name,overlay.identity,overlay.background].filter(Boolean).join('\n')});
  } else {
   const content = overlay.episode_number === undefined ? overlay.series_title : `${overlay.series_title}\n第 ${overlay.episode_number} 集`;
   if (overlay.kind === 'opening') rows.push({role:'opening',overlay,start_frame,duration_frames,content});
   else rows.push({role:'ending',overlay,start_frame,duration_frames,content});
  }
 }
 return rows;
}
