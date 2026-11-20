import { reportedModelIdSchema } from "@onepix/domain";
import { z } from "zod";

import { voiceIdSchema } from "./voice.js";

const maxSpeechCharacters = 20_000;
const maxSpeechDurationSeconds = 3_600;
const diagnosticDetailLimit = 1_024;
const correlationIdSchema = z.string().regex(/^correlation_[a-z0-9]{26}$/u);
const taskIdSchema = z.string().regex(/^(?:[a-z][a-z0-9_-]*|[0-9]{8}_[0-9]{6}_[a-z0-9]+)$/u);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const resourceRefSchema = z.object({
  digest: sha256Schema,
  id: z.string().regex(/^res_[a-z0-9]{26}$/u),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();
const artifactRefSchema = z.object({
  digest: sha256Schema,
  id: z.string().regex(/^art_[a-z0-9]{26}$/u),
  kind: z.literal("audio"),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();
export type ResourceRef = z.infer<typeof resourceRefSchema>;
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

export const speechFormatSchema = z.enum(["mp3", "wav"]);
export type SpeechFormat = z.infer<typeof speechFormatSchema>;

export const speechBudgetSchema = z
  .object({
    max_duration_seconds: z.number().finite().positive().max(maxSpeechDurationSeconds),
    max_text_characters: z.number().int().positive().max(maxSpeechCharacters),
  })
  .strict();
export type SpeechBudget = z.infer<typeof speechBudgetSchema>;

export const speechRequestSchema = z
  .object({
    budget: speechBudgetSchema,
    correlation_id: correlationIdSchema,
    format: speechFormatSchema,
    reference_audio: resourceRefSchema.optional(),
    speed: z.number().finite().transform((value) => Math.max(0.5, Math.min(2, value))),
    task_id: taskIdSchema,
    text: z.string().min(1).max(maxSpeechCharacters),
    voice: voiceIdSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.text.length > value.budget.max_text_characters) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Speech text exceeds the requested budget",
        path: ["text"],
      });
    }
    if (
      value.reference_audio !== undefined &&
      value.reference_audio.task_id !== value.task_id
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Reference audio must belong to the speech task",
        path: ["reference_audio", "task_id"],
      });
    }
  });
export type SpeechSynthesisRequest = z.output<typeof speechRequestSchema>;

export const speechDiagnosticSchema = z
  .object({
    adapter: z.object({ id: z.string().min(1), version: z.string().min(1) }).strict(),
    code: z.enum([
      "MEDIA_CANCELLED",
      "MEDIA_INPUT_INVALID",
      "MEDIA_OUTPUT_INVALID",
      "SPEECH_UNAVAILABLE",
    ]),
    correlation_id: correlationIdSchema,
    detail: z.string().min(1).max(diagnosticDetailLimit),
    retryable: z.boolean(),
    stage: z.literal("speech"),
  })
  .strict();
export type SpeechDiagnostic = z.infer<typeof speechDiagnosticSchema>;

export const speechSynthesisResultSchema = z
  .object({
    reported_model_id: reportedModelIdSchema,
    adapter: z.object({ id: z.string().min(1), version: z.string().min(1) }).strict(),
    artifact: artifactRefSchema,
    channels: z.number().int().positive(),
    diagnostics: z.array(speechDiagnosticSchema),
    duration_seconds: z.number().finite().positive(),
    format: speechFormatSchema,
    sample_rate: z.number().int().positive(),
  })
  .strict();
export type SpeechSynthesisResult = z.infer<typeof speechSynthesisResultSchema>;

const speechOutputMetadataSchema = z
  .object({
    channels: z.number().int().positive(),
    duration_seconds: z.number().finite().positive(),
    sample_rate: z.number().int().positive(),
  })
  .strict();
export type SpeechOutputMetadata = z.infer<typeof speechOutputMetadataSchema>;

export interface SpeechArtifactWriterPort {
  write(
    input: {
      readonly bytes: Uint8Array;
      readonly format: SpeechFormat;
      readonly kind: "audio";
      readonly task_id: string;
    },
    signal: AbortSignal,
  ): Promise<ArtifactRef>;
}

export interface SpeechSynthesisPort {
  synthesize(
    request: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult>;
}

export class SpeechSynthesisError extends Error {
  readonly diagnostic: SpeechDiagnostic;

