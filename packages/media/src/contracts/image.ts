import { z } from "zod";

import { sha256Schema } from "@onepix/domain";

import { m3Limits } from "./policy.js";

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
    if (image.width * image.height > m3Limits.maxCanvasPixels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Image pixels exceed the M3 canvas limit",
        path: ["width"],
      });
    }
  });

export type ImageSummary = z.infer<typeof imageSummarySchema>;
