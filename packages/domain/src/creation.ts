import {assetPreparationPlanSchema,productionIdSchema} from "./production-assets.js";
import {episodeProductionSchema,shotPerformanceSchema} from "./episode-production.js";
import {resourceRefSchema} from "./media-ref.js";
import { z } from "zod";
import { styleSelectionSchema } from "./style-assets.js";
import { styleLayoutRecipeSchema, styleRuleOverridesSchema } from "./style-profile.js";
import { templateBundleRefSchema } from "./media-ref.js";
import { shotOverlaysSchema } from "./shot-overlay.js";

import {
  creationVisualRequirementSchema, creationVisualMotionSchema, creationCaptionTimingSchema,
  creationTransitionSchema, creationTransitionWindow, creationAudioEnvelopeFields, creationAudioDuckingSchema,
} from "./creation-composition.js";

import { resourceRevisionRefSchema } from "./resources.js";

import { artifactRefSchema, sha256Schema } from "./media-ref.js";

const safeFrame = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveFrame = safeFrame.min(1);
const identity = z.string().min(1);
export const creationArtifactRevisionRefSchema = z.object({
  id: identity,
  revision: safeFrame,
}).strict();
export type CreationArtifactRevisionRef = z.infer<typeof creationArtifactRevisionRefSchema>;
const continuityId=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const continuityVisualInputSchema=z.object({pin_id:continuityId,role:z.enum(["reference_image","first_frame","last_frame"])}).strict();
export const creationContinuityRequirementSchema=z.object({
 id:continuityId,kind:z.enum(["character","appearance","scene","style"]),
 shot_ids:z.array(identity.max(128)).min(1).max(64),
 invariants:z.string().min(1).max(4096).refine(value=>value.trim().length>0,"Continuity invariants must contain content"),
 visual_inputs:z.array(continuityVisualInputSchema).max(16),
 preparation:z.object({pipeline:z.literal("short-drama"),subject_ids:z.array(productionIdSchema).min(1).max(64)}).strict().optional(),
}).strict();
export type CreationContinuityRequirement=z.infer<typeof creationContinuityRequirementSchema>;
export const creationContinuitySchema=z.object({
 schema_version:z.literal(1),
 requirements:z.array(creationContinuityRequirementSchema).max(64).optional(),
 visual_pins:z.array(z.object({id:continuityId,kind:z.enum(["character","scene","reference"]),artifact:creationArtifactRevisionRefSchema,locked:z.boolean()}).strict()).max(64),
 voice_pins:z.array(z.object({id:continuityId,selection:z.object({provider_id:z.string().min(1).max(128),profile_id:z.string().min(1).max(128),model_id:z.string().min(1).max(256),workflow_id:z.string().min(1).max(128).optional()}).strict(),voice_id:z.string().min(1).max(256),speed:z.number().finite().min(0.5).max(2),reference_audio:creationArtifactRevisionRefSchema.optional(),locked:z.boolean()}).strict()).max(16),
}).strict();
export const creationShotContinuitySchema=z.object({visuals:z.array(continuityVisualInputSchema).max(16),voice_pin_id:continuityId.optional()}).strict();
export type CreationContinuityV1=z.infer<typeof creationContinuitySchema>;


export const outputSpecSchema = z.object({
  schema_version: z.literal(1),
  width: z.number().int().min(16).max(8192).multipleOf(2),
  height: z.number().int().min(16).max(8192).multipleOf(2),
  fps: z.object({
    numerator: positiveFrame,
    denominator: positiveFrame,
  }).strict().refine(
    ({ numerator, denominator }) =>
      numerator / denominator >= 1 && numerator / denominator <= 120,
    { message: "Frame rate must be between 1 and 120", params: { constraint: "output_fps_out_of_range" } },
  ),
  duration_frames: positiveFrame,
  duration_tolerance_frames: safeFrame,
}).strict().refine(
  (value) => Number.isSafeInteger(value.duration_frames + value.duration_tolerance_frames),
  { message: "Output frame limit must be safe", path: ["duration_tolerance_frames"], params: { constraint: "output_frame_limit_unsafe" } },
);
export type OutputSpecV1 = z.infer<typeof outputSpecSchema>;
export const deliveryFpsSchema = outputSpecSchema.shape.fps.refine(
  ({ numerator, denominator }) => numerator <= 2147483647 && denominator <= 2147483647,
  "Delivery frame rate must fit the video clock",
);

function deliveryFrameRatio(from: OutputSpecV1["fps"], to: OutputSpecV1["fps"]) {
  return { numerator: BigInt(to.numerator) * BigInt(from.denominator), denominator: BigInt(to.denominator) * BigInt(from.numerator) };
}

