import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import type { ProviderHttpResponse } from "../http/contracts.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import {
  geminiTtsResponseSchema,
  minimaxTtsResponseSchema,
  mimoTtsResponseSchema,
} from "./provider-codecs/index.js";

export const MAX_DIRECT_TTS_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_TTS_JSON_BYTES = 64 * 1024 * 1024;
const MAX_TTS_JSON_DEPTH = 64;
const typedArrayByteLengthGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "byteLength",
)?.get;

export interface DecodedTtsAudio {
  readonly bytes: Uint8Array;
  readonly source_audio_format: "auto" | "pcm-s16le-24000-mono";
}

export function decodeTtsResponse(
  binding: DirectTtsProtocolBinding,
  response: ProviderHttpResponse,
): DecodedTtsAudio {
  try {
    const snapshot = snapshotTtsHttpResponse(response);
    if (snapshot.status < 200 || snapshot.status >= 300) throw invalidResponse();
    if (binding.response_codec === "binary") {
      assertBinaryContentType(snapshot.headers);
      return Object.freeze({
        bytes: ownedNonEmptyBytes(snapshot.body),
        source_audio_format: "auto" as const,
      });
    }
    assertJsonContentType(snapshot.headers);
    const json = parseBoundedTtsJson(snapshot.body);
    switch (binding.response_codec) {
      case "json-base64": {
        const parsed = geminiTtsResponseSchema.parse(json);
        const audio = parsed.steps[0]!.content[0]!;
        return Object.freeze({
          bytes: decodeCanonicalBase64(audio.data),
          source_audio_format: audio.mime_type === "audio/l16" &&
            (audio.channels === undefined || audio.channels === 1) &&
            (audio.sample_rate === undefined || audio.sample_rate === 24_000)
            ? "pcm-s16le-24000-mono" as const
            : "auto" as const,
        });
      }
      case "json-hex": {
        const parsed = minimaxTtsResponseSchema.parse(json);
        return Object.freeze({
          bytes: decodeCanonicalHex(parsed.data.audio),
          source_audio_format: "auto" as const,
        });
      }
      case "audio-chat-json": {
        const parsed = mimoTtsResponseSchema.parse(json);
        return Object.freeze({
          bytes: decodeCanonicalBase64(parsed.choices[0]!.message.audio.data),
          source_audio_format: "auto" as const,
        });
      }
    }
  } catch {
    throw invalidResponse();
  }
}

export function snapshotTtsHttpResponseMetadata(
  response: ProviderHttpResponse,
): Readonly<Pick<ProviderHttpResponse, "headers" | "status">> {
  try {
    const snapshot = inspectTtsHttpResponse(response);
    return Object.freeze({
      headers: snapshot.headers,
      status: snapshot.status,
    });
  } catch {
    throw invalidResponse();
  }
}

function snapshotTtsHttpResponse(response: ProviderHttpResponse): ProviderHttpResponse {
  const inspected = inspectTtsHttpResponse(response);
  if (
    inspected.body_byte_length < 1 ||
    inspected.body_byte_length > MAX_DIRECT_TTS_AUDIO_BYTES
  ) {
    throw invalidResponse();
  }
  const body = new Uint8Array(inspected.body_byte_length);
  Uint8Array.prototype.set.call(body, inspected.body);
  return Object.freeze({
    body,
    headers: inspected.headers,
    status: inspected.status,
  });
}

function inspectTtsHttpResponse(response: ProviderHttpResponse): Readonly<{
  body: Uint8Array;
  body_byte_length: number;
  headers: Readonly<Record<string, string>>;
  status: number;
}> {
  if (!isPlainRecord(response)) throw invalidResponse();
  const expected = ["body", "headers", "status"] as const;
  const keys = Reflect.ownKeys(response);
  if (
    keys.length !== expected.length ||
    keys.some((key) => typeof key !== "string" || !expected.includes(key as never))
  ) {
    throw invalidResponse();
  }
  const bodyValue = ownEnumerableData(response, "body");
  const headersValue = ownEnumerableData(response, "headers");
  const status = ownEnumerableData(response, "status");
  const byteLength = bodyValue instanceof Uint8Array && typedArrayByteLengthGetter !== undefined
    ? typedArrayByteLengthGetter.call(bodyValue)
    : undefined;
  if (
    !(bodyValue instanceof Uint8Array) ||
    typeof byteLength !== "number" ||
    byteLength < 0 ||
    typeof status !== "number" ||
    !Number.isSafeInteger(status) ||
    status < 100 ||
    status > 599
  ) {
    throw invalidResponse();
  }
  return Object.freeze({
    body: bodyValue,
    body_byte_length: byteLength,
    headers: snapshotHeaders(headersValue),
    status,
  });
}

