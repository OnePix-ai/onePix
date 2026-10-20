import { z } from "zod";
import { artifactRefSchema, videoCreationDocumentSchema, exactMediaTimingSchema, exactSourceRangeFits, outputSpecSchema, resourceRefSchema, sha256Schema, taskIdSchema, type VideoCreationDocumentV2, type OutputSpecV1 } from "@onepix/domain";
import { canonicalCreationValue } from "./contracts.js";
import type { JsonObject } from "../ports.js";
import { pipelineAuthoringSchema, type PipelineAuthoring } from "./pipeline-authoring.js";
import { productionPlanSchema, type ProductionPlan } from "./production-plan.js";

const id = z.string().min(1).max(128);
const measuredVideoTiming = exactMediaTimingSchema.refine(value => value.duration_ticks !== undefined && value.time_base !== undefined, "Full measured video coverage is required");
const sourceSchema = z.object({
  shot_id: id,
  visual: z.object({ artifact: artifactRefSchema.refine(value => value.kind === "image" || value.kind === "video"), timing: measuredVideoTiming.optional() }).strict().superRefine((value, ctx) => {
    if ((value.artifact.kind === "video") !== Boolean(value.timing)) ctx.addIssue({ code: "custom", message: "Only video sources require measured coverage" });
  }),
  speech: z.object({ artifact: artifactRefSchema.refine(value => value.kind === "audio"), samples: z.number().int().positive().safe(), sample_rate: z.literal(48000) }).strict().optional(),
}).strict();

/** A host-owned local measurement receipt; no request or model flag grants this authority. */
export const finalProductionTimingSchema = z.object({
  schema_version: z.literal(1), policy_version: z.literal("standard-final-timing-v1"), task_id: taskIdSchema, pipeline_id: z.literal("standard"),
  from_plan_digest: sha256Schema, produced_checkpoint_digest: sha256Schema, context_digest: sha256Schema,
  from_work: z.object({ id, revision: z.number().int().nonnegative(), digest: sha256Schema }).strict(),
  document_digest: sha256Schema, sources: z.array(sourceSchema).min(1).max(64), receipt_ref: resourceRefSchema,
}).strict().superRefine((value, ctx) => {
  if (value.receipt_ref.task_id !== value.task_id || value.sources.some(source => source.visual.artifact.task_id !== value.task_id || source.speech && source.speech.artifact.task_id !== value.task_id)) ctx.addIssue({ code: "custom", message: "Final timing evidence must belong to the original task" });
  if (new Set(value.sources.map(source => source.shot_id)).size !== value.sources.length) ctx.addIssue({ code: "custom", message: "Final timing requires unique original shots" });
});
export type FinalProductionTimingV1 = z.infer<typeof finalProductionTimingSchema>;
export interface FinalProductionClock {
  readonly output: OutputSpecV1;
  readonly shots: readonly {
    readonly id: string;
    readonly duration_frames: number;
    readonly speech_frames?: number;
    readonly visual_ranges: readonly { readonly source_in_frame: number; readonly duration_frames: number }[];
  }[];
}
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
const fail = (reason: string): never => { throw Error(`final_timing_${reason}`); };
const clock = (document: VideoCreationDocumentV2) => ({ output: document.brief.output, shots: document.shots.map(shot => [shot.id, shot.duration_frames]), clips: document.timeline.clips.map(clip => [clip.id, clip.shot_id, clip.start_frame, clip.duration_frames, clip.source_in_frame]), transitions: document.timeline.transitions ?? [] });

/** Hash the immutable produced context, excluding only its host-issued timing overlay. */
export function finalProductionTimingContext(context: JsonObject): JsonObject {
  const { final_timing: _timing, ...original } = context;
  return original;
}

