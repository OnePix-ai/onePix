import {canonicalCreationValue,type CreationWorkSourceSelector,type PipelineRunCompositionRecord} from "@onepix/application";
import type {VideoCreationDocumentV2,CreationArtifactRevisionRef} from "@onepix/domain";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type Source=PipelineRunCompositionRecord["sources"][number];
export function retainedAudioTargets(document:VideoCreationDocumentV2,ref:CreationArtifactRevisionRef){return document.audio_tracks.flatMap(track=>track.clips.filter(clip=>same(clip.artifact,ref)).map(clip=>({role:"audio" as const,track_id:track.id,clip_id:clip.id,audio_role:track.role})));}
/** Complete the original storyboard's selected audio inventory through the existing source owner. */
export async function prepareRetainedAudioSources(document:VideoCreationDocumentV2,original:VideoCreationDocumentV2,existing:readonly Source[],copy:(source:CreationWorkSourceSelector)=>Promise<Omit<Source,"original">>,signal:AbortSignal):Promise<Source[]>{
 const sources=[...existing],seen=new Set<string>();
 for(const track of document.audio_tracks)for(const clip of track.clips){
  signal.throwIfAborted();const ref=clip.artifact,key=canonicalCreationValue(ref);if(seen.has(key))continue;seen.add(key);
  const artifact=document.artifacts.find(row=>same({id:row.id,revision:row.revision},ref));if(!artifact||artifact.kind!=="audio"&&artifact.kind!=="video")throw Error("retained_audio_source_missing");
  const present=sources.find(row=>same({id:row.original.id,revision:row.original.revision},ref));
  if(present){if(present.original.digest!==artifact.digest||present.artifact.digest!==artifact.digest)throw Error("retained_audio_source_conflict");continue;}
  const targets=retainedAudioTargets(document,ref),previous=retainedAudioTargets(original,ref);
  if(!targets.length||targets.some(target=>!previous.some(row=>same(row,target))))throw Error("retained_audio_original_target_missing");
  const copies=[];for(const target of targets)copies.push(await copy({kind:"creation-work",original:ref,target}));
  const first=copies[0]!;if(copies.some(row=>row.artifact.digest!==artifact.digest||row.artifact.kind!==artifact.kind)||copies.some(row=>!row.materializations?.length))throw Error("retained_audio_copy_mismatch");
  sources.push({...first,original:{...ref,digest:artifact.digest},materializations:copies.flatMap(row=>row.materializations!)});
 }
 return sources;
}
/** Final reuse is read-only and limited to the identical original audio targets. */
export function retainedAudioSource(document:VideoCreationDocumentV2,artifact:VideoCreationDocumentV2["artifacts"][number],owner:PipelineRunCompositionRecord):Source|undefined{
 const ref={id:artifact.id,revision:artifact.revision},targets=retainedAudioTargets(document,ref);if(!targets.length)return undefined;
 const previous=retainedAudioTargets(owner.document,ref);if(targets.some(target=>!previous.some(row=>same(row,target))))throw Error("retained_audio_final_target_mismatch");
 const source=owner.sources.find(row=>same({id:row.original.id,revision:row.original.revision},ref));
 if(!source||source.original.digest!==artifact.digest||!source.materializations?.length)throw Error("retained_audio_original_mapping_missing");return source;
}
