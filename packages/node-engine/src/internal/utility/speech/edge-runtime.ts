import { createHash, randomUUID } from "node:crypto";
import type { LookupFunction } from "node:net";
import { Agent } from "node:https";
import { isIP } from "node:net";

import {
  EdgeProtocolSpeechTransport,
  EdgeRawProtocolSession,
  providerExecutionLimitsSchema,
  type EdgeRawProtocolFramePort,
  type NetworkCapability,
  type ProviderExecutionLimits,
  type SpeechTransportRequest,
  type SpeechTransportPort,
} from "@onepix/model-ports";
import type { AuthorizedOrigin } from "@onepix/provider-adapters/node";
import WebSocket, { type RawData } from "ws";

const EDGE_ORIGIN = "https://speech.platform.bing.com";
const EDGE_HOSTNAME = "speech.platform.bing.com";
const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_WEBSOCKET_PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
const EDGE_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_RAW_FRAME_BYTES = MAX_AUDIO_BYTES + (4 * 1024 * 1024);
const MAX_RAW_FRAMES = 4_096;
const DEFAULT_PROBE_VOICE = "en-US-AriaNeural";

type EdgeOutputFormat =
  | "audio-24khz-96kbitrate-mono-mp3"
  | "riff-24khz-16bit-mono-pcm";

export interface EdgeTtsAudioStream extends AsyncIterable<Uint8Array> {
  readonly completed: Promise<void>;
  destroy(reason?: Error): void;
}

export interface EdgeTtsClient {
  connect(
    input: { readonly format: EdgeOutputFormat; readonly voice: string },
    signal: AbortSignal,
  ): Promise<void>;
  stream(
    input: { readonly speed: number; readonly text: string },
    signal: AbortSignal,
  ): Promise<EdgeTtsAudioStream>;
  close(): void;
}

export interface EdgeTtsClientFactoryOptions {
  readonly agent: Agent;
  readonly logger: false;
  readonly origin: typeof EDGE_ORIGIN;
}

export interface EdgeTtsClientFactory {
  (options: EdgeTtsClientFactoryOptions): EdgeTtsClient;
}

export interface UtilityEdgeSpeechRuntime {
  readonly connectionProbe: (signal: AbortSignal) => Promise<void>;
  readonly network: NetworkCapability;
  readonly transport: SpeechTransportPort;
  dispose(): void;
}

