import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const maxPromptCodePoints = 20_000;

const motionPromptSchema = z.string().superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected a motion prompt" });
  }
  if ([...value].length > maxPromptCodePoints) {
    context.addIssue({
      code: "custom",
      message: `Expected at most ${maxPromptCodePoints} Unicode code points`,
    });
  }
});

const imageListSchema = z.array(resourceRefSchema).min(1).max(16)
  .superRefine((images, context) => {
    const owner = images[0]?.task_id;
    const resourceIds = new Set<string>();
    for (const [index, image] of images.entries()) {
      if (image.task_id !== owner) {
        context.addIssue({
          code: "custom",
          message: "Image-to-Video resources must belong to one task",
          path: [index, "task_id"],
        });
      }
      if (resourceIds.has(image.id)) {
        context.addIssue({
          code: "custom",
          message: "Image-to-Video resources must be distinct",
          path: [index, "id"],
        });
      }
      resourceIds.add(image.id);
    }
  });

export const imageToVideoDraftInputSchema = z.object({
  images: imageListSchema,
  parameters: standardSafeJsonRecordSchema.optional(),
  prompt: motionPromptSchema,
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
}).strict();

export const imageToVideoInputSchema = z.object({
  height: z.literal(720),
  images: imageListSchema,
  parameters: standardSafeJsonRecordSchema,
  prompt: motionPromptSchema,
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
  width: z.literal(1_280),
}).strict();

export type ImageToVideoDraftInputV1 = z.output<
  typeof imageToVideoDraftInputSchema
>;
export type ImageToVideoInputV1 = z.output<typeof imageToVideoInputSchema>;