const artifactBase = {
  id: identity,
  revision: safeFrame,
  digest: sha256Schema,
  dependencies: z.array(creationArtifactRevisionRefSchema),
};
const placeholderSchema = z.object({ schema_version: z.literal(1), kind: z.literal("storyboard"), phase_id: z.string().min(1).max(128) }).strict();
const artifactSchema = z.discriminatedUnion("kind", [
  z.object({ ...artifactBase, kind: z.literal("text"), content: z.string() }).strict(),
  z.object({ ...artifactBase, kind: z.literal("image"), content: artifactRefSchema, placeholder: placeholderSchema.optional() }).strict(),
  z.object({ ...artifactBase, kind: z.literal("video"), content: artifactRefSchema, placeholder: placeholderSchema.optional() }).strict(),
  z.object({ ...artifactBase, kind: z.literal("audio"), content: artifactRefSchema }).strict(),
]);
const clipFields = {
  id: identity,
  artifact: creationArtifactRevisionRefSchema,
  start_frame: safeFrame,
  duration_frames: positiveFrame,
  source_in_frame: safeFrame,
};
export const creationAudioTrackSchema = z.object({
  id: identity,
  role: z.enum(["narration", "dialogue", "music", "source", "effect"]),
  locked: z.boolean(),
  clips: z.array(z.object({ ...clipFields, ...creationAudioEnvelopeFields, sample_timing:z.object({sample_rate:z.literal(48000),start_sample:safeFrame,duration_samples:positiveFrame,source_in_sample:safeFrame}).strict().optional(), dialogue_binding: z.object({schema_version:z.literal(1),utterance_id:identity,role_id:identity,binding_digest:sha256Schema}).strict().optional(), narration_binding: z.object({schema_version:z.literal(1),shot_id:identity,parts:z.array(z.string().min(1).max(20000)).min(1).max(5)}).strict().optional() }).strict()),
  ducking: creationAudioDuckingSchema.optional(),
}).strict();
export type CreationAudioTrack = z.infer<typeof creationAudioTrackSchema>;
export const creationShotRecipeSchema = z.object({
  schema_version: z.literal(1), bundle: templateBundleRefSchema, parameters: z.record(z.string(), z.string()),
  policy: z.literal("caption-recipe-v1"), layout: styleLayoutRecipeSchema, overrides: styleRuleOverridesSchema,
  title: z.string().max(20000).optional(), caption: z.string().max(20000).optional(),
}).strict();
export const creationShotNarrationSchema=z.object({schema_version:z.literal(1),parts:z.array(z.string().min(1).max(20000)).max(5)}).strict();
export const dialogueCaptionsSchema=z.object({schema_version:z.literal(1),cues:z.array(z.object({utterance_id:productionIdSchema,text:z.string().max(20000),start_frame:safeFrame,duration_frames:positiveFrame,text_source:z.enum(["screenplay","custom"]),timing_source:z.enum(["clock","custom"])}).strict()).max(64)}).strict().superRefine((value,ctx)=>{
 if(new Set(value.cues.map(cue=>cue.utterance_id)).size!==value.cues.length||value.cues.some((cue,index)=>!Number.isSafeInteger(cue.start_frame+cue.duration_frames)||index>0&&value.cues[index-1]!.start_frame+value.cues[index-1]!.duration_frames>cue.start_frame))ctx.addIssue({code:"custom",message:"dialogue_caption_identity_or_timing_conflict"});
});
export type DialogueCaptionsV1=z.infer<typeof dialogueCaptionsSchema>;
const shotSchema = z.object({
  performance:shotPerformanceSchema.optional(),
  dialogue_captions:dialogueCaptionsSchema.optional(),
  narration: creationShotNarrationSchema.optional(),
  continuity: creationShotContinuitySchema.optional(),
  recipe: creationShotRecipeSchema.optional(),
  overlays: shotOverlaysSchema.optional(),
  id: identity,
  intent: z.string(),
  duration_frames: positiveFrame,
  candidates: z.array(creationArtifactRevisionRefSchema),
  selected_visual: creationArtifactRevisionRefSchema.optional(),
  caption: z.string().optional(),
  caption_timing: creationCaptionTimingSchema.optional(),
  visual_requirement: creationVisualRequirementSchema.optional(),
  visual_motion: creationVisualMotionSchema.optional(),
  locked: z.object({
    visual: z.boolean(),
    duration: z.boolean(),
    caption: z.boolean(),
  }).strict(),
}).strict();
export const creationResourceBindingsSchema=z.array(z.object({ref:resourceRevisionRefSchema,target_shot_id:identity.optional(),dependencies:z.array(resourceRevisionRefSchema).max(64).optional()}).strict());
export const creationCommonBriefSchema=z.object({title:z.string(),objective:z.string(),language:z.string().min(1)}).strict();
export const creationCommonWorkSchema=z.object({schema_version:z.literal(2),id:identity,revision:safeFrame,brief:creationCommonBriefSchema,artifacts:z.array(artifactSchema),resource_bindings:creationResourceBindingsSchema,style_selection:styleSelectionSchema.optional()}).strict();
const documentShape=creationCommonWorkSchema.extend({
 work_kind:z.literal("video"),continuity:creationContinuitySchema.optional(),production:episodeProductionSchema.optional(),
 brief:creationCommonBriefSchema.extend({output:outputSpecSchema}).strict(),shots:z.array(shotSchema),
 delivery_fps:deliveryFpsSchema.optional().describe("Frame rate of the rendered preview and export. Keep the authored timeline and audio clock unchanged."),
 timeline:z.object({clips:z.array(z.object({...clipFields,shot_id:identity}).strict()),transitions:z.array(creationTransitionSchema).optional()}).strict(),
 audio_tracks:z.array(creationAudioTrackSchema),
}).strict();

