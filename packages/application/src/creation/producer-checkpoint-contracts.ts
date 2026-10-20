import { z } from "zod";
import { pipelineCheckpointSchema, resourceScopeSchema, sha256Schema, taskIdSchema, taskSessionIdSchema, isoDateTimeSchema } from "@onepix/domain";

/** Original guarded parsed checkpoint identity, not a raw JSON file-byte receipt. */
export const producerCheckpointCaptureSchema = z.object({
  schema_version: z.literal(1),
  producer: z.object({
    operation_id: z.string().min(1).max(256),
    task_id: taskIdSchema,
    task_session_id: taskSessionIdSchema,
    scope: resourceScopeSchema,
    admission_digest: sha256Schema,
    identity_digest: sha256Schema,
    input_digest: sha256Schema,
    run_created_at: isoDateTimeSchema,
    pipeline_id: z.enum(["standard", "asset-based", "short-drama"]),
    pipeline_version: z.literal("1.0.0"),
  }).strict(),
  checkpoint_digest: sha256Schema,
  checkpoint: pipelineCheckpointSchema,
}).strict().superRefine((value, context) => {
  const { producer: p, checkpoint: c } = value;
  if (c.task_id !== p.task_id || c.context.task_id !== p.task_id || c.pipeline_id !== p.pipeline_id || c.pipeline_version !== p.pipeline_version || c.request_sha256 !== p.input_digest || c.completed_stage === null || !Array.isArray(c.context.inventory) || c.context.inventory.length === 0) {
    context.addIssue({ code: "custom", message: "producer_checkpoint_identity_mismatch" });
  }
});
export type ProducerCheckpointCapture = z.infer<typeof producerCheckpointCaptureSchema>;
/** Host-only persistence port; callers must authenticate the original producer and actual bytes. */
export interface ProducerCheckpointCaptureStore {
  get(taskId: string, checkpointDigest: string): Promise<ProducerCheckpointCapture | undefined>;
  save(capture: ProducerCheckpointCapture): Promise<ProducerCheckpointCapture>;
}
