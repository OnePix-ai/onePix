import type {
  CredentialResolverPort,
} from "@onepix/model-ports";
import {
  credentialPurposeSchema,
  credentialRefSchema,
  modelIdSchema,
} from "@onepix/model-ports";
import type {
  TokenPlanRealtimeSocket,
  TokenPlanRealtimeSocketFactory,
  TokenPlanRealtimeSocketOpenInput,
} from "@onepix/provider-adapters";
import WebSocket from "ws";

const REALTIME_ORIGIN = "wss://token-plan.cn-beijing.maas.aliyuncs.com";
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_QUEUED_FRAMES = 128;

type SocketListener = (...args: never[]) => void;

export interface UtilityTokenPlanWebSocket {
  readonly bufferedAmount: number;
  close(): void;
  off(event: string, listener: SocketListener): this;
  on(event: string, listener: SocketListener): this;
  once(event: string, listener: SocketListener): this;
  send(frame: string, callback: (error?: Error) => void): void;
  terminate(): void;
}

export interface UtilityTokenPlanWebSocketOptions {
  readonly handshakeTimeout: number;
  readonly headers: Readonly<{ Authorization: string }>;
  readonly maxPayload: number;
  readonly perMessageDeflate: false;
}

export interface UtilityTokenPlanRealtimeSocketFactoryDependencies {
  readonly createSocket?: (
    target: string,
    options: UtilityTokenPlanWebSocketOptions,
  ) => UtilityTokenPlanWebSocket;
  readonly credentialResolver: CredentialResolverPort;
}

export function createUtilityTokenPlanRealtimeSocketFactory(
  dependencies: UtilityTokenPlanRealtimeSocketFactoryDependencies,
): TokenPlanRealtimeSocketFactory {
  if (typeof dependencies.credentialResolver?.resolve !== "function") {
    throw unavailable();
  }
  const createSocket = dependencies.createSocket ?? ((target, options) =>
    new WebSocket(target, options) as unknown as UtilityTokenPlanWebSocket);
  if (typeof createSocket !== "function") throw unavailable();

  return Object.freeze({
    async open(input: TokenPlanRealtimeSocketOpenInput) {
      validateOpenInput(input);
      const lease = await dependencies.credentialResolver.resolve(
        input.credential.credential_ref,
        input.credential.purpose,
        input.signal,
      );
      if (input.signal.aborted) throw abortError();
      return lease.use(async (secret) => {
        const authorization = bearerAuthorization(secret);
        let socket: UtilityTokenPlanWebSocket | undefined;
        try {
          socket = createSocket(input.target.href, {
            handshakeTimeout: input.connect_timeout_ms,
            headers: { Authorization: authorization },
            maxPayload: MAX_FRAME_BYTES,
            perMessageDeflate: false,
          });
          const transport = new UtilityTokenPlanRealtimeSocket(socket);
          await waitForOpen(socket, input.signal);
          return transport;
        } catch (error) {
          socket?.terminate();
          if (isAbortError(error)) throw error;
          throw unavailable();
        }
      });
    },
  });
}

