import { z } from "zod";
import { providerProfileIdSchema } from "@onepix/domain";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationArtifactRefSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
  opaqueExternalTaskRefSchema,
  strictJsonRecordSchema,
} from "./common.js";

const maxReferences = 64;

export const workflowSubmitRequestSchema = z.object({
  artifacts: z.array(generationArtifactRefSchema).max(maxReferences),
  correlation_id: correlationIdSchema,
  parameters: strictJsonRecordSchema,
  resources: z.array(generationResourceRefSchema).max(maxReferences),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
}).strict().superRefine((value, context) => {
  for (const [index, artifact] of value.artifacts.entries()) {
    if (artifact.task_id !== value.task_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Workflow artifact must belong to the workflow task", path: ["artifacts", index, "task_id"] });
    }
  }
  for (const [index, resource] of value.resources.entries()) {
    if (resource.task_id !== value.task_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Workflow resource must belong to the workflow task", path: ["resources", index, "task_id"] });
    }
  }
});
export type WorkflowSubmitRequest = z.infer<typeof workflowSubmitRequestSchema>;

export const workflowSubmissionSchema = z.object({
  adapter: adapterIdentitySchema,
  external_task_ref: opaqueExternalTaskRefSchema,
  schema_version: z.literal(1),
  submitted_at: z.iso.datetime({ local: true, offset: true }),
}).strict();
export type WorkflowSubmission = z.infer<typeof workflowSubmissionSchema>;

export const workflowCollectRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  external_task_ref: opaqueExternalTaskRefSchema,
  profile_id: providerProfileIdSchema,
  task_id: generationTaskIdSchema,
}).strict();
export type WorkflowCollectRequest = z.infer<typeof workflowCollectRequestSchema>;

export const workflowCancelRequestSchema = z.object({
  correlation_id: correlationIdSchema,
  external_task_ref: opaqueExternalTaskRefSchema,
  profile_id: providerProfileIdSchema,
  task_id: generationTaskIdSchema,
}).strict();
export type WorkflowCancelRequest = z.infer<typeof workflowCancelRequestSchema>;

export const workflowExecutionResultSchema = z.object({
  adapter: adapterIdentitySchema,
  artifacts: z.array(generationArtifactRefSchema),
  diagnostics: z.array(generationDiagnosticSchema),
  external_task_ref: opaqueExternalTaskRefSchema,
  task_id: generationTaskIdSchema,
}).strict().superRefine((value, context) => {
  for (const [index, artifact] of value.artifacts.entries()) {
    if (artifact.task_id !== value.task_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Workflow artifact must belong to the workflow task", path: ["artifacts", index, "task_id"] });
    }
  }
});
export type WorkflowExecutionResult = z.infer<typeof workflowExecutionResultSchema>;

export interface WorkflowExecutionPort {
  submit(
    request: WorkflowSubmitRequest,
    signal: AbortSignal,
  ): Promise<WorkflowSubmission>;
  collect(
    request: WorkflowCollectRequest,
    signal: AbortSignal,
  ): Promise<WorkflowExecutionResult>;
  cancel(
    request: WorkflowCancelRequest,
    signal: AbortSignal,
  ): Promise<void>;
}
