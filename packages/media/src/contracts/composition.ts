import { compositionPlanningLimits, compositionClockFits } from "@onepix/application";
import { z } from "zod";
import { artifactRefSchema, videoCreationDocumentSchema, resourceRefSchema, resourceRevisionRefSchema, sha256Schema } from "@onepix/domain";
import { mediaLimits } from "./policy.js";

export const compositionLimits = Object.freeze({ ...compositionPlanningLimits, maxClips: 64, maxRasterPlanes: 64, maxEnvelopePoints: 64, maxDuckingRanges: 64, maxSourceFrames: 4_096, maxSourceBytes: 128 * 1024 * 1024, maxAggregateInputBytes: 256 * 1024 * 1024, maxGraphBytes: 1024 * 1024 });
export { compositionInputsFit } from "@onepix/application";
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = integer.min(1);
const id = z.string().min(1).max(160);
const rational = z.object({ numerator: positive, denominator: positive }).strict();
export const compositionRectSchema = z.object({ x: integer, y: integer, width: positive, height: positive }).strict();
const measuredRect = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative() }).strict();
const compositionTextMeasurementFields = {
  id, revision: integer, renderer_id: id, renderer_version: id,
  work: z.object({ id, revision: integer }).strict(), shot_id: id,
  content: z.string().min(1).max(20_000),
  style: resourceRevisionRefSchema.refine(ref => ref.kind === "style"),
  font_digests: z.array(sha256Schema).min(1).max(4),
  width: positive, height: positive, bounds: z.array(measuredRect).min(1).max(256),
  safe_area: compositionRectSchema, raster_digest: sha256Schema,
};
const nonemptyTextBounds = (value: {bounds: {width: number; height: number}[]}) => value.bounds.some(bound => bound.width > 0 && bound.height > 0);
/** Immutable archived evidence only; new host captures use V2. */
export const historicalCompositionTextMeasurementV1Schema = z.object({schema_version: z.literal(1), ...compositionTextMeasurementFields, role: z.enum(["title", "caption"])}).strict().refine(nonemptyTextBounds, "Measured text requires at least one nonempty layout fragment");
export const compositionTextRoleSchema = z.enum(["title", "caption", "opening", "ending", "character"]);
export const compositionTextMeasurementSchema = z.object({schema_version: z.literal(2), ...compositionTextMeasurementFields, role: compositionTextRoleSchema, utterance_id: z.string().min(1).max(128).optional(), overlay_id: z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/u).optional()}).strict().refine(value => value.utterance_id === undefined || value.role === "caption", "Only captions carry utterance identity").refine(value => (value.overlay_id !== undefined) === (value.role !== "title" && value.role !== "caption"), "Presentation text requires exact overlay identity").refine(nonemptyTextBounds, "Measured text requires at least one nonempty layout fragment");
export function compositionTextIdentity(cue: { readonly role: string; readonly utterance_id?: string | undefined; readonly overlay_id?: string | undefined; readonly overlay?: { readonly id: string } | undefined }): string {
  return JSON.stringify([cue.role, cue.utterance_id ?? null, cue.overlay_id ?? cue.overlay?.id ?? null]);
}
export const compositionTextEvidenceSchema = z.union([compositionTextMeasurementSchema, historicalCompositionTextMeasurementV1Schema]);
export type CompositionTextMeasurement = z.infer<typeof compositionTextMeasurementSchema>;
export const compositionRasterPlaneSchema = z.object({
  kind: z.literal("raster"), id,
  artifact: artifactRefSchema.refine(ref => ref.kind === "image"), revision: integer,
  start_frame: integer, duration_frames: positive, coordinate_space: z.enum(["scene", "output"]),
  text: z.object({ measurement_ref: resourceRefSchema, measurement: compositionTextEvidenceSchema }).strict().optional(),
}).strict();
export type CompositionRasterPlane = z.infer<typeof compositionRasterPlaneSchema>;
export const compositionShapePlaneSchema = z.object({
  kind: z.literal("shape"), id, rect: compositionRectSchema,
  color: z.string().regex(/^#[0-9A-F]{6}$/u), opacity: z.number().finite().min(0).max(1),
  border_color: z.string().regex(/^#[0-9A-F]{6}$/u), border_width_px: integer.max(61),
  corner_radius_px: integer.max(243),
}).strict();
export const compositionImagePlaneSchema = z.object({
 kind:z.literal("image"),id,artifact:artifactRefSchema.refine(ref=>ref.kind==="image"),rect:compositionRectSchema,
 fit:z.enum(["contain","cover"]),opacity:z.number().finite().min(0).max(1),corner_radius_px:integer.max(243),
}).strict();
export const compositionSceneSchema = z.object({
  shot_id: id, background: z.string().regex(/^#[0-9A-F]{6}$/u),
  media: z.object({ rect: compositionRectSchema, fit: z.enum(["cover", "contain"]), position: z.enum(["center", "top", "bottom"]), corner_radius_px: integer.max(243) }).strict(),
  layers: z.array(z.union([z.object({ kind: z.literal("media") }).strict(), compositionRasterPlaneSchema, compositionShapePlaneSchema, compositionImagePlaneSchema])).min(1).max(16),
}).strict().refine(scene => scene.layers.filter(layer => layer.kind === "media").length === 1, "A scene needs exactly one media plane");
export type CompositionScene = z.infer<typeof compositionSceneSchema>;
const tick = z.string().regex(/^-?(?:0|[1-9][0-9]{0,18})$/u);
const audioEvidence = z.object({ samples: positive, sample_rate: z.literal(48_000), channels: z.literal(2) }).strict();
const videoFields = { width: positive, height: positive, time_base: rational, frames: z.array(z.object({ pts: tick, duration: z.string().regex(/^[1-9][0-9]{0,18}$/u) }).strict()).min(1).max(compositionLimits.maxSourceFrames) };
export const compositionSourceEvidenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), width: positive, height: positive, orientation: positive.max(8), pixel_digest: sha256Schema }).strict(),
  z.object({ kind: z.literal("video"), ...videoFields, audio: audioEvidence.optional() }).strict(),
  z.object({ kind: z.literal("audio"), audio: audioEvidence }).strict(),
]);
export type CompositionSourceEvidence = z.infer<typeof compositionSourceEvidenceSchema>;
export const compositionSourceBindingSchema = z.object({
  original: z.object({ id, revision: integer, digest: sha256Schema }).strict(),
  artifact: artifactRefSchema, evidence: compositionSourceEvidenceSchema,
}).strict().refine(value => value.original.digest === value.artifact.digest, "Materialization must preserve source bytes");
export type CompositionSourceBinding = z.infer<typeof compositionSourceBindingSchema>;
export const decodedVisualEvidenceSchema=z.object({
 schema_version:z.literal(1),policy_version:z.literal("decoded-luminance-v1"),output_digest:sha256Schema,time_base:rational,
 sample_width:positive.max(64),sample_height:positive.max(64),thresholds:z.object({dark_mean:z.literal(12),low_information_variance:z.literal(4)}).strict(),
 coverage:z.object({kind:z.literal("full-decoded-clock"),examined_frames:positive.max(compositionLimits.maxFrames),total_frames:positive.max(compositionLimits.maxFrames)}).strict().refine(value=>value.examined_frames===value.total_frames),
 frames:z.array(z.object({pts:tick,duration_ticks:tick,mean:z.number().min(0).max(255),variance:z.number().finite().nonnegative()}).strict()).min(1).max(compositionLimits.maxFrames),
 intervals:z.array(z.object({start_frame:integer,end_frame:positive,start_pts:tick,end_pts:tick,classification:z.enum(["dark","low-information"]),status:z.literal("concern")}).strict()).max(compositionLimits.maxFrames),
}).strict().refine(value=>value.frames.length===value.coverage.examined_frames&&value.intervals.every(interval=>interval.start_frame<interval.end_frame&&interval.end_frame<=value.frames.length&&BigInt(interval.start_pts)<BigInt(interval.end_pts)),"decoded_visual_coverage_mismatch");
export type DecodedVisualEvidence=z.infer<typeof decodedVisualEvidenceSchema>;
const mixAmplitude = z.number().finite().nonnegative();
const compositionAudioMixWindowSchema = z.object({
  clip_id: id,
  start_sample: integer,
  end_sample: positive,
  rms: mixAmplitude,
  peak: mixAmplitude,
  longest_digital_silence_samples: integer,
}).strict().refine(window => window.start_sample < window.end_sample && window.rms <= window.peak &&
  window.longest_digital_silence_samples <= window.end_sample - window.start_sample, "audio_mix_window_invalid");
