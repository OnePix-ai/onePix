import { z } from "zod";
import { artifactRecordSchema, historyJsonValueSchema, pipelineCheckpointSchema, pipelineRequestSchema, sha256Schema, taskRunSchema, taskWorkspaceRecordSchema } from "@onepix/domain";
export const pipelineTerminalCaptureSchema = z.object({
  schema_version: z.literal(1), request: pipelineRequestSchema, request_digest: sha256Schema,
  checkpoint: pipelineCheckpointSchema, output: historyJsonValueSchema,
}).strict().superRefine((value, context) => {
  if (value.checkpoint.request_sha256 !== value.request_digest || value.checkpoint.pipeline_id !== value.request.pipeline_id || value.checkpoint.pipeline_version !== value.request.pipeline_version || value.checkpoint.next_stage !== null || value.checkpoint.completed_stage === null) context.addIssue({ code: "custom", message: "Terminal capture requires the exact original completed checkpoint" });
});
export type PipelineTerminalCapture = z.infer<typeof pipelineTerminalCaptureSchema>;
export interface PipelineTerminalCapturePort { capture(value: PipelineTerminalCapture, signal: AbortSignal): Promise<void>; }
export const pipelineOriginalRunIdentitySchema = z.object({ task_id: taskRunSchema.shape.task_id, created_at: taskRunSchema.shape.created_at, pipeline_id: taskRunSchema.shape.pipeline_id, pipeline_version: taskRunSchema.shape.pipeline_version, origin: taskRunSchema.shape.origin, provider_invocation_scope: taskRunSchema.shape.provider_invocation_scope }).strict().required({ origin: true });
export const pipelineTerminalRecordSchema = z.object({
  schema_version: z.literal(1), id: z.string().min(1).max(256), run: pipelineOriginalRunIdentitySchema,
  workspace: taskWorkspaceRecordSchema, workspace_root_digest: sha256Schema,
  capture: pipelineTerminalCaptureSchema, capture_digest: sha256Schema,
  artifacts: z.array(artifactRecordSchema).min(1).max(256),
  creation_proof: z.object({ operation_id: z.string().min(1).max(256), admission_digest: sha256Schema }).strict().optional(),
}).strict().superRefine((value, context) => {
  if (value.run.origin.kind === "creation" ? value.creation_proof?.operation_id !== value.run.origin.operation_id : value.creation_proof !== undefined) context.addIssue({ code: "custom", message: "Terminal capture requires its actual original creation authority" });
  const cp = value.capture.checkpoint;
  if (cp.task_id !== value.run.task_id || value.workspace.task_id !== value.run.task_id || cp.pipeline_id !== value.run.pipeline_id || cp.pipeline_version !== value.run.pipeline_version || value.artifacts.some(record => record.task_id !== value.run.task_id)) context.addIssue({ code: "custom", message: "Terminal capture original run identity differs" });
});
export type PipelineTerminalRecord = z.infer<typeof pipelineTerminalRecordSchema>;