function refKey(ref: CreationArtifactRevisionRef): string {
  return JSON.stringify([ref.id, ref.revision]);
}

/** Fixed host validation facts that can be shared without rejected document values. */
export const creationDocumentConstraintSchema = z.enum([
  "visual_motion_requires_selected_visual",
  "visual_motion_media_kind_mismatch",
  "required_motion_requires_moving_strategy",
  "image_pan_zoom_requires_two_frames",
  "caption_timing_requires_caption_within_shot",
  "overlay_timing_outside_shot",
  "shot_id_duplicate", "artifact_revision_duplicate", "visual_clip_id_duplicate", "audio_track_id_duplicate", "audio_clip_id_duplicate",
  "artifact_reference_unresolved", "artifact_reference_media_kind_mismatch", "artifact_content_mismatch", "artifact_dependency_cycle",
  "continuity_visual_pin_id_duplicate", "continuity_voice_pin_id_duplicate", "shot_continuity_input_duplicate", "shot_continuity_role_duplicate",
  "continuity_visual_pin_unresolved", "continuity_voice_pin_unresolved", "candidate_duplicate", "selected_visual_requires_candidate",
  "continuity_requirement_id_duplicate", "continuity_requirement_shot_duplicate", "continuity_requirement_input_duplicate",
  "continuity_declaration_required", "continuity_not_ready",
  "continuity_preparation_requires_pending_inputs", "continuity_preparation_subject_duplicate",
  "clip_output_range_invalid", "clip_source_range_unsafe", "visual_clip_shot_unresolved", "visual_clip_requires_selected_visual",
  "visual_clip_order_invalid", "shot_clip_duration_mismatch", "transition_id_duplicate", "transition_boundary_duplicate",
  "transition_requires_adjacent_clips", "transition_window_out_of_bounds", "transition_window_unsafe", "transition_windows_overlap",
  "dialogue_binding_requires_dialogue_track", "audio_sample_timing_invalid", "narration_binding_requires_narration_shot", "audio_fades_overlap",
  "audio_envelope_range_or_order_invalid", "audio_clip_order_invalid", "ducking_source_duplicate", "ducking_source_invalid",
  "ducking_range_invalid", "ducking_dependency_cycle", "resource_binding_target_unresolved", "nonvideo_resource_binding_target_forbidden",
  "output_fps_out_of_range", "output_frame_limit_unsafe", "image_crop_out_of_bounds",
  "document_changes_required", "dialogue_caption_authority_conflict", "dialogue_caption_identity_or_timing_conflict",
]);

