import { chatTokenUsageSchema } from "../core/token-usage.js";
import { readReportedModelId } from "../core/reported-model.js";
import { type TextTokenUsage } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";
import { normalizeDashScopeChat } from "./bailian.js";

const MAX_SSE_FRAME_BYTES = 256 * 1_024;
const MAX_SSE_STREAM_BYTES = 8 * 1_024 * 1_024;
const MAX_SSE_EVENTS = 100_000;

const openAiChatChunkSchema = z.object({
  error: z.null().optional(),
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullable().optional(),
      refusal: z.union([z.null(), z.literal("")]).optional(),
      tool_calls: z.array(z.never()).max(0).nullish(),
      function_call: z.null().optional(),
      audio: z.null().optional(),
    }).passthrough(),
    finish_reason: z.string().nullable().optional(),
    index: z.literal(0),
  }).passthrough()).max(1),
  model: z.unknown().transform(readReportedModelId).optional(),
  usage: chatTokenUsageSchema,
}).passthrough();

export type OpenAiChatSseEvent =
  | Readonly<{ content: string; type: "content.delta" }>
  | Readonly<{ type: "response.completed"; usage?: TextTokenUsage; reported_model_id?: string }>;

export function decodeOpenAiChatCompletionSse(
  source: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<OpenAiChatSseEvent> {
  return decodeChatSse(source, signal, false);
}

export async function* decodeChatSse(
  source: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  dashScope: boolean,
): AsyncIterable<OpenAiChatSseEvent> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let bytes = 0;
  let eventCount = 0;
  let sawDone = false;
  let sawStop = false;
  let reportedModel: string | undefined;
  let usage: TextTokenUsage | undefined;

  try {
    for await (const chunk of source) {
      assertActive(signal);
      if (!(chunk instanceof Uint8Array)) throw invalidSse();
      bytes += chunk.byteLength;
      if (bytes > MAX_SSE_STREAM_BYTES) throw invalidSse();
      buffer += decoder.decode(chunk, { stream: true });

      for (;;) {
        const boundary = frameBoundary(buffer);
        if (boundary === undefined) break;
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        eventCount += 1;
        if (eventCount > MAX_SSE_EVENTS) throw invalidSse();
        const data = frameData(frame);
        if (data === undefined) continue;
        if (sawDone) throw invalidSse();
        if (data === "[DONE]") {
          if (!sawStop) throw invalidSse();
          sawDone = true;
          continue;
        }
        const parsed = parseChunk(data, dashScope);
        if (sawStop && parsed.choices.length > 0) throw invalidSse();
        if (parsed.model) reportedModel = parsed.model;
        if (parsed.usage !== null && parsed.usage !== undefined) usage = parsed.usage;
        const choice = parsed.choices[0];
        if (choice?.finish_reason !== null && choice?.finish_reason !== undefined) {
          if (choice.finish_reason !== "stop") throw invalidSse();
          sawStop = true;
        }
        const content = choice?.delta.content;
        if (content !== undefined && content !== null && content.length > 0) {
          yield Object.freeze({ content, type: "content.delta" as const });
        }
      }
      if (sawDone) break;
      if (new TextEncoder().encode(buffer).byteLength > MAX_SSE_FRAME_BYTES) {
        throw invalidSse();
      }
    }
    assertActive(signal);
    buffer += decoder.decode();
  } catch (value) {
    if (signal.aborted) throw abortedSse();
    if (value instanceof TypeError && value.message === "Provider SSE was invalid") throw value;
    throw invalidSse();
  }
  if (!sawStop || buffer.trim().length > 0) throw invalidSse();
  yield Object.freeze({
    type: "response.completed" as const,
    ...(reportedModel ? { reported_model_id: reportedModel } : {}),
    ...(usage === undefined ? {} : { usage }),
  });
}

function frameBoundary(value: string): { index: number; length: number } | undefined {
  const match = /\r\n\r\n|\n\n|\r\r/u.exec(value);
  return match === null ? undefined : { index: match.index, length: match[0].length };
}

function frameData(frame: string): string | undefined {
  const lines = frame.split(/\r\n|\n|\r/u);
  const values: string[] = [];
  for (const line of lines) {
    if (/^event: ?error$/u.test(line)) throw invalidSse();
    if (line === "" || line.startsWith(":")) continue;
    if (line === "data") {
      values.push("");
      continue;
    }
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      values.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }
  return values.length === 0 ? undefined : values.join("\n");
}

function parseChunk(value: string, dashScope: boolean): z.infer<typeof openAiChatChunkSchema> {
  try {
    if (new TextEncoder().encode(value).byteLength > MAX_SSE_FRAME_BYTES) throw invalidSse();
    parseWithoutDuplicateKeys(value, false);
    const raw = JSON.parse(value) as unknown;
    return openAiChatChunkSchema.parse(dashScope ? normalizeDashScopeChat(raw, true) : raw);
  } catch {
    throw invalidSse();
  }
}

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw abortedSse();
}

function invalidSse(): TypeError {
  return new TypeError("Provider SSE was invalid");
}

function abortedSse(): DOMException {
  return new DOMException("Provider SSE was cancelled", "AbortError");
}
