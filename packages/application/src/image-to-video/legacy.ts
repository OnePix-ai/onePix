import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { legacyCapabilitySelectionSchema } from "../capability-legacy.js";
import { standardSafeJsonRecordSchema } from "../standard/safety.js";

const motionPromptSchema = z.string().superRefine((value, context) => {
  if (value.trim().length === 0) {
    context.addIssue({ code: "custom", message: "Expected a motion prompt" });
  }
  if ([...value].length > 20_000) {
    context.addIssue({
      code: "custom",
      message: "Expected at most 20000 Unicode code points",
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

export const legacyImageToVideoInputSchema = z.object({
  height: z.literal(720),
  images: imageListSchema,
  parameters: standardSafeJsonRecordSchema,
  prompt: motionPromptSchema,
  schema_version: z.literal(1),
  selection: legacyCapabilitySelectionSchema,
  width: z.literal(1_280),
}).strict();