export function createUtilityEdgeSpeechRuntime(options: {
  readonly authorizeOrigin: (
    origin: string,
    signal: AbortSignal,
  ) => Promise<AuthorizedOrigin>;
  readonly clientFactory?: EdgeTtsClientFactory;
  readonly limits: ProviderExecutionLimits;
}): UtilityEdgeSpeechRuntime {
  if (
    options === null ||
    typeof options !== "object" ||
    typeof options.authorizeOrigin !== "function" ||
    (options.clientFactory !== undefined && typeof options.clientFactory !== "function")
  ) {
    throw new TypeError("Edge Speech runtime options are invalid");
  }
  const limits = Object.freeze(
    providerExecutionLimitsSchema.parse(options.limits) as ProviderExecutionLimits,
  );
  const authorizeOrigin = options.authorizeOrigin;
  const clientFactory = options.clientFactory ?? createWsEdgeTtsClient;
  const active = new Set<() => void>();
  const lifetime = new AbortController();
  let disposed = false;

  const authorize = async (signal: AbortSignal): Promise<AuthorizedOrigin> => {
    const value = await abortable(
      Reflect.apply(authorizeOrigin, undefined, [EDGE_ORIGIN, signal]),
      signal,
    );
    return pinAuthorizedOrigin(value);
  };

  const withClient = async <T>(
    signal: AbortSignal,
    operation: (
      client: EdgeTtsClient,
      operationSignal: AbortSignal,
    ) => Promise<T>,
  ): Promise<T> => {
    if (disposed) throw new TypeError("Edge Speech runtime is disposed");
    const scope = createScope(
      AbortSignal.any([signal, lifetime.signal]),
      limits.total_timeout_ms,
    );
    let client: EdgeTtsClient | undefined;
    let agent: Agent | undefined;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try { client?.close(); } catch {}
      agent?.destroy();
      active.delete(close);
    };
    try {
      const authorized = await authorize(scope.signal);
      if (disposed) throw new TypeError("Edge Speech runtime is disposed");
      agent = createPinnedAgent(authorized);
      client = pinClient(Reflect.apply(clientFactory, undefined, [{
        agent,
        logger: false,
        origin: EDGE_ORIGIN,
      }]));
      active.add(close);
      return await operation(client, scope.signal);
    } catch (error) {
      throw normalizeRuntimeFailure(error, signal, scope.timedOut());
    } finally {
      close();
      scope.dispose();
    }
  };

  const connectionProbe = async (signal: AbortSignal): Promise<void> => {
    await withClient(signal, async (client, operationSignal) => {
      await abortable(client.connect({
        format: "audio-24khz-96kbitrate-mono-mp3",
        voice: DEFAULT_PROBE_VOICE,
      }, operationSignal), operationSignal);
    });
  };

  const network: NetworkCapability = Object.freeze({
    async probe(signal: AbortSignal): Promise<boolean> {
      if (disposed) return false;
      const scope = createScope(
        AbortSignal.any([signal, lifetime.signal]),
        limits.connect_timeout_ms,
      );
      try {
        await authorize(scope.signal);
        return true;
      } catch (error) {
        if (signal.aborted) {
          throw signal.reason ?? new DOMException("Cancelled", "AbortError");
        }
        return false;
      } finally {
        scope.dispose();
      }
    },
  });

  const transport: SpeechTransportPort = Object.freeze({
    async synthesize(
      request: SpeechTransportRequest,
      signal: AbortSignal,
    ): Promise<Awaited<ReturnType<SpeechTransportPort["synthesize"]>>> {
      if (
        request === null ||
        typeof request !== "object" ||
        (request.format !== "wav" && request.format !== "mp3") ||
        request.reference_audio !== undefined ||
        typeof request.text !== "string" ||
        request.text.length === 0 ||
        typeof request.voice !== "string" ||
        request.voice.length === 0 ||
        !Number.isFinite(request.speed)
      ) {
        throw new TypeError("Edge Speech runtime request is invalid");
      }
      return withClient(signal, async (client, operationSignal) => {
        await abortable(client.connect({
          format: outputFormat(request.format),
          voice: request.voice,
        }, operationSignal), operationSignal);
        const stream = await abortable(client.stream({
          speed: request.speed,
          text: escapeXmlText(request.text),
        }, operationSignal), operationSignal);
        const destroy = pinStream(stream);
        void stream.completed.catch(() => undefined);
        try {
          const bytes = await collectAudio(stream, operationSignal);
          await abortable(stream.completed, operationSignal);
          if (bytes.byteLength === 0) throw new TypeError("empty");
          return Object.freeze({ bytes, format: request.format });
        } catch (error) {
          try { destroy(new Error("Edge Speech stream stopped")); } catch {}
          throw error;
        }
      });
    },
  });

  return Object.freeze({
    connectionProbe,
    network,
    transport,
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort(new TypeError("Edge Speech runtime is disposed"));
      for (const close of [...active]) close();
    },
  });
}

function createPinnedAgent(authorized: AuthorizedOrigin): Agent {
  const addresses = authorized.addresses.map((entry) => ({ ...entry }));
  const lookup = ((
    hostname: string,
    rawOptions: unknown,
    callback: (...args: unknown[]) => void,
  ) => {
    if (hostname.toLowerCase() !== EDGE_HOSTNAME) {
      callback(new TypeError("Edge Speech DNS hostname is invalid"));
      return;
    }
    const options = typeof rawOptions === "number"
      ? { family: rawOptions }
      : (rawOptions ?? {}) as { readonly all?: boolean; readonly family?: number };
    const candidates = options.family === 4 || options.family === 6
      ? addresses.filter(({ family }) => family === options.family)
      : addresses;
    if (candidates.length === 0) {
      callback(new TypeError("Edge Speech DNS address is unavailable"));
      return;
    }
    if (options.all) callback(null, candidates);
    else callback(null, candidates[0]!.address, candidates[0]!.family);
  }) as LookupFunction;
  return new Agent({ keepAlive: false, lookup });
}

