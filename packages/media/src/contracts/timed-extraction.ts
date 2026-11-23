import {z} from "zod";
import {artifactRefSchema,relativeArtifactPathSchema,sha256Schema} from "@onepix/domain";
import {compositionLimits} from "./composition.js";
const integer=z.number().int().safe();
const ticks=z.string().regex(/^-?\d+$/u).max(32);
const clock={source_digest:sha256Schema,time_base:z.object({numerator:integer.positive(),denominator:integer.positive()}).strict(),start_pts:ticks,end_pts:ticks,decoded_frames:integer.positive().max(3600)};
const frame={pts:ticks,duration_ticks:z.string().regex(/^[1-9]\d*$/u).max(32),frame_index:integer.nonnegative().max(3599)};
export const sampledFramesSchema=z.object({kind:z.literal("sampled-frames"),...clock,decoded_frames:integer.positive().max(compositionLimits.maxFrames),coverage:z.literal("sampled-only"),frames:z.array(z.object({...frame,frame_index:integer.nonnegative().max(compositionLimits.maxFrames-1),requested_ms:integer.nonnegative().max(compositionLimits.maxDurationSeconds*1000),artifact:artifactRefSchema.refine(value=>value.kind==="image"),path:relativeArtifactPathSchema,width:integer.positive().max(1920),height:integer.positive().max(1920)}).strict()).min(1).max(12)}).strict();
export const sceneCutCandidatesSchema=z.object({kind:z.literal("scene-cut-candidates"),...clock,coverage:z.literal("full-decoded-clock"),threshold:z.number().finite().min(0).max(1),capped:z.boolean(),candidates:z.array(z.object({...frame,score:z.number().finite().min(0).max(1)}).strict()).max(12)}).strict();
export type SampledFrames=z.infer<typeof sampledFramesSchema>;
export type SceneCutCandidates=z.infer<typeof sceneCutCandidatesSchema>;

export const imagePreviewSchema=z.object({kind:z.literal("image-preview"),source_digest:sha256Schema,source_width:integer.positive().max(4096),source_height:integer.positive().max(4096),orientation:integer.min(1).max(8),width:integer.positive().max(512),height:integer.positive().max(512),artifact:artifactRefSchema.refine(value=>value.kind==="image"),path:relativeArtifactPathSchema}).strict();
export type ImagePreview=z.infer<typeof imagePreviewSchema>;
