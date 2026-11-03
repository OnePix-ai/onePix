import { z } from "zod";

import { isoDateTimeSchema, taskIdSchema } from "./ids.js";
import type { ResourceScope } from "./resources.js";

export const projectIdSchema = z.string().regex(/^project_[a-z0-9]{26}$/u);
export const taskDisplayTitleSchema = z.string().trim().min(1).max(256)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value));
export const taskOutputPolicySchema = z.enum(["global", "project"]);

export const planningWorkspaceSelectionSchema = z.object({
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.output_policy === "project" && value.project_id === undefined) {
    context.addIssue({code:"custom",message:"Project output requires a project",path:["project_id"]});
  }
});

export const taskWorkspaceRecordSchema = z.object({
  created_at: isoDateTimeSchema,
  display_title: taskDisplayTitleSchema,
  output_policy: taskOutputPolicySchema,
  project_id: projectIdSchema.optional(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((record, context) => {
  if (record.output_policy === "project" && record.project_id === undefined) {
    context.addIssue({
      code: "custom",
      message: "Project output requires a project binding",
      path: ["project_id"],
    });
  }
  if (Date.parse(record.updated_at) < Date.parse(record.created_at)) {
    context.addIssue({
      code: "custom",
      message: "Workspace update cannot precede creation",
      path: ["updated_at"],
    });
  }
});

export type ProjectId = z.infer<typeof projectIdSchema>;
export type TaskDisplayTitle = z.infer<typeof taskDisplayTitleSchema>;
export type TaskOutputPolicy = z.infer<typeof taskOutputPolicySchema>;
export type TaskWorkspaceRecordV1 = z.infer<typeof taskWorkspaceRecordSchema>;

/** Resource ownership follows project membership, independently of output destination. */
export function taskOwnershipScope(task: { readonly project_id?: ProjectId | undefined }): ResourceScope {
  return task.project_id === undefined ? { kind: "global" } : { kind: "project", project_id: task.project_id };
}