function pinAuthorizedOrigin(value: AuthorizedOrigin): AuthorizedOrigin {
  if (
    value === null ||
    typeof value !== "object" ||
    value.origin !== EDGE_ORIGIN ||
    !Array.isArray(value.addresses) ||
    value.addresses.length === 0 ||
    value.addresses.length > 16 ||
    value.addresses.some(({ address, family }) =>
      isIP(address) !== family || (family !== 4 && family !== 6)
    )
  ) {
    throw new TypeError("Edge Speech origin authorization is invalid");
  }
  return Object.freeze({
    addresses: Object.freeze(value.addresses.map((entry) => Object.freeze({ ...entry }))),
    origin: EDGE_ORIGIN,
  });
}

function pinClient(client: EdgeTtsClient): EdgeTtsClient {
  if (
    client === null ||
    typeof client !== "object" ||
    typeof client.connect !== "function" ||
    typeof client.stream !== "function" ||
    typeof client.close !== "function"
  ) {
    throw new TypeError("Edge Speech client is invalid");
  }
  const connect = client.connect;
  const stream = client.stream;
  const close = client.close;
  return Object.freeze({
    close: () => Reflect.apply(close, client, []),
    connect: (...args: Parameters<EdgeTtsClient["connect"]>) =>
      Reflect.apply(connect, client, args),
    stream: (...args: Parameters<EdgeTtsClient["stream"]>) =>
      Reflect.apply(stream, client, args),
  });
}

function pinStream(stream: EdgeTtsAudioStream): EdgeTtsAudioStream["destroy"] {
  if (
    stream === null ||
    typeof stream !== "object" ||
    typeof stream[Symbol.asyncIterator] !== "function" ||
    !(stream.completed instanceof Promise) ||
    typeof stream.destroy !== "function"
  ) {
    throw new TypeError("Edge Speech audio stream is invalid");
  }
  const destroy = stream.destroy;
  let destroyed = false;
  return (reason?: Error) => {
    if (destroyed) return;
    destroyed = true;
    Reflect.apply(destroy, stream, [reason]);
  };
}

async function collectAudio(
  stream: EdgeTtsAudioStream,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const iterator = stream[Symbol.asyncIterator]();
  for (;;) {
    const next = await abortable(iterator.next(), signal);
    if (next.done) break;
    const chunk = next.value;
    if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) {
      throw new TypeError("invalid chunk");
    }
    total += chunk.byteLength;
    if (total > MAX_AUDIO_BYTES) throw new TypeError("oversized audio");
    chunks.push(new Uint8Array(chunk));
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
    chunk.fill(0);
  }
  return bytes;
}

