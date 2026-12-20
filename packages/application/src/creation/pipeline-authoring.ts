import { compositionClockFits, compositionPlanningLimits } from "./composition-capacity.js";
import { z } from "zod";
import { creationArtifactRevisionRefSchema, artifactRefSchema, creationVisualMotionSchema, creationVisualRequirementSchema, outputSpecSchema, resourceRefSchema, resourceRevisionRefSchema, templateBundleRefSchema, styleSelectionSchema } from "@onepix/domain";
import { capabilitySelectionSchema } from "../capability.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";
export const pipelineShotRecipeSchema = z.object({ bundle: templateBundleRefSchema, parameters: standardSafeJsonRecordSchema }).strict().describe("Use an exact verified bundle from execution_inputs.authoring_recipes and only its advertised parameters. Where that verified recipe supports title/text strings, an explicit empty string suppresses that visible title/caption; omitting title keeps the work title as metadata; omitting text permits narration fallback.");
const sourceAudio = z.object({ gain: z.number().min(0).max(4), locked: z.boolean() }).strict();
export const pipelineShotAnimationSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({ mode: z.literal("provider"), selection: capabilitySelectionSchema, parameters: standardSafeJsonRecordSchema.optional(), reference: z.enum(["source", "previous_tail"]).optional() }).strict(),
]);
const effectTrackSchema = z.object({
  id: z.string().min(1).max(128), locked: z.boolean(),
  clips: z.array(z.object({ id: z.string().min(1).max(128), source: resourceRefSchema, start_frame: z.number().int().nonnegative(), duration_frames: z.number().int().positive(), source_in_frame: z.number().int().nonnegative(), gain: z.number().min(0).max(4) }).strict()).min(1).max(32),
}).strict();
export const pipelineVisualIntentSchema = z.string().min(1).max(20000).refine(value=>value.trim().length>0,"Visual intent must contain scene content");
const nativeSize = z.object({
  width: z.number().int().positive().max(16384),
  height: z.number().int().positive().max(16384),
}).strict();
export const pipelineAuthoredShotSchema = z.object({
  id: z.string().min(1).max(128), visual_kind: z.enum(["image", "video", "graphic"]),
  visual_intent: pipelineVisualIntentSchema.optional().describe("Subject, scene, action and camera intent for this shot; separate from spoken narration and visible text."),
  visual_requirement: creationVisualRequirementSchema.optional(),
  duration_frames: z.number().int().positive().max(3600).optional(), source_in_frame: z.number().int().nonnegative().optional(),
  source_work: creationArtifactRevisionRefSchema.optional(), source: resourceRefSchema.optional(), source_artifact: artifactRefSchema.refine(ref => ref.kind === "video").optional(), selection: capabilitySelectionSchema.optional(), visual_motion: creationVisualMotionSchema.optional(),
  image_size: nativeSize.optional(),
  video_size: nativeSize.optional().describe("Exact native dimensions of a newly generated direct Standard video. The final canvas is authoring.output."),
  animation: pipelineShotAnimationSchema.optional(),
  source_audio: sourceAudio.optional(), recipe: pipelineShotRecipeSchema.optional(),
}).strict().superRefine((shot, ctx) => {
  if(shot.image_size&&(shot.visual_kind!=="image"||shot.source||shot.source_artifact||shot.source_work))ctx.addIssue({code:"custom",message:"Explicit image size requires image generation"});
  if (shot.video_size && (shot.visual_kind !== "video" || shot.source || shot.source_artifact || shot.source_work || shot.selection?.workflow_id || shot.animation)) {
    ctx.addIssue({code:"custom",path:["video_size"],message:"Native video size requires direct video generation"});
  }
  if ([shot.source, shot.source_artifact, shot.source_work, shot.selection].filter(Boolean).length > 1 || shot.source_artifact && shot.visual_kind !== "video" || shot.source && shot.selection || shot.visual_kind === "graphic" && (shot.source || shot.source_work || shot.selection || shot.source_audio) || shot.source_audio && shot.visual_kind !== "video") ctx.addIssue({ code: "custom", message: "Shot must select one actual source strategy" });
  if (shot.animation?.mode === "provider" && (shot.visual_kind !== "video" || shot.selection || shot.source_artifact || shot.source_work)) ctx.addIssue({ code: "custom", message: "Image animation requires a local image strategy and its own model selection" });
  if (shot.visual_motion?.kind === "native_video" && shot.visual_kind !== "video" || shot.visual_motion?.kind === "image_pan_zoom" && shot.visual_kind !== "image" || shot.visual_kind === "video" && shot.visual_motion && shot.visual_motion.kind !== "native_video") ctx.addIssue({ code: "custom", message: "Requested motion must match actual media" });
});
export const pipelineAuthoringSchema = z.object({
  schema_version: z.literal(1), narration: z.boolean(), visual_kind: z.enum(["image", "video", "graphic"]),
  output: outputSpecSchema.optional().describe(`One master supports at most ${compositionPlanningLimits.maxDurationSeconds} seconds and ${compositionPlanningLimits.maxFrames} output frames. Both limits apply at the chosen frame rate.`),
  shots: z.array(pipelineAuthoredShotSchema).min(1).max(64).optional().describe(`One composition supports up to ${compositionPlanningLimits.maxSources} distinct media sources and ${Math.floor(compositionPlanningLimits.maxInputArguments / 8)} distinct audio inputs per local premix pass. Extra inputs are premixed automatically. Count source audio, narration, and effects. Reused trims of the same source share an input.`),
  effect_tracks: z.array(effectTrackSchema).max(8).optional(),
  style: resourceRevisionRefSchema.refine(ref => ref.kind === "style").optional(), recipe: pipelineShotRecipeSchema.optional(),
  style_selection: styleSelectionSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.style && value.style_selection) ctx.addIssue({ code: "custom", path: ["style_selection"], message: "A work has one canonical style selection" });
  if (value.output && !compositionClockFits(value.output.duration_frames, value.output.fps)) ctx.addIssue({ code: "custom", path: ["output", "duration_frames"], message: "Authored output exceeds composition duration or frame capacity" });
  const effects = value.effect_tracks ?? [];
  if (new Set(effects.map(track => track.id)).size !== effects.length || new Set(effects.flatMap(track => track.clips.map(clip => clip.id))).size !== effects.flatMap(track => track.clips).length) ctx.addIssue({ code: "custom", message: "Effect track and clip identities must be unique" });
  if (value.output && effects.some(track => track.clips.some(clip => clip.start_frame + clip.duration_frames > value.output!.duration_frames))) ctx.addIssue({ code: "custom", message: "Effect clip exceeds authored output" });
  if (value.shots && new Set(value.shots.map(shot => shot.id)).size !== value.shots.length) ctx.addIssue({ code: "custom", message: "Shot identities must be stable and unique" });
  if (value.output && value.shots?.every(shot => shot.duration_frames !== undefined) && value.shots.reduce((sum, shot) => sum + shot.duration_frames!, 0) !== value.output.duration_frames) ctx.addIssue({ code: "custom", message: "Authored shot durations must cover the output clock exactly" });
}).describe("Authoring style and style_selection are mutually exclusive, even when their references match. Omit both to inherit the original work's complete style selection. To specify the complete canonical selection explicitly, pass style_selection only and omit style.");
export type PipelineAuthoring = z.infer<typeof pipelineAuthoringSchema>;
export type PipelineAuthoredShot = z.infer<typeof pipelineAuthoredShotSchema>;

/** Optional layout recipe capability; semantic styles and automatic layouts are independent. */
export function pipelineRecipeAvailable(bundle: { readonly id: string; readonly version: string }): boolean {
  return bundle.id === "onepix.1080x1920.video-default" && bundle.version === "1.0.0";
}
