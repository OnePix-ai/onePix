import { textTokenUsageSchema, type TextTokenUsage } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_SSE_FRAME_BYTES = 256 * 1_024;
const MAX_SSE_STREAM_BYTES = 8 * 1_024 * 1_024;
const MAX_SSE_EVENTS = 100_000;

const providerUsageSchema = z.object({
  completion_tokens: z.number().int().safe().nonnegative(),
  prompt_tokens: z.number().int().safe().nonnegative(),
  total_tokens: z.number().int().safe().nonnegative(),
}).passthrough().superRefine((usage, context) => {
  if (usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Total tokens must equal prompt plus completion tokens",
      path: ["total_tokens"],
    });
  }
}).transform((usage) => textTokenUsageSchema.parse({
  input_tokens: usage.prompt_tokens,
  output_tokens: usage.completion_tokens,
  total_tokens: usage.total_tokens,
}));

const openAiChatChunkSchema = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullable().optional(),
    }).passthrough(),
    finish_reason: z.string().nullable().optional(),
    index: z.literal(0),
  }).passthrough()).max(1),
  usage: providerUsageSchema.nullable().optional(),
}).passthrough();

export type OpenAiChatSseEvent =
  | Readonly<{ content: string; type: "content.delta" }>
  | Readonly<{ type: "response.completed"; usage?: TextTokenUsage }>;

export async function* decodeOpenAiChatCompletionSse(
  source: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<OpenAiChatSseEvent> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let bytes = 0;
  let eventCount = 0;
  let finished = false;
  let sawStop = false;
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
        if (data === "[DONE]") {
          if (!sawStop) throw invalidSse();
          finished = true;
          yield Object.freeze({
            type: "response.completed" as const,
            ...(usage === undefined ? {} : { usage }),
          });
          break;
        }
        const parsed = parseChunk(data);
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
      if (finished) return;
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
  if (!finished || buffer.length > 0) throw invalidSse();
}

function frameBoundary(value: string): { index: number; length: number } | undefined {
  const match = /\r\n\r\n|\n\n|\r\r/u.exec(value);
  return match === null ? undefined : { index: match.index, length: match[0].length };
}

function frameData(frame: string): string | undefined {
  const lines = frame.split(/\r\n|\n|\r/u);
  const values: string[] = [];
  for (const line of lines) {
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

function parseChunk(value: string): z.infer<typeof openAiChatChunkSchema> {
  try {
    if (new TextEncoder().encode(value).byteLength > MAX_SSE_FRAME_BYTES) throw invalidSse();
    parseWithoutDuplicateKeys(value, false);
    return openAiChatChunkSchema.parse(JSON.parse(value) as unknown);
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