function outputFormat(format: "mp3" | "wav"): EdgeOutputFormat {
  return format === "wav"
    ? "riff-24khz-16bit-mono-pcm"
    : "audio-24khz-96kbitrate-mono-mp3";
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

interface OperationScope {
  readonly signal: AbortSignal;
  dispose(): void;
  timedOut(): boolean;
}

function createScope(signal: AbortSignal, timeoutMs: number): OperationScope {
  if (!(signal instanceof AbortSignal)) {
    throw new TypeError("Edge Speech runtime signal is invalid");
  }
  const controller = new AbortController();
  let timeout = false;
  const abort = () => controller.abort(
    signal.reason ?? new DOMException("Cancelled", "AbortError"),
  );
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(() => {
    timeout = true;
    controller.abort(new DOMException("Edge Speech runtime timed out", "TimeoutError"));
  }, timeoutMs);
  return Object.freeze({
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    },
    timedOut: () => timeout,
  });
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function normalizeRuntimeFailure(
  error: unknown,
  callerSignal: AbortSignal,
  timedOut: boolean,
): Error {
  if (callerSignal.aborted) {
    return callerSignal.reason instanceof Error
      ? callerSignal.reason
      : new DOMException("Cancelled", "AbortError");
  }
  if (timedOut) return new TypeError("Edge Speech runtime timed out");
  void error;
  return new TypeError("Edge Speech runtime failed");
}

class WsEdgeTtsClient implements EdgeTtsClient {
  readonly #agent: Agent;
  #config: { readonly format: EdgeOutputFormat; readonly voice: string } | undefined;
  #socket: WebSocket | undefined;

  constructor(options: EdgeTtsClientFactoryOptions) {
    this.#agent = options.agent;
  }

  async connect(
    input: { readonly format: EdgeOutputFormat; readonly voice: string },
    signal: AbortSignal,
  ): Promise<void> {
    if (this.#socket !== undefined) throw new TypeError("Edge Speech client is already connected");
    this.#config = Object.freeze({ ...input });
    const url = await edgeWebSocketUrl();
    const socket = new WebSocket(url, {
      agent: this.#agent,
      headers: {
        Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        "User-Agent": EDGE_USER_AGENT,
      },
      perMessageDeflate: false,
    });
    this.#socket = socket;
    await waitForOpen(socket, signal);
    await send(socket, speechConfig(input.format), signal);
  }

  async stream(
    input: { readonly speed: number; readonly text: string },
    signal: AbortSignal,
  ): Promise<EdgeTtsAudioStream> {
    const socket = this.#socket;
    const config = this.#config;
    if (socket === undefined || config === undefined || socket.readyState !== WebSocket.OPEN) {
      throw new TypeError("Edge Speech client is not connected");
    }
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const request = {
      format: config.format.startsWith("riff-") ? "wav" as const : "mp3" as const,
      speed: input.speed,
      text: input.text,
      voice: config.voice,
    };
    const frames: EdgeRawProtocolFramePort = {
      frames: () => incomingFrames(
        socket,
        ssmlRequest(config.voice, input.speed, input.text),
        controller.signal,
      ),
    };
    const completedResult = new EdgeProtocolSpeechTransport({
      maxBytes: MAX_AUDIO_BYTES,
      session: new EdgeRawProtocolSession({ frames }),
    }).synthesize(request, controller.signal).finally(() => {
      signal.removeEventListener("abort", abort);
    });
    const completed = completedResult.then(() => undefined);
    void completed.catch(() => undefined);
    return {
      completed,
      destroy(reason?: Error) {
        controller.abort(reason ?? new Error("Edge Speech stream stopped"));
      },
      async *[Symbol.asyncIterator]() {
        const result = await completedResult;
        yield result.bytes;
      },
    };
  }

  close(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    this.#config = undefined;
    if (
      socket !== undefined &&
      socket.readyState !== WebSocket.CLOSED &&
      socket.readyState !== WebSocket.CLOSING
    ) {
      socket.close();
    }
  }
}

function createWsEdgeTtsClient(options: EdgeTtsClientFactoryOptions): EdgeTtsClient {
  return new WsEdgeTtsClient(options);
}

async function edgeWebSocketUrl(): Promise<string> {
  const roundedSeconds = Math.floor(Date.now() / 1_000 / 300) * 300;
  const windowsTicks = (BigInt(roundedSeconds) + 11_644_473_600n) * 10_000_000n;
  const hash = createHash("sha256")
    .update(`${String(windowsTicks)}${EDGE_TOKEN}`)
    .digest("hex")
    .toUpperCase();
  const query = new URLSearchParams({
    ConnectionId: randomUUID().replaceAll("-", ""),
    "Sec-MS-GEC": hash,
    "Sec-MS-GEC-Version": "1-143.0.3650.96",
    TrustedClientToken: EDGE_TOKEN,
  });
  return `wss://${EDGE_HOSTNAME}${EDGE_WEBSOCKET_PATH}?${query.toString()}`;
}

function speechConfig(format: EdgeOutputFormat): string {
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: {
            sentenceBoundaryEnabled: false,
            wordBoundaryEnabled: false,
          },
          outputFormat: format,
        },
      },
    },
  });
  return `Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${body}`;
}

