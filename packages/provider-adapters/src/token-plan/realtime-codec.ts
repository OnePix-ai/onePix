import { Buffer } from "node:buffer";

import {
  realtimeSpeechAudioChunkSchema,
  realtimeSpeechEventSchema,
  realtimeSpeechSessionConfigSchema,
  type RealtimeSpeechEvent,
  type RealtimeSpeechSessionConfig,
} from "@onepix/model-ports";
import { z } from "zod";

import { parseBoundedProviderJson } from "../llm/response.js";

const textEncoder = new TextEncoder();
const protocolError = "token_plan_realtime_protocol_invalid";

const safeTranscriptSchema = z.string().max(16_384).refine(
  (value) => !/[\p{Cc}\p{Cf}]/u.test(value),
);
const eventBaseShape = {
  event_id: z.string().min(1).max(256),
};
const handshakeSchema = z.object({
  ...eventBaseShape,
  session: z.object({
    model: z.string().min(1).max(128),
    object: z.literal("realtime.session"),
  }),
  type: z.enum(["session.created", "session.updated"]),
});
const transcriptDeltaSchema = z.object({
  ...eventBaseShape,
  text: safeTranscriptSchema,
  type: z.literal("conversation.item.input_audio_transcription.delta"),
});
const transcriptCompletedSchema = z.object({
  ...eventBaseShape,
  transcript: safeTranscriptSchema,
  type: z.enum([
    "conversation.item.input_audio_transcription.completed",
    "response.audio_transcript.done",
  ]),
});
const outputTranscriptDeltaSchema = z.object({
  ...eventBaseShape,
  delta: safeTranscriptSchema,
  type: z.enum(["response.audio_transcript.delta", "response.text.delta"]),
});
const outputTextCompletedSchema = z.object({
  ...eventBaseShape,
  text: safeTranscriptSchema,
  type: z.literal("response.text.done"),
});
const audioDeltaSchema = z.object({
  ...eventBaseShape,
  delta: z.string().min(4).max(64_000),
  type: z.literal("response.audio.delta"),
});
const responseDoneSchema = z.object({
  ...eventBaseShape,
  response: z.object({
    status: z.enum(["cancelled", "completed", "failed"]),
  }),
  type: z.literal("response.done"),
});
const providerErrorSchema = z.object({
  ...eventBaseShape,
  error: z.object({
    type: z.string().min(1).max(128),
  }),
  type: z.literal("error"),
});
const typeOnlyEventSchema = z.object({
  ...eventBaseShape,
  type: z.string().min(1).max(128),
});

const ignoredServerEvents = new Set([
  "conversation.item.ambient_audio_transcription.completed",
  "conversation.item.ambient_audio_transcription.delta",
  "conversation.item.created",
  "conversation.item.deleted",
  "conversation.item.input_audio_transcription.failed",
  "conversation.item.retrieved",
  "input_audio_buffer.cleared",
  "input_audio_buffer.committed",
  "input_audio_buffer.speech_started",
  "input_audio_buffer.speech_stopped",
  "response.audio.done",
  "response.content_part.added",
  "response.content_part.done",
  "response.created",
  "response.function_call_arguments.delta",
  "response.function_call_arguments.done",
  "response.output_item.added",
  "response.output_item.done",
  "session.created",
  "session.updated",
]);

export function encodeTokenPlanRealtimeSessionUpdate(
  configValue: RealtimeSpeechSessionConfig,
): string {
  const config = realtimeSpeechSessionConfigSchema.parse(configValue);
  const turnDetection = config.turn_detection === "push_to_talk"
    ? null
    : config.turn_detection === "server_vad"
      ? { silence_duration_ms: 800, threshold: 0.5, type: "server_vad" }
      : { type: "smart_turn" };
  return JSON.stringify({
    session: {
      input_audio_format: "pcm",
      modalities: ["text", "audio"],
      output_audio_format: "pcm",
      turn_detection: turnDetection,
      voice: config.voice,
    },
    type: "session.update",
  });
}

