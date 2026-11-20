import { reportedModelIdSchema } from "@onepix/domain";
import { z } from "zod";

import {
  adapterIdentitySchema,
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationDiagnosticSchema,
  generationResourceRefSchema,
  generationTaskIdSchema,
} from "./common.js";
import { textTokenUsageSchema } from "./text.js";

const languageHintSchema = z.string()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u);

export const audioTranscriptionRequestSchema = z.object({
  audio: generationResourceRefSchema,
  correlation_id: correlationIdSchema,
  language_hints: z.array(languageHintSchema).max(16),
  prompt: z.string().min(1).max(10_000).optional(),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
}).strict().superRefine((request, context) => {
  if (request.audio.task_id !== request.task_id) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription audio must belong to the transcription task",
      path: ["audio", "task_id"],
    });
  }
  const normalized = request.language_hints.map((hint) => hint.toLowerCase());
  if (new Set(normalized).size !== normalized.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Transcription language hints must be unique",
      path: ["language_hints"],
    });
  }
});
export type AudioTranscriptionRequest = z.infer<
  typeof audioTranscriptionRequestSchema
>;

export const audioTranscriptionResultSchema = z.object({
  reported_model_id: reportedModelIdSchema,
  adapter: adapterIdentitySchema,
  diagnostics: z.array(generationDiagnosticSchema),
  transcript: z.string().min(1).max(100_000),
  usage: textTokenUsageSchema.optional(),
}).strict();
export type AudioTranscriptionResult = z.infer<
  typeof audioTranscriptionResultSchema
>;

export interface AudioTranscriptionPort {
  transcribe(
    request: AudioTranscriptionRequest,
    signal: AbortSignal,
  ): Promise<AudioTranscriptionResult>;
}
