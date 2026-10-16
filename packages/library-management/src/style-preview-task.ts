import { z } from "zod";
import { stylePreviewCaseSchema, artifactRecordSchema, artifactRefSchema, isoDateTimeSchema, resourceOperationIdSchema, resourceRefSchema, resourceRevisionRefSchema, resourceScopeSchema, sameResourceScope, sha256Schema, taskIdSchema } from "@onepix/domain";

/** Host-owned representative scene identity; parameterized project previews use their original task owner. */
export const stylePreviewTaskRequestSchema = z.object({
  schema_version: z.literal(1), purpose: z.literal("representative"),
  style: resourceRevisionRefSchema.refine(ref => ref.kind === "style"),
  scene_digest: sha256Schema, sample:stylePreviewCaseSchema.optional(),
  budget: z.object({ max_render_attempts: z.number().int().min(1).max(8), max_duration_ms: z.number().int().min(1).max(120_000) }).strict(),
  media_budget: z.object({
    policy_version: z.literal(1),
    composition: z.object({
      max_attempts: z.literal(1),
      max_input_bytes: z.number().int().positive().max(256 * 1024 * 1024),
      max_output_bytes: z.number().int().positive().max(512 * 1024 * 1024),
      max_duration_ms: z.number().int().positive().max(120_000),
    }).strict(),
    thumbnail: z.object({
      max_attempts: z.literal(1),
      max_input_bytes: z.number().int().positive().max(512 * 1024 * 1024),
      max_output_bytes: z.number().int().positive().max(24 * 1024 * 1024),
      max_duration_ms: z.number().int().positive().max(30_000),
    }).strict(),
  }).strict(),
}).strict();
export const stylePreviewTaskAdmissionSchema = z.object({
  schema_version: z.literal(1), operation_id: resourceOperationIdSchema,
  actor: z.enum(["user", "agent", "system"]), scope: resourceScopeSchema,
  created_at: isoDateTimeSchema, request: stylePreviewTaskRequestSchema, task_id: taskIdSchema,
}).strict().refine(value => sameResourceScope(value.scope, value.request.style.scope), "Representative task must belong to the style scope");
export type StylePreviewTaskRequest = z.infer<typeof stylePreviewTaskRequestSchema>;
export type StylePreviewTaskAdmission = z.infer<typeof stylePreviewTaskAdmissionSchema>;

/** Derived preview pointers; original renderer and kernel journals remain the execution authority. */
export const styleRepresentativeManifestSchema = z.object({
  schema_version: z.literal(1), kind: z.literal("style-representative"), admission: stylePreviewTaskAdmissionSchema,
  source_policy: z.string().min(1).max(128), work_ref: resourceRefSchema, scene_manifest: resourceRefSchema, execution_receipt: resourceRefSchema,
  video: z.object({ artifact: artifactRefSchema.refine(ref => ref.kind === "video"), record: artifactRecordSchema }).strict(),
  thumbnail: z.object({ artifact: artifactRefSchema.refine(ref => ref.kind === "image"), record: artifactRecordSchema, width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
}).strict().refine(value => {
  const task = value.admission.task_id;
  return [value.work_ref, value.scene_manifest, value.execution_receipt, value.video.artifact, value.thumbnail.artifact].every(ref => ref.task_id === task)
    && [value.video, value.thumbnail].every(media => media.record.task_id === task && media.record.kind === media.artifact.kind && media.record.sha256 === media.artifact.digest);
}, "Every preview artifact must belong to its original task and exact published bytes");
export type StyleRepresentativeManifest = z.infer<typeof styleRepresentativeManifestSchema>;
