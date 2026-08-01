import { createHash, randomBytes } from "node:crypto";

import {
  ProviderOperationError,
  type CredentialRequest,
  type SafeProviderProxy,
  type StrictJsonRecord,
  type StrictJsonValue,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderOperationSemantics } from "../core/operation.js";
import type {
  ProviderHttpLimits,
  ProviderHttpRequest,
  ProviderHttpResponse,
} from "../http/contracts.js";
import {
  readProviderMediaHttpTransportTestLimits,
} from "../internal/provider-media-http-transport-test-seam.js";
import {
  MAX_PROVIDER_REQUEST_BODY_BYTES,
  ProviderHttpTransportRuntime,
  configInvalid,
  snapshotProviderHttpRequest,
  timeout,
  type PreparedProviderHttpRequestBody,
  type ProviderHttpTransportOptions,
  type ProviderTransportClock,
} from "./http-transport.js";

const directMediaUploadGrantBrand = Symbol("directMediaUploadGrant");
const authenticGrants = new WeakMap<object, DirectMediaUploadGrantState>();

export const MAX_PROVIDER_MEDIA_FILES = 16;
export const MAX_PROVIDER_MEDIA_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_AUDIO_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_VIDEO_BYTES = 128 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_TOTAL_BYTES = 160 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_JSON_BODY_BYTES = 64 * 1024 * 1024;

const MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES = MAX_PROVIDER_MEDIA_TOTAL_BYTES + (1024 * 1024);
const MAX_MEDIA_FIELDS = 16;
const MAX_MEDIA_FIELD_VALUE_LENGTH = 4_096;
const MAX_MEDIA_JSON_VALUES = 100_000;
const SAFE_PART_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MIME_BY_KIND = Object.freeze({
  audio: new Set(["audio/aac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-wav"]),
  image: new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]),
  video: new Set(["video/mp4", "video/quicktime", "video/webm"]),
});

export type DirectMediaUploadKind = "audio" | "image" | "video";

