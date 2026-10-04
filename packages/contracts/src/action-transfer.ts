import { generationCapabilitySelectionSchema } from "@onepix/model-ports";
import { z } from "zod";

const unsafeDisplayNamePattern =
  /[\u0000-\u001f\u007f]|\b[a-z][a-z0-9+.-]*:\/\/|^(?:\/|[a-z]:[\\/]|\\\\)|\b(?:access[_-]?key|api[_-]?key|auth|authorization|bearer|credential|password|secret|token)\s*[:=]/iu;

const rendererSafeDisplayNameSchema = z.string().min(1).max(256)
  .superRefine((value, context) => {
    if (unsafeDisplayNamePattern.test(value)) {
      context.addIssue({
        code: "custom",
        message: "Action Transfer display name is not renderer-safe",
      });
    }
  });

export const actionTransferCapabilityEntrySchema = z.object({
  display_name: rendererSafeDisplayNameSchema,
  selection: generationCapabilitySelectionSchema,
  source: z.enum(["direct", "workflow"]),
}).strict().superRefine((value, context) => {
  const hasWorkflow = value.selection.workflow_id !== undefined;
  if ((value.source === "workflow") !== hasWorkflow) {
    context.addIssue({
      code: "custom",
      message: "Action Transfer source must match its workflow identity",
      path: ["selection", "workflow_id"],
    });
  }
});

export type ActionTransferCapabilityEntry = z.output<
  typeof actionTransferCapabilityEntrySchema
>;