/** Pure final authoring policy. The host separately proves new-work ownership and every measured byte. */
export function deriveFinalProductionClock(raw: {
  task_id: string; authoring?: PipelineAuthoring | undefined; prepared: VideoCreationDocumentV2; plan: ProductionPlan; sources: FinalProductionTimingV1["sources"];
}): FinalProductionClock {
  const plan = productionPlanSchema.parse(raw.plan), prepared = videoCreationDocumentSchema.parse(raw.prepared), authoring = raw.authoring === undefined ? undefined : pipelineAuthoringSchema.parse(raw.authoring);
  const sources = z.array(sourceSchema).min(1).max(64).parse(raw.sources);
  if (plan.effective.pipeline_id !== "standard" || plan.effective.task_id !== raw.task_id) fail("original_plan_mismatch");
  if (authoring?.output || authoring?.shots?.some(shot => shot.duration_frames !== undefined)) fail("explicit_clock");
  if (!same(clock(plan.document), clock(prepared)) || !same(plan.effective.output, prepared.brief.output) || plan.effective.shots.some((shot, index) => shot.id !== prepared.shots[index]?.id || shot.duration_frames !== prepared.shots[index]?.duration_frames)) fail("reviewed_clock");
  if (plan.document.audio_tracks.length || plan.effective.shots.some(shot => shot.source_audio) || plan.document.shots.some(shot => Object.values(shot.locked).some(Boolean) || shot.caption_timing) || plan.document.timeline.transitions?.length) fail("protected_work");
  if (sources.length !== plan.effective.shots.length || new Set(sources.map(source => source.shot_id)).size !== sources.length || sources.some((source, index) => source.shot_id !== plan.effective.shots[index]?.id || source.visual.artifact.task_id !== raw.task_id || source.speech && source.speech.artifact.task_id !== raw.task_id)) fail("source_mismatch");
  const fps = plan.effective.output.fps;
  let clips = 0;
  const shots = plan.effective.shots.map((shot, index) => {
    const source = sources[index]!, narration = plan.effective.narration_requested && shot.narration?.parts.length !== 0;
    if (narration !== Boolean(source.speech)) fail("narration_mismatch");
    const numerator = source.speech ? BigInt(source.speech.samples) * BigInt(fps.numerator) : 0n;
    const denominator = 48000n * BigInt(fps.denominator);
    const speech_frames = source.speech ? Number((numerator + denominator - 1n) / denominator) : undefined;
    const duration_frames = Math.max(shot.duration_frames, speech_frames ?? 0), source_in_frame = shot.source_in_frame ?? 0;
    if (!Number.isSafeInteger(duration_frames) || duration_frames > 3600) fail("capacity");
    let available = duration_frames;
    if (source.visual.timing) {
      const timing = source.visual.timing;
      const measured = BigInt(timing.duration_ticks!) * BigInt(timing.time_base!.numerator) * BigInt(fps.numerator) / (BigInt(timing.time_base!.denominator) * BigInt(fps.denominator));
      available = Number(measured > BigInt(duration_frames + source_in_frame) ? BigInt(duration_frames) : measured - BigInt(source_in_frame));
      if (available < 1 || !exactSourceRangeFits(timing, { source_in_frame, duration_frames: available, fps })) fail("source_range_unavailable");
    }
    const count = Math.ceil(duration_frames / available);
    clips += count;
    if (clips > 64) fail("capacity");
    const visual_ranges = Array.from({ length: count }, (_, part) => ({ source_in_frame, duration_frames: Math.min(available, duration_frames - part * available) }));
    return { id: shot.id, duration_frames, ...(speech_frames !== undefined ? { speech_frames } : {}), visual_ranges };
  });
  const duration_frames = shots.reduce((sum, shot) => sum + shot.duration_frames, 0);
  if (duration_frames > 3600 || BigInt(duration_frames) * BigInt(fps.denominator) > 120n * BigInt(fps.numerator)) fail("capacity");
  return { output: outputSpecSchema.parse({ ...plan.effective.output, duration_frames }), shots };
}