export interface DirectMediaUploadGrant {
  readonly [directMediaUploadGrantBrand]: true;
  readonly byte_length: number;
  readonly content_type: string;
  readonly filename: string;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface DirectMediaUploadGrantSource {
  readonly byte_length: number;
  readonly content_type: string;
  readonly filename: string;
  readonly kind: DirectMediaUploadKind;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface DirectMediaUploadGrantIssuer {
  issue(source: DirectMediaUploadGrantSource): DirectMediaUploadGrant;
}

export interface ProviderMediaHttpMultipartFile {
  readonly field: string;
  readonly grant: DirectMediaUploadGrant;
}

export interface ProviderMediaHttpMultipart {
  readonly fields: Readonly<Record<string, string>>;
  readonly files: readonly ProviderMediaHttpMultipartFile[];
}

export interface ProviderMediaHttpRequest {
  readonly credential?: CredentialRequest;
  readonly deadline_at_ms: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly json?: StrictJsonRecord;
  readonly limits: ProviderHttpLimits;
  readonly method: "DELETE" | "GET" | "POST";
  readonly multipart?: ProviderMediaHttpMultipart;
  readonly operation: ProviderOperationSemantics;
  readonly origin: string;
  readonly path: string;
  readonly proxy: SafeProviderProxy | null;
  readonly redirectPolicy?: "reject";
}

export type ProviderMediaHttpTransportOptions = ProviderHttpTransportOptions;

interface DirectMediaUploadGrantState {
  readonly byteLength: number;
  readonly contentType: string;
  readonly filename: string;
  readonly kind: DirectMediaUploadKind;
  readonly nonce: Uint8Array;
  readonly open: DirectMediaUploadGrantSource["open"];
}

interface MediaLimits {
  readonly maxDataUrlDecodedBytes: number;
  readonly maxJsonBodyBytes: number;
}

interface SnapshotMultipartFile {
  readonly header: Uint8Array;
  readonly state: DirectMediaUploadGrantState;
}

interface SnapshotMultipart {
  readonly boundary: string;
  readonly closing: Uint8Array;
  readonly contentLength: number;
  readonly fields: readonly Uint8Array[];
  readonly files: readonly SnapshotMultipartFile[];
}

interface SnapshotMediaRequest {
  body(signal: AbortSignal): PreparedProviderHttpRequestBody;
  readonly request: ProviderHttpRequest;
}

class DirectMediaUploadGrantIssuerImpl implements DirectMediaUploadGrantIssuer {
  issue(source: DirectMediaUploadGrantSource): DirectMediaUploadGrant {
    const snapshot = snapshotGrantSource(source);
    const state: DirectMediaUploadGrantState = Object.freeze({
      byteLength: snapshot.byte_length,
      contentType: snapshot.content_type,
      filename: snapshot.filename,
      kind: snapshot.kind,
      nonce: new Uint8Array(randomBytes(16)),
      open: snapshot.open,
    });
    let grant!: DirectMediaUploadGrant;
    grant = Object.freeze({
      [directMediaUploadGrantBrand]: true as const,
      byte_length: state.byteLength,
      content_type: state.contentType,
      filename: state.filename,
      open(signal: AbortSignal) {
        if (!(signal instanceof AbortSignal)) throw new TypeError("Media upload signal is invalid");
        return state.open(signal);
      },
    });
    authenticGrants.set(grant, state);
    return grant;
  }
}

export function createDirectMediaUploadGrantIssuer(): DirectMediaUploadGrantIssuer {
  return Object.freeze(new DirectMediaUploadGrantIssuerImpl());
}

export class ProviderMediaHttpTransport {
  readonly #clock: ProviderTransportClock;
  readonly #limits: MediaLimits;
  readonly #runtime: ProviderHttpTransportRuntime;

  constructor(options: ProviderMediaHttpTransportOptions) {
    this.#clock = options.clock ?? { now: Date.now };
    this.#limits = mediaLimitsFor(options);
    this.#runtime = new ProviderHttpTransportRuntime(options);
  }

  async request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    const snapshot = snapshotMediaRequest(input, this.#clock, this.#limits);
    return await this.#runtime.request(
      snapshot.request,
      signal,
      (_secret, scopeSignal) => snapshot.body(scopeSignal),
    );
  }
}

function snapshotGrantSource(source: DirectMediaUploadGrantSource): DirectMediaUploadGrantSource {
  if (
    !isPlainRecord(source) ||
    !hasExactKeys(source, ["byte_length", "content_type", "filename", "kind", "open"])
  ) {
    throw new TypeError("Media upload grant source is invalid");
  }
  const values = Object.fromEntries(dataEntries(source));
  const byteLength = values.byte_length;
  const contentType = values.content_type;
  const filename = values.filename;
  const kind = values.kind;
  const open = values.open;
  if (
    !Number.isSafeInteger(byteLength) ||
    (byteLength as number) <= 0 ||
    typeof contentType !== "string" ||
    typeof filename !== "string" ||
    !SAFE_FILENAME.test(filename) ||
    (kind !== "audio" && kind !== "image" && kind !== "video") ||
    typeof open !== "function" ||
    !isSupportedMime(kind, contentType)
  ) {
    throw new TypeError("Media upload grant source is invalid");
  }
  return Object.freeze({
    byte_length: byteLength as number,
    content_type: contentType,
    filename,
    kind,
    open: open as DirectMediaUploadGrantSource["open"],
  });
}

function snapshotMediaRequest(
  input: ProviderMediaHttpRequest,
  clock: ProviderTransportClock,
  limits: MediaLimits,
): SnapshotMediaRequest {
  try {
    if (!isPlainRecord(input)) throw configInvalid();
    const nowMs = clock.now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw configInvalid();
    if (!Number.isSafeInteger(input.deadline_at_ms) || input.deadline_at_ms <= 0) {
      throw configInvalid();
    }
    if (input.deadline_at_ms <= nowMs) throw timeout();
    const remainingMs = input.deadline_at_ms - nowMs;
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) throw timeout();
    if (input.json !== undefined && input.multipart !== undefined) throw configInvalid();
    if (input.method === "DELETE" && (input.json !== undefined || input.multipart !== undefined)) {
      throw configInvalid();
    }
    if (
      input.credential?.placements.some((placement) =>
        placement.kind !== "bearer" && placement.kind !== "kling-jwt-hs256"
      )
    ) {
      throw configInvalid();
    }
    const hasEncodedBody = input.json !== undefined || input.multipart !== undefined;
    if (hasEncodedBody && hasHeader(input.headers, "content-type")) throw configInvalid();
    if (hasHeader(input.headers, "content-length") || hasHeader(input.headers, "transfer-encoding")) {
      throw configInvalid();
    }

    const request = snapshotProviderHttpRequest({
      ...(input.credential === undefined ? {} : { credential: input.credential }),
      headers: input.headers,
      ...(input.json === undefined ? {} : { json: input.json }),
      limits: {
        connect_timeout_ms: Math.min(input.limits.connect_timeout_ms, remainingMs),
        first_byte_timeout_ms: Math.min(input.limits.first_byte_timeout_ms, remainingMs),
        idle_timeout_ms: Math.min(input.limits.idle_timeout_ms, remainingMs),
        total_timeout_ms: Math.min(input.limits.total_timeout_ms, remainingMs),
      },
      method: input.method,
      operation: input.operation,
      origin: input.origin,
      path: input.path,
      proxy: input.proxy,
      ...((input.redirectPolicy === "reject" || input.operation !== "read")
        ? { redirectPolicy: "reject" as const }
        : {}),
    });
    if (input.multipart === undefined) {
      const encodedJson = encodeMediaJson(request.json, limits);
      return Object.freeze({ body: () => encodedJson, request });
    }
    const multipart = snapshotMultipart(input.multipart);
    return Object.freeze({
      body: (signal: AbortSignal) => encodeMediaMultipart(multipart, signal),
      request,
    });
  } catch (error) {
    if (error instanceof ProviderOperationError) throw error;
    throw configInvalid();
  }
}

