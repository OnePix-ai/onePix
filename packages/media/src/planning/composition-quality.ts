import {authoredSceneText,creationDeliveryOutput,sameResourceRevision,creationQualityFindingSchema,creationQualityTargetSchema,type ArtifactRef,type VideoCreationDocumentV2,type CreationQualityFindingV2,type CreationQualityTargetV2} from "@onepix/domain";
import {compositionTextIdentity,compositionEvidenceSchema,compositionSampleBoundary,compositionSceneSchema,type CompositionEvidence,type CompositionScene} from "../contracts/composition.js";

/** Facts from an authenticated composition publication. The host-only historical
 * option must come from its verified original producing policy, never current defaults. */
export function assessCompositionQuality(input:{document:VideoCreationDocumentV2;artifact:ArtifactRef;evidence:CompositionEvidence;scenes:readonly CompositionScene[]},options?:{
 readonly historicalTitleFallback?:true;
 /** Leave space for separately authenticated analysis findings. */
 readonly reservedFindingSlots?: number;
}):CreationQualityFindingV2[]{
 const {document,artifact}=input,evidence=compositionEvidenceSchema.parse(input.evidence),scenes=input.scenes.map(scene=>compositionSceneSchema.parse(scene));
 if(evidence.work.id!==document.id||evidence.work.revision!==document.revision||artifact.kind!=="video")throw Error("quality_composition_work_mismatch");
 const findings:CreationQualityFindingV2[]=[],spec=document.brief.output,whole={kind:"work" as const,id:document.id},clock={numerator:spec.fps.denominator,denominator:spec.fps.numerator};
 const complete={kind:"complete" as const,examined_frames:evidence.video.frames,total_frames:evidence.video.frames,unobserved:false as const,truncated:false as const};
 const add=(value:CreationQualityFindingV2)=>findings.push(creationQualityFindingSchema.parse(value));
 const fact=(id:string,category:CreationQualityFindingV2["category"],status:CreationQualityFindingV2["status"],explanation:string,targets:CreationQualityTargetV2[]=[whole]):CreationQualityFindingV2=>({id,category,source:"hard-check",status,targets,evidence:[artifact],coverage:complete,uncertainty:"none",explanation,remedies:[]});
 const delivery=creationDeliveryOutput(document);
 const profile=evidence.video.width===delivery.width&&evidence.video.height===delivery.height&&BigInt(evidence.video.fps.numerator)*BigInt(delivery.fps.denominator)===BigInt(delivery.fps.numerator)*BigInt(evidence.video.fps.denominator)&&Math.abs(evidence.video.frames-delivery.duration_frames)<=delivery.duration_tolerance_frames;
 add(fact("output_profile","output-profile",profile?"pass":"fail",profile?"Published frame count, dimensions and frame rate match the authored output.":"Published frame count, dimensions or frame rate differ from the authored output."));
 let end=0;const holes:CreationQualityTargetV2[]=[];
 for(const clip of document.timeline.clips){if(clip.start_frame!==end||clip.duration_frames<1)holes.push({kind:"clip",id:clip.id});end=clip.start_frame+clip.duration_frames;}
 if(end!==spec.duration_frames)holes.push(whole);
 add(fact("timeline_extent","timeline",holes.length?"fail":"pass",holes.length?"The authored visual cores do not cover the exact output extent.":"Every authored visual core touches the next and covers the exact output extent.",holes.length?holes:[whole]));
 const decoded=evidence.decoded_visual;
 if(!decoded)add({...fact("decoded_unavailable","blank-frames","not-covered","No complete decoded luminance evidence was retained."),coverage:{kind:"unavailable",reason:"decoded visual evidence missing"},uncertainty:"unknown"});
 else{
  if(decoded.output_digest!==artifact.digest||decoded.coverage.total_frames!==evidence.video.frames)throw Error("quality_decoded_output_mismatch");
  const coverage={kind:"complete" as const,examined_frames:decoded.coverage.examined_frames,total_frames:decoded.coverage.total_frames,unobserved:false as const,truncated:false as const};
  if(!decoded.intervals.length)add({...fact("decoded_luminance","blank-frames","pass","No dark or low-information interval under decoded-luminance-v1; this does not assess artistic content."),coverage});
  for(const [index,interval] of decoded.intervals.entries()){
   const targets=document.timeline.clips.filter(clip=>BigInt(clip.start_frame)*BigInt(spec.fps.denominator)*BigInt(decoded.time_base.denominator)<BigInt(interval.end_pts)*BigInt(decoded.time_base.numerator)*BigInt(spec.fps.numerator)&&BigInt(clip.start_frame+clip.duration_frames)*BigInt(spec.fps.denominator)*BigInt(decoded.time_base.denominator)>BigInt(interval.start_pts)*BigInt(decoded.time_base.numerator)*BigInt(spec.fps.numerator)).map(clip=>({kind:"shot" as const,id:clip.shot_id}));
   add({...fact(`decoded_interval_${index}`,"blank-frames","concern",`${interval.classification} decoded interval under decoded-luminance-v1. Intentional darkness or transitions can explain this observation.`,targets.length?targets:[whole]),interval:{time_base:decoded.time_base,start_pts:interval.start_pts,end_pts:interval.end_pts},coverage,uncertainty:"limited"});
  }
 }
 const first=options?.historicalTitleFallback?document.timeline.clips[0]?.shot_id:undefined;
 for(const [shotIndex,shot] of document.shots.entries()){
  const clip=document.timeline.clips.find(value=>value.shot_id===shot.id),scene=scenes.find(value=>value.shot_id===shot.id);
  const authored=authoredSceneText(shot);
  if(options?.historicalTitleFallback && !authored.some(cue=>cue.role==="title")){
   const title=shot.recipe?.title??(first===shot.id?document.brief.title:"");if(title)authored.unshift({role:"title",content:title,start_frame:0,duration_frames:shot.duration_frames});
  }
  const measuredPlanes=scene?.layers.filter(layer=>layer.kind==="raster"&&layer.text)??[];
  if(shot.performance && measuredPlanes.some(plane=>plane.kind==="raster"&&plane.text&&(plane.text.measurement.schema_version!==2||!authored.some(cue=>compositionTextIdentity(cue)===compositionTextIdentity(plane.text!.measurement)))))throw Error("quality_text_correspondence_mismatch");
  for(const [cueIndex,authoredCue] of authored.entries()){
   const {role,content,utterance_id,overlay}=authoredCue, timing=authoredCue;
   const cue=overlay?`overlay:${shotIndex}:${cueIndex}`:utterance_id===undefined?`${role}:${shot.id}`:`dialogue:${utterance_id}`,target={kind:"cue" as const,id:cue};
   const findingSuffix=overlay?`overlay_${shotIndex}_${cueIndex}`:utterance_id===undefined?`${role}_${shot.id}`:`dialogue_${shotIndex}_${cueIndex}`;
   const planes=measuredPlanes.filter(layer=>layer.kind==="raster"&&layer.text&&compositionTextIdentity(layer.text.measurement)===compositionTextIdentity(authoredCue));
   const plane=planes[0],text=plane?.kind==="raster"?plane.text:undefined;
   const base={...fact(`text_${findingSuffix}`,"text-bounds","not-covered","This authored cue has no complete retained measured raster proof.",[target]),coverage:{kind:"authored-text" as const,expected_ids:[cue],examined_ids:[] as string[]},...(clip?{interval:{time_base:clock,start_pts:String(clip.start_frame+timing.start_frame),end_pts:String(clip.start_frame+timing.start_frame+timing.duration_frames)}}:{})};
   if(planes.length>1)throw Error("quality_text_correspondence_mismatch");
   if(text&&plane?.kind==="raster"){
    const m=text.measurement,raster=evidence.rasters.find(value=>value.id===plane.id&&value.revision===plane.revision&&value.artifact.digest===plane.artifact.digest&&value.artifact.id===plane.artifact.id&&value.artifact.task_id===plane.artifact.task_id&&value.measurement_ref?.digest===text.measurement_ref.digest&&value.measurement_ref.id===text.measurement_ref.id&&value.measurement_ref.task_id===text.measurement_ref.task_id);
    if(m.work.id!==document.id||m.work.revision!==document.revision||m.shot_id!==shot.id||m.content!==content||m.width!==spec.width||m.height!==spec.height||m.raster_digest!==plane.artifact.digest||m.style.kind!=="style"||!document.resource_bindings.some(binding=>sameResourceRevision(binding.ref,m.style)&&(binding.target_shot_id===undefined||binding.target_shot_id===shot.id))||text.measurement_ref.task_id!==artifact.task_id||plane.artifact.task_id!==artifact.task_id||plane.start_frame!==timing.start_frame||plane.duration_frames!==timing.duration_frames)throw Error("quality_text_correspondence_mismatch");
    if(raster){const s=m.safe_area,valid=m.bounds.every(b=>b.x>=s.x&&b.y>=s.y&&b.x+b.width<=s.x+s.width&&b.y+b.height<=s.y+s.height&&b.x>=0&&b.y>=0&&b.x+b.width<=m.width&&b.y+b.height<=m.height);add({...base,status:valid?"pass":"fail",evidence:[text.measurement_ref],coverage:{...base.coverage,examined_ids:[cue]},explanation:valid?"All measured fragments of this exact rendered cue fit the output and safe area.":"A measured fragment of this exact rendered cue exceeds the output or safe area."});}
    else add(base);
   }else add(base);
   // Small explicit rule set. Genuine quotations remain contextual concerns, never publication failures.
   const tokens=content.match(/\blorem ipsum\b|\bplaceholder\b|\bexample (?:title|caption|text)\b|示例(?:标题|字幕|文案)|占位(?:文字|文本|标题|字幕)/giu);
   if(tokens)add({...fact(`copy_${findingSuffix}`,"placeholder-copy","concern",`authored-copy-v1 matched ${JSON.stringify(tokens)}. Verify whether this is intended quotation or unfinished copy.`,[target]),coverage:{kind:"authored-text",expected_ids:[cue],examined_ids:[cue]},uncertainty:"limited",remedies:overlay||shot.locked.caption?[]:[{kind:"text",target,explanation:"Review and replace only unintended example copy in this cue.",estimated_cost:{kind:"local"}}]});
  }
 }
 add({...fact("audio_content_unavailable","audio-content","not-covered",evidence.audio?"Audio extent was verified by composition; spoken meaning and perceptual voice similarity were not assessed.":"The composition has no audio track. Optional narration and intentional silence are not failures."),coverage:{kind:"unavailable",reason:"No admitted transcription or perceptual audio assessment"},uncertainty:"unknown"});
 add({...fact("visual_content_unavailable","visual-content","not-covered","Decoded luminance does not establish semantic visual quality or identity consistency."),coverage:{kind:"unavailable",reason:"No admitted sampled vision assessment"},uncertainty:"unknown"});
 for(const [index,requirement] of (document.continuity?.requirements??[]).entries())add({...fact(`continuity_scope_${index}_unavailable`,"continuity","not-covered",`Required ${requirement.kind} continuity has no admitted cross-shot visual assessment. ${requirement.invariants}`,requirement.shot_ids.map(id=>({kind:"shot",id}))),coverage:{kind:"unavailable",reason:"No admitted sampled continuity assessment for this requirement"},uncertainty:"unknown"});
 const windows = evidence.audio?.mix_windows;
 if (windows) {
  const clips = document.timeline.clips;
  if (windows.length !== clips.length) throw Error("quality_audio_mix_window_mismatch");
  const optionalFindingLimit = 1024 - Math.max(0, options?.reservedFindingSlots ?? 0);
  const level = (amplitude: number) => amplitude === 0 ? "zero" : `${(20 * Math.log10(amplitude)).toFixed(2)} dBFS`;
  for (const [index, window] of windows.entries()) {
   const clip = clips[index]!;
   if (window.clip_id !== clip.id || window.start_sample !== compositionSampleBoundary(clip.start_frame, spec.fps) ||
       window.end_sample !== compositionSampleBoundary(clip.start_frame + clip.duration_frames, spec.fps)) {
    throw Error("quality_audio_mix_window_mismatch");
   }
   if (findings.length >= optionalFindingLimit) continue;
   const target = creationQualityTargetSchema.safeParse({ kind: "clip", id: clip.id });
   const silenceMs = (window.longest_digital_silence_samples / 48).toFixed(3);
   const explanation = `Measured the pre-encode mix in this interval. RMS is ${level(window.rms)} and sample peak is ${level(window.peak)}. Longest digital silence is ${silenceMs} ms. Spoken content and audiovisual synchronization require separate evidence.`;
   add({
    ...fact(`audio_mix_window_${index}`, "audio-content", "pass", explanation, [target.success ? target.data : whole]),
    interval: { time_base: { numerator: 1, denominator: 48000 }, start_pts: String(window.start_sample), end_pts: String(window.end_sample) },
    coverage: { ...complete, examined_frames: clip.duration_frames, total_frames: clip.duration_frames },
   });
  }
 }
 return findings;
}
