import {assetPreparationPlanSchema} from "./production-assets.js";
import {episodeProductionSchema,shotPerformanceSchema} from "./episode-production.js";
import {resourceRefSchema} from "./media-ref.js";
import { z } from "zod";
import { styleSelectionSchema } from "./style-assets.js";
import { styleLayoutRecipeSchema, styleRuleOverridesSchema } from "./style-profile.js";
import { templateBundleRefSchema } from "./media-ref.js";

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
export const creationContinuitySchema=z.object({
 schema_version:z.literal(1),
 visual_pins:z.array(z.object({id:continuityId,kind:z.enum(["character","scene","reference"]),artifact:creationArtifactRevisionRefSchema,locked:z.boolean()}).strict()).max(64),
 voice_pins:z.array(z.object({id:continuityId,selection:z.object({provider_id:z.string().min(1).max(128),profile_id:z.string().min(1).max(128),model_id:z.string().min(1).max(256),workflow_id:z.string().min(1).max(128).optional()}).strict(),voice_id:z.string().min(1).max(256),speed:z.number().finite().min(0.5).max(2),reference_audio:creationArtifactRevisionRefSchema.optional(),locked:z.boolean()}).strict()).max(16),
}).strict();
export const creationShotContinuitySchema=z.object({visuals:z.array(z.object({pin_id:continuityId,role:z.enum(["reference_image","first_frame","last_frame"])}).strict()).max(16),voice_pin_id:continuityId.optional()}).strict();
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
    "Frame rate must be between 1 and 120",
  ),
  duration_frames: positiveFrame,
  duration_tolerance_frames: safeFrame,
}).strict().refine(
  (value) => Number.isSafeInteger(value.duration_frames + value.duration_tolerance_frames),
  "Output frame limit must be safe",
);
export type OutputSpecV1 = z.infer<typeof outputSpecSchema>;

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
  clips: z.array(z.object({ ...clipFields, ...creationAudioEnvelopeFields, dialogue_binding: z.object({schema_version:z.literal(1),utterance_id:identity,role_id:identity,binding_digest:sha256Schema}).strict().optional(), narration_binding: z.object({schema_version:z.literal(1),shot_id:identity,parts:z.array(z.string().min(1).max(20000)).min(1).max(5)}).strict().optional() }).strict()),
  ducking: creationAudioDuckingSchema.optional(),
}).strict();
export type CreationAudioTrack = z.infer<typeof creationAudioTrackSchema>;
export const creationShotRecipeSchema = z.object({
  schema_version: z.literal(1), bundle: templateBundleRefSchema, parameters: z.record(z.string(), z.string()),
  policy: z.literal("caption-recipe-v1"), layout: styleLayoutRecipeSchema, overrides: styleRuleOverridesSchema,
  title: z.string().max(20000).optional(), caption: z.string().max(20000).optional(),
}).strict();
export const creationShotNarrationSchema=z.object({schema_version:z.literal(1),parts:z.array(z.string().min(1).max(20000)).max(5)}).strict();
const shotSchema = z.object({
  performance:shotPerformanceSchema.optional(),
  narration: creationShotNarrationSchema.optional(),
  continuity: creationShotContinuitySchema.optional(),
  recipe: creationShotRecipeSchema.optional(),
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
]);