function encodeMediaJson(
  json: StrictJsonRecord | undefined,
  limits: MediaLimits,
): PreparedProviderHttpRequestBody {
  if (json === undefined) return {};
  const dataUrlCount = assertDataUrls(json, limits.maxDataUrlDecodedBytes);
  const body = new TextEncoder().encode(canonicalProviderJson(json));
  const bodyLimit = dataUrlCount === 0
    ? MAX_PROVIDER_REQUEST_BODY_BYTES
    : limits.maxJsonBodyBytes;
  if (body.byteLength > bodyLimit) {
    body.fill(0);
    throw configInvalid();
  }
  return Object.freeze({
    body,
    cleanup() {
      body.fill(0);
    },
    headers: Object.freeze({
      "content-length": String(body.byteLength),
      "content-type": "application/json; charset=utf-8",
    }),
  });
}

function encodeMediaMultipart(
  multipart: SnapshotMultipart,
  signal: AbortSignal,
): PreparedProviderHttpRequestBody {
  return Object.freeze({
    body: streamMultipart(multipart, signal),
    headers: Object.freeze({
      "content-length": String(multipart.contentLength),
      "content-type": `multipart/form-data; boundary=${multipart.boundary}`,
    }),
  });
}

async function* streamMultipart(
  multipart: SnapshotMultipart,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  for (const field of multipart.fields) {
    throwIfMediaStopped(signal);
    yield field;
  }
  for (const file of multipart.files) {
    throwIfMediaStopped(signal);
    yield file.header;
    yield* streamGrant(file.state, signal);
    throwIfMediaStopped(signal);
    yield CRLF;
  }
  throwIfMediaStopped(signal);
  yield multipart.closing;
}

const CRLF = new TextEncoder().encode("\r\n");

async function* streamGrant(
  state: DirectMediaUploadGrantState,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let completed = false;
  let bytes = 0;
  try {
    throwIfMediaStopped(signal);
    const iterable = state.open(signal);
    if (iterable === null || typeof iterable !== "object") throw configInvalid();
    iterator = iterable[Symbol.asyncIterator]();
    if (iterator === null || typeof iterator !== "object" || typeof iterator.next !== "function") {
      throw configInvalid();
    }
    for (;;) {
      throwIfMediaStopped(signal);
      const next = await iterator.next();
      throwIfMediaStopped(signal);
      if (next.done) {
        completed = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) throw configInvalid();
      bytes = checkedAdd(bytes, next.value.byteLength, state.byteLength);
      yield next.value;
    }
    if (bytes !== state.byteLength) throw configInvalid();
  } finally {
    if (!completed && iterator?.return !== undefined) {
      try {
        await iterator.return();
      } catch {
        // The primary transport failure remains normalized and secret-free.
      }
    }
  }
}

