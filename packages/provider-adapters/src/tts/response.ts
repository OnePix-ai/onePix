import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

import type { ProviderHttpResponse } from "../http/contracts.js";
import type { DirectTtsProtocolBinding } from "./binding.js";
import {
  dashScopeTokenPlanTtsResponseSchema,
  dashScopeTtsResponseSchema,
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

export type DecodedTtsAudio = Readonly<{
  readonly reported_model_id?: string;
  readonly kind: "bytes";
  readonly bytes: Uint8Array;
  readonly source_audio_format: "auto" | "pcm-s16le-24000-mono";
}> | Readonly<{
  readonly reported_model_id?: string;
  readonly kind: "url";
  readonly source: string;
  readonly source_audio_format: "auto";
}>;

type TtsJsonAudioValuePath =
  | "output.audio"
  | "output.choices.message.content.audio";
type TtsJsonAudioUrlPath =
  | "output.audio_url"
  | "output.url"
  | TtsJsonAudioValuePath
  | `${TtsJsonAudioValuePath}.audio_url`
  | `${TtsJsonAudioValuePath}.url`;
type TtsJsonAudioUrlClass =
  | "credentials"
  | "http"
  | "https-nondefault-port"
  | "https-valid"
  | "invalid"
  | "too-long"
  | "unsupported-protocol";
type TtsJsonAudioFailureDetail =
  | "TTS_JSON_RESPONSE_AUDIO_DATA"
  | `TTS_JSON_RESPONSE_AUDIO_URL:${TtsJsonAudioUrlPath}:${TtsJsonAudioUrlClass}`;

export function decodeTtsResponse(
  binding: DirectTtsProtocolBinding,
  response: ProviderHttpResponse,
): DecodedTtsAudio {
  try {
    const snapshot = snapshotTtsHttpResponse(response);
    if (snapshot.status < 200 || snapshot.status >= 300) throw invalidResponse();
    if (binding.response_codec === "json-audio-url" ||
        (binding.request_codec === "dashscope-token-plan-binary" &&
         normalizedContentType(snapshot.headers["content-type"]) === "application/json")) {
      assertJsonContentType(snapshot.headers);
      const schema = binding.response_codec === "json-audio-url"
        ? dashScopeTtsResponseSchema
        : dashScopeTokenPlanTtsResponseSchema;
      const parsed = schema.parse(parseBoundedTtsJson(snapshot.body));
      return Object.freeze({
        ...(parsed.model ? { reported_model_id: parsed.model } : {}),
        kind: "url" as const,
        source: parsed.output.audio.url,
        source_audio_format: "auto" as const,
      });
    }
    if (binding.response_codec === "binary") {
      assertBinaryContentType(snapshot.headers);
      return Object.freeze({
        bytes: ownedNonEmptyBytes(snapshot.body),
        kind: "bytes" as const,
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
          ...(parsed.model ? { reported_model_id: parsed.model } : {}),
          bytes: decodeCanonicalBase64(audio.data),
          kind: "bytes" as const,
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
          ...(parsed.model ? { reported_model_id: parsed.model } : {}),
          bytes: decodeCanonicalHex(parsed.data.audio),
          kind: "bytes" as const,
          source_audio_format: "auto" as const,
        });
      }
      case "audio-chat-json": {
        const parsed = mimoTtsResponseSchema.parse(json);
        return Object.freeze({
          ...(parsed.model ? { reported_model_id: parsed.model } : {}),
          bytes: decodeCanonicalBase64(parsed.choices[0]!.message.audio.data),
          kind: "bytes" as const,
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

export function safeTtsResponseMetadataFailureDetail(
  response: unknown,
): `TTS_RESPONSE_METADATA_INVALID:${"body" | "headers" | "keys" | "response" | "status" | "unknown"}` {
  try {
    if (!isPlainRecord(response)) return "TTS_RESPONSE_METADATA_INVALID:response";
    const expected = ["body", "headers", "status"] as const;
    const keys = Reflect.ownKeys(response);
    if (
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key as never))
    ) {
      return "TTS_RESPONSE_METADATA_INVALID:keys";
    }
    let body: unknown;
    let headers: unknown;
    let status: unknown;
    try {
      body = ownEnumerableData(response, "body");
      headers = ownEnumerableData(response, "headers");
      status = ownEnumerableData(response, "status");
    } catch {
      return "TTS_RESPONSE_METADATA_INVALID:keys";
    }
    let byteLength: unknown;
    try {
      byteLength = body instanceof Uint8Array && typedArrayByteLengthGetter !== undefined
        ? typedArrayByteLengthGetter.call(body)
        : undefined;
    } catch {
      return "TTS_RESPONSE_METADATA_INVALID:body";
    }
    if (typeof byteLength !== "number" || byteLength < 0) {
      return "TTS_RESPONSE_METADATA_INVALID:body";
    }
    if (
      typeof status !== "number" ||
      !Number.isSafeInteger(status) ||
      status < 100 ||
      status > 599
    ) {
      return "TTS_RESPONSE_METADATA_INVALID:status";
    }
    try {
      snapshotHeaders(headers);
    } catch {
      return "TTS_RESPONSE_METADATA_INVALID:headers";
    }
    return "TTS_RESPONSE_METADATA_INVALID:unknown";
  } catch {
    return "TTS_RESPONSE_METADATA_INVALID:response";
  }
}

export function safeTtsResponseFailureDetail(
  response: ProviderHttpResponse,
): "TTS_JSON_RESPONSE_AUDIO_DATA" |
  "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE" |
  "TTS_JSON_RESPONSE_PROVIDER_ERROR" |
  TtsJsonAudioFailureDetail |
  undefined {
  try {
    const snapshot = snapshotTtsHttpResponse(response);
    if (normalizedContentType(snapshot.headers["content-type"]) !== "application/json") {
      return undefined;
    }
    const json = parseBoundedTtsJson(snapshot.body);
    if (!isPlainRecord(json)) return undefined;
    const code = ownOptionalEnumerableData(json, "code");
    const error = ownOptionalEnumerableData(json, "error");
    if (
      (typeof code === "string" && code.length > 0) ||
      typeof error === "string" ||
      isPlainRecord(error)
    ) {
      return "TTS_JSON_RESPONSE_PROVIDER_ERROR";
    }
    const output = ownOptionalEnumerableData(json, "output");
    if (isPlainRecord(output)) {
      const audioKind = classifyKnownJsonAudio(output);
      if (audioKind !== undefined) return audioKind;
    }
    return output === undefined ? undefined : "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE";
  } catch {
    return undefined;
  }
}

function classifyKnownJsonAudio(
  output: object,
): TtsJsonAudioFailureDetail | undefined {
  const audioUrl = ownOptionalEnumerableData(output, "audio_url");
  if (typeof audioUrl === "string" && audioUrl.length > 0) {
    return ttsJsonAudioUrlDetail("output.audio_url", audioUrl);
  }
  const directUrl = ownOptionalEnumerableData(output, "url");
  if (typeof directUrl === "string" && directUrl.length > 0) {
    return ttsJsonAudioUrlDetail("output.url", directUrl);
  }
  const directAudio = classifyJsonAudioValue(
    ownOptionalEnumerableData(output, "audio"),
    "output.audio",
  );
  if (directAudio !== undefined) return directAudio;
  const choices = ownOptionalEnumerableData(output, "choices");
  if (!Array.isArray(choices)) return undefined;
  for (const choice of choices.slice(0, 8)) {
    if (!isPlainRecord(choice)) continue;
    const message = ownOptionalEnumerableData(choice, "message");
    if (!isPlainRecord(message)) continue;
    const content = ownOptionalEnumerableData(message, "content");
    const items = Array.isArray(content) ? content.slice(0, 16) : [content];
    for (const item of items) {
      if (!isPlainRecord(item)) continue;
      const audio = classifyJsonAudioValue(
        ownOptionalEnumerableData(item, "audio"),
        "output.choices.message.content.audio",
      );
      if (audio !== undefined) return audio;
    }
  }
  return undefined;
}

function classifyJsonAudioValue(
  value: unknown,
  path: TtsJsonAudioValuePath,
): TtsJsonAudioFailureDetail | undefined {
  if (typeof value === "string" && value.length > 0) {
    try {
      new URL(value);
      return ttsJsonAudioUrlDetail(path, value);
    } catch {
      return "TTS_JSON_RESPONSE_AUDIO_DATA";
    }
  }
  if (!isPlainRecord(value)) return undefined;
  const directUrl = ownOptionalEnumerableData(value, "url");
  const audioUrl = ownOptionalEnumerableData(value, "audio_url");
  const url = directUrl ?? audioUrl;
  if (typeof url === "string" && url.length > 0) {
    return directUrl === url
      ? ttsJsonAudioUrlDetail(`${path}.url`, url)
      : ttsJsonAudioUrlDetail(`${path}.audio_url`, url);
  }
  const data = ownOptionalEnumerableData(value, "data");
  return typeof data === "string" && data.length > 0
    ? "TTS_JSON_RESPONSE_AUDIO_DATA"
    : undefined;
}

function ttsJsonAudioUrlDetail(
  path: TtsJsonAudioUrlPath,
  value: string,
): TtsJsonAudioFailureDetail {
  let classification: TtsJsonAudioUrlClass;
  if (value.length > 65_536) {
    classification = "too-long";
  } else {
    try {
      const url = new URL(value);
      if (url.username !== "" || url.password !== "") {
        classification = "credentials";
      } else if (url.protocol === "http:") {
        classification = "http";
      } else if (url.protocol !== "https:") {
        classification = "unsupported-protocol";
      } else if (url.port !== "" && url.port !== "443") {
        classification = "https-nondefault-port";
      } else {
        classification = "https-valid";
      }
    } catch {
      classification = "invalid";
    }
  }
  return `TTS_JSON_RESPONSE_AUDIO_URL:${path}:${classification}`;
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

function ownOptionalEnumerableData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor) || !descriptor.enumerable) throw invalidResponse();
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
