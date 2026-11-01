import { rememberVerifiedTextExecution } from "../capabilities/evidence.js";
import { textReasoningEffective } from "../capabilities/reasoning.js";
import {
  strictJsonValueSchema,
  textGenerationResultSchema,
  textTokenUsageSchema,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
  type TextGenerationResult,
} from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import type { ProviderHttpResponse } from "../http/contracts.js";
import type { LlmProtocolBinding } from "./binding.js";
import { validateLlmRequestAuthority } from "./request.js";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;
const typedArrayByteLengthGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)?.get;

function isSafeProviderHeaderName(name: string): boolean {
  return ![
    "authorization",
    "rawbody",
    "rawproviderresponse",
    "rawmodelresponse",
    "rawresponse",
  ].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());
}

const providerUsageCountsSchema = z.object({
  completion_tokens: z.number().int().safe().nonnegative(),
  prompt_tokens: z.number().int().safe().nonnegative(),
  total_tokens: z.number().int().safe().nonnegative(),
});
const providerUsageSchema = providerUsageCountsSchema.strict().superRefine((usage, context) => {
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

export const openAiChatCompletionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
    }).strict(),
  }).strict()).length(1),
  model: z.string().min(1).max(256),
  usage: providerUsageSchema.optional(),
}).strict();

// External metadata is not part of the canonical response or an authority source.
// Explicit unsupported outputs must be rejected before projecting the text fields.
const chatCompletionWireSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
      refusal: z.union([z.null(), z.literal("")]).optional(),
      tool_calls: z.array(z.never()).max(0).nullish(),
      function_call: z.null().optional(),
      audio: z.null().optional(),
    }),
  })).length(1),
  model: z.string().min(1).max(256),
  usage: providerUsageCountsSchema.nullish(),
});

function decodeChatCompletionWire(value: unknown) {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw invalidResponse();
      pending.push(child);
    }
  }
  const wire = chatCompletionWireSchema.parse(value);
  return openAiChatCompletionSchema.parse({
    choices: wire.choices.map(choice => ({
      finish_reason: choice.finish_reason,
      index: choice.index,
      message: {content: choice.message.content, role: choice.message.role},
    })),
    model: wire.model,
    ...(wire.usage == null ? {} : {usage: wire.usage}),
  });
}

export const openAiModelsListSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1).max(256),
    object: z.literal("model"),
  }).strict()).max(10_000),
  object: z.literal("list"),
}).strict();

export function parseLlmChatResponse(
  binding: LlmProtocolBinding,
  profile: SafeProviderProfileV4,
  request: TextGenerationRequest,
  response: ProviderHttpResponse,
): TextGenerationResult {
  try {
    const authority = validateLlmRequestAuthority(binding, profile, request);
    const snapshot = snapshotLlmHttpResponse(response);
    if (snapshot.status < 200 || snapshot.status >= 300) throw invalidResponse();
    const parsed = decodeChatCompletionWire(
      parseBoundedProviderJson(snapshot.body),
    );
    const choice = parsed.choices[0]!;
    const result = {
      adapter: authority.profile.adapter,
      diagnostics: [],
      ...(authority.request.reasoning === undefined ? {} : { reasoning_effective: textReasoningEffective(authority.model, authority.request) }),
      response: authority.request.response_format === "json"
        ? strictJsonValueSchema.parse(parseAssistantJsonText(
          choice.message.content,
        ))
        : choice.message.content,
      response_format: authority.request.response_format,
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    };
    const validated = textGenerationResultSchema.parse(result);
    rememberVerifiedTextExecution(authority.profile, authority.model, authority.request, validated.response);
    return validated;
  } catch {
    throw invalidResponse();
  }
}