export function encodeTokenPlanRealtimeAudioAppend(bytesValue: Uint8Array): string {
  const bytes = realtimeSpeechAudioChunkSchema.parse({
    bytes: bytesValue,
    sequence: 0,
  }).bytes;
  return JSON.stringify({
    audio: Buffer.from(bytes).toString("base64"),
    type: "input_audio_buffer.append",
  });
}

export function encodeTokenPlanRealtimeInputCommit(): readonly string[] {
  return Object.freeze([
    JSON.stringify({ type: "input_audio_buffer.commit" }),
    JSON.stringify({ type: "response.create" }),
  ]);
}

export function decodeTokenPlanRealtimeHandshake(
  frame: string | Uint8Array,
  expectedType: "session.created" | "session.updated",
  expectedModel: string,
): void {
  try {
    if (typeof frame !== "string") throw new Error(protocolError);
    const parsed = handshakeSchema.parse(parseFrame(frame));
    if (parsed.type !== expectedType || parsed.session.model !== expectedModel) {
      throw new Error(protocolError);
    }
  } catch {
    throw new Error(protocolError);
  }
}

export function decodeTokenPlanRealtimeServerEvent(
  frame: string | Uint8Array,
): RealtimeSpeechEvent | undefined {
  try {
    if (typeof frame !== "string") throw new Error(protocolError);
    const value = parseFrame(frame);
    const type = typeOnlyEventSchema.parse(value).type;
    let event: RealtimeSpeechEvent | undefined;
    if (type === "conversation.item.input_audio_transcription.delta") {
      const parsed = transcriptDeltaSchema.parse(value);
      event = { text: parsed.text, type: "transcript.delta" };
    } else if (
      type === "conversation.item.input_audio_transcription.completed" ||
      type === "response.audio_transcript.done"
    ) {
      const parsed = transcriptCompletedSchema.parse(value);
      event = { text: parsed.transcript, type: "transcript.completed" };
    } else if (
      type === "response.audio_transcript.delta" ||
      type === "response.text.delta"
    ) {
      const parsed = outputTranscriptDeltaSchema.parse(value);
      event = { text: parsed.delta, type: "transcript.delta" };
    } else if (type === "response.text.done") {
      const parsed = outputTextCompletedSchema.parse(value);
      event = { text: parsed.text, type: "transcript.completed" };
    } else if (type === "response.audio.delta") {
      const parsed = audioDeltaSchema.parse(value);
      event = { bytes: decodeCanonicalBase64(parsed.delta), type: "audio.delta" };
    } else if (type === "response.done") {
      const status = responseDoneSchema.parse(value).response.status;
      event = status === "completed"
        ? { type: "response.completed" }
        : { code: status === "cancelled" ? "cancelled" : "provider_error", type: "error" };
    } else if (type === "error") {
      providerErrorSchema.parse(value);
      event = { code: "provider_error", type: "error" };
    } else if (!ignoredServerEvents.has(type)) {
      throw new Error(protocolError);
    }
    return event === undefined ? undefined : realtimeSpeechEventSchema.parse(event);
  } catch {
    throw new Error(protocolError);
  }
}

function parseFrame(frame: string): unknown {
  if (textEncoder.encode(frame).byteLength > 1024 * 1024) {
    throw new Error(protocolError);
  }
  return parseBoundedProviderJson(textEncoder.encode(frame));
}

function decodeCanonicalBase64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
    throw new Error(protocolError);
  }
  const decoded = Buffer.from(value, "base64");
  const bytes = new Uint8Array(decoded.byteLength);
  bytes.set(decoded);
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > 32_000 ||
    bytes.byteLength % 2 !== 0 ||
    Buffer.from(bytes).toString("base64") !== value
  ) throw new Error(protocolError);
  return bytes;
}