function snapshotMultipart(input: ProviderMediaHttpMultipart): SnapshotMultipart {
  if (
    !isPlainRecord(input) ||
    !hasExactKeys(input, ["fields", "files"]) ||
    !isPlainRecord(input.fields) ||
    !Array.isArray(input.files) ||
    input.files.length < 1 ||
    input.files.length > MAX_PROVIDER_MEDIA_FILES ||
    Object.keys(input.files).length !== input.files.length
  ) {
    throw configInvalid();
  }
  const fieldEntries = dataEntries(input.fields).map(([name, value]): [string, string] => {
    if (
      !SAFE_PART_NAME.test(name) ||
      typeof value !== "string" ||
      value.length > MAX_MEDIA_FIELD_VALUE_LENGTH ||
      /[\u0000-\u001f\u007f]/u.test(value)
    ) {
      throw configInvalid();
    }
    return [name, value];
  });
  if (fieldEntries.length > MAX_MEDIA_FIELDS) throw configInvalid();

  let imageBytes = 0;
  let totalBytes = 0;
  const seenGrants = new Set<object>();
  const rawFiles = input.files.map((file) => {
    if (!isPlainRecord(file) || !hasExactKeys(file, ["field", "grant"])) {
      throw configInvalid();
    }
    const field = file.field;
    const grantValue = file.grant;
    if (typeof field !== "string" || !SAFE_PART_NAME.test(field) || grantValue === null || typeof grantValue !== "object") {
      throw configInvalid();
    }
    const state = authenticGrants.get(grantValue);
    const grant = grantValue as DirectMediaUploadGrant;
    if (
      state === undefined ||
      seenGrants.has(grantValue) ||
      grant.byte_length !== state.byteLength ||
      grant.content_type !== state.contentType ||
      grant.filename !== state.filename
    ) {
      throw configInvalid();
    }
    seenGrants.add(grantValue);
    assertPerKindLimit(state);
    totalBytes = checkedAdd(totalBytes, state.byteLength, MAX_PROVIDER_MEDIA_TOTAL_BYTES);
    if (state.kind === "image") {
      imageBytes = checkedAdd(imageBytes, state.byteLength, MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES);
    }
    return Object.freeze({ field, state });
  });
  const boundary = multipartBoundary(rawFiles);
  if (fieldEntries.some(([_name, value]) => value.includes(boundary))) throw configInvalid();

  let contentLength = 0;
  const fields = fieldEntries
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([name, value]) => {
      const bytes = new TextEncoder().encode(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
        `${value}\r\n`,
      );
      contentLength = checkedAdd(contentLength, bytes.byteLength, MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES);
      return bytes;
    });
  const files = rawFiles.map(({ field, state }) => {
    const header = new TextEncoder().encode(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${field}"; filename="${state.filename}"\r\n` +
      `Content-Type: ${state.contentType}\r\n\r\n`,
    );
    contentLength = checkedAdd(contentLength, header.byteLength, MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES);
    contentLength = checkedAdd(contentLength, state.byteLength, MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES);
    contentLength = checkedAdd(contentLength, CRLF.byteLength, MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES);
    return Object.freeze({ header, state });
  });
  const closing = new TextEncoder().encode(`--${boundary}--\r\n`);
  contentLength = checkedAdd(contentLength, closing.byteLength, MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES);
  return Object.freeze({
    boundary,
    closing,
    contentLength,
    fields: Object.freeze(fields),
    files: Object.freeze(files),
  });
}

function multipartBoundary(
  files: readonly { readonly field: string; readonly state: DirectMediaUploadGrantState }[],
): string {
  const hash = createHash("sha256").update("onepix-provider-media-multipart-v1\0", "utf8");
  for (const { field, state } of files) {
    hash.update(state.nonce);
    hash.update(JSON.stringify([field, state.filename, state.contentType, state.byteLength]), "utf8");
  }
  return `onepix-media-${hash.digest("hex").slice(0, 48)}`;
}