/** Normalize completed assistant JSON text only; HTTP envelopes stay strict JSON. */
export function parseAssistantJsonText(content: string): unknown {
  const encoder = new TextEncoder();
  if (encoder.encode(content).byteLength > MAX_PROVIDER_JSON_BYTES) {
    throw new TypeError("Provider JSON was invalid");
  }
  const text = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const fenced = /^[ \t\r\n]*```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t\r\n]*$/iu.exec(text);
  const value = parseBoundedProviderJson(encoder.encode(fenced?.[1] ?? text));
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        throw new TypeError("Provider JSON was invalid");
      }
      pending.push(child);
    }
  }
  return value;
}

export function parseBoundedProviderJson(body: Uint8Array): unknown {
  try {
    if (!(body instanceof Uint8Array) || body.byteLength > MAX_PROVIDER_JSON_BYTES) {
      throw new TypeError();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    assertBoundedJsonDepth(text);
    parseWithoutDuplicateKeys(text, false);
    return JSON.parse(text) as unknown;
  } catch {
    throw new TypeError("Provider JSON was invalid");
  }
}

export function snapshotLlmHttpResponse(
  response: ProviderHttpResponse,
): ProviderHttpResponse {
  const snapshot = inspectLlmHttpResponse(response);
  if (snapshot.body_byte_length > MAX_PROVIDER_JSON_BYTES) {
    throw invalidResponse();
  }
  const body = new Uint8Array(snapshot.body_byte_length);
  Uint8Array.prototype.set.call(body, snapshot.body);
  return Object.freeze({
    body,
    headers: snapshot.headers,
    status: snapshot.status,
  });
}

export function snapshotLlmHttpResponseMetadata(
  response: ProviderHttpResponse,
): Readonly<Pick<ProviderHttpResponse, "headers" | "status">> {
  const snapshot = inspectLlmHttpResponse(response);
  return Object.freeze({
    headers: snapshot.headers,
    status: snapshot.status,
  });
}

function inspectLlmHttpResponse(
  response: ProviderHttpResponse,
): Readonly<{
  body: Uint8Array;
  body_byte_length: number;
  headers: Readonly<Record<string, string>>;
  status: number;
}> {
  if (
    response === null ||
    typeof response !== "object" ||
    Array.isArray(response) ||
    (Object.getPrototypeOf(response) !== Object.prototype &&
      Object.getPrototypeOf(response) !== null)
  ) {
    throw invalidResponse();
  }
  const expected = ["body", "headers", "status"] as const;
  const keys = Reflect.ownKeys(response);
  if (
    keys.length !== expected.length ||
    keys.some((key) =>
      typeof key !== "string" ||
      !expected.some((name) => name === key)
    )
  ) throw invalidResponse();
  const body = ownEnumerableData(response, "body");
  const status = ownEnumerableData(response, "status");
  const headersValue = ownEnumerableData(response, "headers");
  const bodyByteLength = body instanceof Uint8Array && typedArrayByteLengthGetter !== undefined
    ? typedArrayByteLengthGetter.call(body)
    : undefined;
  if (
    !(body instanceof Uint8Array) ||
    typeof bodyByteLength !== "number" ||
    typeof status !== "number" ||
    !Number.isSafeInteger(status) ||
    status < 100 ||
    status > 599
  ) {
    throw invalidResponse();
  }
  const headers = snapshotHeaders(headersValue);
  return Object.freeze({
    body,
    body_byte_length: bodyByteLength,
    headers,
    status,
  });
}

function snapshotHeaders(value: unknown): Readonly<Record<string, string>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw invalidResponse();
  }
  const capturedHeaders: Record<string, string> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw invalidResponse();
    const headerValue = ownEnumerableData(value, key);
    if (typeof headerValue !== "string") throw invalidResponse();
    Object.defineProperty(capturedHeaders, key, {
      configurable: false,
      enumerable: true,
      value: headerValue,
      writable: false,
    });
  }
  const headerEntries: Array<[string, string]> = [];
  for (const [key, headerValue] of Object.entries(capturedHeaders)) {
    if (
      !isSafeProviderHeaderName(key) ||
      typeof headerValue !== "string" ||
      /[\r\n]/u.test(key) ||
      /[\r\n]/u.test(headerValue) ||
      key.toLowerCase() === "cookie" ||
      key.toLowerCase() === "host" ||
      key.toLowerCase() === ":authority"
    ) throw invalidResponse();
    headerEntries.push([key, headerValue]);
  }
  const headers = Object.fromEntries(headerEntries);
  return Object.freeze(headers);
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw invalidResponse();
  }
  return descriptor.value;
}

function assertBoundedJsonDepth(text: string): void {
  let depth = 0;
  let escaped = false;
  let inString = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_PROVIDER_JSON_DEPTH) throw invalidResponse();
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) throw invalidResponse();
    }
  }
}

function invalidResponse(): TypeError {
  return new TypeError("LLM chat response was invalid");
}
