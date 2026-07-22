import { z } from "zod";

import {
  isRetryableSpeechError,
  parseSpeechOutputMetadata,
  parseSpeechRequest,
  parseSpeechSynthesisResult,
  publishSpeechArtifact,
  speechDiagnostic,
  SpeechSynthesisError,
  throwIfSpeechAborted,
  type SpeechArtifactWriterPort,
  type SpeechFormat,
  type ResourceRef,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";

const adapter = Object.freeze({ id: "edge", version: "1" });
const edgeProtocolEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("started") }).strict(),
  z.object({
    bytes_base64: z.string().min(1).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
    type: z.literal("audio"),
  }).strict(),
  z.object({ type: z.literal("completed") }).strict(),
]);
const edgeRawMetadataSchema = z.object({ Metadata: z.array(z.unknown()) }).passthrough();

export interface SpeechTransportRequest {
  readonly format: SpeechFormat;
  readonly reference_audio?: ResourceRef;
  readonly speed: number;
  readonly text: string;
  readonly voice: string;
}

export interface NetworkCapability {
  probe(signal: AbortSignal): Promise<boolean>;
}

export interface SpeechRetryClock {
  now(): number;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
}

export interface VerifiedEdgeSpeechProbePort {
  (
    bytes: Uint8Array,
    expectedFormat: SpeechFormat,
    signal: AbortSignal,
  ): Promise<{
    readonly channels: number;
    readonly duration_seconds: number;
    readonly sample_rate: number;
  }>;
}

export interface SpeechTransportPort {
  synthesize(
    request: SpeechTransportRequest,
    signal: AbortSignal,
  ): Promise<{
    readonly bytes: Uint8Array;
    readonly format: SpeechFormat;
  }>;
}

export interface EdgeProtocolSessionPort {
  events(request: SpeechTransportRequest, signal: AbortSignal): AsyncIterable<unknown>;
}

export interface EdgeRawProtocolFramePort {
  frames(request: SpeechTransportRequest, signal: AbortSignal): AsyncIterable<string | Uint8Array>;
}

export class EdgeRawProtocolSession implements EdgeProtocolSessionPort {
  readonly #frames: EdgeRawProtocolFramePort;

  constructor(options: { readonly frames: EdgeRawProtocolFramePort }) {
    this.#frames = options.frames;
  }

  async *events(
    request: SpeechTransportRequest,
    signal: AbortSignal,
  ): AsyncIterable<unknown> {
    for await (const frame of this.#frames.frames(request, signal)) {
      throwIfTransportAborted(signal);
      if (typeof frame === "string") {
        const envelope = parseTextEnvelope(frame);
        if (envelope.path === "turn.start") {
          parseJsonObjectBody(envelope.body);
          yield { type: "started" };
          continue;
        }
        if (envelope.path === "audio.metadata") {
          edgeRawMetadataSchema.parse(parseJsonBody(envelope.body));
          continue;
        }
        if (envelope.path === "turn.end") {
          if (envelope.body !== "") parseJsonObjectBody(envelope.body);
          yield { type: "completed" };
          continue;
        }
        throw new TypeError("Edge protocol text frame path is invalid");
      }
      const envelope = parseBinaryEnvelope(frame);
      if (envelope.path !== "audio" || envelope.body.byteLength === 0) {
        throw new TypeError("Edge protocol audio frame is invalid");
      }
      yield { bytes_base64: encodeBase64(envelope.body), type: "audio" };
    }
  }
}

export class EdgeProtocolSpeechTransport implements SpeechTransportPort {
  readonly #maxBytes: number;
  readonly #session: EdgeProtocolSessionPort;

  constructor(options: {
    readonly maxBytes?: number;
    readonly session: EdgeProtocolSessionPort;
  }) {
    this.#maxBytes = boundedInteger(options.maxBytes ?? 64 * 1_024 * 1_024, 1, 256 * 1_024 * 1_024);
    this.#session = options.session;
  }

