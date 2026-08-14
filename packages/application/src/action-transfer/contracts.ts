import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const maxPromptCodePoints = 20_000;
const reservedParameterNames = new Set([
  "duration",
  "first_clip",
  "image",
  "operation",
  "prompt",
  "reference_image",
  "second",
  "video",
]);

const actionPromptSchema = z.string().superRefine((value, context) => {
  const normalized = value.trim();
  if (normalized.length === 0) {
    context.addIssue({ code: "custom", message: "Expected an action prompt" });
  }
  if ([...normalized].length > maxPromptCodePoints) {
    context.addIssue({
      code: "custom",
      message: `Expected at most ${maxPromptCodePoints} Unicode code points`,
    });
  }
});

const normalizedActionPromptSchema = actionPromptSchema.superRefine(
  (value, context) => {
    if (value.trim() !== value) {
      context.addIssue({ code: "custom", message: "Action prompt must be normalized" });
    }
  },
);

const actionTransferParametersSchema = standardSafeJsonRecordSchema.superRefine(
  (value, context) => {
    for (const name of Object.keys(value)) {
      if (reservedParameterNames.has(name)) {
        context.addIssue({
          code: "custom",
          message: "Action Transfer parameter is pipeline-owned",
          path: [name],
        });
      }
    }
  },
);

function assertResourceOwnershipAndDistinctness(
  value: {
    readonly character_image: z.output<typeof resourceRefSchema>;
    readonly reference_video: z.output<typeof resourceRefSchema>;
  },
  context: z.RefinementCtx,
): void {
  if (value.character_image.task_id !== value.reference_video.task_id) {
    context.addIssue({
      code: "custom",
      message: "Action Transfer resources must belong to one task",
      path: ["reference_video", "task_id"],
    });
  }
  if (value.character_image.id === value.reference_video.id) {
    context.addIssue({
      code: "custom",
      message: "Action Transfer resources must be distinct",
      path: ["reference_video", "id"],
    });
  }
}

export const actionTransferDraftInputSchema = z.object({
  character_image: resourceRefSchema,
  parameters: actionTransferParametersSchema.optional(),
  prompt: actionPromptSchema,
  reference_video: resourceRefSchema,
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
}).strict().superRefine(assertResourceOwnershipAndDistinctness);

export const actionTransferInputSchema = z.object({
  character_image: resourceRefSchema,
  height: z.literal(720),
  parameters: actionTransferParametersSchema,
  prompt: normalizedActionPromptSchema,
  reference_video: resourceRefSchema,
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
  width: z.literal(1_280),
}).strict().superRefine(assertResourceOwnershipAndDistinctness);

export type ActionTransferDraftInputV1 = z.output<
  typeof actionTransferDraftInputSchema
>;
export type ActionTransferInputV1 = z.output<typeof actionTransferInputSchema>;