export type CompositionAudioMixWindow = z.infer<typeof compositionAudioMixWindowSchema>;

const compositionAudioEvidenceSchema = z.object({
  sample_rate: z.literal(48000), channels: z.literal(2), content_samples: positive,
  pre_encode_samples: positive, pre_encode_digest: sha256Schema, decoded_samples: positive,
  terminal_padding_samples: integer.max(1023), padding_peak: mixAmplitude, padding_rms: mixAmplitude,
  mix_windows: z.array(compositionAudioMixWindowSchema).min(1).max(compositionLimits.maxClips).optional(),
}).strict().refine(audio => !audio.mix_windows ||
  audio.pre_encode_samples === audio.content_samples &&
  new Set(audio.mix_windows.map(window => window.clip_id)).size === audio.mix_windows.length &&
  audio.mix_windows.at(-1)?.end_sample === audio.content_samples &&
  audio.mix_windows.every((window, index, windows) => window.start_sample === (windows[index - 1]?.end_sample ?? 0)),
"audio_mix_window_coverage_mismatch");

export const compositionEvidenceSchema = z.object({
  schema_version: z.literal(1), work: z.object({ id, revision: integer }).strict(),
  video: z.object({ width: positive, height: positive, frames: positive.max(compositionLimits.maxFrames), fps: rational }).strict(),
  audio: compositionAudioEvidenceSchema.nullable(),
  motion: z.array(z.object({ shot_id: id, clip_ids: z.array(id).min(1).max(compositionLimits.maxClips), compared_frames: positive, sample_width: z.literal(64), sample_height: z.literal(64), max_mean_difference: z.number().finite().nonnegative(), threshold: z.literal(0.5), moving: z.boolean() }).strict()).max(compositionLimits.maxClips),
  sources: z.array(compositionSourceBindingSchema).max(compositionLimits.maxSources),
  rasters: z.array(z.object({ id, artifact: artifactRefSchema, revision: integer, measurement_ref: resourceRefSchema.optional() }).strict()).max(1024),
  decoded_visual:decodedVisualEvidenceSchema.optional(),
}).strict();
export type CompositionEvidence = z.infer<typeof compositionEvidenceSchema>;
const clip = z.object({
  id, shot_id: id, source_id: id, start_frame: integer, duration_frames: positive, source_in_frame: integer,
  before_frames: integer, after_frames: integer, shot_prefix_frames: integer,
}).strict();
const audioClip = z.object({
  id, track_id: id, source_id: id, start_sample: integer, duration_samples: positive,
  source_start_sample: integer, source_samples: positive, terminal_adjustment_samples: z.number().int().min(-1).max(48_000),
}).strict();
export const compositionJobFields = {
  schema_version: z.literal(1), kind: z.literal("composition"), operation: z.literal("compose_exact_timeline"),
  document: videoCreationDocumentSchema,
  work: z.object({ id, revision: integer }).strict(),
  output_spec: z.object({ width: positive.max(4096), height: positive.max(4096), fps: rational.refine(value => value.numerator <= 2147483647 && value.denominator <= 2147483647 && value.numerator >= value.denominator && value.numerator / value.denominator <= 120), duration_frames: positive.max(compositionLimits.maxFrames) }).strict()
    .refine(value => value.width % 2 === 0 && value.height % 2 === 0 && value.width * value.height <= mediaLimits.maxCanvasPixels && compositionClockFits(value.duration_frames, value.fps)),
  gap_policy: z.literal("reject"),
  sources: z.array(compositionSourceBindingSchema).max(compositionLimits.maxSources),
  scenes: z.array(compositionSceneSchema).max(compositionLimits.maxClips),
  clips: z.array(clip).min(1).max(compositionLimits.maxClips),
  transitions: z.array(z.object({ id, left_clip_id: id, right_clip_id: id, start_frame: integer, end_frame: integer, duration_frames: integer }).strict()).max(compositionLimits.maxClips),
  audio: z.array(audioClip).max(128),
  audio_policy: z.object({ sample_rate: z.literal(48_000), channels: z.literal(2), channel_conversion: z.literal("duplicate_mono_preserve_stereo"), normalize: z.literal(false), limiter: z.object({ limit: z.literal(0.95), attack_ms: z.literal(5), release_ms: z.literal(50), auto_level: z.literal(false), compensate_latency: z.literal(true) }).strict() }).strict(),
};
export type CompositionFailureCode = "INVALID" | "LIMIT" | "GAP" | "MISSING_CONTENT" | "SOURCE_RANGE" | "SOURCE_TIMING" | "TEXT_EVIDENCE" | "MOTION_UNFULFILLED" | "OUTPUT_INVALID";
export class CompositionError extends Error {
  readonly code: CompositionFailureCode;
  readonly affected_ids: readonly string[];
  constructor(code: CompositionFailureCode, affected_ids: readonly string[], detail: string) { super(detail); this.name = "CompositionError"; this.code = code; this.affected_ids = affected_ids; }
}
export function compositionSampleBoundary(frame: number, fps: { numerator: number; denominator: number }): number {
  integer.parse(frame); rational.parse(fps);
  const numerator = BigInt(frame) * BigInt(fps.denominator) * 48_000n;
  const value = (numerator + BigInt(fps.numerator) - 1n) / BigInt(fps.numerator);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new CompositionError("LIMIT", [], "Sample boundary exceeds exact integer capacity");
  return Number(value);
}