  async synthesize(
    request: SpeechTransportRequest,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<SpeechTransportPort["synthesize"]>>> {
    let state: "audio" | "completed" | "started" = "started";
    let totalBytes = 0;
    const chunks: Uint8Array[] = [];

    for await (const value of this.#session.events(request, signal)) {
      throwIfTransportAborted(signal);
      const parsed = edgeProtocolEventSchema.safeParse(value);
      if (!parsed.success) throw new TypeError("Edge protocol event is invalid");
      const event = parsed.data;
      if (event.type === "started" && state === "started") {
        state = "audio";
        continue;
      }
      if (event.type === "audio" && state === "audio") {
        const chunk = decodeBase64(event.bytes_base64);
        totalBytes += chunk.byteLength;
        if (totalBytes > this.#maxBytes) {
          throw new TypeError("Edge protocol audio exceeds the byte limit");
        }
        chunks.push(chunk);
        continue;
      }
      if (event.type === "completed" && state === "audio" && chunks.length > 0) {
        state = "completed";
        continue;
      }
      throw new TypeError("Edge protocol event order is invalid");
    }

    throwIfTransportAborted(signal);
    if (state !== "completed") {
      throw new TypeError("Edge protocol stream is incomplete");
    }
    return Object.freeze({
      bytes: concatenateChunks(chunks),
      format: request.format,
    });
  }
}

export function isEdgeSpeechLiveEnabled(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return environment.ONEPIX_LIVE_EDGE_TTS === "1";
}

export class EdgeSpeechAdapter implements SpeechSynthesisPort {
  readonly #artifactWriter: SpeechArtifactWriterPort;
  readonly #clock: SpeechRetryClock;
  readonly #network: NetworkCapability;
  readonly #probe: VerifiedEdgeSpeechProbePort;
  readonly #retryBaseDelayMs: number;
  readonly #retryMaxElapsedMs: number;
  readonly #retryAttempts: number;
  readonly #transport: SpeechTransportPort;