export const videoCreationDocumentSchema = documentShape.superRefine((doc, ctx) => {
  const issue = (message: string, path?: (string | number)[], constraint?: z.infer<typeof creationDocumentConstraintSchema>) =>
    ctx.addIssue({ code: "custom", message, ...(path ? { path } : {}), ...(constraint ? { params: { constraint } } : {}) });
  if (doc.delivery_fps) {
    const output = doc.brief.output;
    const { numerator, denominator } = deliveryFrameRatio(output.fps, doc.delivery_fps);
    const limit = BigInt(output.duration_frames) + BigInt(output.duration_tolerance_frames);
    if (limit * numerator > BigInt(Number.MAX_SAFE_INTEGER) * denominator) {
      issue("Delivery frame limit must be safe", ["delivery_fps"], "output_frame_limit_unsafe");
    }
  }
  const unique = (ids: string[], label: string, constraint: z.infer<typeof creationDocumentConstraintSchema>, path: (index: number) => (string | number)[]) => {
    const seen = new Set<string>();
    ids.forEach((id, index) => { if (seen.has(id)) issue(`Duplicate ${label} identity`, path(index), constraint); seen.add(id); });
  };
  unique(doc.shots.map((s) => s.id), "shot", "shot_id_duplicate", i => ["shots", i, "id"]);
  unique(doc.artifacts.map(refKey), "artifact revision", "artifact_revision_duplicate", i => ["artifacts", i, "revision"]);
  unique(doc.timeline.clips.map((c) => c.id), "visual clip", "visual_clip_id_duplicate", i => ["timeline", "clips", i, "id"]);
  unique(doc.audio_tracks.map((t) => t.id), "audio track", "audio_track_id_duplicate", i => ["audio_tracks", i, "id"]);
  const audioClips = doc.audio_tracks.flatMap((track, trackIndex) => track.clips.map((clip, clipIndex) => ({ clip, path: ["audio_tracks", trackIndex, "clips", clipIndex, "id"] })));
  unique(audioClips.map(({ clip }) => clip.id), "audio clip", "audio_clip_id_duplicate", i => audioClips[i]!.path);
  const artifacts = new Map(doc.artifacts.map((a) => [refKey(a), a]));
  const artifactIndices = new Map(doc.artifacts.map((a, index) => [refKey(a), index]));
  const shots = new Map(doc.shots.map((s) => [s.id, s]));
  const resolve = (ref: CreationArtifactRevisionRef, path: (string | number)[], kinds?: readonly string[]) => {
    const artifact = artifacts.get(refKey(ref));
    if (!artifact || (kinds && !kinds.includes(artifact.kind))) {
      issue("Unresolved artifact revision or incorrect media kind", path, artifact ? "artifact_reference_media_kind_mismatch" : "artifact_reference_unresolved");
    }
  };
  if(doc.continuity){
    const requirements=doc.continuity.requirements??[];
    unique(requirements.map(row=>row.id),"continuity requirement","continuity_requirement_id_duplicate",i=>["continuity","requirements",i,"id"]);
    for(const [index,requirement]of requirements.entries()){
      unique(requirement.shot_ids,"continuity requirement shot","continuity_requirement_shot_duplicate",i=>["continuity","requirements",index,"shot_ids",i]);
      unique(requirement.visual_inputs.map(row=>`${row.pin_id}:${row.role}`),"continuity requirement input","continuity_requirement_input_duplicate",i=>["continuity","requirements",index,"visual_inputs",i]);
      if(requirement.preparation&&requirement.visual_inputs.length)issue("Native preparation requires pending visual inputs",["continuity","requirements",index,"preparation"],"continuity_preparation_requires_pending_inputs");
      unique(requirement.preparation?.subject_ids??[],"continuity preparation subject","continuity_preparation_subject_duplicate",i=>["continuity","requirements",index,"preparation","subject_ids",i]);
    }
    unique(doc.continuity.visual_pins.map(pin=>pin.id),"visual continuity pin", "continuity_visual_pin_id_duplicate", i => ["continuity", "visual_pins", i, "id"]);
    unique(doc.continuity.voice_pins.map(pin=>pin.id),"voice continuity pin", "continuity_voice_pin_id_duplicate", i => ["continuity", "voice_pins", i, "id"]);
    for(const [i, pin] of doc.continuity.visual_pins.entries())resolve(pin.artifact,["continuity", "visual_pins", i, "artifact"],["image"]);
    for(const [i, pin] of doc.continuity.voice_pins.entries())if(pin.reference_audio)resolve(pin.reference_audio,["continuity", "voice_pins", i, "reference_audio"],["audio"]);
  }
  for(const [shotIndex, shot] of doc.shots.entries())if(shot.continuity){
    const path = ["shots", shotIndex, "continuity"];
    unique(shot.continuity.visuals.map(value=>`${value.pin_id}:${value.role}`),"shot continuity input", "shot_continuity_input_duplicate", i => [...path, "visuals", i]);
    for(const role of ["first_frame","last_frame"])if(shot.continuity.visuals.filter(value=>value.role===role).length>1)issue("Duplicate singular continuity role", [...path, "visuals", shot.continuity.visuals.findIndex((value, i, values) => value.role === role && values.slice(0, i).some(previous => previous.role === role)), "role"], "shot_continuity_role_duplicate");
    for(const [i, ref] of shot.continuity.visuals.entries())if(!doc.continuity?.visual_pins.some(pin=>pin.id===ref.pin_id))issue("Unresolved visual continuity pin", [...path, "visuals", i, "pin_id"], "continuity_visual_pin_unresolved");
    if(shot.continuity.voice_pin_id&&!doc.continuity?.voice_pins.some(pin=>pin.id===shot.continuity!.voice_pin_id))issue("Unresolved voice continuity pin", [...path, "voice_pin_id"], "continuity_voice_pin_unresolved");
  }
  for (const [artifactIndex, artifact] of doc.artifacts.entries()) {
    for (const [depIndex, dep] of artifact.dependencies.entries()) {
      resolve(dep, ["artifacts", artifactIndex, "dependencies", depIndex]);
    }
    if (
      artifact.kind !== "text" &&
      (artifact.content.kind !== artifact.kind || artifact.content.digest !== artifact.digest)
    ) {
      issue("Media content must match revision kind and digest", ["artifacts", artifactIndex, "content"], "artifact_content_mismatch");
    }
  }
  // Iterative graph traversal avoids call-stack limits on long valid dependency chains.
  const state = new Map<string, number>();
  for (const root of artifacts.keys()) {
    const stack: { key: string; exit: boolean; path: (string | number)[] }[] = [{ key: root, exit: false, path: ["artifacts", artifactIndices.get(root)!, "dependencies"] }];
    while (stack.length) {
      const current = stack.pop()!;
      if (current.exit) {
        state.set(current.key, 2);
        continue;
      }
      if (state.get(current.key) === 2) {
        continue;
      }
      if (state.get(current.key) === 1) {
        issue("Artifact dependency cycle", current.path, "artifact_dependency_cycle");
        continue;
      }
      state.set(current.key, 1);
      stack.push({ ...current, exit: true });
      for (const [depIndex, dep] of (artifacts.get(current.key)?.dependencies ?? []).entries()) {
        stack.push({ key: refKey(dep), exit: false, path: ["artifacts", artifactIndices.get(current.key)!, "dependencies", depIndex] });
      }
    }
  }
  for (const [shotIndex, shot] of doc.shots.entries()) {
    unique(shot.candidates.map(refKey), "candidate", "candidate_duplicate", i => ["shots", shotIndex, "candidates", i]);
    for (const [overlayIndex, cue] of (shot.overlays ?? []).entries()) {
      if (cue.start_frame > shot.duration_frames - cue.duration_frames) {
        issue(`Overlay timing outside shot: ${shot.id}`, ["shots", shotIndex, "overlays", overlayIndex], "overlay_timing_outside_shot");
      }
    }
    if (shot.caption_timing && (shot.caption === undefined ||
        !Number.isSafeInteger(shot.caption_timing.start_frame + shot.caption_timing.duration_frames) ||
        shot.caption_timing.start_frame + shot.caption_timing.duration_frames > shot.duration_frames)) {
      issue(`Caption timing outside shot or without caption: ${shot.id}`, ["shots", shotIndex, "caption_timing"], "caption_timing_requires_caption_within_shot");
    }
    if(shot.performance){
      if(!shot.dialogue_captions||shot.caption!==undefined||shot.caption_timing!==undefined||shot.recipe?.caption!==undefined)issue("V2 performance requires exclusive dialogue captions",["shots",shotIndex,"dialogue_captions"],"dialogue_caption_authority_conflict");
      if(shot.performance.shot_id!==shot.id||shot.dialogue_captions&&(shot.dialogue_captions.cues.length!==shot.performance.dialogue_cues.length||shot.dialogue_captions.cues.some((cue,index)=>cue.utterance_id!==shot.performance!.dialogue_cues[index]?.utterance_id||cue.start_frame+cue.duration_frames>shot.duration_frames)))issue("Dialogue captions must match ordered cues within the shot",["shots",shotIndex,"dialogue_captions"],"dialogue_caption_identity_or_timing_conflict");
    }else if(shot.dialogue_captions)issue("Dialogue captions require V2 performance",["shots",shotIndex,"dialogue_captions"],"dialogue_caption_authority_conflict");
    const motion = shot.visual_motion;
    const kind = shot.selected_visual && artifacts.get(refKey(shot.selected_visual))?.kind;
    if (motion && ((motion.kind === "native_video" && kind !== "video") ||
        ((motion.kind === "still" || motion.kind === "image_pan_zoom") && kind !== "image"))) {
      issue(`Visual motion method requires matching selected media: ${shot.id}`, ["shots", shotIndex, "visual_motion"],
        shot.selected_visual ? "visual_motion_media_kind_mismatch" : "visual_motion_requires_selected_visual");
    }
    const movingPan = motion?.kind === "image_pan_zoom" &&
      (motion.from.center_x !== motion.to.center_x || motion.from.center_y !== motion.to.center_y || motion.from.zoom !== motion.to.zoom);
    if (motion?.kind === "image_pan_zoom" && shot.duration_frames < 2) issue(`Pan/zoom needs at least two frames: ${shot.id}`, ["shots", shotIndex, "duration_frames"], "image_pan_zoom_requires_two_frames");
    if (shot.visual_requirement?.motion === "required" && shot.selected_visual &&
        motion?.kind !== "native_video" && !movingPan) {
      issue(`Required motion needs an explicit moving strategy: ${shot.id}`, ["shots", shotIndex, "visual_motion"], "required_motion_requires_moving_strategy");
    }
    shot.candidates.forEach((ref, i) => resolve(ref, ["shots", shotIndex, "candidates", i], ["image", "video"]));
    if (shot.selected_visual) {
      resolve(shot.selected_visual, ["shots", shotIndex, "selected_visual"], ["image", "video"]);
      if (!shot.candidates.some((ref) => refKey(ref) === refKey(shot.selected_visual!))) {
        issue("Selected visual must be a candidate", ["shots", shotIndex, "selected_visual"], "selected_visual_requires_candidate");
      }
    }
  }
  const limit = doc.brief.output.duration_frames + doc.brief.output.duration_tolerance_frames;
  const checkRange = (
    clip: z.infer<typeof documentShape>["timeline"]["clips"][number] |
      z.infer<typeof documentShape>["audio_tracks"][number]["clips"][number],
    path: (string | number)[],
  ) => {
    if (
      !Number.isSafeInteger(clip.start_frame + clip.duration_frames) ||
      clip.start_frame + clip.duration_frames > limit
    ) {
      issue("Clip overruns output frame limit", [...path, "duration_frames"], "clip_output_range_invalid");
    }
    if (!Number.isSafeInteger(clip.source_in_frame + clip.duration_frames)) {
      issue("Source frame range must be safe", [...path, "source_in_frame"], "clip_source_range_unsafe");
    }
  };
  let previousEnd = 0;
  let previousShotIndex = -1;
  const durations = new Map<string, number>();
  for (const [clipIndex, clip] of doc.timeline.clips.entries()) {
    const path = ["timeline", "clips", clipIndex];
    resolve(clip.artifact, [...path, "artifact"], ["image", "video"]);
    checkRange(clip, path);
    const shot = shots.get(clip.shot_id);
    if (!shot) {
      issue("Clip references absent shot", [...path, "shot_id"], "visual_clip_shot_unresolved");
    } else if (!shot.selected_visual || refKey(shot.selected_visual) !== refKey(clip.artifact)) {
      issue("Clip must use shot selected visual", [...path, "artifact"], "visual_clip_requires_selected_visual");
    }
    const shotIndex = doc.shots.findIndex((s) => s.id === clip.shot_id);
    if (clip.start_frame < previousEnd || shotIndex < previousShotIndex) {
      issue("Visual clips must follow time and shot order without overlap", [...path, "start_frame"], "visual_clip_order_invalid");
    }
    previousEnd = clip.start_frame + clip.duration_frames;
    previousShotIndex = shotIndex;
    durations.set(clip.shot_id, (durations.get(clip.shot_id) ?? 0) + clip.duration_frames);
  }
  for (const [id, duration] of durations) {
    if (!Number.isSafeInteger(duration) || duration !== shots.get(id)?.duration_frames) {
      const shotIndex = doc.shots.findIndex(shot => shot.id === id);
      issue("Shot and visual clip durations must agree", shotIndex >= 0 ? ["shots", shotIndex, "duration_frames"] : ["timeline", "clips", doc.timeline.clips.findIndex(clip => clip.shot_id === id), "duration_frames"], "shot_clip_duration_mismatch");
    }
  }
  const transitions = doc.timeline.transitions ?? [];
  unique(transitions.map(t => t.id), "transition", "transition_id_duplicate", i => ["timeline", "transitions", i, "id"]);
  unique(transitions.map(t => JSON.stringify([t.left_clip_id, t.right_clip_id])), "transition boundary", "transition_boundary_duplicate", i => ["timeline", "transitions", i]);
  const windows: { id: string; index: number; start_frame: number; end_frame: number }[] = [];
  for (const [transitionIndex, transition] of transitions.entries()) {
    const path = ["timeline", "transitions", transitionIndex];
    const index = doc.timeline.clips.findIndex(clip => clip.id === transition.left_clip_id);
    const left = doc.timeline.clips[index];
    const right = doc.timeline.clips[index + 1];
    if (!left || !right || right.id !== transition.right_clip_id || left.start_frame + left.duration_frames !== right.start_frame) {
      issue(`Transition requires adjacent touching clips: ${transition.id}`, path, "transition_requires_adjacent_clips");
      continue;
    }
    try {
      const window = creationTransitionWindow(transition, right.start_frame);
      if (window.start_frame < left.start_frame || window.end_frame > right.start_frame + right.duration_frames) {
        issue(`Transition window outside neighboring cores: ${transition.id}`, [...path, "duration_frames"], "transition_window_out_of_bounds");
      }
      if (transition.kind === "crossfade") windows.push({ id: transition.id, index: transitionIndex, ...window });
    } catch {
      issue(`Unsafe transition window: ${transition.id}`, [...path, "duration_frames"], "transition_window_unsafe");
    }
  }
  windows.sort((a, b) => a.start_frame - b.start_frame);
  for (let i = 1; i < windows.length; i++) {
    if (windows[i]!.start_frame < windows[i - 1]!.end_frame) issue(`Overlapping transitions: ${windows[i - 1]!.id}, ${windows[i]!.id}`, ["timeline", "transitions", windows[i]!.index, "duration_frames"], "transition_windows_overlap");
  }
  const tracks = new Map(doc.audio_tracks.map(track => [track.id, track]));
  const trackIndices = new Map(doc.audio_tracks.map((track, index) => [track.id, index]));
  for (const [trackIndex, track] of doc.audio_tracks.entries()) {
    const trackPath = ["audio_tracks", trackIndex];
    let start = -1;
    for (const [clipIndex, clip] of track.clips.entries()) {
      const path = [...trackPath, "clips", clipIndex];
      if (clip.dialogue_binding && (track.role!=="dialogue" || clip.narration_binding)) issue(`Dialogue binding requires an exclusive dialogue track: ${clip.id}`, [...path, "dialogue_binding"], "dialogue_binding_requires_dialogue_track");
      if(clip.sample_timing){
        const timing=clip.sample_timing,fps=doc.brief.output.fps,denominator=48000n*BigInt(fps.denominator),frameFloor=(samples:number)=>Number(BigInt(samples)*BigInt(fps.numerator)/denominator),frameCeil=(samples:number)=>Number(BigInt(samples-1)*BigInt(fps.numerator)/denominator)+1,end=timing.start_sample+timing.duration_samples;
        if(!Number.isSafeInteger(end)||!clip.dialogue_binding||track.role!=="dialogue"||clip.source_in_frame!==0||timing.source_in_sample!==0||frameFloor(timing.start_sample)!==clip.start_frame||frameCeil(end)!==clip.start_frame+clip.duration_frames||(clip.fade_in_frames??0)!==0||(clip.fade_out_frames??0)!==0||clip.gain_envelope?.length)issue(`Exact audio timing requires matching canonical dialogue coverage: ${clip.id}`,[...path,"sample_timing"],"audio_sample_timing_invalid");
      }
      if (clip.narration_binding && (track.role!=="narration" || !shots.has(clip.narration_binding.shot_id))) issue(`Narration binding requires an original shot and narration track: ${clip.id}`, [...path, "narration_binding"], "narration_binding_requires_narration_shot");
      resolve(clip.artifact, [...path, "artifact"], ["audio", "video"]);
      checkRange(clip, path);
      if ((clip.fade_in_frames ?? 0) + (clip.fade_out_frames ?? 0) > clip.duration_frames) issue(`Audio fades overlap: ${clip.id}`, [...path, "fade_out_frames"], "audio_fades_overlap");
      let pointFrame = -1;
      for (const [pointIndex, point] of (clip.gain_envelope ?? []).entries()) {
        if (point.frame <= pointFrame || point.frame > clip.duration_frames) issue(`Invalid audio envelope range/order: ${clip.id}`, [...path, "gain_envelope", pointIndex, "frame"], "audio_envelope_range_or_order_invalid");
        pointFrame = point.frame;
      }
      if (clip.start_frame < start) {
        issue("Audio clips must be ordered", [...path, "start_frame"], "audio_clip_order_invalid");
      }
      start = clip.start_frame;
    }
    if (track.ducking) {
      const duck = track.ducking;
      unique(duck.source_track_ids, `ducking source for ${track.id}`, "ducking_source_duplicate", i => [...trackPath, "ducking", "source_track_ids", i]);
      for (const [sourceIndex, id] of duck.source_track_ids.entries()) {
        if (id === track.id || !["narration", "dialogue", "source"].includes(tracks.get(id)?.role ?? "")) issue(`Invalid dialogue ducking source: ${track.id}, ${id}`, [...trackPath, "ducking", "source_track_ids", sourceIndex], "ducking_source_invalid");
      }
      let previousEnd = -1;
      for (const [rangeIndex, range] of duck.ranges.entries()) {
        const end = range.start_frame + range.duration_frames;
        const overlaps = (clip: { start_frame: number; duration_frames: number }) => clip.start_frame < end && clip.start_frame + clip.duration_frames > range.start_frame;
        if (!Number.isSafeInteger(end) || end > limit || range.start_frame < previousEnd ||
            duck.attack_frames + duck.release_frames > range.duration_frames || !track.clips.some(overlaps) ||
            !duck.source_track_ids.some(id => tracks.get(id)?.clips.some(overlaps))) issue(`Invalid ducking range: ${track.id}`, [...trackPath, "ducking", "ranges", rangeIndex], "ducking_range_invalid");
        previousEnd = end;
      }
    }
  }
  // Validate ducking as a separate dependency graph, with iterative traversal for untrusted depth.
  const duckState = new Map<string, number>();
  for (const root of tracks.keys()) {
    const pending = [{ id: root, exit: false, path: ["audio_tracks", trackIndices.get(root)!, "ducking", "source_track_ids"] }];
    while (pending.length) {
      const item = pending.pop()!;
      if (item.exit) { duckState.set(item.id, 2); continue; }
      if (duckState.get(item.id) === 2) continue;
      if (duckState.get(item.id) === 1) { issue(`Ducking dependency cycle: ${item.id}`, item.path, "ducking_dependency_cycle"); continue; }
      duckState.set(item.id, 1);
      pending.push({ ...item, exit: true });
      for (const [sourceIndex, id] of (tracks.get(item.id)?.ducking?.source_track_ids ?? []).entries()) pending.push({ id, exit: false, path: ["audio_tracks", trackIndices.get(item.id)!, "ducking", "source_track_ids", sourceIndex] });
    }
  }
  for (const [bindingIndex, binding] of doc.resource_bindings.entries()) {
    if (binding.target_shot_id && !shots.has(binding.target_shot_id)) {
      issue("Resource references absent shot", ["resource_bindings", bindingIndex, "target_shot_id"], "resource_binding_target_unresolved");
    }
  }
});
export type VideoCreationDocumentV2=z.infer<typeof videoCreationDocumentSchema>;

