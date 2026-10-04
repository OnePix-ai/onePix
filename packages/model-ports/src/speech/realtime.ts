import { z } from "zod";

import {
  correlationIdSchema,
  generationCapabilitySelectionSchema,
  generationTaskIdSchema,
} from "../generation/common.js";

export const realtimeSpeechAudioFormatSchema = z.literal("pcm16");
export type RealtimeSpeechAudioFormat = z.infer<
  typeof realtimeSpeechAudioFormatSchema
>;

export const realtimeSpeechTurnDetectionSchema = z.enum([
  "push_to_talk",
  "server_vad",
  "smart_turn",
]);
export type RealtimeSpeechTurnDetection = z.infer<
  typeof realtimeSpeechTurnDetectionSchema
>;

const realtimeVoiceSchema = z.string().min(1).max(64)
  .regex(/^[\p{L}\p{N}_.-]+$/u);

export const realtimeSpeechSessionConfigSchema = z.object({
  correlation_id: correlationIdSchema,
  input_audio_format: realtimeSpeechAudioFormatSchema,
  input_sample_rate_hz: z.literal(16_000),
  max_input_chunk_bytes: z.number().int().min(320).max(32_000),
  max_session_duration_ms: z.number().int().min(1_000).max(300_000),
  output_audio_format: realtimeSpeechAudioFormatSchema,
  output_sample_rate_hz: z.literal(24_000),
  selection: generationCapabilitySelectionSchema,
  task_id: generationTaskIdSchema,
  turn_detection: realtimeSpeechTurnDetectionSchema,
  voice: realtimeVoiceSchema,
}).strict();
export type RealtimeSpeechSessionConfig = z.infer<
  typeof realtimeSpeechSessionConfigSchema
>;

const pcm16BytesSchema = z.instanceof(Uint8Array).superRefine((bytes, context) => {
  if (bytes.byteLength === 0 || bytes.byteLength > 32_000 || bytes.byteLength % 2 !== 0) {
    context.addIssue({
      code: "custom",
      message: "Realtime PCM16 audio must be a bounded non-empty whole-sample chunk",
    });
  }
});

export const realtimeSpeechAudioChunkSchema = z.object({
  bytes: pcm16BytesSchema,
  sequence: z.number().int().safe().nonnegative(),
}).strict();
export type RealtimeSpeechAudioChunk = z.infer<
  typeof realtimeSpeechAudioChunkSchema
>;

export const realtimeSpeechErrorCodeSchema = z.enum([
  "backpressure",
  "cancelled",
  "invalid_audio",
  "invalid_session",
  "protocol_error",
  "provider_error",
  "timeout",
]);
export type RealtimeSpeechErrorCode = z.infer<
  typeof realtimeSpeechErrorCodeSchema
>;

const transcriptSchema = z.string().max(16_384).refine(
  (value) => !/[\p{Cc}\p{Cf}]/u.test(value),
  "Realtime transcript contains unsafe control text",
);

const sessionReadyEventSchema = z.object({
  type: z.literal("session.ready"),
}).strict();
const inputAcceptedEventSchema = z.object({
  sequence: z.number().int().safe().nonnegative(),
  type: z.literal("input.accepted"),
}).strict();
const transcriptDeltaEventSchema = z.object({
  text: transcriptSchema,
  type: z.literal("transcript.delta"),
}).strict();
const transcriptCompletedEventSchema = z.object({
  text: transcriptSchema,
  type: z.literal("transcript.completed"),
}).strict();
const audioDeltaEventSchema = z.object({
  bytes: pcm16BytesSchema,
  type: z.literal("audio.delta"),
}).strict();
const responseCompletedEventSchema = z.object({
  type: z.literal("response.completed"),
}).strict();
const realtimeErrorEventSchema = z.object({
  code: realtimeSpeechErrorCodeSchema,
  type: z.literal("error"),
}).strict();

export const realtimeSpeechEventSchema = z.discriminatedUnion("type", [
  sessionReadyEventSchema,
  inputAcceptedEventSchema,
  transcriptDeltaEventSchema,
  transcriptCompletedEventSchema,
  audioDeltaEventSchema,
  responseCompletedEventSchema,
  realtimeErrorEventSchema,
]);
export type RealtimeSpeechEvent = z.infer<typeof realtimeSpeechEventSchema>;

export const realtimeSpeechPersistedEventSchema = z.discriminatedUnion("type", [
  sessionReadyEventSchema,
  transcriptCompletedEventSchema,
  responseCompletedEventSchema,
  realtimeErrorEventSchema,
]);
export type RealtimeSpeechPersistedEvent = z.infer<
  typeof realtimeSpeechPersistedEventSchema
>;

export interface RealtimeSpeechSessionPort {
  close(): Promise<void>;
  events(): AsyncIterable<RealtimeSpeechEvent>;
  finishInput(signal: AbortSignal): Promise<void>;
  sendAudio(
    chunk: RealtimeSpeechAudioChunk,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface RealtimeSpeechPort {
  openSession(
    config: RealtimeSpeechSessionConfig,
    signal: AbortSignal,
  ): Promise<RealtimeSpeechSessionPort>;
}