export const videoCreationDocumentSchema = documentShape.superRefine((doc, ctx) => {
  const issue = (message: string, path?: (string | number)[], constraint?: z.infer<typeof creationDocumentConstraintSchema>) =>
    ctx.addIssue({ code: "custom", message, ...(path ? { path } : {}), ...(constraint ? { params: { constraint } } : {}) });
  const unique = (ids: string[], label: string) => {
    if (new Set(ids).size !== ids.length) {
      issue(`Duplicate ${label} identity`);
    }
  };
  unique(doc.shots.map((s) => s.id), "shot");
  unique(doc.artifacts.map(refKey), "artifact revision");
  unique(doc.timeline.clips.map((c) => c.id), "visual clip");
  unique(doc.audio_tracks.map((t) => t.id), "audio track");
  unique(doc.audio_tracks.flatMap((t) => t.clips.map((c) => c.id)), "audio clip");
  const artifacts = new Map(doc.artifacts.map((a) => [refKey(a), a]));
  const shots = new Map(doc.shots.map((s) => [s.id, s]));
  const resolve = (ref: CreationArtifactRevisionRef, kinds?: readonly string[]) => {
    const artifact = artifacts.get(refKey(ref));
    if (!artifact || (kinds && !kinds.includes(artifact.kind))) {
      issue("Unresolved artifact revision or incorrect media kind");
    }
  };
  if(doc.continuity){
    unique(doc.continuity.visual_pins.map(pin=>pin.id),"visual continuity pin");unique(doc.continuity.voice_pins.map(pin=>pin.id),"voice continuity pin");
    for(const pin of doc.continuity.visual_pins)resolve(pin.artifact,["image"]);
    for(const pin of doc.continuity.voice_pins)if(pin.reference_audio)resolve(pin.reference_audio,["audio"]);
  }
  for(const shot of doc.shots)if(shot.continuity){
    unique(shot.continuity.visuals.map(value=>`${value.pin_id}:${value.role}`),"shot continuity input");
    for(const role of ["first_frame","last_frame"])if(shot.continuity.visuals.filter(value=>value.role===role).length>1)issue("Duplicate singular continuity role");
    for(const ref of shot.continuity.visuals)if(!doc.continuity?.visual_pins.some(pin=>pin.id===ref.pin_id))issue("Unresolved visual continuity pin");
    if(shot.continuity.voice_pin_id&&!doc.continuity?.voice_pins.some(pin=>pin.id===shot.continuity!.voice_pin_id))issue("Unresolved voice continuity pin");
  }
  for (const artifact of doc.artifacts) {
    for (const dep of artifact.dependencies) {
      resolve(dep);
    }
    if (
      artifact.kind !== "text" &&
      (artifact.content.kind !== artifact.kind || artifact.content.digest !== artifact.digest)
    ) {
      issue("Media content must match revision kind and digest");
    }
  }
  // Iterative graph traversal avoids call-stack limits on long valid dependency chains.
  const state = new Map<string, number>();
  for (const root of artifacts.keys()) {
    const stack: { key: string; exit: boolean }[] = [{ key: root, exit: false }];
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
        issue("Artifact dependency cycle");
        continue;
      }
      state.set(current.key, 1);
      stack.push({ key: current.key, exit: true });
      for (const dep of artifacts.get(current.key)?.dependencies ?? []) {
        stack.push({ key: refKey(dep), exit: false });
      }
    }
  }
  for (const [shotIndex, shot] of doc.shots.entries()) {
    unique(shot.candidates.map(refKey), "candidate");
    if (shot.caption_timing && (shot.caption === undefined ||
        !Number.isSafeInteger(shot.caption_timing.start_frame + shot.caption_timing.duration_frames) ||
        shot.caption_timing.start_frame + shot.caption_timing.duration_frames > shot.duration_frames)) {
      issue(`Caption timing outside shot or without caption: ${shot.id}`, ["shots", shotIndex, "caption_timing"], "caption_timing_requires_caption_within_shot");
    }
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
    shot.candidates.forEach((ref) => resolve(ref, ["image", "video"]));
    if (shot.selected_visual) {
      resolve(shot.selected_visual, ["image", "video"]);
      if (!shot.candidates.some((ref) => refKey(ref) === refKey(shot.selected_visual!))) {
        issue("Selected visual must be a candidate");
      }
    }
  }
  const limit = doc.brief.output.duration_frames + doc.brief.output.duration_tolerance_frames;
  const checkRange = (
    clip: z.infer<typeof documentShape>["timeline"]["clips"][number] |
      z.infer<typeof documentShape>["audio_tracks"][number]["clips"][number],
  ) => {
    if (
      !Number.isSafeInteger(clip.start_frame + clip.duration_frames) ||
      clip.start_frame + clip.duration_frames > limit
    ) {
      issue("Clip overruns output frame limit");
    }
    if (!Number.isSafeInteger(clip.source_in_frame + clip.duration_frames)) {
      issue("Source frame range must be safe");
    }
  };
  let previousEnd = 0;
  let previousShotIndex = -1;
  const durations = new Map<string, number>();
  for (const clip of doc.timeline.clips) {
    resolve(clip.artifact, ["image", "video"]);
    checkRange(clip);
    const shot = shots.get(clip.shot_id);
    if (!shot) {
      issue("Clip references absent shot");
    } else if (!shot.selected_visual || refKey(shot.selected_visual) !== refKey(clip.artifact)) {
      issue("Clip must use shot selected visual");
    }
    const shotIndex = doc.shots.findIndex((s) => s.id === clip.shot_id);
    if (clip.start_frame < previousEnd || shotIndex < previousShotIndex) {
      issue("Visual clips must follow time and shot order without overlap");
    }
    previousEnd = clip.start_frame + clip.duration_frames;
    previousShotIndex = shotIndex;
    durations.set(clip.shot_id, (durations.get(clip.shot_id) ?? 0) + clip.duration_frames);
  }
  for (const [id, duration] of durations) {
    if (!Number.isSafeInteger(duration) || duration !== shots.get(id)?.duration_frames) {
      issue("Shot and visual clip durations must agree");
    }
  }
  const transitions = doc.timeline.transitions ?? [];
  unique(transitions.map(t => t.id), "transition");
  unique(transitions.map(t => JSON.stringify([t.left_clip_id, t.right_clip_id])), "transition boundary");
  const windows: { id: string; start_frame: number; end_frame: number }[] = [];
  for (const transition of transitions) {
    const index = doc.timeline.clips.findIndex(clip => clip.id === transition.left_clip_id);
    const left = doc.timeline.clips[index];
    const right = doc.timeline.clips[index + 1];
    if (!left || !right || right.id !== transition.right_clip_id || left.start_frame + left.duration_frames !== right.start_frame) {
      issue(`Transition requires adjacent touching clips: ${transition.id}`);
      continue;
    }
    try {
      const window = creationTransitionWindow(transition, right.start_frame);
      if (window.start_frame < left.start_frame || window.end_frame > right.start_frame + right.duration_frames) {
        issue(`Transition window outside neighboring cores: ${transition.id}`);
      }
      if (transition.kind === "crossfade") windows.push({ id: transition.id, ...window });
    } catch {
      issue(`Unsafe transition window: ${transition.id}`);
    }
  }
  windows.sort((a, b) => a.start_frame - b.start_frame);
  for (let i = 1; i < windows.length; i++) {
    if (windows[i]!.start_frame < windows[i - 1]!.end_frame) issue(`Overlapping transitions: ${windows[i - 1]!.id}, ${windows[i]!.id}`);
  }
  const tracks = new Map(doc.audio_tracks.map(track => [track.id, track]));
  for (const track of doc.audio_tracks) {
    let start = -1;
    for (const clip of track.clips) {
      if (clip.dialogue_binding && (track.role!=="dialogue" || clip.narration_binding)) issue(`Dialogue binding requires an exclusive dialogue track: ${clip.id}`);
      if (clip.narration_binding && (track.role!=="narration" || !shots.has(clip.narration_binding.shot_id))) issue(`Narration binding requires an original shot and narration track: ${clip.id}`);
      resolve(clip.artifact, ["audio", "video"]);
      checkRange(clip);
      if ((clip.fade_in_frames ?? 0) + (clip.fade_out_frames ?? 0) > clip.duration_frames) issue(`Audio fades overlap: ${clip.id}`);
      let pointFrame = -1;
      for (const point of clip.gain_envelope ?? []) {
        if (point.frame <= pointFrame || point.frame > clip.duration_frames) issue(`Invalid audio envelope range/order: ${clip.id}`);
        pointFrame = point.frame;
      }
      if (clip.start_frame < start) {
        issue("Audio clips must be ordered");
      }
      start = clip.start_frame;
    }
    if (track.ducking) {
      const duck = track.ducking;
      unique(duck.source_track_ids, `ducking source for ${track.id}`);
      for (const id of duck.source_track_ids) {
        if (id === track.id || !["narration", "dialogue", "source"].includes(tracks.get(id)?.role ?? "")) issue(`Invalid dialogue ducking source: ${track.id}, ${id}`);
      }
      let previousEnd = -1;
      for (const range of duck.ranges) {
        const end = range.start_frame + range.duration_frames;
        const overlaps = (clip: { start_frame: number; duration_frames: number }) => clip.start_frame < end && clip.start_frame + clip.duration_frames > range.start_frame;
        if (!Number.isSafeInteger(end) || end > limit || range.start_frame < previousEnd ||
            duck.attack_frames + duck.release_frames > range.duration_frames || !track.clips.some(overlaps) ||
            !duck.source_track_ids.some(id => tracks.get(id)?.clips.some(overlaps))) issue(`Invalid ducking range: ${track.id}`);
        previousEnd = end;
      }
    }
  }
  // Validate ducking as a separate dependency graph, with iterative traversal for untrusted depth.
  const duckState = new Map<string, number>();
  for (const root of tracks.keys()) {
    const pending = [{ id: root, exit: false }];
    while (pending.length) {
      const item = pending.pop()!;
      if (item.exit) { duckState.set(item.id, 2); continue; }
      if (duckState.get(item.id) === 2) continue;
      if (duckState.get(item.id) === 1) { issue(`Ducking dependency cycle: ${item.id}`); continue; }
      duckState.set(item.id, 1);
      pending.push({ id: item.id, exit: true });
      for (const id of tracks.get(item.id)?.ducking?.source_track_ids ?? []) pending.push({ id, exit: false });
    }
  }
  for (const binding of doc.resource_bindings) {
    if (binding.target_shot_id && !shots.has(binding.target_shot_id)) {
      issue("Resource references absent shot");
    }
  }
});
export type VideoCreationDocumentV2=z.infer<typeof videoCreationDocumentSchema>;
function commonArtifactIssues(doc:z.infer<typeof creationCommonWorkSchema>,ctx:z.RefinementCtx){
 const keys=new Set<string>(),states=new Map<string,number>(),byKey=new Map(doc.artifacts.map(artifact=>[refKey(artifact),artifact]));
 const issue=()=>ctx.addIssue({code:"custom",message:"creation_common_artifact_invalid"});
 for(const artifact of doc.artifacts){const key=refKey(artifact);if(keys.has(key))issue();keys.add(key);if(artifact.kind!=="text"&&(artifact.content.kind!==artifact.kind||artifact.content.digest!==artifact.digest))issue();for(const dep of artifact.dependencies)if(!byKey.has(refKey(dep)))issue();}
 for(const root of keys){const stack:{key:string;exit:boolean}[]=[{key:root,exit:false}];while(stack.length){const current=stack.pop()!;if(current.exit){states.set(current.key,2);continue;}if(states.get(current.key)===2)continue;if(states.get(current.key)===1){issue();continue;}states.set(current.key,1);stack.push({key:current.key,exit:true});for(const dep of byKey.get(current.key)?.dependencies??[])stack.push({key:refKey(dep),exit:false});}}
 if(doc.resource_bindings.some(binding=>binding.target_shot_id!==undefined))ctx.addIssue({code:"custom",message:"nonvideo_work_has_no_shot_target"});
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