function ssmlRequest(voice: string, speed: number, escapedText: string): string {
  const requestId = randomUUID().replaceAll("-", "");
  const locale = /^[A-Za-z]{2,3}-[A-Za-z]{2,4}/u.exec(voice)?.[0];
  if (locale === undefined) throw new TypeError("Edge Speech voice is invalid");
  const body = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}"><voice name="${escapeXmlText(voice)}"><prosody rate="${String(speed)}">${escapedText}</prosody></voice></speak>`;
  return `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${body}`;
}

async function* incomingFrames(
  socket: WebSocket,
  request: string,
  signal: AbortSignal,
): AsyncIterable<string | Uint8Array> {
  const queue: Array<string | Uint8Array> = [];
  let queuedBytes = 0;
  let wake: (() => void) | undefined;
  let failure: Error | undefined;
  let closed = false;
  const notify = () => {
    const callback = wake;
    wake = undefined;
    callback?.();
  };
  const message = (data: RawData, isBinary: boolean) => {
    try {
      const bytes = rawDataBytes(data);
      if (isBinary) {
        enqueue(bytes);
        return;
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const path = /^Path:([^\r\n]+)/imu.exec(text)?.[1]?.trim().toLowerCase();
      if (path === "response") return;
      if (path === "turn.start" || path === "turn.end" || path === "audio.metadata") {
        enqueue(text);
        if (path === "turn.end") closed = true;
        return;
      }
      throw new TypeError("Edge Speech protocol frame is invalid");
    } catch {
      failure = new TypeError("Edge Speech protocol frame is invalid");
      notify();
    }
  };
  const enqueue = (frame: string | Uint8Array) => {
    const size = typeof frame === "string"
      ? Buffer.byteLength(frame, "utf8")
      : frame.byteLength;
    if (queue.length >= MAX_RAW_FRAMES || queuedBytes + size > MAX_RAW_FRAME_BYTES) {
      throw new TypeError("Edge Speech protocol frame limit exceeded");
    }
    queue.push(frame);
    queuedBytes += size;
    notify();
  };
  const error = () => {
    failure = new TypeError("Edge Speech WebSocket failed");
    notify();
  };
  const close = () => {
    if (!closed) failure = new TypeError("Edge Speech WebSocket closed early");
    closed = true;
    notify();
  };
  const abort = () => {
    failure = signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Cancelled", "AbortError");
    notify();
  };
  socket.on("message", message);
  socket.once("error", error);
  socket.once("close", close);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await send(socket, request, signal);
    for (;;) {
      if (failure !== undefined) throw failure;
      const frame = queue.shift();
      if (frame !== undefined) {
        queuedBytes -= typeof frame === "string"
          ? Buffer.byteLength(frame, "utf8")
          : frame.byteLength;
        yield frame;
        if (typeof frame === "string" && /(?:^|\r\n)Path:turn\.end(?:\r\n|$)/iu.test(frame)) return;
        continue;
      }
      if (closed) return;
      await abortable(new Promise<void>((resolve) => { wake = resolve; }), signal);
    }
  } finally {
    socket.off("message", message);
    socket.off("error", error);
    socket.off("close", close);
    signal.removeEventListener("abort", abort);
  }
}

function rawDataBytes(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) {
    const total = data.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of data) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function waitForOpen(socket: WebSocket, signal: AbortSignal): Promise<void> {
  return abortable(new Promise<void>((resolve, reject) => {
    const open = () => { cleanup(); resolve(); };
    const error = () => { cleanup(); reject(new TypeError("Edge Speech WebSocket failed")); };
    const close = () => { cleanup(); reject(new TypeError("Edge Speech WebSocket closed early")); };
    const cleanup = () => {
      socket.off("open", open);
      socket.off("error", error);
      socket.off("close", close);
    };
    socket.once("open", open);
    socket.once("error", error);
    socket.once("close", close);
  }), signal);
}

function send(socket: WebSocket, body: string, signal: AbortSignal): Promise<void> {
  return abortable(new Promise<void>((resolve, reject) => {
    socket.send(body, (error) => {
      if (error === undefined) resolve();
      else reject(new TypeError("Edge Speech WebSocket send failed"));
    });
  }), signal);
}