class UtilityTokenPlanRealtimeSocket implements TokenPlanRealtimeSocket {
  readonly #frames: Array<{ readonly bytes: number; readonly value: string | Uint8Array }> = [];
  readonly #socket: UtilityTokenPlanWebSocket;
  readonly #waiters: Array<{
    readonly abort: () => void;
    readonly reject: (error: unknown) => void;
    readonly resolve: (frame: string | Uint8Array) => void;
    readonly signal: AbortSignal;
  }> = [];
  #closed = false;
  #failure: Error | undefined;
  #queuedBytes = 0;

  constructor(socket: UtilityTokenPlanWebSocket) {
    this.#socket = socket;
    socket.on("message", this.#message);
    socket.once("error", this.#error);
    socket.once("close", this.#close);
  }

  get buffered_amount(): number {
    const amount = this.#socket.bufferedAmount;
    return Number.isSafeInteger(amount) && amount >= 0 ? amount : MAX_FRAME_BYTES;
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#detach();
    this.#rejectWaiters(abortError());
    this.#frames.length = 0;
    this.#queuedBytes = 0;
    this.#socket.close();
    return Promise.resolve();
  }

  receive(signal: AbortSignal): Promise<string | Uint8Array> {
    if (signal.aborted) return Promise.reject(abortError());
    const frame = this.#frames.shift();
    if (frame !== undefined) {
      this.#queuedBytes -= frame.bytes;
      return Promise.resolve(frame.value);
    }
    if (this.#failure !== undefined) return Promise.reject(this.#failure);
    if (this.#closed) return Promise.reject(unavailable());

    return new Promise((resolve, reject) => {
      const waiter = {
        abort: () => {
          const index = this.#waiters.indexOf(waiter);
          if (index >= 0) this.#waiters.splice(index, 1);
          reject(abortError());
        },
        reject,
        resolve,
        signal,
      };
      this.#waiters.push(waiter);
      signal.addEventListener("abort", waiter.abort, { once: true });
    });
  }

  send(frame: string, signal: AbortSignal): Promise<void> {
    if (
      this.#closed ||
      this.#failure !== undefined ||
      signal.aborted ||
      typeof frame !== "string" ||
      Buffer.byteLength(frame, "utf8") > MAX_FRAME_BYTES
    ) {
      return Promise.reject(signal.aborted ? abortError() : unavailable());
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const abort = () => {
        if (settled) return;
        settled = true;
        reject(abortError());
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.#socket.send(frame, (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", abort);
          if (error === undefined) resolve();
          else reject(unavailable());
        });
      } catch {
        signal.removeEventListener("abort", abort);
        if (!settled) reject(unavailable());
      }
    });
  }

  readonly #message = ((data: unknown, isBinary: unknown): void => {
    try {
      const value = frameValue(data, isBinary === true);
      const bytes = typeof value === "string"
        ? Buffer.byteLength(value, "utf8")
        : value.byteLength;
      if (
        bytes > MAX_FRAME_BYTES ||
        this.#frames.length >= MAX_QUEUED_FRAMES ||
        this.#queuedBytes + bytes > MAX_FRAME_BYTES
      ) throw unavailable();
      const waiter = this.#waiters.shift();
      if (waiter !== undefined) {
        waiter.signal.removeEventListener("abort", waiter.abort);
        waiter.resolve(value);
      } else {
        this.#frames.push({ bytes, value });
        this.#queuedBytes += bytes;
      }
    } catch {
      this.#fail(unavailable());
    }
  }) as SocketListener;

  readonly #error = (() => this.#fail(unavailable())) as SocketListener;
  readonly #close = (() => {
    if (!this.#closed) this.#fail(unavailable());
  }) as SocketListener;

  #detach(): void {
    this.#socket.off("message", this.#message);
    this.#socket.off("error", this.#error);
    this.#socket.off("close", this.#close);
  }

  #fail(error: Error): void {
    if (this.#failure !== undefined || this.#closed) return;
    this.#failure = error;
    this.#detach();
    this.#rejectWaiters(error);
  }

  #rejectWaiters(error: Error): void {
    for (const waiter of this.#waiters.splice(0)) {
      waiter.signal.removeEventListener("abort", waiter.abort);
      waiter.reject(error);
    }
  }
}

function validateOpenInput(input: TokenPlanRealtimeSocketOpenInput): void {
  if (
    !(input.signal instanceof AbortSignal) ||
    input.signal.aborted ||
    !Number.isSafeInteger(input.connect_timeout_ms) ||
    input.connect_timeout_ms < 1 ||
    input.connect_timeout_ms > 120_000 ||
    !(input.target instanceof URL) ||
    input.target.origin !== REALTIME_ORIGIN ||
    input.target.pathname !== "/api-ws/v1/realtime" ||
    [...input.target.searchParams.keys()].some((key) => key !== "model") ||
    input.target.searchParams.getAll("model").length !== 1 ||
    !modelIdSchema.safeParse(input.target.searchParams.get("model")).success ||
    credentialRefSchema.safeParse(input.credential?.credential_ref).success !== true ||
    credentialPurposeSchema.safeParse(input.credential?.purpose).success !== true ||
    input.credential.purpose.authorization !== "bearer" ||
    input.credential.purpose.provider_id !== "aliyun-token-plan" ||
    input.credential.placements.length !== 1 ||
    input.credential.placements[0]?.kind !== "bearer"
  ) throw input.signal?.aborted === true ? abortError() : unavailable();
}

function bearerAuthorization(secret: Uint8Array): string {
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(secret);
  } catch {
    throw unavailable();
  }
  if (value.length === 0 || value.length > 8_192 || !/^[\x21-\x7e]+$/u.test(value)) {
    throw unavailable();
  }
  return `Bearer ${value}`;
}

function frameValue(data: unknown, binary: boolean): string | Uint8Array {
  const bytes = rawBytes(data);
  return binary
    ? bytes
    : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function rawBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  }
  if (Array.isArray(data) && data.every((value) => ArrayBuffer.isView(value))) {
    const parts = data as ArrayBufferView[];
    const total = parts.reduce((sum, value) => sum + value.byteLength, 0);
    if (total > MAX_FRAME_BYTES) throw unavailable();
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      bytes.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset);
      offset += part.byteLength;
    }
    return bytes;
  }
  throw unavailable();
}

function waitForOpen(
  socket: UtilityTokenPlanWebSocket,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const open = () => finish(resolve);
    const error = () => finish(() => reject(unavailable()));
    const close = () => finish(() => reject(unavailable()));
    const abort = () => finish(() => reject(abortError()));
    const finish = (settle: () => void) => {
      socket.off("open", open);
      socket.off("error", error);
      socket.off("close", close);
      signal.removeEventListener("abort", abort);
      settle();
    };
    socket.once("open", open);
    socket.once("error", error);
    socket.once("close", close);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function abortError(): DOMException {
  return new DOMException("Token Plan realtime socket aborted", "AbortError");
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function unavailable(): Error {
  return new Error("token_plan_realtime_socket_unavailable");
}