function snapshotHeaders(value: unknown): Readonly<Record<string, string>> {
  if (!isPlainRecord(value)) throw invalidResponse();
  const entries: Array<readonly [string, string]> = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw invalidResponse();
    const headerValue = ownEnumerableData(value, key);
    if (
      typeof headerValue !== "string" ||
      /[\r\n]/u.test(key) ||
      /[\r\n]/u.test(headerValue) ||
      ["authorization", "cookie", "host", ":authority"].includes(key.toLowerCase())
    ) {
      throw invalidResponse();
    }
    entries.push([key.toLowerCase(), headerValue]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function assertBinaryContentType(headers: Readonly<Record<string, string>>): void {
  const contentType = normalizedContentType(headers["content-type"]);
  if (!["application/octet-stream", "audio/mpeg", "audio/wav", "audio/x-wav"].includes(contentType)) {
    throw invalidResponse();
  }
}

function assertJsonContentType(headers: Readonly<Record<string, string>>): void {
  if (normalizedContentType(headers["content-type"]) !== "application/json") {
    throw invalidResponse();
  }
}

function normalizedContentType(value: string | undefined): string {
  if (value === undefined || /[\r\n]/u.test(value)) throw invalidResponse();
  return value.split(";", 1)[0]!.trim().toLowerCase();
}

function ownedNonEmptyBytes(value: Uint8Array): Uint8Array {
  if (value.byteLength < 1 || value.byteLength > MAX_DIRECT_TTS_AUDIO_BYTES) {
    throw invalidResponse();
  }
  return value.slice();
}

function decodeCanonicalBase64(value: string): Uint8Array {
  if (
    value.length < 4 ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)
  ) {
    throw invalidResponse();
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedLength = (value.length / 4) * 3 - padding;
  if (decodedLength < 1 || decodedLength > MAX_DIRECT_TTS_AUDIO_BYTES) {
    throw invalidResponse();
  }
  const decoded = globalThis.atob(value);
  if (decoded.length !== decodedLength || globalThis.btoa(decoded) !== value) {
    throw invalidResponse();
  }
  const output = new Uint8Array(decodedLength);
  for (let index = 0; index < decodedLength; index += 1) {
    output[index] = decoded.charCodeAt(index);
  }
  return output;
}

function decodeCanonicalHex(value: string): Uint8Array {
  if (
    value.length < 2 ||
    value.length % 2 !== 0 ||
    !/^[0-9a-f]+$/u.test(value) ||
    value.length / 2 > MAX_DIRECT_TTS_AUDIO_BYTES
  ) {
    throw invalidResponse();
  }
  const output = new Uint8Array(value.length / 2);
  for (let index = 0; index < output.length; index += 1) {
    output[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return output;
}

function parseBoundedTtsJson(body: Uint8Array): unknown {
  if (body.byteLength > MAX_TTS_JSON_BYTES) throw invalidResponse();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  assertBoundedJsonDepth(text);
  parseWithoutDuplicateKeys(text, false);
  return JSON.parse(text) as unknown;
}

function assertBoundedJsonDepth(text: string): void {
  let depth = 0;
  let escaped = false;
  let inString = false;
  for (const character of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_TTS_JSON_DEPTH) throw invalidResponse();
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) throw invalidResponse();
    }
  }
  if (depth !== 0 || inString) throw invalidResponse();
}

function ownEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
    throw invalidResponse();
  }
  return descriptor.value;
}

function isPlainRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalidResponse(): TypeError {
  return new TypeError("Direct TTS response was invalid");
}
