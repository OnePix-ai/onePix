import { frameCutInputSchema } from "@onepix/application/frame-cuts";
import { episodeDraftSchema, episodePipelineSchema } from "@onepix/application/batch";
import { productionIdSchema, projectIdSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { z } from "zod";
import { taskWorkspaceSelectionSchema } from "./project.js";

const run = {
  action: z.enum(["preflight", "start"]),
  task_id: taskIdSchema,
  workspace: taskWorkspaceSelectionSchema,
};
export const productionManifestRequestSchema = z.union([
  z.object({ ...run, pipeline_id: z.literal("creation.compose"), input: frameCutInputSchema }).strict(),
  // The same service as the CLI validates each selected take and its media
  // scope before dispatch. A blocked take must not reject an independent one.
  z.object({ ...run, pipeline_id: episodePipelineSchema, input: episodeDraftSchema }).strict(),
  z.object({
    action: z.literal("episode-status"), project_id: projectIdSchema, series_id: productionIdSchema,
    episode_id: productionIdSchema, shot_id: productionIdSchema.optional(), take_id: productionIdSchema.optional(),
  }).strict(),
]).refine(value => JSON.stringify(value).length <= 2_000_000, "Production manifest exceeds IPC capacity");

// Deliberately project only operational facts. A completed host request can
// include a complete task conversation, which is outside this surface.
const label = z.string().max(160);
const identifier = z.string().max(128);
const number = z.number().finite().nonnegative();
const statusLookup = z.object({ schema_version: z.literal(1), task_id: taskIdSchema });
const shot = { episode_id: identifier.optional(), shot_id: identifier.optional(), take_id: identifier.optional() };
export const productionManifestResultSchema = z.object({
  status: z.enum(["ready", "completed", "pending", "failed", "unknown", "awaiting_plan_approval", "awaiting_review"]),
  task_id: taskIdSchema.optional(),
  task_session_id: taskSessionIdSchema.optional(),
  ready: z.boolean().optional(),
  next_action: label.optional(),
  lookup: statusLookup.optional(),
  automatic_retry: z.literal(false).optional(),
  estimated_new_video_calls: number.optional(),
  estimated_planning_calls: number.optional(),
  requires_composition: z.boolean().optional(),
  review_seams: z.array(z.object({ episode_id: identifier, left: identifier, right: identifier })).max(512).optional(),
  estimated_cost: z.object({ kind: label, microunits: number.optional() }).optional(),
  preflight_digest: sha256Schema.optional(),
  duration_frames: number.optional(),
  render_frames: number.optional(),
  issues: z.array(z.object({
    ...shot, code: label, source: label.optional(), path: z.array(z.union([label, number])).max(32).optional(),
  })).max(8192).optional(),
  seams: z.array(z.object({ from: identifier, to: identifier, frame: number, start_frame: number, end_frame: number })).max(64).optional(),
  shots: z.array(z.object({
    ...shot, task_id: taskIdSchema.optional(), task_session_id: taskSessionIdSchema.optional(),
    batch_id: taskIdSchema.optional(), lookup: statusLookup.optional(), preflight_digest: sha256Schema.optional(),
    dispatch_state: z.enum(["accepted", "not_dispatched", "unknown"]).optional(),
    reason: z.enum(["dependency_incomplete", "original_request_required"]).optional(),
    state: label.optional(), status: label.optional(), next_action: label.optional(), action: label.optional(),
    model_id: label.optional(), provider_id: label.optional(), duration: number.optional(), resolution: label.optional(),
  })).max(8192).optional(),
});
export type ProductionManifestRequest = z.infer<typeof productionManifestRequestSchema>;
export type ProductionManifestResult = z.infer<typeof productionManifestResultSchema>;