/** Keep a constant delivery clock while covering the entire authored video and audio interval. */
export function creationDeliveryOutput(document: Pick<VideoCreationDocumentV2, "delivery_fps"> & {brief:Pick<VideoCreationDocumentV2["brief"],"output">}): OutputSpecV1 {
  const authored = document.brief.output;
  const fps = document.delivery_fps;
  if (!fps) return authored;
  const { numerator, denominator } = deliveryFrameRatio(authored.fps, fps);
  if (numerator === denominator) return authored;
  const frames = (value: number) => Number((BigInt(value) * numerator + denominator - 1n) / denominator);
  const duration_frames = frames(authored.duration_frames);
  const duration_tolerance_frames = frames(authored.duration_frames + authored.duration_tolerance_frames) - duration_frames;
  return outputSpecSchema.parse({ ...authored, fps, duration_frames, duration_tolerance_frames });
}
function commonArtifactIssues(doc:z.infer<typeof creationCommonWorkSchema>,ctx:z.RefinementCtx){
 const keys=new Set<string>(),states=new Map<string,number>(),byKey=new Map(doc.artifacts.map(artifact=>[refKey(artifact),artifact]));
 const indices = new Map(doc.artifacts.map((artifact, index) => [refKey(artifact), index]));
 const issue=(path:(string|number)[],constraint:z.infer<typeof creationDocumentConstraintSchema>)=>ctx.addIssue({code:"custom",message:"creation_common_artifact_invalid",path,params:{constraint}});
 for(const [index,artifact] of doc.artifacts.entries()){
   const key=refKey(artifact);
   if(keys.has(key))issue(["artifacts",index,"revision"],"artifact_revision_duplicate");
   keys.add(key);
   if(artifact.kind!=="text"&&(artifact.content.kind!==artifact.kind||artifact.content.digest!==artifact.digest))issue(["artifacts",index,"content"],"artifact_content_mismatch");
   for(const [depIndex,dep] of artifact.dependencies.entries())if(!byKey.has(refKey(dep)))issue(["artifacts",index,"dependencies",depIndex],"artifact_reference_unresolved");
 }
 for(const root of keys){
   const stack:{key:string;exit:boolean;path:(string|number)[]}[]=[{key:root,exit:false,path:["artifacts",indices.get(root)!,"dependencies"]}];
   while(stack.length){
     const current=stack.pop()!;
     if(current.exit){states.set(current.key,2);continue;}
     if(states.get(current.key)===2)continue;
     if(states.get(current.key)===1){issue(current.path,"artifact_dependency_cycle");continue;}
     states.set(current.key,1);stack.push({...current,exit:true});
     for(const [depIndex,dep] of (byKey.get(current.key)?.dependencies??[]).entries())stack.push({key:refKey(dep),exit:false,path:["artifacts",indices.get(current.key)!,"dependencies",depIndex]});
   }
 }
 for(const [index,binding] of doc.resource_bindings.entries())if(binding.target_shot_id!==undefined)ctx.addIssue({code:"custom",message:"nonvideo_work_has_no_shot_target",path:["resource_bindings",index,"target_shot_id"],params:{constraint:"nonvideo_resource_binding_target_forbidden"}});
}
export const assetPreparationDocumentSchema=creationCommonWorkSchema.extend({work_kind:z.literal("asset_preparation"),preparation:assetPreparationPlanSchema.optional(),packages:z.array(resourceRefSchema).max(64)}).strict().superRefine(commonArtifactIssues);
export const seriesCreationDocumentSchema=creationCommonWorkSchema.extend({work_kind:z.literal("series"),series:z.object({manifest:resourceRefSchema.optional(),plan:resourceRefSchema.optional(),run:resourceRefSchema.optional(),delivery:resourceRefSchema.optional()}).strict()}).strict().superRefine(commonArtifactIssues);
export const creationDocumentSchema=z.discriminatedUnion("work_kind",[videoCreationDocumentSchema,assetPreparationDocumentSchema,seriesCreationDocumentSchema]);
export type AssetPreparationDocumentV2=z.infer<typeof assetPreparationDocumentSchema>;
export type SeriesCreationDocumentV2=z.infer<typeof seriesCreationDocumentSchema>;
export type CreationDocumentV2=z.infer<typeof creationDocumentSchema>;
export function creationApplicableStages(kind:CreationDocumentV2["work_kind"]):readonly ("brief"|"research"|"script"|"storyboard"|"assets"|"rough_cut"|"final")[]{return kind==="asset_preparation"?["brief","storyboard","final"]:["brief","research","script","storyboard","assets","rough_cut","final"];}