  constructor(options: {
    readonly artifactWriter: SpeechArtifactWriterPort;
    readonly clock?: SpeechRetryClock;
    readonly network: NetworkCapability;
    readonly probe: VerifiedEdgeSpeechProbePort;
    readonly retry?: {
      readonly base_delay_ms?: number;
      readonly max_attempts: number;
      readonly max_elapsed_ms?: number;
    };
    readonly transport: SpeechTransportPort;
  }) {
    this.#artifactWriter = options.artifactWriter;
    this.#clock = options.clock ?? systemRetryClock;
    this.#network = options.network;
    this.#probe = options.probe;
    this.#retryBaseDelayMs = boundedInteger(options.retry?.base_delay_ms ?? 25, 0, 5_000);
    this.#retryMaxElapsedMs = boundedInteger(options.retry?.max_elapsed_ms ?? 30_000, 1, 120_000);
    this.#retryAttempts = Math.max(1, Math.min(3, Math.floor(options.retry?.max_attempts ?? 1)));
    this.#transport = options.transport;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const request = parseSpeechRequest(untrustedRequest);
    throwIfSpeechAborted(request, adapter, signal);
    const retryDeadline = this.#clock.now() + this.#retryMaxElapsedMs;
    let available: boolean;
    try {
      available = await this.#network.probe(
        deadlineBoundSignal(signal, this.#clock, retryDeadline),
      );
    } catch {
      throwIfSpeechAborted(request, adapter, signal);
      throw new SpeechSynthesisError(
        speechDiagnostic(
          request,
          adapter,
          "SPEECH_UNAVAILABLE",
          "Edge speech network probe failed",
        ),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
    if (!available) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Edge speech network capability is unavailable"),
      );
    }

    const diagnostics = [];
    let response: Awaited<ReturnType<SpeechTransportPort["synthesize"]>> | undefined;
    for (let attempt = 1; attempt <= this.#retryAttempts; attempt += 1) {
      throwIfSpeechAborted(request, adapter, signal);
      throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
      try {
        response = await this.#transport.synthesize({
          format: request.format,
          ...(request.reference_audio === undefined
            ? {}
            : { reference_audio: request.reference_audio }),
          speed: request.speed,
          text: request.text,
          voice: request.voice,
        }, deadlineBoundSignal(signal, this.#clock, retryDeadline));
      } catch (error) {
        throwIfSpeechAborted(request, adapter, signal);
        if (!isRetryableSpeechError(error) || attempt === this.#retryAttempts) {
          throw new SpeechSynthesisError(
            speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Edge speech transport failed"),
          );
        }
        diagnostics.push(speechDiagnostic(
          request,
          adapter,
          "SPEECH_UNAVAILABLE",
          "Edge speech transport retry requested",
          true,
        ));
        const delay = this.#retryBaseDelayMs * (2 ** (attempt - 1));
        if (this.#clock.now() + delay >= retryDeadline) {
          throw new SpeechSynthesisError(
            speechDiagnostic(
              request,
              adapter,
              "SPEECH_UNAVAILABLE",
              "Edge speech retry budget exhausted",
            ),
          );
        }
        try {
          await this.#clock.sleep(
            delay,
            deadlineBoundSignal(signal, this.#clock, retryDeadline),
          );
        } catch {
          throwIfSpeechAborted(request, adapter, signal);
          throw new SpeechSynthesisError(
            speechDiagnostic(
              request,
              adapter,
              "SPEECH_UNAVAILABLE",
              "Edge speech retry delay failed",
            ),
          );
        }
        throwIfSpeechAborted(request, adapter, signal);
        throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
        continue;
      }
      throwIfSpeechAborted(request, adapter, signal);
      throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
      break;
    }
    if (
      response === undefined ||
      response.format !== request.format ||
      !(response.bytes instanceof Uint8Array) ||
      response.bytes.byteLength === 0
    ) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "MEDIA_OUTPUT_INVALID", "Edge speech response is invalid"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
    let probedMetadata: Awaited<ReturnType<VerifiedEdgeSpeechProbePort>>;
    try {
      probedMetadata = await this.#probe(
        response.bytes,
        response.format,
        deadlineBoundSignal(signal, this.#clock, retryDeadline),
      );
    } catch {
      throwIfSpeechAborted(request, adapter, signal);
      throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "MEDIA_OUTPUT_INVALID", "Edge speech media probe failed"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    throwIfRetryDeadlineExceeded(request, this.#clock, retryDeadline);
    const metadata = parseSpeechOutputMetadata(request, adapter, probedMetadata);
    throwIfSpeechAborted(request, adapter, signal);
    const artifact = await publishSpeechArtifact(
      request,
      adapter,
      this.#artifactWriter,
      {
        bytes: response.bytes,
        format: response.format,
        kind: "audio",
        task_id: request.task_id,
      },
      signal,
    );
    return parseSpeechSynthesisResult(request, adapter, {
      adapter,
      artifact,
      channels: metadata.channels,
      diagnostics,
      duration_seconds: metadata.duration_seconds,
      format: response.format,
      sample_rate: metadata.sample_rate,
    });
  }
}

function parseTextEnvelope(frame: string): { readonly body: string; readonly path: string } {
  const separator = frame.indexOf("\r\n\r\n");
  if (separator < 0) throw new TypeError("Edge protocol text frame is invalid");
  return Object.freeze({
    body: frame.slice(separator + 4),
    path: parseProtocolPath(frame.slice(0, separator)),
  });
}

function parseBinaryEnvelope(frame: Uint8Array): {
  readonly body: Uint8Array;
  readonly path: string;
} {
  if (frame.byteLength < 3) throw new TypeError("Edge protocol binary frame is invalid");
  const headerLength = new DataView(
    frame.buffer,
    frame.byteOffset,
    frame.byteLength,
  ).getUint16(0, false);
  const bodyOffset = 2 + headerLength;
  if (headerLength === 0 || bodyOffset >= frame.byteLength) {
    throw new TypeError("Edge protocol binary frame is invalid");
  }
  const headers = new TextDecoder("utf-8", { fatal: true }).decode(frame.subarray(2, bodyOffset));
  return Object.freeze({
    body: frame.slice(bodyOffset),
    path: parseProtocolPath(headers),
  });
}

function parseProtocolPath(headers: string): string {
  let path: string | undefined;
  for (const line of headers.split("\r\n")) {
    if (line === "") continue;
    const separator = line.indexOf(":");
    if (separator <= 0) throw new TypeError("Edge protocol header is invalid");
    if (line.slice(0, separator).toLowerCase() === "path") {
      path = line.slice(separator + 1).trim().toLowerCase();
    }
  }
  if (path === undefined || path.length === 0) {
    throw new TypeError("Edge protocol path is invalid");
  }
  return path;
}

function parseJsonBody(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new TypeError("Edge protocol JSON body is invalid");
  }
}

function parseJsonObjectBody(value: string): Record<string, unknown> {
  const parsed = parseJsonBody(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Edge protocol JSON body is invalid");
  }
  return parsed as Record<string, unknown>;
}

function decodeBase64(value: string): Uint8Array {
  const decoded = globalThis.atob(value);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
}

function concatenateChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function throwIfTransportAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
}

function deadlineBoundSignal(
  signal: AbortSignal,
  clock: Pick<SpeechRetryClock, "now">,
  deadline: number,
): AbortSignal {
  const remaining = Math.ceil(deadline - clock.now());
  if (remaining <= 0) {
    return AbortSignal.abort(new DOMException("Speech retry deadline exceeded", "TimeoutError"));
  }
  return AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
}

function throwIfRetryDeadlineExceeded(
  request: SpeechSynthesisRequest,
  clock: Pick<SpeechRetryClock, "now">,
  deadline: number,
): void {
  if (clock.now() >= deadline) {
    throw new SpeechSynthesisError(
      speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "Edge speech retry budget exhausted"),
    );
  }
}

function boundedInteger(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

const systemRetryClock: SpeechRetryClock = Object.freeze({
  now: () => Date.now(),
  async sleep(milliseconds: number, signal: AbortSignal) {
    if (milliseconds === 0) return;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(finish, milliseconds);
      function abort(): void {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        reject(signal.reason ?? new DOMException("Cancelled", "AbortError"));
      }
      function finish(): void {
        signal.removeEventListener("abort", abort);
        resolve();
      }
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  },
});
