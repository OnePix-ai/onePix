import { artifactRefSchema, deliveryFpsSchema, outputSpecSchema, resourceRefSchema } from "@onepix/domain";
import { z } from "zod";
import { compositionClockFits, compositionPlanningLimits, episodeCutPreviews } from "./composition-capacity.js";

const id = z.string().min(1).max(128).refine(value => value.trim().length > 0);
const frame = z.number().int().min(0).max(compositionPlanningLimits.maxFrames);
const clip = z.object({
  shot_id: id,
  take_id: id.optional(),
  video: z.union([artifactRefSchema.refine(ref => ref.kind === "video"), resourceRefSchema]),
  source_start_frame: frame,
  duration_frames: frame.min(1),
  audio: z.union([
    z.literal("original"), z.literal("mute"),
    z.object({
      source: z.union([artifactRefSchema.refine(ref => ref.kind !== "image"), resourceRefSchema]),
      source_start_frame: frame,
    }).strict(),
  ]).optional(),
  gain_db: z.number().finite().min(-96).max(12).optional(),
}).strict().refine(c => c.audio !== "mute" || c.gain_db === undefined, "Muted clips cannot specify gain");

/** A complete immutable selection, on one output clock. Input references are
 * claims only. The host must verify their scope and contents at consumption. */
export const frameCutInputSchema = z.object({
  episode_id: id.optional(),
  width: outputSpecSchema.shape.width.max(4096),
  height: outputSpecSchema.shape.height.max(4096),
  fps: deliveryFpsSchema,
  clips: z.array(clip).min(1).max(compositionPlanningLimits.maxClips),
  range: z.object({ start_frame: frame, end_frame: frame }).strict().optional(),
}).strict().superRefine(({clips,width,height,fps,range}, ctx) => {
  const seen = new Set<string>();
  let total = 0;
  for (const [i,c] of clips.entries()) {
    total += c.duration_frames;
    if (seen.has(c.shot_id)) ctx.addIssue({code:"custom",path:["clips",i,"shot_id"],message:"Duplicate shot"});
    seen.add(c.shot_id);
  }
  if (width * height > 1920 * 1920 || !compositionClockFits(total,fps))
    ctx.addIssue({code:"custom",message:"Composition exceeds clock or canvas limits"});
  if (range && (range.start_frame >= range.end_frame || range.end_frame > total))
    ctx.addIssue({code:"custom",path:["range"],message:"Preview outside selected timeline"});
});
export type FrameCutInput = z.infer<typeof frameCutInputSchema>;

export function frameCutPlan({clips,fps,range}:FrameCutInput) {
  let duration_frames = 0;
  const timed = clips.map(({shot_id,duration_frames:length}) => {
    const start_frame = duration_frames;
    duration_frames += length;
    return {shot_id,start_frame,duration_frames:length};
  });
  const render_frames = range ? range.end_frame - range.start_frame : duration_frames;
  const seams = episodeCutPreviews({fps,clips:timed}).map(seam => ({
    ...seam, start_frame:Math.round(seam.start_seconds*fps.numerator/fps.denominator),
    end_frame:Math.round(seam.end_seconds*fps.numerator/fps.denominator),
  }));
  return { duration_frames, render_frames, seams };
}
