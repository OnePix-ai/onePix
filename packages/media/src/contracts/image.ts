import { z } from "zod";

import { sha256Schema } from "@onepix/domain";

import { mediaLimits } from "./policy.js";

const imageDimensionSchema = z.number().int().positive();

export const imageSummarySchema = z
  .object({
    has_alpha: z.boolean(),
    height: imageDimensionSchema,
    sha256: sha256Schema,
    width: imageDimensionSchema,
  })
  .strict()
  .superRefine((image, context) => {
    if (image.width * image.height > mediaLimits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Image pixels exceed the media-resources canvas limit",
        path: ["width"],
      });
    }
  });

export type ImageSummary = z.infer<typeof imageSummarySchema>;