  constructor(diagnostic: SpeechDiagnostic) {
    super(diagnostic.detail);
    this.name = "SpeechSynthesisError";
    this.diagnostic = diagnostic;
  }
}

export function parseSpeechRequest(value: unknown): SpeechSynthesisRequest {
  return speechRequestSchema.parse(value);
}

export function assertPublishedAudioArtifact(
  artifact: unknown,
  taskId: string,
): ArtifactRef {
  const parsed = artifactRefSchema.parse(artifact);
  if (parsed.kind !== "audio" || parsed.task_id !== taskId) {
    throw new TypeError("Speech artifact publication is invalid");
  }
  return parsed;
}

export async function publishSpeechArtifact(
  request: Pick<SpeechSynthesisRequest, "correlation_id" | "task_id" | "text">,
  adapter: { readonly id: string; readonly version: string },
  writer: SpeechArtifactWriterPort,
  input: Parameters<SpeechArtifactWriterPort["write"]>[0],
  signal: AbortSignal,
): Promise<ArtifactRef> {
  try {
    return assertPublishedAudioArtifact(
      await writer.write(input, signal),
      request.task_id,
    );
  } catch {
    throwIfSpeechAborted(request, adapter, signal);
    throw new SpeechSynthesisError(
      speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Speech artifact publication failed"),
    );
  }
}

export function parseSpeechOutputMetadata(
  request: Pick<SpeechSynthesisRequest, "budget" | "correlation_id" | "text">,
  adapter: { readonly id: string; readonly version: string },
  value: unknown,
): SpeechOutputMetadata {
  const parsed = speechOutputMetadataSchema.safeParse(value);
  if (!parsed.success || parsed.data.duration_seconds > request.budget.max_duration_seconds) {
    throw new SpeechSynthesisError(
      speechDiagnostic(
        request,
        adapter,
        "MEDIA_OUTPUT_INVALID",
        "Speech output metadata is invalid or exceeds the duration budget",
      ),
    );
  }
  return parsed.data;
}

export function parseSpeechSynthesisResult(
  request: Pick<SpeechSynthesisRequest, "correlation_id" | "text">,
  adapter: { readonly id: string; readonly version: string },
  value: unknown,
): SpeechSynthesisResult {
  const parsed = speechSynthesisResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new SpeechSynthesisError(
      speechDiagnostic(request, adapter, "MEDIA_OUTPUT_INVALID", "Speech synthesis result is invalid"),
    );
  }
  return Object.freeze(parsed.data);
}

export function speechDiagnostic(
  request: Pick<SpeechSynthesisRequest, "correlation_id" | "text">,
  adapter: { readonly id: string; readonly version: string },
  code: SpeechDiagnostic["code"],
  detail: string,
  retryable = false,
): SpeechDiagnostic {
  return speechDiagnosticSchema.parse({
    adapter,
    code,
    correlation_id: request.correlation_id,
    detail: redactSpeechDetail(detail, request.text),
    retryable,
    stage: "speech",
  });
}

export function throwIfSpeechAborted(
  request: Pick<SpeechSynthesisRequest, "correlation_id" | "text">,
  adapter: { readonly id: string; readonly version: string },
  signal: AbortSignal,
): void {
  if (signal.aborted) {
    throw new SpeechSynthesisError(
      speechDiagnostic(request, adapter, "MEDIA_CANCELLED", "Speech synthesis cancelled"),
    );
  }
}

export function redactSpeechDetail(value: string, text: string): string {
  const redacted = "[REDACTED]";
  let result = value.replaceAll(text, redacted);
  result = result.replace(/\b(?:basic|bearer)\s+[^\s,;|]+/giu, redacted);
  result = result.replace(/([?&](?:token|key|signature|sig|authorization)=[^&#\s|]*)/giu, redacted);
  result = result.replace(/\b(?:https?|wss?|file):\/\/[^\s,;|'"<>]+/giu, redacted);
  result = result.replace(/\b[a-z]:\\[^\s,;|'"<>]+/giu, redacted);
  result = result.replace(/(^|[\s'"(=])\/(?:[^/\s,;|'"<>]+\/)*[^\s,;|'"<>]*/gu, `$1${redacted}`);
  result = result.replace(
    /\b(?:command|cmd|executable)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;|]+)/giu,
    redacted,
  );
  result = result.replace(/\b(?:art|comfy_output|res|workflow)_[a-z0-9_-]{8,64}\b/giu, redacted);
  return result.length <= diagnosticDetailLimit
    ? result
    : `${result.slice(0, diagnosticDetailLimit - 3)}...`;
}

export function isRetryableSpeechError(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    "retryable" in value &&
    (value as { readonly retryable?: unknown }).retryable === true
  );
}
