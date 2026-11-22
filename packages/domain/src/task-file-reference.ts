import { z } from "zod";
import { resourceScopeSchema } from "./resources.js";
import { artifactRefSchema, sha256Schema } from "./media-ref.js";

/** Native selection receipt. Renderer-supplied labels and digests never establish custody. */
export const taskAgentFileReferenceSchema = z.object({
 schema_version:z.literal(1), id:z.string().regex(/^agent_file_[a-f0-9]{32}$/u), digest:sha256Schema,
 display_name:z.string().min(1).max(255).refine(value=>!/[\\/\u0000-\u001f\u007f]/u.test(value)),
 kind:z.enum(["text","image","audio","video","directory"]), scope:resourceScopeSchema,
}).strict();
export type TaskAgentFileReference = z.infer<typeof taskAgentFileReferenceSchema>;

const nonnegativeInteger = z.number().int().safe().nonnegative();
export const taskMessageImageTypeSchema = z.enum(["image/png", "image/jpeg", "image/webp"]);
export const taskMessageImageFrameSchema = z.object({
 artifact: artifactRefSchema.refine(ref => ref.kind === "video").optional(),
 document_revision: nonnegativeInteger.optional(),
 timestamp_ms: nonnegativeInteger,
 timestamp_source: z.enum(["presented-frame", "playhead"]).optional(),
 frame_index: nonnegativeInteger.optional(),
 fps: z.number().positive().max(1000).optional(),
 width: z.number().int().positive().max(16384),
 height: z.number().int().positive().max(16384),
}).strict().refine(frame => (frame.artifact === undefined) === (frame.document_revision === undefined));
export const taskMessageImagesSchema = z.array(z.object({
 reference: taskAgentFileReferenceSchema.refine(ref => ref.kind === "image"),
 media_type: taskMessageImageTypeSchema,
 frame: taskMessageImageFrameSchema.optional(),
}).strict()).max(8).refine(images => new Set(images.map(image => image.reference.id)).size === images.length);
export type TaskMessageImageFrame = z.infer<typeof taskMessageImageFrameSchema>;
export type TaskMessageImage = z.infer<typeof taskMessageImagesSchema>[number];
