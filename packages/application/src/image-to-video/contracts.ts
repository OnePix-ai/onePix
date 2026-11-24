import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "../capability.js";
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
  schema_version: z.literal(2),
  selection: capabilitySelectionSchema,
}).strict();

export const imageToVideoInputSchema = z.object({
  height: z.literal([720, 1_080]).describe("Match 720 to width 1280 or 1080 to width 1920."),
  images: imageListSchema,
  parameters: standardSafeJsonRecordSchema,
  prompt: motionPromptSchema,
  schema_version: z.literal(2),
  selection: capabilitySelectionSchema,
  width: z.literal([1_280, 1_920]),
}).strict().refine(
  ({ width, height }) => width * 9 === height * 16,
  { message: "Image-to-Video requires a 1280×720 or 1920×1080 canvas", path: ["height"] },
);

export type ImageToVideoDraftInputV2 = z.output<
  typeof imageToVideoDraftInputSchema
>;
export type ImageToVideoInputV2 = z.output<typeof imageToVideoInputSchema>;
