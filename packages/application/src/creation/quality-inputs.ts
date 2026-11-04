import {creationVisibleTitle} from "@onepix/domain";
import type {ArtifactRef,CreationDocumentV2,VideoCreationDocumentV2,CreationQualityFindingV2,CreationQualityTargetV2} from "@onepix/domain";
import {canonicalCreationValue} from "./contracts.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const key=(ref:{id:string;revision:number})=>`${ref.id}@${ref.revision}`;

/** Semantic render identity excludes derived inventory; correspondence checks authenticate additions separately. */
export function qualityRenderInputs(document:VideoCreationDocumentV2):unknown {
 const selected=new Set([...document.timeline.clips.map(clip=>key(clip.artifact)),...document.audio_tracks.flatMap(track=>track.clips.map(clip=>key(clip.artifact)))]);
 for(let previous=-1;previous!==selected.size;){previous=selected.size;for(const artifact of document.artifacts)if(selected.has(key(artifact)))for(const dependency of artifact.dependencies)selected.add(key(dependency));}
 const {revision:_revision,artifacts,...content}=document;
 return {...content,artifacts:artifacts.filter(artifact=>selected.has(key(artifact)))};
}
/** Caller supplies only derived artifacts authenticated by the original publication owner. */
export function qualityWorkCorresponds(rendered:CreationDocumentV2,current:CreationDocumentV2,derived:readonly ArtifactRef[]):boolean {
 if(current.id!==rendered.id||current.revision<rendered.revision||rendered.work_kind!==current.work_kind||!same(qualityWorkInputs(rendered),qualityWorkInputs(current)))return false;
 if(rendered.artifacts.some(original=>!current.artifacts.some(candidate=>same(candidate,original))))return false;
 const additions=current.artifacts.filter(candidate=>!rendered.artifacts.some(original=>key(original)===key(candidate)));
 return additions.every(artifact=>typeof artifact.content!=="string"&&artifact.digest===artifact.content.digest&&derived.some(ref=>same(ref,artifact.content)));
}

/** Relevant failing input excludes revision/report/action IDs and unrelated target changes. */
export function qualityRepairInput(document:CreationDocumentV2,category:CreationQualityFindingV2["category"],target:CreationQualityTargetV2):unknown {
 if(document.work_kind==="series")throw Error("quality_series_requires_episode_target");
 if(document.work_kind==="asset_preparation")return{category,target,input:qualityAssetInputs(document)};
 if(["asset","view","instance","utterance"].includes(target.kind)){if(!document.production)throw Error("quality_production_target_missing");return{category,target,production:document.production,input:qualityRenderInputs(document)};}
 const source=(ref:{id:string;revision:number})=>document.artifacts.find(artifact=>key(artifact)===key(ref));
 if(target.kind==="work")return {category,target,input:qualityRenderInputs(document)};
 if(target.kind==="track"){
  const track=document.audio_tracks.find(track=>track.id===target.id);if(!track)throw Error("quality_target_missing");
  return {category,target,track,sources:track.clips.map(clip=>source(clip.artifact)),fps:document.brief.output.fps};
 }
 const clip=target.kind==="clip"?document.timeline.clips.find(clip=>clip.id===target.id):undefined;
 const dialogueId=target.kind==="cue"&&target.id.startsWith("dialogue:")?target.id.slice(9):undefined;
 const dialogueShots=dialogueId===undefined?[]:document.shots.filter(shot=>shot.dialogue_captions?.cues.some(cue=>cue.utterance_id===dialogueId));
 if(dialogueId!==undefined&&dialogueShots.length!==1)throw Error("quality_target_missing");
 const shotId=dialogueShots[0]?.id??(target.kind==="cue"?target.id.replace(/^(?:caption|title):/u,""):clip?.shot_id??target.id);
 const shot=document.shots.find(shot=>shot.id===shotId);if(!shot)throw Error("quality_target_missing");
 const styles=document.resource_bindings.filter(binding=>!binding.target_shot_id||binding.target_shot_id===shot.id);
 const dialogueCue=dialogueId===undefined?undefined:shot.dialogue_captions!.cues.find(cue=>cue.utterance_id===dialogueId);
 const text=dialogueCue?dialogueCue.text:target.id.startsWith("title:")?(creationVisibleTitle(shot)??""):shot.caption??"";
 // Authored-copy rules inspect this cue's text only; the reservation also pins the original repair policy.
 // Layout, other cue content and locks still affect current authority, not this text-only failure identity.
 if(category==="placeholder-copy")return {category,target,text};
 if(target.kind==="cue"||category==="text-bounds")return {category,target,text,timing:dialogueCue?{start_frame:dialogueCue.start_frame,duration_frames:dialogueCue.duration_frames}:shot.caption_timing??null,duration:shot.duration_frames,locked:shot.locked.caption,recipe:shot.recipe??null,styles,output:document.brief.output};
 return {category,target,shot,clips:document.timeline.clips.filter(value=>value.shot_id===shot.id),sources:shot.candidates.map(source),styles,output:document.brief.output};
}

/** Asset identity is its recipe/definition and selected immutable packages; no fabricated render clock. */
export function qualityAssetInputs(document:Extract<CreationDocumentV2,{work_kind:"asset_preparation"}>):unknown {return{id:document.id,work_kind:document.work_kind,brief:document.brief,preparation:document.preparation??null,packages:document.packages};}
export function qualityWorkInputs(document:CreationDocumentV2):unknown {if(document.work_kind==="video")return qualityRenderInputs(document);if(document.work_kind==="asset_preparation")return qualityAssetInputs(document);throw Error("quality_series_requires_episode_target");}