/** Derived source metadata; authority and immutable snapshot verification remain with their original owners. */
export const creationSourceLinkViewSchema=z.object({adoption_id:z.string().regex(/^adoption_[a-f0-9]{26}$/u),path:z.string().min(1).max(4096),original_path:z.string().max(4096).optional(),status:z.enum(["not-refreshed","unchanged","changed","missing","unresolved","permission-revoked","snapshot-unavailable"]),refresh_revision:z.number().int().safe().min(0),checked_at:z.iso.datetime({offset:true}).optional(),affected_shots:z.array(z.string().min(1).max(128)).max(256),artifact:artifactRefSchema.optional(),snapshot_status:z.enum(["retained","unavailable"])}).strict();
export type CreationSourceLinkView=z.infer<typeof creationSourceLinkViewSchema>;

/** A locked spoken-audio clip protects each shot whose authored interval it overlaps. */
export function lockedNarrationShotIds(document:VideoCreationDocumentV2):readonly string[]{
 return document.timeline.clips.filter(shot=>document.audio_tracks.some(track=>["narration","dialogue"].includes(track.role)&&track.locked&&track.clips.some(audio=>audio.start_frame<shot.start_frame+shot.duration_frames&&shot.start_frame<audio.start_frame+audio.duration_frames))).map(clip=>clip.shot_id);
}

/** Explicit boundary for consumers whose contract is a video timeline. */
export function requireVideoCreationDocument(document:CreationDocumentV2|undefined):VideoCreationDocumentV2 {
 if(!document||document.work_kind!=="video")throw Error("video_creation_document_required");return document;
}

/** Brief titles label the work. Only an explicit recipe title is visible copy. */
export function creationVisibleTitle(shot:VideoCreationDocumentV2["shots"][number]):string|null {
 return shot.recipe?.title||null;
}