function assertPerKindLimit(state: DirectMediaUploadGrantState): void {
  const maxBytes = state.kind === "image"
    ? MAX_PROVIDER_MEDIA_IMAGE_BYTES
    : state.kind === "audio"
      ? MAX_PROVIDER_MEDIA_AUDIO_BYTES
      : MAX_PROVIDER_MEDIA_VIDEO_BYTES;
  if (state.byteLength > maxBytes || !isSupportedMime(state.kind, state.contentType)) {
    throw configInvalid();
  }
}

function assertDataUrls(value: StrictJsonValue, maxDecodedBytes: number): number {
  const stack: StrictJsonValue[] = [value];
  let count = 0;
  let values = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    values += 1;
    if (values > MAX_MEDIA_JSON_VALUES) throw configInvalid();
    if (typeof current === "string") {
      if (current.startsWith("data:")) {
        assertDataUrl(current, maxDecodedBytes);
        count += 1;
      }
      continue;
    }
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    if (current !== null && typeof current === "object") {
      stack.push(...Object.values(current));
    }
  }
  return count;
}

function assertDataUrl(value: string, maxDecodedBytes: number): void {
  const match = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*);base64,([A-Za-z0-9+/]*={0,2})$/u.exec(value);
  if (match === null) throw configInvalid();
  const contentType = match[1]!;
  const payload = match[2]!;
  if (!isSupportedMediaMime(contentType) || payload.length === 0 || payload.length % 4 !== 0) {
    throw configInvalid();
  }
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  if (payload.slice(0, -padding || undefined).includes("=")) throw configInvalid();
  if (!hasCanonicalBase64PaddingBits(payload, padding)) throw configInvalid();
  const decodedBytes = (payload.length / 4) * 3 - padding;
  if (!Number.isSafeInteger(decodedBytes) || decodedBytes > maxDecodedBytes) throw configInvalid();
}

function mediaLimitsFor(options: object): MediaLimits {
  const override = readProviderMediaHttpTransportTestLimits(options);
  const maxDataUrlDecodedBytes = boundedTestLimit(
    override?.max_data_url_decoded_bytes,
    MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  );
  const maxJsonBodyBytes = boundedTestLimit(
    override?.max_json_body_bytes,
    MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  );
  return Object.freeze({ maxDataUrlDecodedBytes, maxJsonBodyBytes });
}

function boundedTestLimit(value: number | undefined, productionLimit: number): number {
  if (value === undefined) return productionLimit;
  if (!Number.isSafeInteger(value) || value <= 0) throw configInvalid();
  return Math.min(value, productionLimit);
}

function isSupportedMime(kind: DirectMediaUploadKind, contentType: string): boolean {
  return MIME_BY_KIND[kind]?.has(contentType) ?? false;
}

function isSupportedMediaMime(contentType: string): boolean {
  return Object.values(MIME_BY_KIND).some((types) => types.has(contentType));
}

function hasHeader(headers: Readonly<Record<string, string>>, expected: string): boolean {
  return Object.keys(headers).some((name) => name.toLowerCase() === expected);
}

function checkedAdd(total: number, addition: number, max: number): number {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(addition) || addition < 0 || total > max - addition) {
    throw configInvalid();
  }
  return total + addition;
}

function throwIfMediaStopped(signal: AbortSignal): void {
  if (signal.aborted) throw configInvalid();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  if (Object.getOwnPropertySymbols(value).length !== 0) return false;
  const keys = Object.keys(value).sort();
  const expectedKeys = [...expected].sort();
  return keys.length === expected.length &&
    keys.every((key, index) => key === expectedKeys[index]);
}

function hasCanonicalBase64PaddingBits(payload: string, padding: number): boolean {
  if (padding === 0) return true;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const significantCharacter = payload[payload.length - padding - 1];
  if (significantCharacter === undefined) return false;
  const value = alphabet.indexOf(significantCharacter);
  if (value < 0) return false;
  return padding === 2 ? (value & 0x0f) === 0 : (value & 0x03) === 0;
}

function dataEntries(value: Readonly<Record<string, unknown>>): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  for (const name of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw configInvalid();
    }
    entries.push([name, descriptor.value]);
  }
  return entries;
}
