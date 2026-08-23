import { resourceRefSchema } from "@onepix/domain";
import { z } from "zod";

import { capabilitySelectionSchema } from "./capability.js";

const languageHintSchema = z.string()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u);

export const audioTranscriptionInputSchema = z.object({
  audio: resourceRefSchema,
  language_hints: z.array(languageHintSchema).max(16),
  prompt: z.string().min(1).max(10_000).optional(),
  schema_version: z.literal(1),
  selection: capabilitySelectionSchema,
}).strict().superRefine((input, context) => {
  const normalized = input.language_hints.map((hint) => hint.toLowerCase());
  if (new Set(normalized).size !== normalized.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription language hints must be unique",
      path: ["language_hints"],
    });
  }
});

export type AudioTranscriptionInputV1 = z.output<
  typeof audioTranscriptionInputSchema
>;
